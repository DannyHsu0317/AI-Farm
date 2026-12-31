// 桌面端 Windows 执行器子进程管理器
//
// 安全与稳定性约束：
//   1. 令牌仅经子进程环境变量 AI_FARM_EXECUTOR_TOKEN 注入，绝不写入命令行参数；
//   2. 显式剔除父进程环境中的 AI_FARM_TOKEN / AI_FARM_MEMBER_TOKENS，保持最小权限；
//   3. stdout / stderr 日志逐行脱敏（剔除令牌与 Bearer 凭据），仅保留最近 120 行；
//   4. 防止重复启动重入；子进程异常退出标为 crashed 并提示，不自动重启；
//   5. 应用退出或手动停止时先发 SIGTERM 优雅退出，超时再兜底终止。
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { scrubSecrets } = require('./cloud');

const MAX_LOG_LINES = 120;
const VALID_HANDLERS = new Set(['default', 'echo']);

function isExistingDir(p) {
  if (!p) return false;
  try { return fs.statSync(p).isDirectory(); } catch (e) { return false; }
}

function isExistingFile(p) {
  if (!p) return false;
  try { return fs.statSync(p).isFile(); } catch (e) { return false; }
}

/**
 * 解析执行器子进程的真实工作目录与入口脚本路径。
 * 打包版中 appDir 为 resources/app.asar（文件而非目录），不能作为 spawn cwd；
 * 优先使用 extraResources 解压到真实目录的 resources/executor-runtime。
 */
function resolveExecutorRuntime(opts) {
  const o = opts || {};
  const resourcesPath = o.resourcesPath !== undefined ? o.resourcesPath : process.resourcesPath;
  const appDir = o.appDir ? String(o.appDir) : '';
  const candidates = [];
  if (resourcesPath) candidates.push(path.join(String(resourcesPath), 'executor-runtime'));
  if (appDir) candidates.push(appDir);

  for (const dir of candidates) {
    const entry = path.join(dir, 'src', 'executor', 'index.js');
    if (isExistingDir(dir) && isExistingFile(entry)) {
      return { ok: true, cwd: dir, entry };
    }
  }
  const checked = candidates.length ? candidates.join('、') : '（未提供）';
  return {
    ok: false,
    error: `执行器运行目录不可用或入口文件缺失（已检查：${checked}）`
  };
}

class ExecutorManager {
  constructor() {
    this.child = null;
    this.state = 'idle'; // idle | starting | running | reconnecting | stopping | stopped | crashed
    this.pid = null;
    this.startedAt = null;
    this.stoppedAt = null;
    this.handlerMode = 'default';
    this.serverUrl = '';
    this.lastExitCode = null;
    this.lastError = '';
    this.logs = [];
    this.connected = false;
    this.lastTaskId = '';
    this.autoReconnect = false;
    this.reconnectAttempt = 0;
    this.maxReconnectAttempts = 5;
    this.reconnectBaseMs = 3000;
    this.nextReconnectAt = null;
    this._reconnectTimer = null;
    this._lastStartOptions = null;
    this._stopRequested = false;
    this._secrets = [];
    this._onStatus = null;
    this._stdoutBuf = '';
    this._stderrBuf = '';
    this._exitPromise = null;
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this.nextReconnectAt = null;
  }

  _inspectLogLine(clean) {
    if (!clean) return;
    if (/执行器已启动/.test(clean)) {
      this.connected = true;
      this.reconnectAttempt = 0;
      this.lastError = '';
    }
    const doneMatch = clean.match(/任务已回传待验（done_unverified）：([^\s]+)/);
    if (doneMatch && doneMatch[1]) {
      this.connected = true;
      this.lastTaskId = doneMatch[1];
    }
    if (/鉴权失败（401）/.test(clean)) {
      this.connected = false;
      this.lastError = '鉴权失败（401）：请检查执行器令牌是否正确';
    } else if (/领取任务失败/.test(clean)) {
      this.connected = false;
      this.lastError = clean.slice(0, 200);
    }
  }

  _appendLog(stream, rawLine) {
    const clean = scrubSecrets(String(rawLine || '').replace(/\r/g, ''), this._secrets).trim();
    if (!clean) return;
    this._inspectLogLine(clean);
    this.logs.push({
      ts: Date.now(),
      stream: stream === 'stderr' ? 'stderr' : 'stdout',
      text: clean.slice(0, 500)
    });
    if (this.logs.length > MAX_LOG_LINES) {
      this.logs = this.logs.slice(-MAX_LOG_LINES);
    }
  }

  _consumeChunk(stream, chunk) {
    const text = chunk.toString('utf8');
    if (stream === 'stderr') {
      this._stderrBuf += text;
      const parts = this._stderrBuf.split('\n');
      this._stderrBuf = parts.pop() || '';
      for (const line of parts) this._appendLog('stderr', line);
    } else {
      this._stdoutBuf += text;
      const parts = this._stdoutBuf.split('\n');
      this._stdoutBuf = parts.pop() || '';
      for (const line of parts) this._appendLog('stdout', line);
    }
    this._emit();
  }

  _flushBuffers() {
    if (this._stdoutBuf) {
      this._appendLog('stdout', this._stdoutBuf);
      this._stdoutBuf = '';
    }
    if (this._stderrBuf) {
      this._appendLog('stderr', this._stderrBuf);
      this._stderrBuf = '';
    }
  }

  _emit() {
    if (typeof this._onStatus === 'function') {
      try { this._onStatus(this.getStatus()); } catch (e) { /* ignore */ }
    }
  }

  getStatus() {
    const gateStatus = (this.state === 'running' && this.connected)
      ? 'PASS'
      : (this.state === 'crashed' ? 'FAIL' : 'UNMEASURED');
    return {
      state: this.state,
      running: this.state === 'running',
      reconnecting: this.state === 'reconnecting',
      connected: this.connected,
      gateStatus,
      pid: this.pid,
      startedAt: this.startedAt,
      stoppedAt: this.stoppedAt,
      handlerMode: this.handlerMode,
      serverUrl: this.serverUrl,
      lastExitCode: this.lastExitCode,
      lastTaskId: this.lastTaskId,
      reconnectAttempt: this.reconnectAttempt,
      maxReconnectAttempts: this.maxReconnectAttempts,
      nextReconnectAt: this.nextReconnectAt,
      autoReconnect: this.autoReconnect,
      lastError: scrubSecrets(this.lastError, this._secrets),
      logs: this.logs.slice(-MAX_LOG_LINES)
    };
  }

  start(options, _isReconnect) {
    const o = options || {};
    if (!_isReconnect) {
      this._clearReconnectTimer();
      this.reconnectAttempt = 0;
    }
    if (this.state === 'starting' || this.state === 'running' || this.state === 'stopping') {
      return { ok: false, error: '执行器已在运行中，请勿重复启动', status: this.getStatus() };
    }
    const serverUrl = String(o.serverUrl || '').trim();
    const executorToken = String(o.executorToken || '').trim();
    const handlerMode = VALID_HANDLERS.has(o.handlerMode) ? o.handlerMode : 'default';
    if (!serverUrl) {
      return { ok: false, error: '尚未配置云端服务器 URL', status: this.getStatus() };
    }
    if (!executorToken) {
      return { ok: false, error: '尚未配置执行器令牌', status: this.getStatus() };
    }
    const appDir = String(o.appDir || '');
    const resourcesPath = o.resourcesPath !== undefined ? o.resourcesPath : process.resourcesPath;

    this._stopRequested = false;
    this._onStatus = typeof o.onStatus === 'function' ? o.onStatus : this._onStatus;
    this._lastStartOptions = Object.assign({}, o);
    this.autoReconnect = o.autoReconnect === true;
    if (Number.isFinite(Number(o.maxReconnectAttempts)) && Number(o.maxReconnectAttempts) >= 0) {
      this.maxReconnectAttempts = Math.round(Number(o.maxReconnectAttempts));
    }
    if (Number.isFinite(Number(o.reconnectBaseMs)) && Number(o.reconnectBaseMs) >= 100) {
      this.reconnectBaseMs = Math.round(Number(o.reconnectBaseMs));
    }
    this._secrets = [executorToken, o.adminToken, o.geminiApiKey, o.arkApiKey, o.adaptionApiKey, o.amdApiKey, o.groqApiKey].filter(Boolean);
    this._stdoutBuf = '';
    this._stderrBuf = '';
    if (!_isReconnect) this.logs = [];
    this.connected = false;
    this.state = 'starting';
    this.handlerMode = handlerMode;
    this.serverUrl = serverUrl;
    this.startedAt = Date.now();
    this.stoppedAt = null;
    this.lastExitCode = null;
    this.lastError = '';

    const runtime = resolveExecutorRuntime({ appDir, resourcesPath });
    if (!runtime.ok) {
      this.state = 'crashed';
      this.stoppedAt = Date.now();
      this.lastError = `${runtime.error}，未自动重启`;
      this._appendLog('stderr', this.lastError);
      this._emit();
      return { ok: false, error: this.lastError, status: this.getStatus() };
    }

    const childEnv = Object.assign({}, process.env, o.extraEnv || {}, {
      ELECTRON_RUN_AS_NODE: '1',
      AI_FARM_SERVER_URL: serverUrl,
      AI_FARM_EXECUTOR_TOKEN: executorToken,
      AI_FARM_HANDLER: handlerMode
    });
    if (o.userDataDir) childEnv.AI_FARM_DATA_DIR = String(o.userDataDir);
    if (o.geminiApiKey && String(o.geminiApiKey).trim()) {
      childEnv.GEMINI_API_KEY = String(o.geminiApiKey).trim();
    }
    if (o.arkApiKey && String(o.arkApiKey).trim()) {
      childEnv.ARK_API_KEY = String(o.arkApiKey).trim();
    }
    if (o.adaptionApiKey && String(o.adaptionApiKey).trim()) {
      childEnv.ADAPTION_API_KEY = String(o.adaptionApiKey).trim();
    }
    if (o.amdApiKey && String(o.amdApiKey).trim()) {
      childEnv.AMD_API_KEY = String(o.amdApiKey).trim();
    }
    if (o.groqApiKey && String(o.groqApiKey).trim()) {
      childEnv.GROQ_API_KEY = String(o.groqApiKey).trim();
    }
    if (Number.isFinite(Number(o.geminiMonthlyCapHkd)) && Number(o.geminiMonthlyCapHkd) > 0) {
      childEnv.AI_FARM_GEMINI_MONTHLY_CAP_HKD = String(Number(o.geminiMonthlyCapHkd));
    }
    if (o.allowAgyDirect === true) {
      childEnv.AI_FARM_ALLOW_AGY_DIRECT = '1';
    } else if (o.allowAgyDirect === false) {
      childEnv.AI_FARM_ALLOW_AGY_DIRECT = '0';
    }
    if (o.agyBin && String(o.agyBin).trim()) {
      childEnv.AI_FARM_AGY_BIN = String(o.agyBin).trim();
    }
    if (Number.isFinite(Number(o.agyTimeoutSec)) && Number(o.agyTimeoutSec) >= 10) {
      childEnv.AI_FARM_AGY_TIMEOUT_SEC = String(Math.round(Number(o.agyTimeoutSec)));
    }
    delete childEnv.AI_FARM_TOKEN;
    delete childEnv.AI_FARM_MEMBER_TOKENS;

    let child;
    try {
      child = spawn(process.execPath, [runtime.entry], {
        cwd: runtime.cwd,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (err) {
      this.state = 'crashed';
      this.stoppedAt = Date.now();
      this.lastError = '执行器启动失败：' + scrubSecrets((err && err.message) || err, this._secrets);
      this._appendLog('stderr', this.lastError);
      this._emit();
      return { ok: false, error: this.lastError, status: this.getStatus() };
    }

    this.child = child;
    this.pid = child.pid || null;
    this._appendLog('stdout', `正在启动执行器子进程（handler=${handlerMode}, server=${serverUrl}）`);

    if (child.stdout) child.stdout.on('data', chunk => this._consumeChunk('stdout', chunk));
    if (child.stderr) child.stderr.on('data', chunk => this._consumeChunk('stderr', chunk));

    this._exitPromise = new Promise(resolve => {
      let settled = false;
      const done = (code, signal, err) => {
        if (settled) return;
        settled = true;
        this._flushBuffers();
        this.child = null;
        this.pid = null;
        this.connected = false;
        this.stoppedAt = Date.now();
        this.lastExitCode = typeof code === 'number' ? code : null;
        if (this._stopRequested) {
          this._clearReconnectTimer();
          this.state = 'stopped';
          this.lastError = '';
          this._appendLog('stdout', '执行器已停止');
        } else {
          let detail;
          if (err) {
            const msg = scrubSecrets(err.message || String(err), this._secrets);
            detail = err.code === 'ENOENT'
              ? `找不到可执行文件或工作目录无效：${msg}（cwd=${runtime.cwd}）`
              : msg;
          } else {
            detail = `code=${code !== null && code !== undefined ? code : 'unknown'}${signal ? ', signal=' + signal : ''}`;
          }
          if (this.autoReconnect && this.reconnectAttempt < this.maxReconnectAttempts && this._lastStartOptions) {
            this.reconnectAttempt += 1;
            const delayMs = Math.min(60000, this.reconnectBaseMs * Math.pow(2, this.reconnectAttempt - 1));
            this.state = 'reconnecting';
            this.nextReconnectAt = Date.now() + delayMs;
            this.lastError = `执行器异常退出（${detail}），将于 ${Math.round(delayMs / 1000)}s 后第 ${this.reconnectAttempt}/${this.maxReconnectAttempts} 次重连`;
            this._appendLog('stderr', this.lastError);
            this._clearReconnectTimer();
            this._reconnectTimer = setTimeout(() => {
              this._reconnectTimer = null;
              this.nextReconnectAt = null;
              if (this._stopRequested || !this.autoReconnect || !this._lastStartOptions) return;
              this.start(this._lastStartOptions, true);
            }, delayMs);
            if (this._reconnectTimer.unref) this._reconnectTimer.unref();
          } else {
            this._clearReconnectTimer();
            this.state = 'crashed';
            this.lastError = this.autoReconnect
              ? `执行器进程异常退出（${detail}），已达最大重连次数（${this.maxReconnectAttempts}），请检查日志后手动重启`
              : `执行器进程异常退出（${detail}），未自动重启，请检查日志后手动重启`;
            this._appendLog('stderr', this.lastError);
          }
        }
        this._emit();
        resolve();
      };
      child.once('spawn', () => {
        if (settled || this._stopRequested) return;
        this.pid = child.pid || this.pid;
        this.state = 'running';
        this._appendLog('stdout', `执行器子进程已启动（pid=${this.pid || 'unknown'}）`);
        this._emit();
      });
      child.once('error', err => done(null, null, err));
      child.once('exit', (code, signal) => done(code, signal, null));
    });

    this._emit();
    return { ok: true, status: this.getStatus() };
  }

  async stop(timeoutMs) {
    const waitMs = Math.max(500, Number(timeoutMs) || 5000);
    this._stopRequested = true;
    this._clearReconnectTimer();
    if (!this.child) {
      if (this.state === 'running' || this.state === 'starting' || this.state === 'reconnecting') {
        this.state = 'stopped';
        this.connected = false;
        this.stoppedAt = Date.now();
        this._emit();
      }
      return { ok: true, status: this.getStatus() };
    }
    this.state = 'stopping';
    this._emit();
    const target = this.child;
    try { target.kill('SIGTERM'); } catch (e) { /* ignore */ }

    const waitExit = this._exitPromise || Promise.resolve();
    const timedOut = await Promise.race([
      waitExit.then(() => false),
      new Promise(resolve => {
        const t = setTimeout(() => resolve(true), waitMs);
        if (t.unref) t.unref();
      })
    ]);
    if (timedOut && this.child === target) {
      try { target.kill('SIGKILL'); } catch (e) { /* ignore */ }
      await Promise.race([
        waitExit,
        new Promise(resolve => {
          const t = setTimeout(resolve, 1000);
          if (t.unref) t.unref();
        })
      ]);
    }
    return { ok: true, status: this.getStatus() };
  }
}

module.exports = { ExecutorManager, resolveExecutorRuntime, MAX_LOG_LINES };

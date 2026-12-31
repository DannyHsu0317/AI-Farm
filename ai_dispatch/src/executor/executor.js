// AI Farm Windows 执行器 · 轮询主循环（租约心跳 / 隔离工作目录 / 退避 / 优雅退出）
'use strict';

const os = require('os');
const path = require('path');
const taskWorkdir = require('../core/task-workdir');
const { QueueClient } = require('./client');
const { isLoopbackServerUrl } = require('./config');
const { ScreenCaptureAgent } = require('./screen-capture');

const REAL_EXEC_MODES = new Set([
  'agy-direct', 'ark-executor', 'gemini-executor',
  'adaption-executor', 'amd-executor', 'groq-executor',
  'model-router'
]);
const ALLOWED_REMOTE_MODES = Object.freeze(new Set([
  'agy-direct', 'ark-executor', 'gemini-executor',
  'adaption-executor', 'amd-executor', 'groq-executor',
  'model-router', 'gui-agent-desktop'
]));

/**
 * 防止假完成硬门禁：回写 done_unverified 前校验处理器产出。
 */
function validateResultBeforeReport(rawOut, opts) {
  const o = opts || {};
  const serverUrl = o.serverUrl || '';
  const isRemote = !isLoopbackServerUrl(serverUrl);
  const resultObj = rawOut && rawOut.result !== undefined ? rawOut.result : rawOut;
  if (resultObj === null || resultObj === undefined) {
    throw new Error('处理器返回空结果（null/undefined），禁止回写 done_unverified 假完成');
  }
  if (typeof resultObj === 'string') {
    if (!resultObj.trim()) {
      throw new Error('处理器返回空字符串结果，禁止回写 done_unverified 假完成');
    }
    if (isRemote) {
      throw new Error('远端队列结果不在结构化白名单内（禁止裸字符串），拒绝回写 done_unverified 假完成');
    }
    return resultObj;
  }
  if (Array.isArray(resultObj)) {
    if (resultObj.length === 0) {
      throw new Error('处理器返回空数组，禁止回写 done_unverified 假完成');
    }
    if (isRemote) {
      throw new Error('远端队列结果不在结构化白名单内（禁止裸数组），拒绝回写 done_unverified 假完成');
    }
    return resultObj;
  }
  if (typeof resultObj !== 'object') {
    if (isRemote) {
      throw new Error('远端队列结果不在结构化白名单内，拒绝回写 done_unverified 假完成');
    }
    return resultObj;
  }
  if (Object.keys(resultObj).length === 0) {
    throw new Error('处理器返回空对象，禁止回写 done_unverified 假完成');
  }

  const mode = String(resultObj.mode || '').trim().toLowerCase();
  if (mode === 'echo' && (isRemote || o.allowEcho === false)) {
    throw new Error('禁止向远端云端队列回写 echo 回显假完成结果（done_unverified）');
  }
  if (resultObj.ok === false || String(resultObj.gateStatus || '').trim().toUpperCase() === 'FAIL') {
    throw new Error('处理器返回 FAIL/ok=false 状态，禁止回写 done_unverified');
  }
  const agySt = String(resultObj.agyStatus || resultObj.status || '').trim().toUpperCase();
  if (agySt === 'TEXT_FALLBACK') {
    throw new Error('处理器返回 TEXT_FALLBACK 非结构化结果，禁止回写 done_unverified 假完成');
  }

  if (isRemote) {
    if (!mode || !ALLOWED_REMOTE_MODES.has(mode)) {
      throw new Error(`执行结果 mode="${mode || '（空）'}" 不在远端真执行白名单内，禁止回写 done_unverified 假完成`);
    }
    if (REAL_EXEC_MODES.has(mode)) {
      if (resultObj.executed !== true) {
        throw new Error('真执行结果缺少 executed=true 标记，禁止回写 done_unverified 假完成');
      }
      if (typeof resultObj.content !== 'string' || !resultObj.content.trim()) {
        throw new Error('执行结果缺少有效非空 content 产出，禁止回写 done_unverified 假完成');
      }
      if (mode === 'agy-direct' && agySt && agySt !== 'SUCCESS' && agySt !== 'OK') {
        throw new Error(`agy 执行状态为 ${agySt}，禁止回写 done_unverified 假完成`);
      }
    } else if (mode === 'gui-agent-desktop') {
      const hasAction = typeof resultObj.action === 'string' && resultObj.action.trim().length > 0;
      const hasSnap = Boolean(resultObj.snapshotSummary || resultObj.postSnapshot || resultObj.preSnapshot);
      if (!hasAction || !hasSnap) {
        throw new Error('GUI 执行结果缺少 action 或快照摘要证据，禁止回写 done_unverified 假完成');
      }
    }
  } else if (REAL_EXEC_MODES.has(mode) || Object.prototype.hasOwnProperty.call(resultObj, 'content')) {
    if (typeof resultObj.content !== 'string' || !resultObj.content.trim()) {
      throw new Error('执行结果缺少有效非空 content 产出，禁止回写 done_unverified 假完成');
    }
  }
  return resultObj;
}

function sleep(ms) {
  // 注意：轮询等待的定时器不能 unref。空闲时它可能是事件循环里唯一的句柄，
  // unref 后 Node 会判定无事可做并直接退出，执行器领取一个任务后就消失。
  return new Promise(resolve => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

class TaskExecutor {
  /**
   * @param {object} options
   * @param {object} options.config 来自 loadExecutorConfig()
   * @param {Function} options.handler (task, ctx) => Promise<{ result, modelUsage? }>
   * @param {object} [options.client] 可注入 QueueClient
   * @param {object} [options.logger] 可注入 { info, warn, error }
   */
  constructor(options) {
    const o = options || {};
    if (!o.config) throw new Error('TaskExecutor 缺少 config');
    if (typeof o.handler !== 'function') throw new Error('TaskExecutor 缺少 handler');

    this.config = o.config;
    this.handler = o.handler;
    this.workdirBase = o.workdirBase || o.config.workdirBase || path.join(os.tmpdir(), 'ai-farm-executor-workdirs');
    this.client = o.client || new QueueClient({
      serverUrl: o.config.serverUrl,
      token: o.config.token,
      timeoutMs: o.config.timeoutMs
    });
    this.logger = o.logger || {
      info: msg => process.stdout.write(`[executor] ${msg}\n`),
      warn: msg => process.stderr.write(`[executor][WARN] ${msg}\n`),
      error: msg => process.stderr.write(`[executor][ERR] ${msg}\n`)
    };

    this.running = false;
    this.stopping = false;
    this.current = null;
    this.errorStreak = 0;
    this.lastErrorKey = '';
    this.lastErrorAt = 0;
    this.stats = { claimed: 0, done: 0, failed: 0, released: 0, authErrors: 0, networkErrors: 0 };
    this.screenAgent = o.screenAgent === false
      ? null
      : (o.screenAgent || (this.config.screenMonitorEnabled
        ? new ScreenCaptureAgent({
          enabled: true,
          client: this.client,
          executorId: this.config.workerId || '',
          stateFile: this.config.screenStateFile || '',
          intervalMs: this.config.screenIntervalMs,
          windowTitle: this.config.screenWindowTitle,
          mode: this.config.screenMode,
          fallbackFullscreen: this.config.screenFallbackFullscreen,
          jpegQuality: this.config.screenJpegQuality,
          getCurrentTaskId: () => (this.current && this.current.taskId) || '',
          logger: this.logger
        })
        : null));
  }

  _logErrorDedup(key, msg) {
    const now = Date.now();
    if (key === this.lastErrorKey && now - this.lastErrorAt < 30000) return;
    this.lastErrorKey = key;
    this.lastErrorAt = now;
    this.logger.warn(msg);
  }

  _backoffMs() {
    const base = this.config.pollMs;
    const cap = this.config.maxBackoffMs;
    return Math.min(cap, base * Math.pow(2, Math.min(this.errorStreak, 10)));
  }

  /** 执行单次领取→运行→心跳→回传周期；返回 true 表示处理了任务 */
  async runOnce() {
    if (this.stopping) return false;
    const claimedResp = await this.client.claim({
      workerId: this.config.workerId || undefined,
      leaseMs: this.config.leaseMs,
      workspace: this.config.workspace || undefined
    });
    this.errorStreak = 0;
    this.lastErrorKey = '';

    const task = claimedResp && claimedResp.task;
    if (!task || !task.id) return false;

    this.stats.claimed += 1;
    const leaseToken = task.leaseToken;
    const effectiveWorkerId = this.config.workerId || task.workerId || '';
    const abortCtrl = new AbortController();
    const runCtx = { taskId: task.id, leaseToken, abortCtrl, finished: false, leaseLost: false };
    this.current = runCtx;

    const ticket = (task.routing && task.routing.ticket) || task.ticket || null;
    const workdirKey = (ticket && ticket.workdirKey) || task.id;
    const ticketId = (ticket && ticket.ticketId) || '';
    const sessionId = (ticket && ticket.sessionId) || '';
    const workdir = taskWorkdir.ensureTaskWorkdir(this.workdirBase, workdirKey);

    let hbTimer = null;
    try {
      await this.client.start(task.id, {
        workerId: effectiveWorkerId || undefined,
        leaseToken,
        leaseMs: this.config.leaseMs
      });

      hbTimer = setInterval(() => {
        if (runCtx.finished || runCtx.leaseLost) return;
        this.client.heartbeat(task.id, {
          workerId: effectiveWorkerId || undefined,
          leaseToken,
          leaseMs: this.config.leaseMs
        }).catch(err => {
          const st = err && err.status;
          if (st === 409 || st === 404 || st === 401 || st === 403) {
            runCtx.leaseLost = true;
            try { runCtx.abortCtrl.abort(); } catch (e) { /* ignore */ }
            if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
            this._logErrorDedup('hb-lost:' + task.id,
              `任务 ${task.id} 租约已失效、被取消或鉴权失败（${st}），已中止执行`);
            return;
          }
          this._logErrorDedup('hb:' + task.id + ':' + (st || err.message),
            `任务 ${task.id} 心跳续租失败：${err.message}`);
        });
      }, this.config.heartbeatMs);
      if (hbTimer.unref) hbTimer.unref();

      const out = await this.handler(task, {
        workerId: effectiveWorkerId,
        signal: runCtx.abortCtrl.signal,
        logger: this.logger,
        workdir,
        ticketId,
        sessionId
      });

      if (runCtx.leaseLost) {
        this.stats.failed += 1;
        return true;
      }

      const isIdempotent = !!(task.payload && task.payload.idempotent === true);
      if (this.stopping) {
        if (isIdempotent) {
          await this.client.release(task.id, {
            workerId: effectiveWorkerId || undefined,
            leaseToken,
            reason: 'executor_shutdown'
          });
          this.stats.released += 1;
        } else {
          await this.client.reportResult(task.id, {
            workerId: effectiveWorkerId || undefined,
            leaseToken,
            status: 'failed',
            error: 'executor_shutdown',
            abnormalExit: true
          });
          this.stats.failed += 1;
        }
      } else {
        const verifiedResult = validateResultBeforeReport(out, { serverUrl: this.config.serverUrl });
        await this.client.reportResult(task.id, {
          workerId: effectiveWorkerId || undefined,
          leaseToken,
          status: 'done_unverified',
          result: verifiedResult,
          modelUsage: out && out.modelUsage !== undefined ? out.modelUsage : null
        });
        this.stats.done += 1;
        this.logger.info(`任务已回传待验（done_unverified）：${task.id}`);
      }
      return true;
    } catch (err) {
      if (runCtx.leaseLost) {
        this.stats.failed += 1;
        return true;
      }
      const isIdempotent = !!(task.payload && task.payload.idempotent === true);
      const reason = this.stopping ? 'executor_shutdown' : String((err && err.message) || err).slice(0, 500);
      try {
        if (this.stopping && isIdempotent) {
          await this.client.release(task.id, {
            workerId: effectiveWorkerId || undefined,
            leaseToken,
            reason: 'executor_shutdown'
          });
          this.stats.released += 1;
        } else {
          await this.client.reportResult(task.id, {
            workerId: effectiveWorkerId || undefined,
            leaseToken,
            status: 'failed',
            error: reason,
            abnormalExit: true
          });
          this.stats.failed += 1;
        }
      } catch (reportErr) {
        this._logErrorDedup('report:' + task.id, `任务 ${task.id} 失败回传出错：${reportErr.message}`);
      }
      return true;
    } finally {
      if (hbTimer) clearInterval(hbTimer);
      runCtx.finished = true;
      if (this.current === runCtx) this.current = null;
    }
  }

  /** 启动轮询循环直到 stop() 被调用 */
  async start() {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    if (this.screenAgent && typeof this.screenAgent.start === 'function') {
      try { this.screenAgent.start(); } catch (e) { /* 画面监测异常不影响主循环 */ }
    }
    this.logger.info(`执行器已启动（workerId=${this.config.workerId}, server=${this.config.serverUrl}, pollMs=${this.config.pollMs}）`);

    while (!this.stopping) {
      try {
        const worked = await this.runOnce();
        if (!worked && !this.stopping) {
          await sleep(this.config.pollMs);
        }
      } catch (err) {
        this.errorStreak += 1;
        if (err && err.status === 401) {
          this.stats.authErrors += 1;
          this._logErrorDedup('auth:401', '鉴权失败（401）：请检查 AI_FARM_EXECUTOR_TOKEN 是否正确，退避等待中');
        } else {
          this.stats.networkErrors += 1;
          const waitMs = this._backoffMs();
          this._logErrorDedup('net:' + (err.status || err.message),
            `领取任务失败（${err && err.message ? err.message : err}），${waitMs}ms 后重试`);
        }
        if (!this.stopping) await sleep(this._backoffMs());
      }
    }

    this.running = false;
    if (this.screenAgent && typeof this.screenAgent.stop === 'function') {
      try { await this.screenAgent.stop(1500); } catch (e) { /* ignore */ }
    }
    this.logger.info('执行器已停止');
  }

  /** 优雅退出：停止领取新任务；若正在执行任务则触发中断信号并释放租约 */
  async stop(waitMs) {
    this.stopping = true;
    if (this.screenAgent && typeof this.screenAgent.stop === 'function') {
      try { await this.screenAgent.stop(1500); } catch (e) { /* ignore */ }
    }
    if (this.current && !this.current.finished) {
      try { this.current.abortCtrl.abort(); } catch (e) { /* ignore */ }
    }
    const deadline = Date.now() + (Number(waitMs) || 3000);
    while (this.current && !this.current.finished && Date.now() < deadline) {
      await sleep(20);
    }
  }
}

module.exports = { TaskExecutor, validateResultBeforeReport, REAL_EXEC_MODES, ALLOWED_REMOTE_MODES };

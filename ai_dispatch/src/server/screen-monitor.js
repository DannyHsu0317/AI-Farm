// AI Farm Cloud Server · 画面监测存储、卡死检测与本地轻量 OCR 弹窗/等待检测
//
// 安全与隐私约束：
//   1. 仅接受 <= 500 KB 且通过 JPEG 魔数（FF D8 FF）校验的二进制图片；
//   2. 图片按 executorId 独立存放于 <dataDir>/screenshots/<executorId>/（mode 0600，原子写），每执行器最多保留 20 张自动清理；
//   3. 截图内容与 OCR 原文绝不写入日志、绝不落盘、绝不进入任务 result/history、绝不随 HTTP 响应返回；
//   4. 严格校验 executorId / imageId 合法性与路径边界，杜绝路径穿越；
//   5. 本地 OCR 支持 tesseract CLI、Windows 内置 WinRT OcrEngine，无可用引擎时诚实降级为仅哈希卡死检测。
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execFile } = require('child_process');

const { writeJsonAtomic, tryFsyncDir, tryChmod, cleanupStaleTmpFiles } = require('./log-store');
const { ALERT_KIND } = require('./watchdog');

const MAX_SCREENSHOT_BYTES = 512000; // 500 KB
const MAX_RETAINED_PER_EXECUTOR = 20;
const DEFAULT_STALL_REPEAT_COUNT = 3;
const DEFAULT_STALL_TASK_MS = 10 * 60 * 1000;
const DEFAULT_ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const VALID_WORKSPACES = new Set(['engineering', 'accounting', 'shared']);
const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

const DEFAULT_WAIT_KEYWORDS = Object.freeze([
  '等待确认',
  '等待批准',
  '需要确认',
  '请求批准',
  '人工确认',
  '是否允许',
  '点击批准',
  'Approve',
  'Confirm',
  'Waiting for confirmation',
  'Allow once',
  'Proceed'
]);

const WINRT_OCR_PS_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '$filePath = $env:AI_FARM_OCR_FILE',
  'if (-not $filePath -or -not (Test-Path -LiteralPath $filePath)) { throw "ocr_file_missing" }',
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]',
  '$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]',
  '$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime]',
  '$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq "IAsyncOperation`1" })[0]',
  'function Await-Op($op, $t) {',
  '  $m = $asTaskGeneric.MakeGenericMethod($t)',
  '  $task = $m.Invoke($null, @($op))',
  '  $task.Wait()',
  '  return $task.Result',
  '}',
  '$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()',
  'if ($null -eq $engine) { throw "winrt_ocr_unavailable" }',
  '$file = Await-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($filePath)) ([Windows.Storage.StorageFile])',
  '$stream = Await-Op ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])',
  'try {',
  '  $decoder = Await-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])',
  '  $bitmap = Await-Op ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])',
  '  $result = Await-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])',
  '  [Console]::Out.Write($result.Text)',
  '} finally {',
  '  if ($null -ne $stream) { $stream.Dispose() }',
  '}'
].join('\n');

const tesseractProbeCache = new Map();

function sanitizeId(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s === '.' || s === '..' || s.includes('..') || !SAFE_ID_RE.test(s)) return '';
  return s;
}

function isValidJpegBuffer(buf) {
  if (!Buffer.isBuffer(buf)) return false;
  if (buf.length < 4 || buf.length > MAX_SCREENSHOT_BYTES) return false;
  return buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
}

function parseKeywords(raw) {
  if (Array.isArray(raw)) {
    const cleaned = raw.map(x => String(x == null ? '' : x).trim()).filter(Boolean).slice(0, 100);
    return cleaned.length ? cleaned : DEFAULT_WAIT_KEYWORDS.slice();
  }
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const cleaned = String(raw)
      .split(/[,;\r\n]+/)
      .map(x => x.trim())
      .filter(Boolean)
      .slice(0, 100);
    if (cleaned.length) return cleaned;
  }
  return DEFAULT_WAIT_KEYWORDS.slice();
}

function hasTesseract(bin) {
  const cmd = String(bin || 'tesseract').trim() || 'tesseract';
  if (tesseractProbeCache.has(cmd)) return tesseractProbeCache.get(cmd);
  let available = false;
  try {
    const r = spawnSync(cmd, ['--version'], {
      shell: false,
      timeout: 3000,
      stdio: 'ignore',
      windowsHide: true
    });
    available = r && r.status === 0;
  } catch (e) {
    available = false;
  }
  tesseractProbeCache.set(cmd, available);
  return available;
}

function detectOcrCapability(options) {
  const o = options || {};
  if (typeof o.ocrFn === 'function') {
    return { ocrMode: 'custom', ocrAvailable: true, ocrBin: '' };
  }
  const engine = String(o.ocrEngine || process.env.AI_FARM_OCR_ENGINE || 'auto').trim().toLowerCase();
  const ocrBin = String(o.ocrBin || process.env.AI_FARM_OCR_BIN || 'tesseract').trim() || 'tesseract';
  if (engine === 'none') {
    return { ocrMode: 'degraded_hash_only', ocrAvailable: false, ocrBin: '' };
  }
  if (engine === 'tesseract') {
    if (hasTesseract(ocrBin)) return { ocrMode: 'tesseract', ocrAvailable: true, ocrBin };
    return { ocrMode: 'degraded_hash_only', ocrAvailable: false, ocrBin: '' };
  }
  if (engine === 'winrt') {
    if (process.platform === 'win32') return { ocrMode: 'winrt', ocrAvailable: true, ocrBin: '' };
    return { ocrMode: 'degraded_hash_only', ocrAvailable: false, ocrBin: '' };
  }
  // auto
  if (hasTesseract(ocrBin)) {
    return { ocrMode: 'tesseract', ocrAvailable: true, ocrBin };
  }
  if (process.platform === 'win32') {
    return { ocrMode: 'winrt', ocrAvailable: true, ocrBin: '' };
  }
  return { ocrMode: 'degraded_hash_only', ocrAvailable: false, ocrBin: '' };
}

function runTesseractFile(bin, jpgPath, lang) {
  const safeLang = String(lang || 'chi_sim+eng').replace(/[^A-Za-z0-9_+.-]/g, '') || 'eng';
  return new Promise(resolve => {
    try {
      execFile(bin, [jpgPath, 'stdout', '-l', safeLang], {
        shell: false,
        timeout: 8000,
        maxBuffer: 256 * 1024,
        windowsHide: true
      }, (err, stdout) => {
        if (err) return resolve({ ok: false, text: '' });
        resolve({ ok: true, text: String(stdout || '') });
      });
    } catch (e) {
      resolve({ ok: false, text: '' });
    }
  });
}

function runWinrtOcrFile(jpgPath) {
  return new Promise(resolve => {
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINRT_OCR_PS_SCRIPT], {
        shell: false,
        timeout: 10000,
        maxBuffer: 256 * 1024,
        windowsHide: true,
        env: Object.assign({}, process.env, { AI_FARM_OCR_FILE: jpgPath })
      }, (err, stdout) => {
        if (err) return resolve({ ok: false, unavailable: true, text: '' });
        resolve({ ok: true, unavailable: false, text: String(stdout || '') });
      });
    } catch (e) {
      resolve({ ok: false, unavailable: true, text: '' });
    }
  });
}

function writeBinaryAtomic(file, buf) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmp = `${file}.${suffix}.tmp`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
    tryChmod(file, 0o600);
    tryFsyncDir(dir);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (e) { /* ignore */ }
    }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
    throw err;
  }
}

function publicEntry(entry) {
  if (!entry) return null;
  return {
    id: entry.id,
    executorId: entry.executorId,
    workspace: entry.workspace,
    sha256: entry.sha256,
    sizeBytes: entry.sizeBytes,
    taskId: entry.taskId || '',
    captureTarget: entry.captureTarget || '',
    capturedAt: entry.capturedAt || entry.uploadedAt,
    uploadedAt: entry.uploadedAt
  };
}

function safeUnlink(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (e) { /* ignore */ }
}

class ScreenMonitorStore {
  constructor(options) {
    const o = options || {};
    if (!o.dir) throw new Error('ScreenMonitorStore requires options.dir');
    if (!o.indexFile) throw new Error('ScreenMonitorStore requires options.indexFile');

    this.dir = path.resolve(o.dir);
    this.indexFile = path.resolve(o.indexFile);
    this.watchdog = o.watchdog || null;
    this.getRunningTaskForExecutor = typeof o.getRunningTaskForExecutor === 'function'
      ? o.getRunningTaskForExecutor
      : (() => null);
    this.onWarn = typeof o.onWarn === 'function' ? o.onWarn : null;
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();

    this.maxBytes = Number.isFinite(Number(o.maxBytes))
      ? Math.max(1024, Math.min(MAX_SCREENSHOT_BYTES, Math.floor(Number(o.maxBytes))))
      : MAX_SCREENSHOT_BYTES;
    this.maxPerExecutor = Number.isFinite(Number(o.maxPerExecutor))
      ? Math.max(1, Math.min(100, Math.floor(Number(o.maxPerExecutor))))
      : MAX_RETAINED_PER_EXECUTOR;
    this.stallRepeatCount = Number.isFinite(Number(o.stallRepeatCount))
      ? Math.max(2, Math.floor(Number(o.stallRepeatCount)))
      : DEFAULT_STALL_REPEAT_COUNT;
    this.stallTaskMs = Number.isFinite(Number(o.stallTaskMs))
      ? Math.max(0, Math.floor(Number(o.stallTaskMs)))
      : DEFAULT_STALL_TASK_MS;
    this.alertCooldownMs = Number.isFinite(Number(o.alertCooldownMs))
      ? Math.max(0, Math.floor(Number(o.alertCooldownMs)))
      : DEFAULT_ALERT_COOLDOWN_MS;
    this.waitKeywords = parseKeywords(
      o.waitKeywords !== undefined ? o.waitKeywords : process.env.AI_FARM_SCREEN_WAIT_KEYWORDS
    );
    this.ocrFn = typeof o.ocrFn === 'function' ? o.ocrFn : null;
    this.ocrLang = String(o.ocrLang || process.env.AI_FARM_OCR_LANG || 'chi_sim+eng').trim() || 'chi_sim+eng';

    const cap = detectOcrCapability({
      ocrFn: this.ocrFn,
      ocrEngine: o.ocrEngine,
      ocrBin: o.ocrBin
    });
    this.ocrMode = cap.ocrMode;
    this.ocrAvailable = cap.ocrAvailable;
    this.ocrBin = cap.ocrBin;

    this.recoveredFromCorrupt = false;
    this.corruptBackupName = '';
    cleanupStaleTmpFiles(this.indexFile);

    this.state = {
      schemaVersion: 1,
      executors: {}
    };
    this._load();
  }

  _load() {
    if (!fs.existsSync(this.indexFile)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
          !parsed.executors || typeof parsed.executors !== 'object' || Array.isArray(parsed.executors)) {
        throw new Error('screen-monitor index schema invalid');
      }
      const executors = {};
      for (const [key, bucket] of Object.entries(parsed.executors)) {
        const execId = sanitizeId(key);
        if (!execId || !bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
        const ws = VALID_WORKSPACES.has(bucket.workspace) ? bucket.workspace : 'shared';
        const items = Array.isArray(bucket.items) ? bucket.items.filter(it => it && sanitizeId(it.id) && sanitizeId(it.fileName)) : [];
        executors[execId] = {
          executorId: execId,
          workspace: ws,
          lastHash: typeof bucket.lastHash === 'string' ? bucket.lastHash : '',
          consecutiveSameHash: Number.isFinite(Number(bucket.consecutiveSameHash)) ? Math.max(0, Number(bucket.consecutiveSameHash)) : 0,
          lastAlertAt: (bucket.lastAlertAt && typeof bucket.lastAlertAt === 'object' && !Array.isArray(bucket.lastAlertAt))
            ? Object.assign({}, bucket.lastAlertAt)
            : {},
          items
        };
      }
      this.state = { schemaVersion: 1, executors };
    } catch (e) {
      const backup = `${this.indexFile}.corrupt-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const backupName = path.basename(backup);
      try {
        fs.copyFileSync(this.indexFile, backup);
        tryChmod(backup, 0o600);
      } catch (copyErr) { /* ignore */ }
      this.recoveredFromCorrupt = true;
      this.corruptBackupName = backupName;
      this.state = { schemaVersion: 1, executors: {} };
      this._persist();
      if (this.onWarn) {
        try {
          this.onWarn(`画面监测索引 ${path.basename(this.indexFile)} 损坏，已备份为 ${backupName} 并重建空索引（queue.json 未受影响）。`);
        } catch (cbErr) { /* ignore */ }
      }
    }
  }

  _persist() {
    writeJsonAtomic(this.indexFile, this.state);
  }

  _resolveSafeImagePath(executorId, fileName) {
    const safeExec = sanitizeId(executorId);
    const safeFile = sanitizeId(fileName);
    if (!safeExec || !safeFile) return '';
    const resolved = path.resolve(this.dir, safeExec, safeFile);
    const rootWithSep = this.dir.endsWith(path.sep) ? this.dir : (this.dir + path.sep);
    if (!resolved.startsWith(rootWithSep)) return '';
    return resolved;
  }

  getStatus() {
    return {
      ocrMode: this.ocrMode,
      ocrAvailable: this.ocrAvailable,
      keywordsCount: this.waitKeywords.length,
      maxPerExecutor: this.maxPerExecutor,
      maxBytes: this.maxBytes,
      stallRepeatCount: this.stallRepeatCount,
      stallTaskMs: this.stallTaskMs,
      alertCooldownMs: this.alertCooldownMs
    };
  }

  async _runOcrAndMatch(jpegBuffer, filePath, meta) {
    if (!this.ocrAvailable) return '';
    let text = '';
    try {
      if (this.ocrFn) {
        const out = await this.ocrFn(jpegBuffer, meta);
        text = String(out == null ? '' : out);
      } else if (this.ocrMode === 'tesseract') {
        const r = await runTesseractFile(this.ocrBin, filePath, this.ocrLang);
        if (!r.ok) return '';
        text = r.text;
      } else if (this.ocrMode === 'winrt') {
        const r = await runWinrtOcrFile(filePath);
        if (!r.ok) {
          if (r.unavailable) {
            this.ocrMode = 'degraded_hash_only';
            this.ocrAvailable = false;
          }
          return '';
        }
        text = r.text;
      }
    } catch (e) {
      return '';
    }
    if (!text) return '';
    const lower = text.toLowerCase();
    for (const kw of this.waitKeywords) {
      const k = String(kw || '').trim();
      if (k && lower.includes(k.toLowerCase())) {
        return k;
      }
    }
    return '';
  }

  async ingest(input) {
    const d = input || {};
    const executorId = sanitizeId(d.executorId);
    if (!executorId) {
      return { ok: false, code: 400, error: 'executorId 无效' };
    }
    const workspace = String(d.workspace || 'shared').trim().toLowerCase();
    if (!VALID_WORKSPACES.has(workspace)) {
      return { ok: false, code: 400, error: 'workspace 无效' };
    }
    const buf = d.jpegBuffer;
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      return { ok: false, code: 400, error: '截图内容为空' };
    }
    if (buf.length > this.maxBytes) {
      return { ok: false, code: 413, error: `截图超过 ${this.maxBytes} 字节上限` };
    }
    if (!isValidJpegBuffer(buf)) {
      return { ok: false, code: 400, error: '仅支持合法的 JPEG 图片（魔数校验失败）' };
    }

    const ts = Number.isFinite(Number(d.now)) ? Number(d.now) : this.now();
    const rawCaptured = Number(d.capturedAt);
    const capturedAt = Number.isFinite(rawCaptured) && rawCaptured > 0 ? Math.floor(rawCaptured) : ts;
    const taskId = String(d.taskId || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 64);
    const captureTarget = String(d.captureTarget || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 80);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    const shotId = `SCR-${ts}-${crypto.randomBytes(3).toString('hex')}`;
    const fileName = `${shotId}.jpg`;
    const filePath = this._resolveSafeImagePath(executorId, fileName);
    if (!filePath) {
      return { ok: false, code: 400, error: '截图存储路径无效' };
    }

    writeBinaryAtomic(filePath, buf);

    let bucket = this.state.executors[executorId];
    if (!bucket) {
      bucket = {
        executorId,
        workspace,
        lastHash: '',
        consecutiveSameHash: 0,
        lastAlertAt: {},
        items: []
      };
      this.state.executors[executorId] = bucket;
    }
    bucket.workspace = workspace;
    if (bucket.lastHash && bucket.lastHash === sha256) {
      bucket.consecutiveSameHash += 1;
    } else {
      bucket.lastHash = sha256;
      bucket.consecutiveSameHash = 1;
    }

    const entry = {
      id: shotId,
      executorId,
      workspace,
      sha256,
      sizeBytes: buf.length,
      taskId,
      captureTarget,
      capturedAt,
      uploadedAt: ts,
      fileName
    };
    bucket.items.push(entry);

    // 保留最近 N 张（默认 20），自动删除更旧的文件
    while (bucket.items.length > this.maxPerExecutor) {
      const removed = bucket.items.shift();
      if (removed && removed.fileName) {
        const oldPath = this._resolveSafeImagePath(executorId, removed.fileName);
        if (oldPath) safeUnlink(oldPath);
      }
    }

    this._persist();

    const alertsTriggered = [];
    const runningTask = this.getRunningTaskForExecutor(executorId);

    // 1. 卡死检测：连续 3 张哈希相同 + 任务 running 超 10 分钟
    if (this.watchdog && bucket.consecutiveSameHash >= this.stallRepeatCount && runningTask && runningTask.id) {
      const startedRef = Number(runningTask.startedAt || runningTask.updatedAt || runningTask.createdAt || 0);
      const runningDurationMs = startedRef > 0 ? Math.max(0, ts - startedRef) : 0;
      const lastStallAt = Number(bucket.lastAlertAt[ALERT_KIND.SCREEN_STALLED] || 0);
      const inCooldown = lastStallAt > 0 && (ts - lastStallAt) < this.alertCooldownMs;
      if (runningDurationMs >= this.stallTaskMs && !inCooldown) {
        const alert = this.watchdog.recordAlert({
          kind: ALERT_KIND.SCREEN_STALLED,
          severity: 'high',
          taskId: runningTask.id,
          workspace: runningTask.workspace || workspace,
          workerId: executorId,
          reason: ALERT_KIND.SCREEN_STALLED,
          message: `画面疑似卡死：执行器 ${executorId} 连续 ${bucket.consecutiveSameHash} 次画面哈希无变化，任务 ${runningTask.id} 已运行超 ${Math.floor(runningDurationMs / 60000)} 分钟`,
          sideEffectTask: false,
          autoRerunBlocked: false,
          requiresHumanAction: true,
          now: ts
        });
        bucket.lastAlertAt[ALERT_KIND.SCREEN_STALLED] = ts;
        this._persist();
        alertsTriggered.push({ id: alert.id, kind: alert.kind });
      }
    }

    // 2. 弹窗/等待人工确认检测（本地 OCR 关键词匹配；原文仅在内存匹配后丢弃，绝不落盘或写日志）
    if (this.watchdog && this.ocrAvailable) {
      const matchedKeyword = await this._runOcrAndMatch(buf, filePath, {
        executorId,
        workspace,
        taskId: (runningTask && runningTask.id) || taskId
      });
      if (matchedKeyword) {
        const lastWaitAt = Number(bucket.lastAlertAt[ALERT_KIND.SCREEN_WAITING_CONFIRM] || 0);
        const inCooldown = lastWaitAt > 0 && (ts - lastWaitAt) < this.alertCooldownMs;
        if (!inCooldown) {
          const alert = this.watchdog.recordAlert({
            kind: ALERT_KIND.SCREEN_WAITING_CONFIRM,
            severity: 'warning',
            taskId: (runningTask && runningTask.id) || taskId || '',
            workspace: (runningTask && runningTask.workspace) || workspace,
            workerId: executorId,
            reason: ALERT_KIND.SCREEN_WAITING_CONFIRM,
            message: `疑似等待人工确认：执行器 ${executorId} 画面检测到提示关键词（${matchedKeyword}）`,
            sideEffectTask: false,
            autoRerunBlocked: false,
            requiresHumanAction: true,
            now: ts
          });
          bucket.lastAlertAt[ALERT_KIND.SCREEN_WAITING_CONFIRM] = ts;
          this._persist();
          alertsTriggered.push({ id: alert.id, kind: alert.kind });
        }
      }
    }

    return {
      ok: true,
      screenshot: publicEntry(entry),
      consecutiveSameHash: bucket.consecutiveSameHash,
      ocrMode: this.ocrMode,
      alertsTriggered
    };
  }

  listExecutors(options) {
    const o = options || {};
    const predicate = typeof o.predicate === 'function' ? o.predicate : null;
    const filterExec = o.executorId ? sanitizeId(o.executorId) : '';
    const out = [];

    for (const bucket of Object.values(this.state.executors)) {
      if (filterExec && bucket.executorId !== filterExec) continue;
      if (predicate && !predicate({ executorId: bucket.executorId, workspace: bucket.workspace })) continue;
      const history = bucket.items.slice().reverse().slice(0, this.maxPerExecutor).map(publicEntry);
      out.push({
        executorId: bucket.executorId,
        workspace: bucket.workspace,
        consecutiveSameHash: bucket.consecutiveSameHash,
        count: history.length,
        latest: history[0] || null,
        history
      });
    }

    out.sort((a, b) => {
      const ta = a.latest ? Number(a.latest.uploadedAt || 0) : 0;
      const tb = b.latest ? Number(b.latest.uploadedAt || 0) : 0;
      return tb - ta;
    });
    return out;
  }

  getImage(options) {
    const o = options || {};
    const executorId = sanitizeId(o.executorId);
    if (!executorId) {
      return { ok: false, code: 400, error: 'executorId 无效' };
    }
    const bucket = this.state.executors[executorId];
    if (!bucket) {
      return { ok: false, code: 404, error: `执行器画面不存在：${executorId}` };
    }
    if (typeof o.predicate === 'function' && !o.predicate({ executorId: bucket.executorId, workspace: bucket.workspace })) {
      return { ok: false, code: 403, error: 'Forbidden: 无权查看其他工作区的执行器画面' };
    }

    const reqId = String(o.imageId || 'latest').trim();
    let entry = null;
    if (reqId === 'latest') {
      entry = bucket.items.length ? bucket.items[bucket.items.length - 1] : null;
    } else {
      const safeImg = sanitizeId(reqId);
      if (!safeImg) return { ok: false, code: 400, error: 'imageId 无效' };
      entry = bucket.items.find(it => it.id === safeImg) || null;
    }
    if (!entry) {
      return { ok: false, code: 404, error: '画面截图不存在或已过期清理' };
    }

    const filePath = this._resolveSafeImagePath(executorId, entry.fileName);
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, code: 404, error: '画面截图文件不存在' };
    }
    const buf = fs.readFileSync(filePath);
    return {
      ok: true,
      buffer: buf,
      meta: publicEntry(entry)
    };
  }
}

module.exports = {
  MAX_SCREENSHOT_BYTES,
  MAX_RETAINED_PER_EXECUTOR,
  DEFAULT_STALL_REPEAT_COUNT,
  DEFAULT_STALL_TASK_MS,
  DEFAULT_ALERT_COOLDOWN_MS,
  DEFAULT_WAIT_KEYWORDS,
  isValidJpegBuffer,
  sanitizeId,
  parseKeywords,
  detectOcrCapability,
  ScreenMonitorStore
};

// AI Farm Cloud Server · 原子落盘任务队列（含 Router/Worker、observe/allowlist、Watchdog 与算存分离）
//
// 状态机：pending -> claimed -> running -> done | failed | cancelled
//   - 新任务先经 router 判定（是否可执行工作 / 目标执行器 / 优先级 / 白名单），observe 模式默认不派发；
//   - 领取带租约超时（leaseExpiresAt）与可选心跳超时（heartbeatTimeoutMs）：
//     * 非幂等任务超时转 failed 并生成 Watchdog 告警，不自动重跑
//     * 幂等任务超过 maxAttempts 转 failed 死信并生成 Watchdog 告警，否则回 pending
//   - 算存分离：queue.json 仅保存精简任务状态，执行日志独立存储于 queue-logs.json（可独立清理）；
//     Watchdog 告警独立存储于 queue-alerts.json；全部采用原子写（mode 0600、tmp + fsync + rename）
//   - 磁盘仅存 leaseToken SHA-256 摘要（leaseTokenHash），不落明文租约凭证
//   - 队列损坏时复制备份并写 quarantine 标记，持续拒绝启动直至人工显式设置 AI_FARM_ALLOW_QUEUE_RESET=1
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const {
  tryFsyncDir,
  tryChmod,
  cleanupStaleTmpFiles,
  writeJsonAtomic,
  deriveSiblingFile,
  ExecutionLogStore
} = require('./log-store');
const { WatchdogStore, ALERT_KIND } = require('./watchdog');
const {
  DISPATCH_MODES,
  ROUTE_STATUS,
  parseDispatchModeStrict,
  parseAllowlist,
  evaluateRoute,
  buildTicket
} = require('./router');

const QUEUE_STATUS = Object.freeze({
  PENDING: 'pending',
  CLAIMED: 'claimed',
  RUNNING: 'running',
  DONE_UNVERIFIED: 'done_unverified',
  VERIFIED: 'verified',
  DONE: 'done', // 仅保留兼容历史 queue.json 读取，新完成任务统一进 done_unverified
  FAILED: 'failed',
  CANCELLED: 'cancelled'
});

const TERMINAL_STATUSES = new Set([
  QUEUE_STATUS.VERIFIED,
  QUEUE_STATUS.DONE,
  QUEUE_STATUS.FAILED,
  QUEUE_STATUS.CANCELLED
]);

const VALID_TIERS = new Set(['cheap', 'main', 'review']);
const VALID_WORKSPACES = new Set(['engineering', 'accounting', 'shared']);
const VALID_STATUSES = new Set(Object.values(QUEUE_STATUS));
const ACTIVE_STATUSES = new Set([QUEUE_STATUS.PENDING, QUEUE_STATUS.CLAIMED, QUEUE_STATUS.RUNNING]);
const MAX_TITLE_CHARS = 256;
const MAX_LEASE_MS = 60 * 60 * 1000; // 1 hour

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function sha256Buf(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function extractMaxSeqFromRaw(rawText, fallbackSeq) {
  let seq = Number.isFinite(Number(fallbackSeq)) ? Number(fallbackSeq) : 0;
  const text = String(rawText || '');
  const seqMatches = text.match(/"seq"\s*:\s*(\d+)/g);
  if (seqMatches) {
    for (const s of seqMatches) {
      const m = /(\d+)/.exec(s);
      if (m) seq = Math.max(seq, parseInt(m[1], 10));
    }
  }
  const idRe = /Q-(\d+)/g;
  let idMatch;
  while ((idMatch = idRe.exec(text)) !== null) {
    seq = Math.max(seq, parseInt(idMatch[1], 10));
  }
  return seq;
}

function serializeTaskForDisk(task) {
  const copy = Object.assign({}, task);
  delete copy.leaseToken;
  delete copy.history; // 算存分离：执行日志由 ExecutionLogStore 独立落盘
  return copy;
}

function migrateLegacyLeaseTokens(tasks) {
  let migrated = false;
  for (const t of tasks) {
    if (!t || typeof t !== 'object') continue;
    if (typeof t.leaseToken === 'string' && t.leaseToken.length > 0 && !t.leaseTokenHash) {
      t.leaseTokenHash = sha256Hex(t.leaseToken);
      migrated = true;
    }
    if ('leaseToken' in t && t.leaseToken !== null) {
      delete t.leaseToken;
      migrated = true;
    }
    if (t.leaseTokenHash === undefined) {
      t.leaseTokenHash = null;
    }
  }
  return migrated;
}

function validateTaskSchema(task, index) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) {
    throw new Error(`tasks[${index}] 不是有效对象`);
  }
  if (!/^Q-\d+$/.test(String(task.id || ''))) {
    throw new Error(`tasks[${index}] id 非法`);
  }
  if (!VALID_STATUSES.has(task.status)) {
    throw new Error(`tasks[${index}] status 非法`);
  }
  const ws = task.workspace === undefined ? 'shared' : String(task.workspace).toLowerCase();
  if (!VALID_WORKSPACES.has(ws)) {
    throw new Error(`tasks[${index}] workspace 非法`);
  }
  if (task.status === QUEUE_STATUS.CLAIMED || task.status === QUEUE_STATUS.RUNNING) {
    if (typeof task.leaseExpiresAt !== 'number' || !Number.isFinite(task.leaseExpiresAt) || task.leaseExpiresAt <= 0) {
      throw new Error(`tasks[${index}] 处于 ${task.status} 但缺少有效 leaseExpiresAt`);
    }
    const hasHash = typeof task.leaseTokenHash === 'string' && task.leaseTokenHash.length > 0;
    const hasLegacy = typeof task.leaseToken === 'string' && task.leaseToken.length > 0;
    if (!hasHash && !hasLegacy) {
      throw new Error(`tasks[${index}] 处于 ${task.status} 但缺少租约凭证摘要`);
    }
  }
}

function readQueueFile(file, opts) {
  const allowReset = (opts && opts.allowQueueReset !== undefined)
    ? Boolean(opts.allowQueueReset)
    : (String(process.env.AI_FARM_ALLOW_QUEUE_RESET || '').trim() === '1');
  const quarantineFile = `${file}.quarantine`;

  // 若存在 quarantine 标记，未显式允许重置时持续拒绝启动（防止 systemd 自动重启绕过）
  if (fs.existsSync(quarantineFile)) {
    let marker = null;
    try { marker = JSON.parse(fs.readFileSync(quarantineFile, 'utf8')); } catch (e) { marker = null; }
    const backupName = (marker && marker.backupFile) ? path.basename(marker.backupFile) : '(unknown)';
    if (!allowReset) {
      throw new Error(
        `检测到队列隔离标记 ${path.basename(quarantineFile)}（损坏备份：${backupName}）；拒绝启动。` +
        '排查确认后如需重置空队列，请设置 AI_FARM_ALLOW_QUEUE_RESET=1'
      );
    }
    let maxSeq = 0;
    if (marker && marker.backupFile && fs.existsSync(marker.backupFile)) {
      try { maxSeq = Math.max(maxSeq, extractMaxSeqFromRaw(fs.readFileSync(marker.backupFile, 'utf8'), 0)); } catch (e) { /* ignore */ }
    }
    if (fs.existsSync(file)) {
      try { maxSeq = Math.max(maxSeq, extractMaxSeqFromRaw(fs.readFileSync(file, 'utf8'), 0)); } catch (e) { /* ignore */ }
    }
    const fresh = { schemaVersion: 2, seq: maxSeq, tasks: [] };
    writeJsonAtomic(file, fresh);
    try { fs.unlinkSync(quarantineFile); } catch (e) { /* ignore */ }
    return Object.assign(fresh, {
      recoveredFromCorrupt: true,
      corruptBackupName: backupName
    });
  }

  if (!fs.existsSync(file)) return { schemaVersion: 2, seq: 0, tasks: [] };

  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.tasks)) {
      throw new Error('root schema invalid');
    }
    const tasks = parsed.tasks;
    let seq = Number.isFinite(Number(parsed.seq)) ? Number(parsed.seq) : 0;
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      validateTaskSchema(t, i);
      const m = /^Q-(\d+)$/.exec(String(t.id));
      if (m) seq = Math.max(seq, parseInt(m[1], 10));
    }
    const migrated = migrateLegacyLeaseTokens(tasks);
    const persistedMode = parseDispatchModeStrict(parsed.dispatchMode);
    return {
      schemaVersion: 2,
      seq,
      dispatchMode: persistedMode || '',
      tasks,
      migratedLegacyLeaseTokens: migrated
    };
  } catch (e) {
    const backup = `${file}.corrupt-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const backupName = path.basename(backup);
    // 复制备份并保留原文件（不改名/不删除原件）
    try {
      fs.copyFileSync(file, backup);
      tryChmod(backup, 0o600);
    } catch (copyErr) { /* ignore */ }
    const markerData = {
      createdAt: new Date().toISOString(),
      originalFile: file,
      backupFile: backup,
      reason: String((e && e.message) || 'corrupt queue file')
    };
    try {
      writeJsonAtomic(quarantineFile, markerData);
    } catch (markErr) { /* ignore */ }

    if (!allowReset) {
      throw new Error(
        `队列文件损坏，已复制备份为 ${backupName} 并写入隔离标记 ${path.basename(quarantineFile)}；` +
        '拒绝静默重建空队列（排查后若确认重置，请设置 AI_FARM_ALLOW_QUEUE_RESET=1）'
      );
    }

    const maxSeq = extractMaxSeqFromRaw(raw, 0);
    const fresh = { schemaVersion: 2, seq: maxSeq, tasks: [] };
    writeJsonAtomic(file, fresh);
    try { fs.unlinkSync(quarantineFile); } catch (unlinkErr) { /* ignore */ }
    return Object.assign(fresh, {
      recoveredFromCorrupt: true,
      corruptBackupName: backupName
    });
  }
}

function clampPriority(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 5;
  return Math.max(1, Math.min(10, Math.round(n)));
}

function normalizeLeaseMs(val, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return Math.min(MAX_LEASE_MS, fallback);
  return Math.max(50, Math.min(MAX_LEASE_MS, Math.round(n)));
}

function normalizeTier(val) {
  const t = String(val || 'cheap').trim().toLowerCase();
  return VALID_TIERS.has(t) ? t : 'cheap';
}

function normalizeWorkspace(val) {
  const w = String(val || 'shared').trim().toLowerCase();
  return VALID_WORKSPACES.has(w) ? w : 'shared';
}

function parseWorkspaceStrict(val) {
  if (val === undefined || val === null || String(val).trim() === '') return '';
  const w = String(val).trim().toLowerCase();
  return VALID_WORKSPACES.has(w) ? w : null;
}

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function appendUniqueText(out, seen, val) {
  if (typeof val !== 'string') return;
  const trimmed = val.trim();
  if (!trimmed || seen.has(trimmed)) return;
  seen.add(trimmed);
  out.push(trimmed);
}

/**
 * 统一归一化任务创建/预览中的提示词字段（兼容顶层与 payload 内字段，防止透传丢失）。
 * - 不重复复制大文本到多个 payload 键（避免无谓放大 maxPayloadChars 占用）；
 * - 仅在 payload.prompt 缺失或需要合并多段独立文本时写入规范化 payload.prompt。
 */
function normalizeTaskPromptPayload(input) {
  const data = isPlainObject(input) ? input : {};
  let payload;
  if (data.payload === undefined || data.payload === null) {
    payload = {};
  } else if (isPlainObject(data.payload)) {
    payload = Object.assign({}, data.payload);
  } else if (typeof data.payload === 'string') {
    payload = data.payload.trim() ? { prompt: data.payload } : {};
  } else {
    // 保留数组/原始值兼容性，仅从顶层提取 canonicalPrompt
    const topParts = [];
    const topSeen = new Set();
    for (const k of ['prompt', 'instructions', 'description', 'desc']) {
      appendUniqueText(topParts, topSeen, data[k]);
    }
    const canonicalPrompt = topParts.join('\n\n');
    return {
      payload: data.payload,
      canonicalPrompt,
      promptChars: canonicalPrompt.length,
      hasPrompt: canonicalPrompt.length > 0
    };
  }

  // 顶层 expect / basis 仅在 payload 未提供时补齐
  for (const k of ['expect', 'basis']) {
    if (payload[k] === undefined && typeof data[k] === 'string' && data[k].trim()) {
      payload[k] = data[k].trim();
    }
  }
  // 顶层 messages 仅在 payload.messages 缺失时补齐（受控工作区护栏在 server.js 前置校验）
  if (payload.messages === undefined && Array.isArray(data.messages)) {
    payload.messages = data.messages;
  }

  // 汇总并去重全部 prompt 类字段（优先保留 payload 内已传字段，补齐顶层缺失文本）
  const parts = [];
  const seen = new Set();
  for (const src of [payload, data]) {
    for (const k of ['prompt', 'instructions', 'description', 'desc']) {
      appendUniqueText(parts, seen, src[k]);
    }
  }
  const canonicalPrompt = parts.join('\n\n');
  if (canonicalPrompt) {
    // 若仅单个原始字段且已有完全一致文本，保持原有单键不翻倍膨胀；多段不同文本或无 payload.prompt 时写入规范键
    const hasSingleMatchingPayloadField = parts.length === 1 &&
      ['prompt', 'instructions', 'description', 'desc'].some(k => typeof payload[k] === 'string' && payload[k].trim() === canonicalPrompt);
    if (!hasSingleMatchingPayloadField) {
      payload.prompt = canonicalPrompt;
    }
  }
  return {
    payload,
    canonicalPrompt,
    promptChars: canonicalPrompt.length,
    hasPrompt: canonicalPrompt.length > 0
  };
}

class TaskQueue {
  /**
   * @param {object} options
   * @param {string} options.file JSON persistence file path
   * @param {number} [options.defaultLeaseMs=300000] default lease duration in ms
   * @param {() => number} [options.now] clock provider for tests
   */
  constructor(options) {
    const o = options || {};
    if (!o.file) throw new Error('TaskQueue requires options.file');
    this.file = path.resolve(o.file);
    this.quarantineFile = `${this.file}.quarantine`;
    this.defaultLeaseMs = normalizeLeaseMs(o.defaultLeaseMs, 300000);
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();
    this.maxTasks = Number.isFinite(Number(o.maxTasks))
      ? Math.max(1, Math.floor(Number(o.maxTasks)))
      : (Number(process.env.AI_FARM_MAX_TASKS) > 0 ? Math.floor(Number(process.env.AI_FARM_MAX_TASKS)) : 5000);
    this.maxActivePerWorkspace = Number.isFinite(Number(o.maxActivePerWorkspace))
      ? Math.max(1, Math.floor(Number(o.maxActivePerWorkspace)))
      : (Number(process.env.AI_FARM_MAX_ACTIVE_PER_WORKSPACE) > 0 ? Math.floor(Number(process.env.AI_FARM_MAX_ACTIVE_PER_WORKSPACE)) : 200);
    this.retentionDays = o.retentionDays !== undefined
      ? Math.max(0, Number(o.retentionDays))
      : (process.env.AI_FARM_RETENTION_DAYS !== undefined ? Math.max(0, Number(process.env.AI_FARM_RETENTION_DAYS)) : 30);
    this.maxAttempts = Number.isFinite(Number(o.maxAttempts))
      ? Math.max(1, Math.floor(Number(o.maxAttempts)))
      : (Number(process.env.AI_FARM_MAX_ATTEMPTS) > 0 ? Math.floor(Number(process.env.AI_FARM_MAX_ATTEMPTS)) : 3);
    this.maxPayloadChars = Number.isFinite(Number(o.maxPayloadChars))
      ? Math.max(1, Math.floor(Number(o.maxPayloadChars)))
      : (Number(process.env.AI_FARM_MAX_PAYLOAD_CHARS) > 0 ? Math.floor(Number(process.env.AI_FARM_MAX_PAYLOAD_CHARS)) : 65536);
    this.maxResultChars = Number.isFinite(Number(o.maxResultChars))
      ? Math.max(1, Math.floor(Number(o.maxResultChars)))
      : (Number(process.env.AI_FARM_MAX_RESULT_CHARS) > 0 ? Math.floor(Number(process.env.AI_FARM_MAX_RESULT_CHARS)) : 262144);
    this.minHeartbeatIntervalMs = o.minHeartbeatIntervalMs !== undefined
      ? Math.max(0, Number(o.minHeartbeatIntervalMs))
      : (process.env.AI_FARM_MIN_HEARTBEAT_MS !== undefined
        ? Math.max(0, Number(process.env.AI_FARM_MIN_HEARTBEAT_MS))
        : Math.min(2000, Math.max(20, Math.floor(this.defaultLeaseMs / 4))));
    this.heartbeatFlushMs = o.heartbeatFlushMs !== undefined
      ? Math.max(0, Number(o.heartbeatFlushMs))
      : 5000;
    this.heartbeatTimeoutMs = o.heartbeatTimeoutMs !== undefined
      ? Math.max(0, Number(o.heartbeatTimeoutMs))
      : (Number(process.env.AI_FARM_HEARTBEAT_TIMEOUT_MS) > 0
        ? Math.floor(Number(process.env.AI_FARM_HEARTBEAT_TIMEOUT_MS))
        : 0);
    this.allowlist = parseAllowlist(
      o.autoDispatchAllowlist !== undefined
        ? o.autoDispatchAllowlist
        : process.env.AI_FARM_AUTO_DISPATCH_ALLOWLIST
    );
    this.executors = Array.isArray(o.executors) ? o.executors.slice() : [];
    this.allowEchoResult = o.allowEchoResult === true || process.env.AI_FARM_ALLOW_ECHO_RESULT === '1';
    this.onWarn = typeof o.onWarn === 'function' ? o.onWarn : null;

    this._flushTimer = null;
    this._dirty = false;
    this._pendingHeartbeats = new Map();
    this._lastFlushError = null;
    this._onError = typeof o.onError === 'function' ? o.onError : null;
    this._pendingSideEffects = null;

    this.cleanedTmpCount = cleanupStaleTmpFiles(this.file);
    const loaded = readQueueFile(this.file, { allowQueueReset: o.allowQueueReset });

    // dispatchMode 优先级：显式参数 > 环境变量 > 持久化值 > 默认 observe
    let resolvedMode = '';
    if (o.dispatchMode !== undefined && o.dispatchMode !== null && String(o.dispatchMode).trim() !== '') {
      resolvedMode = parseDispatchModeStrict(o.dispatchMode);
      if (!resolvedMode) {
        throw new Error('dispatchMode 无效，仅允许 observe 或 auto');
      }
    } else if (process.env.AI_FARM_DISPATCH_MODE !== undefined && String(process.env.AI_FARM_DISPATCH_MODE).trim() !== '') {
      resolvedMode = parseDispatchModeStrict(process.env.AI_FARM_DISPATCH_MODE);
      if (!resolvedMode) {
        throw new Error('AI_FARM_DISPATCH_MODE 无效，仅允许 observe 或 auto');
      }
    } else if (loaded.dispatchMode) {
      resolvedMode = loaded.dispatchMode;
    } else {
      resolvedMode = DISPATCH_MODES.OBSERVE;
    }
    this.dispatchMode = resolvedMode;

    const logFile = o.logFile ? path.resolve(o.logFile) : deriveSiblingFile(this.file, '-logs.json');
    const alertsFile = o.alertsFile ? path.resolve(o.alertsFile) : deriveSiblingFile(this.file, '-alerts.json');
    this.logStore = new ExecutionLogStore({
      file: logFile,
      onWarn: this.onWarn,
      now: this.now
    });
    this.watchdog = new WatchdogStore({
      file: alertsFile,
      onWarn: this.onWarn,
      now: this.now
    });

    // 迁移旧版 queue.json 中内嵌的 history 到独立日志库，并从内存精简状态中剥离
    const migratedLogs = this.logStore.migrateFromTasks(loaded.tasks);
    for (const t of loaded.tasks) {
      if (t && typeof t === 'object' && 'history' in t) {
        delete t.history;
      }
    }

    this.state = {
      schemaVersion: 2,
      seq: loaded.seq,
      tasks: loaded.tasks,
      recoveredFromCorrupt: loaded.recoveredFromCorrupt === true,
      corruptBackupName: loaded.corruptBackupName || ''
    };
    if (loaded.migratedLegacyLeaseTokens || migratedLogs > 0) {
      this._persist();
    }
  }

  _diskSnapshot() {
    return {
      schemaVersion: 2,
      seq: this.state.seq,
      dispatchMode: this.dispatchMode,
      tasks: this.state.tasks.map(serializeTaskForDisk)
    };
  }

  _persist() {
    if (this._flushTimer) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
    }
    writeJsonAtomic(this.file, this._diskSnapshot());
    this._dirty = false;
    this._pendingHeartbeats.clear();
    this._lastFlushError = null;
  }

  _scheduleFlush() {
    this._dirty = true;
    if (this.heartbeatFlushMs <= 0) {
      this._persist();
      return;
    }
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      if (!this._dirty) return;
      try {
        writeJsonAtomic(this.file, this._diskSnapshot());
        this._dirty = false;
        this._pendingHeartbeats.clear();
        this._lastFlushError = null;
      } catch (e) {
        this._lastFlushError = e;
        // 防抖心跳落盘失败：回滚未落盘的心跳租约字段，避免内存与磁盘静默分叉
        for (const [tid, snap] of this._pendingHeartbeats.entries()) {
          const t = this._find(tid);
          if (t && (t.status === QUEUE_STATUS.CLAIMED || t.status === QUEUE_STATUS.RUNNING)) {
            t.leaseExpiresAt = snap.prevExpires;
            t.lastHeartbeatAt = snap.prevHb;
            t.updatedAt = snap.prevUpdated;
            t.leaseMs = snap.prevLeaseMs;
          }
        }
        this._pendingHeartbeats.clear();
        this._dirty = false;
        if (this._onError) {
          try { this._onError(e); } catch (cbErr) { /* ignore */ }
        } else {
          console.error('[queue] debounced heartbeat flush failed, rolled back:', e && e.message || e);
        }
      }
    }, this.heartbeatFlushMs);
    if (this._flushTimer.unref) this._flushTimer.unref();
  }

  flush() {
    if (this._flushTimer) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
    }
    if (this._dirty) {
      writeJsonAtomic(this.file, this._diskSnapshot());
      this._dirty = false;
      this._pendingHeartbeats.clear();
      this._lastFlushError = null;
    }
  }

  close() {
    try { this.flush(); } catch (e) { /* ignore */ }
  }

  _enqueueLog(taskId, entry) {
    if (this._pendingSideEffects) {
      this._pendingSideEffects.logs.push({ taskId, entry });
    } else {
      this.logStore.append(taskId, entry);
    }
  }

  _enqueueAlert(alertInput) {
    if (this._pendingSideEffects) {
      this._pendingSideEffects.alerts.push(alertInput);
    } else {
      this.watchdog.recordAlert(alertInput);
    }
  }

  _flushSideEffects(fx) {
    if (!fx) return;
    if (fx.logs.length > 0) {
      try {
        this.logStore.appendMany(fx.logs);
      } catch (err) {
        if (this.onWarn) this.onWarn(`写入独立日志存储失败：${err && err.message || err}`);
      }
    }
    for (const a of fx.alerts) {
      try {
        this.watchdog.recordAlert(a);
      } catch (err) {
        if (this.onWarn) this.onWarn(`写入 Watchdog 告警失败：${err && err.message || err}`);
      }
    }
  }

  /** 在变更前后快照内存状态；落盘失败时回滚内存状态再抛出，且不写日志/告警副作用 */
  _mutate(fn) {
    const backup = JSON.stringify({ seq: this.state.seq, tasks: this.state.tasks });
    const prevDirty = this._dirty;
    const fx = { logs: [], alerts: [] };
    const prevFx = this._pendingSideEffects;
    this._pendingSideEffects = fx;
    let result;
    try {
      result = fn();
      if (result && result.ok === false) {
        this._pendingSideEffects = prevFx;
        return result;
      }
      if (result && result._skipPersist) {
        this._pendingSideEffects = prevFx;
        delete result._skipPersist;
        return result;
      }
      this._persist();
      this._pendingSideEffects = prevFx;
    } catch (err) {
      this._pendingSideEffects = prevFx;
      const restored = JSON.parse(backup);
      this.state.seq = restored.seq;
      this.state.tasks = restored.tasks;
      this._dirty = prevDirty;
      throw err;
    }
    this._flushSideEffects(fx);
    if (result && result.task && result.task.id && fx.logs.length > 0) {
      result.task.history = this.logStore.getTaskLogs(result.task.id);
      result.task.logCount = result.task.history.length;
    }
    return result;
  }

  _find(id) {
    const key = String(id || '').trim();
    return this.state.tasks.find(t => t.id === key) || null;
  }

  _clone(task, rawLeaseToken) {
    if (!task) return null;
    const copy = JSON.parse(JSON.stringify(task));
    delete copy.leaseTokenHash;
    if (rawLeaseToken) copy.leaseToken = rawLeaseToken;
    else delete copy.leaseToken;
    const logs = this.logStore.getTaskLogs(copy.id);
    copy.history = logs;
    copy.logCount = logs.length;
    return copy;
  }

  _isClaimEligible(task) {
    if (!task) return false;
    if (task.routing && typeof task.routing === 'object') {
      return task.routing.dispatchEligible === true;
    }
    // 兼容无 routing 字段的旧任务：仅在 auto 模式下可自动领取
    return this.dispatchMode === DISPATCH_MODES.AUTO;
  }

  _claimBlockMessage(task) {
    const r = task && task.routing;
    if (!r) return '队列当前处于 observe 模式，禁止自动派发';
    if (r.status === ROUTE_STATUS.REJECTED_NON_WORK) return '路由判定为非可执行工作项，不可领取';
    if (r.status === ROUTE_STATUS.PENDING_APPROVAL) return '创建者不在自动派发白名单内，等待人工批准';
    if (r.status === ROUTE_STATUS.OBSERVED) return '队列处于 observe 模式，仅记录路由判定不真派发';
    return '任务当前不可领取';
  }

  /** 清理超过 retentionDays 的终态任务（落盘失败回滚内存） */
  pruneExpiredTerminal(ts) {
    if (!this.retentionDays || this.retentionDays <= 0) return [];
    const now = Number.isFinite(Number(ts)) ? Number(ts) : this.now();
    const cutoff = now - this.retentionDays * 24 * 60 * 60 * 1000;
    const removed = [];
    const kept = [];
    for (const task of this.state.tasks) {
      const refTs = Number(task.finishedAt || task.updatedAt || task.createdAt || 0);
      if (TERMINAL_STATUSES.has(task.status) && refTs > 0 && refTs < cutoff) {
        removed.push(task.id);
      } else {
        kept.push(task);
      }
    }
    if (removed.length > 0) {
      const backup = this.state.tasks;
      this.state.tasks = kept;
      try {
        this._persist();
      } catch (err) {
        this.state.tasks = backup;
        throw err;
      }
    }
    return removed;
  }

  /**
   * Watchdog 回收所有心跳超时或租约已过期的 claimed / running 任务：
   *   - 非幂等任务转 failed 并记录告警（等待人工处理，绝不自动重跑）
   *   - 幂等任务且 attempts >= maxAttempts 转 failed 死信并记录告警
   *   - 否则退回 pending 并记录日志与告警
   */
  reclaimExpired(ts) {
    const now = Number.isFinite(Number(ts)) ? Number(ts) : this.now();
    const reclaimed = [];
    const logsToWrite = [];
    const alertsToWrite = [];
    const backup = JSON.stringify({ seq: this.state.seq, tasks: this.state.tasks });

    for (const task of this.state.tasks) {
      if (task.status !== QUEUE_STATUS.CLAIMED && task.status !== QUEUE_STATUS.RUNNING) continue;
      if (task.leaseExpiresAt === null || task.leaseExpiresAt === undefined) continue;

      const lastSeen = Number(task.lastHeartbeatAt || task.startedAt || task.claimedAt || 0);
      const leaseExpired = task.leaseExpiresAt <= now;
      const hbTimedOut = !leaseExpired &&
        this.heartbeatTimeoutMs > 0 &&
        task.status === QUEUE_STATUS.RUNNING &&
        lastSeen > 0 &&
        (now - lastSeen) >= this.heartbeatTimeoutMs;

      if (!leaseExpired && !hbTimedOut) continue;

      const prevStatus = task.status;
      const prevWorker = task.workerId || '';
      const ticketId = (task.ticket && task.ticket.ticketId) || '';
      const isIdempotent = !!(task.payload && task.payload.idempotent === true);
      const attempts = Number(task.attempts) || 0;
      let nextStatus = QUEUE_STATUS.PENDING;
      let reason = hbTimedOut ? 'heartbeat_timeout' : 'lease_expired';
      let alertKind = hbTimedOut ? ALERT_KIND.HEARTBEAT_TIMEOUT : ALERT_KIND.LEASE_EXPIRED;

      if (!isIdempotent) {
        nextStatus = QUEUE_STATUS.FAILED;
        reason = hbTimedOut ? 'heartbeat_timeout_non_idempotent' : 'lease_expired_non_idempotent';
        task.error = reason;
        task.finishedAt = now;
      } else if (attempts >= this.maxAttempts) {
        nextStatus = QUEUE_STATUS.FAILED;
        reason = 'max_attempts_exceeded';
        alertKind = ALERT_KIND.MAX_ATTEMPTS_EXCEEDED;
        task.error = 'max_attempts_exceeded';
        task.finishedAt = now;
      }

      task.status = nextStatus;
      task.workerId = null;
      task.leaseToken = null;
      task.leaseTokenHash = null;
      task.leaseExpiresAt = null;
      task.claimedAt = null;
      task.startedAt = null;
      task.lastHeartbeatAt = null;
      task.updatedAt = now;
      task.watchdogFlag = {
        kind: alertKind,
        flaggedAt: now,
        reason,
        requiresHumanAction: nextStatus === QUEUE_STATUS.FAILED
      };

      logsToWrite.push({
        taskId: task.id,
        entry: { at: now, from: prevStatus, to: nextStatus, reason, workerId: prevWorker, ticketId }
      });
      alertsToWrite.push({
        kind: alertKind,
        severity: nextStatus === QUEUE_STATUS.FAILED ? 'high' : 'warning',
        taskId: task.id,
        workspace: task.workspace || 'shared',
        workerId: prevWorker,
        ticketId,
        sideEffectTask: !isIdempotent,
        autoRerunBlocked: !isIdempotent || nextStatus === QUEUE_STATUS.FAILED,
        requiresHumanAction: nextStatus === QUEUE_STATUS.FAILED,
        reason,
        message: !isIdempotent
          ? `任务 ${task.id}（非幂等）触发 ${reason}，已转 failed 等待人工确认，未自动重跑`
          : (nextStatus === QUEUE_STATUS.FAILED
            ? `任务 ${task.id} 达到最大尝试次数（${this.maxAttempts}），已转 failed 死信待人工处理`
            : `任务 ${task.id} 触发 ${reason}，已退回 pending`),
        now
      });
      reclaimed.push(task.id);
    }

    if (reclaimed.length > 0) {
      try {
        this._persist();
      } catch (err) {
        const restored = JSON.parse(backup);
        this.state.seq = restored.seq;
        this.state.tasks = restored.tasks;
        throw err;
      }
      this._flushSideEffects({ logs: logsToWrite, alerts: alertsToWrite });
    }
    return reclaimed;
  }

  create(input) {
    const data = input || {};
    const title = String(data.title || '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim();
    if (!title) return { ok: false, code: 400, error: 'title 不能为空' };
    if (title.length > MAX_TITLE_CHARS) {
      return { ok: false, code: 400, error: `title 超过字符上限（${MAX_TITLE_CHARS}）` };
    }

    let priority = 5;
    if (data.priority !== undefined && data.priority !== null && data.priority !== '') {
      const pn = Number(data.priority);
      if (!Number.isInteger(pn) || pn < 1 || pn > 10) {
        return { ok: false, code: 400, error: 'priority 必须为 1–10 的整数' };
      }
      priority = pn;
    }

    const rawWs = data.workspace;
    let workspace = 'shared';
    if (rawWs !== undefined && rawWs !== null && String(rawWs).trim() !== '') {
      const parsedWs = parseWorkspaceStrict(rawWs);
      if (!parsedWs) return { ok: false, code: 400, error: 'workspace 无效，仅允许 engineering / accounting / shared' };
      workspace = parsedWs;
    }

    const normalizedPrompt = normalizeTaskPromptPayload(data);
    const payload = normalizedPrompt.payload;
    let payloadStr = '';
    try {
      payloadStr = JSON.stringify(payload);
    } catch (e) {
      return { ok: false, code: 400, error: 'payload 必须是可序列化的 JSON' };
    }
    if (payloadStr && payloadStr.length > this.maxPayloadChars) {
      return { ok: false, code: 400, error: `payload 超过字符上限（${this.maxPayloadChars}）` };
    }

    const now = this.now();
    this.pruneExpiredTerminal(now);

    const activeInWs = this.state.tasks.filter(
      t => ACTIVE_STATUSES.has(t.status) && (t.workspace || 'shared') === workspace
    ).length;
    if (activeInWs >= this.maxActivePerWorkspace) {
      return { ok: false, code: 429, error: `工作区 ${workspace} 活跃任务数已达上限（${this.maxActivePerWorkspace}）` };
    }

    return this._mutate(() => {
      // 终态历史满时按最旧终态淘汰，避免堵住新任务创建
      if (this.state.tasks.length >= this.maxTasks) {
        const terminals = this.state.tasks
          .filter(t => TERMINAL_STATUSES.has(t.status))
          .sort((a, b) => Number(a.finishedAt || a.updatedAt || a.createdAt || 0) - Number(b.finishedAt || b.updatedAt || b.createdAt || 0));
        const needEvict = this.state.tasks.length - this.maxTasks + 1;
        if (terminals.length < needEvict) {
          return { ok: false, code: 429, error: `队列活跃任务总数已达上限（${this.maxTasks}）` };
        }
        const evictIds = new Set(terminals.slice(0, needEvict).map(t => t.id));
        this.state.tasks = this.state.tasks.filter(t => !evictIds.has(t.id));
      }

      this.state.seq += 1;
      const id = 'Q-' + String(this.state.seq).padStart(4, '0');
      const task = {
        id,
        title,
        priority,
        tier: normalizeTier(data.tier || data.modelTier),
        important: data.important === true,
        workspace,
        owner: String(data.owner || '').trim(),
        createdBy: String(data.createdBy || '').trim(),
        createdByRole: String(data.createdByRole || '').trim(),
        templateId: String(data.templateId || '').trim(),
        description: normalizedPrompt.canonicalPrompt,
        payload,
        status: QUEUE_STATUS.PENDING,
        leaseMs: normalizeLeaseMs(data.leaseMs, this.defaultLeaseMs),
        workerId: null,
        leaseTokenHash: null,
        leaseExpiresAt: null,
        lastHeartbeatAt: null,
        attempts: 0,
        result: null,
        error: '',
        modelUsage: null,
        routing: null,
        ticket: null,
        watchdogFlag: null,
        createdAt: now,
        updatedAt: now,
        claimedAt: null,
        startedAt: null,
        finishedAt: null,
        verifiedAt: null,
        verifiedBy: '',
        verificationNote: ''
      };
      const routing = evaluateRoute(task, {
        dispatchMode: this.dispatchMode,
        allowlist: this.allowlist,
        executors: this.executors,
        allowAutoDispatch: data.allowAutoDispatch,
        ticketSeq: 1,
        now
      });
      task.routing = routing;
      if (routing.ticket) {
        task.ticket = routing.ticket;
        task.priority = routing.priority;
      }
      this.state.tasks.push(task);
      this._enqueueLog(task.id, {
        at: now,
        from: null,
        to: QUEUE_STATUS.PENDING,
        reason: 'created',
        event: 'routing_evaluated',
        ticketId: routing.ticket ? routing.ticket.ticketId : '',
        sessionId: routing.ticket ? routing.ticket.sessionId : '',
        detail: `mode=${routing.mode}, status=${routing.status}, actionable=${routing.actionable}, allowlisted=${routing.allowlisted}`
      });
      return { ok: true, task: this._clone(task) };
    });
  }

  list(filter) {
    this.reclaimExpired();
    const f = filter || {};
    let items = this.state.tasks.slice();

    if (f.status) {
      const st = String(f.status).trim().toLowerCase();
      items = items.filter(t => t.status === st);
    }
    if (f.workspace) {
      const ws = String(f.workspace).trim().toLowerCase();
      items = items.filter(t => (t.workspace || 'shared') === ws);
    }
    if (f.tier) {
      const tr = String(f.tier).trim().toLowerCase();
      items = items.filter(t => (t.tier || 'cheap') === tr);
    }
    if (f.workerId) {
      const wid = String(f.workerId).trim();
      items = items.filter(t => t.workerId === wid);
    }
    if (f.owner) {
      const own = String(f.owner).trim();
      items = items.filter(t => t.owner === own);
    }
    if (typeof f.predicate === 'function') {
      items = items.filter(f.predicate);
    }

    items.sort((a, b) => {
      if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
      return (a.createdAt || 0) - (b.createdAt || 0);
    });
    return items.map(t => this._clone(t));
  }

  get(id) {
    this.reclaimExpired();
    return this._clone(this._find(id));
  }

  claim(options) {
    const now = this.now();
    this.reclaimExpired(now);
    const o = options || {};
    const workerId = String(o.workerId || '').trim();
    if (!workerId) return { ok: false, code: 400, error: 'workerId 不能为空' };

    return this._mutate(() => {
      let task = null;
      if (o.taskId) {
        task = this._find(o.taskId);
        if (!task) return { ok: false, code: 404, error: `任务不存在：${o.taskId}` };
        if (task.status !== QUEUE_STATUS.PENDING) {
          return { ok: false, code: 409, error: `任务当前状态为 ${task.status}，不可领取` };
        }
        if (!this._isClaimEligible(task)) {
          return { ok: false, code: 409, error: this._claimBlockMessage(task) };
        }
      } else {
        const candidates = this.state.tasks.filter(t => {
          if (t.status !== QUEUE_STATUS.PENDING) return false;
          if (!this._isClaimEligible(t)) return false;
          if (o.workspace && (t.workspace || 'shared') !== String(o.workspace).trim().toLowerCase()) return false;
          if (o.owner && t.owner !== String(o.owner).trim()) return false;
          if (typeof o.predicate === 'function' && !o.predicate(t)) return false;
          return true;
        });
        candidates.sort((a, b) => {
          if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
          return (a.createdAt || 0) - (b.createdAt || 0);
        });
        task = candidates[0] || null;
        if (!task) return { ok: true, task: null, _skipPersist: true };
      }

      const rawLeaseToken = crypto.randomBytes(16).toString('hex');
      const leaseMs = normalizeLeaseMs(o.leaseMs, task.leaseMs || this.defaultLeaseMs);
      task.status = QUEUE_STATUS.CLAIMED;
      task.workerId = workerId;
      task.leaseTokenHash = sha256Hex(rawLeaseToken);
      delete task.leaseToken;
      task.leaseMs = leaseMs;
      task.leaseExpiresAt = now + leaseMs;
      task.lastHeartbeatAt = null;
      task.claimedAt = now;
      task.startedAt = null;
      task.attempts = (task.attempts || 0) + 1;
      task.updatedAt = now;
      this._enqueueLog(task.id, {
        at: now,
        from: QUEUE_STATUS.PENDING,
        to: QUEUE_STATUS.CLAIMED,
        workerId,
        leaseMs,
        ticketId: (task.ticket && task.ticket.ticketId) || '',
        sessionId: (task.ticket && task.ticket.sessionId) || ''
      });
      return { ok: true, task: this._clone(task, rawLeaseToken) };
    });
  }

  _checkLeaseOwner(task, workerId, leaseToken) {
    if (workerId && task.workerId && workerId !== task.workerId) {
      return { ok: false, code: 409, error: `workerId 不匹配，当前持有者为 ${task.workerId}` };
    }
    const expectedHex = task.leaseTokenHash || (task.leaseToken ? sha256Hex(task.leaseToken) : '');
    if (!expectedHex) {
      return { ok: false, code: 409, error: '租约凭证缺失，拒绝操作' };
    }
    if (!leaseToken) return { ok: false, code: 409, error: '缺少 leaseToken' };
    const providedBuf = sha256Buf(leaseToken);
    let expectedBuf = null;
    try { expectedBuf = Buffer.from(expectedHex, 'hex'); } catch (e) { expectedBuf = null; }
    if (!expectedBuf || expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      return { ok: false, code: 409, error: 'leaseToken 无效或租约已失效' };
    }
    return { ok: true };
  }

  start(id, options) {
    const now = this.now();
    this.reclaimExpired(now);
    const task = this._find(id);
    if (!task) return { ok: false, code: 404, error: `任务不存在：${id}` };
    if (task.status !== QUEUE_STATUS.CLAIMED) {
      return { ok: false, code: 409, error: `任务当前状态为 ${task.status}，无法进入 running` };
    }
    const o = options || {};
    const workerId = String(o.workerId || '').trim();
    const leaseToken = String(o.leaseToken || '').trim();
    const check = this._checkLeaseOwner(task, workerId, leaseToken);
    if (!check.ok) return check;

    return this._mutate(() => {
      const leaseMs = normalizeLeaseMs(o.leaseMs, task.leaseMs || this.defaultLeaseMs);
      task.status = QUEUE_STATUS.RUNNING;
      task.startedAt = now;
      task.leaseMs = leaseMs;
      task.leaseExpiresAt = now + leaseMs;
      task.lastHeartbeatAt = null; // 放行 start 后的首跳心跳，避免短租约任务 429 饿死
      task.updatedAt = now;
      this._enqueueLog(task.id, {
        at: now,
        from: QUEUE_STATUS.CLAIMED,
        to: QUEUE_STATUS.RUNNING,
        workerId: task.workerId,
        ticketId: (task.ticket && task.ticket.ticketId) || '',
        sessionId: (task.ticket && task.ticket.sessionId) || ''
      });
      return { ok: true, task: this._clone(task) };
    });
  }

  renewLease(id, options) {
    const now = this.now();
    this.reclaimExpired(now);
    const task = this._find(id);
    if (!task) return { ok: false, code: 404, error: `任务不存在：${id}` };
    if (task.status !== QUEUE_STATUS.CLAIMED && task.status !== QUEUE_STATUS.RUNNING) {
      return { ok: false, code: 409, error: `任务当前状态为 ${task.status}，不可续租` };
    }
    const o = options || {};
    const workerId = String(o.workerId || '').trim();
    const leaseToken = String(o.leaseToken || '').trim();
    const check = this._checkLeaseOwner(task, workerId, leaseToken);
    if (!check.ok) return check;

    const effectiveMin = Math.min(
      this.minHeartbeatIntervalMs,
      Math.max(0, Math.floor((task.leaseMs || this.defaultLeaseMs) / 4))
    );
    if (effectiveMin > 0 && task.lastHeartbeatAt && (now - task.lastHeartbeatAt) < effectiveMin) {
      return { ok: false, code: 429, error: `心跳过于频繁（最小间隔 ${effectiveMin} ms）` };
    }

    const leaseMs = normalizeLeaseMs(o.leaseMs, task.leaseMs || this.defaultLeaseMs);
    const prevExpires = task.leaseExpiresAt;
    const prevHb = task.lastHeartbeatAt;
    const prevUpdated = task.updatedAt;
    const prevLeaseMs = task.leaseMs;
    const prevDirty = this._dirty;
    task.leaseMs = leaseMs;
    task.leaseExpiresAt = now + leaseMs;
    task.lastHeartbeatAt = now;
    task.updatedAt = now;
    if (this.heartbeatFlushMs <= 0) {
      try {
        this._persist();
      } catch (err) {
        task.leaseExpiresAt = prevExpires;
        task.lastHeartbeatAt = prevHb;
        task.updatedAt = prevUpdated;
        task.leaseMs = prevLeaseMs;
        this._dirty = prevDirty;
        throw err;
      }
    } else {
      if (!this._pendingHeartbeats.has(task.id)) {
        this._pendingHeartbeats.set(task.id, { prevExpires, prevHb, prevUpdated, prevLeaseMs });
      }
      this._scheduleFlush();
    }
    return { ok: true, task: this._clone(task) };
  }

  complete(id, options) {
    const now = this.now();
    this.reclaimExpired(now);
    const task = this._find(id);
    if (!task) return { ok: false, code: 404, error: `任务不存在：${id}` };
    if (task.status !== QUEUE_STATUS.CLAIMED && task.status !== QUEUE_STATUS.RUNNING) {
      return { ok: false, code: 409, error: `任务当前状态为 ${task.status}，不可回传结果` };
    }
    const o = options || {};
    const workerId = String(o.workerId || '').trim();
    const leaseToken = String(o.leaseToken || '').trim();
    const check = this._checkLeaseOwner(task, workerId, leaseToken);
    if (!check.ok) return check;

    const requested = o.status ? String(o.status).trim().toLowerCase() : '';
    if (requested === QUEUE_STATUS.VERIFIED) {
      return { ok: false, code: 403, error: '执行者无权直接标记 verified，完成结果必须先进入 done_unverified 待人工复核' };
    }
    let targetStatus = QUEUE_STATUS.DONE_UNVERIFIED;
    if (requested === QUEUE_STATUS.FAILED) targetStatus = QUEUE_STATUS.FAILED;
    else if (requested === QUEUE_STATUS.DONE || requested === QUEUE_STATUS.DONE_UNVERIFIED) {
      targetStatus = QUEUE_STATUS.DONE_UNVERIFIED;
    } else if (requested) return { ok: false, code: 400, error: `不支持的结果状态：${requested}` };
    else if (o.error) targetStatus = QUEUE_STATUS.FAILED;

    if (o.result !== undefined) {
      let resStr = '';
      try { resStr = JSON.stringify(o.result); } catch (e) {
        return { ok: false, code: 400, error: 'result 必须是可序列化的 JSON' };
      }
      if (resStr && resStr.length > this.maxResultChars) {
        return { ok: false, code: 413, error: `result 超过字符上限（${this.maxResultChars}）` };
      }
    }

    if (targetStatus === QUEUE_STATUS.DONE_UNVERIFIED && o.result && typeof o.result === 'object' && !Array.isArray(o.result)) {
      const mode = String(o.result.mode || '').trim().toLowerCase();
      if (mode === 'echo' && !this.allowEchoResult) {
        return { ok: false, code: 400, error: '云端队列禁止接收 echo 回显假完成结果（done_unverified），请使用真实执行处理器' };
      }
      if (o.result.ok === false || String(o.result.gateStatus || '').trim().toUpperCase() === 'FAIL') {
        return { ok: false, code: 400, error: '云端队列禁止将 FAIL/ok=false 结果标记为 done_unverified' };
      }
      if (String(o.result.agyStatus || o.result.status || '').trim().toUpperCase() === 'TEXT_FALLBACK') {
        return { ok: false, code: 400, error: '云端队列禁止将 TEXT_FALLBACK 非结构化结果标记为 done_unverified' };
      }
    }

    return this._mutate(() => {
      const prevStatus = task.status;
      const prevWorker = task.workerId || '';
      const ticketId = (task.ticket && task.ticket.ticketId) || '';
      const sessionId = (task.ticket && task.ticket.sessionId) || '';
      const isIdempotent = !!(task.payload && task.payload.idempotent === true);
      task.status = targetStatus;
      task.result = o.result !== undefined ? o.result : null;
      task.error = targetStatus === QUEUE_STATUS.FAILED ? String(o.error || '执行失败') : '';
      task.modelUsage = o.modelUsage !== undefined ? o.modelUsage : task.modelUsage;
      task.finishedAt = now;
      task.updatedAt = now;
      task.leaseToken = null;
      task.leaseTokenHash = null;
      task.leaseExpiresAt = null;
      task.lastHeartbeatAt = null;
      const isAbnormalExit = targetStatus === QUEUE_STATUS.FAILED &&
        (o.abnormalExit === true || task.error === 'executor_shutdown');
      if (isAbnormalExit) {
        task.watchdogFlag = {
          kind: ALERT_KIND.WORKER_ABNORMAL_EXIT,
          flaggedAt: now,
          reason: task.error,
          requiresHumanAction: true
        };
        this._enqueueAlert({
          kind: ALERT_KIND.WORKER_ABNORMAL_EXIT,
          severity: 'high',
          taskId: task.id,
          workspace: task.workspace || 'shared',
          workerId: prevWorker,
          ticketId,
          sideEffectTask: !isIdempotent,
          autoRerunBlocked: true,
          requiresHumanAction: true,
          reason: task.error,
          message: `任务 ${task.id} 执行器异常退出（${task.error}），已标记待人工处理，未自动重跑`,
          now
        });
      }
      this._enqueueLog(task.id, {
        at: now,
        from: prevStatus,
        to: targetStatus,
        workerId: prevWorker,
        ticketId,
        sessionId,
        reason: targetStatus === QUEUE_STATUS.FAILED ? task.error : 'done_unverified'
      });
      return { ok: true, task: this._clone(task) };
    });
  }

  /**
   * 复核确认 done_unverified 任务：
   *   - approve -> verified（唯一进入 verified 的合法入口）
   *   - reject  -> pending（清空结果等待重新派发，保留历史记录）
   */
  verify(id, options) {
    const now = this.now();
    this.reclaimExpired(now);
    const task = this._find(id);
    if (!task) return { ok: false, code: 404, error: `任务不存在：${id}` };
    if (task.status !== QUEUE_STATUS.DONE_UNVERIFIED) {
      return { ok: false, code: 409, error: `任务当前状态为 ${task.status}，仅 done_unverified 可执行复核` };
    }
    const o = options || {};
    const verdict = String(o.verdict || '').trim().toLowerCase();
    if (verdict !== 'approve' && verdict !== 'reject') {
      return { ok: false, code: 400, error: 'verdict 无效，仅允许 approve 或 reject' };
    }
    const verifiedBy = String(o.verifiedBy || '').trim();
    const note = String(o.note || '').trim().slice(0, 500);
    return this._mutate(() => {
      const prevStatus = task.status;
      if (verdict === 'approve') {
        task.status = QUEUE_STATUS.VERIFIED;
        task.verifiedAt = now;
        task.verifiedBy = verifiedBy;
        task.verificationNote = note;
        task.updatedAt = now;
        this._enqueueLog(task.id, {
          at: now,
          from: prevStatus,
          to: QUEUE_STATUS.VERIFIED,
          reason: note || 'verified_by_reviewer',
          workerId: verifiedBy,
          ticketId: (task.ticket && task.ticket.ticketId) || ''
        });
      } else {
        task.status = QUEUE_STATUS.PENDING;
        task.verifiedAt = null;
        task.verifiedBy = verifiedBy;
        task.verificationNote = note;
        task.error = note || 'verification_rejected';
        task.workerId = null;
        task.leaseToken = null;
        task.leaseTokenHash = null;
        task.leaseExpiresAt = null;
        task.lastHeartbeatAt = null;
        task.claimedAt = null;
        task.startedAt = null;
        task.finishedAt = null;
        task.updatedAt = now;
        this._enqueueLog(task.id, {
          at: now,
          from: prevStatus,
          to: QUEUE_STATUS.PENDING,
          reason: note || 'verification_rejected',
          workerId: verifiedBy,
          ticketId: (task.ticket && task.ticket.ticketId) || ''
        });
      }
      return { ok: true, task: this._clone(task) };
    });
  }

  /**
   * 派工 dry-run 预览（只读、不落盘、不自增 seq）。
   */
  previewDispatch(data) {
    const d = data || {};
    const title = String(d.title || '').trim();
    if (!title) return { ok: false, code: 400, error: 'title 不能为空' };
    if (title.length > MAX_TITLE_CHARS) {
      return { ok: false, code: 400, error: `title 超过字符上限（${MAX_TITLE_CHARS}）` };
    }
    const workspace = normalizeWorkspace(d.workspace);
    const tier = normalizeTier(d.tier || d.modelTier);
    const priority = clampPriority(d.priority);
    const now = this.now();
    const normalizedPrompt = normalizeTaskPromptPayload(d);
    const fakeTask = {
      id: 'DRY-RUN',
      title,
      priority,
      tier,
      important: d.important === true,
      workspace,
      owner: String(d.owner || '').trim(),
      createdBy: String(d.createdBy || '').trim(),
      createdByRole: String(d.createdByRole || '').trim(),
      templateId: String(d.templateId || '').trim(),
      description: normalizedPrompt.canonicalPrompt,
      payload: normalizedPrompt.payload
    };
    const routing = evaluateRoute(fakeTask, {
      dispatchMode: this.dispatchMode,
      allowlist: this.allowlist,
      executors: this.executors,
      allowAutoDispatch: d.allowAutoDispatch,
      ticketSeq: 1,
      now
    });
    const tierEstimate = tier === 'review' ? 'high' : (tier === 'main' ? 'medium' : 'low');
    return {
      ok: true,
      dryRun: true,
      dispatched: false,
      requiresConfirm: true,
      preview: {
        task: {
          title,
          workspace,
          tier,
          priority,
          important: fakeTask.important,
          templateId: fakeTask.templateId,
          owner: fakeTask.owner
        },
        executor: {
          target: routing.targetExecutor || '(待领取)',
          dispatchMode: routing.mode,
          routeStatus: routing.status,
          dispatchEligible: routing.dispatchEligible === true,
          blockReason: routing.blockReason || ''
        },
        quota: {
          tier,
          estimatedLevel: tierEstimate,
          estimatedTokens: null,
          priceKnown: false,
          gateStatus: 'UNMEASURED',
          reason: '云端队列未配置单价与输入长度基线，无法精确估算 Token 与费用'
        },
        routing
      }
    };
  }

  /**
   * 运行隔离的 Watchdog 故障注入自测，证明四类关键告警都会触发并落盘后才启用守卫。
   */
  runWatchdogSelfTest(options) {
    const o = options || {};
    const baseNow = this.now();
    return this.watchdog.runSelfTest({
      simulateFault: o.simulateFault,
      runQueueProbes: ({ tmpDir, recordCheck }) => {
        // 1. 租约过期（非幂等任务必须转 failed 并生成 lease_expired 告警）
        recordCheck('lease_expired', '租约过期告警', () => {
          let clock = baseNow;
          const q = new TaskQueue({
            file: path.join(tmpDir, 'lease-queue.json'),
            defaultLeaseMs: 1000,
            heartbeatFlushMs: 0,
            dispatchMode: DISPATCH_MODES.AUTO,
            autoDispatchAllowlist: ['selftest'],
            now: () => clock
          });
          const created = q.create({
            title: 'selftest-lease',
            workspace: 'shared',
            createdBy: 'selftest',
            createdByRole: 'admin',
            allowAutoDispatch: true,
            payload: { idempotent: false }
          });
          if (!created.ok) throw new Error('创建测试任务失败');
          const claimed = q.claim({ taskId: created.task.id, workerId: 'selftest-w', leaseMs: 1000 });
          if (!claimed.ok) throw new Error('领取测试任务失败');
          clock += 2000;
          const reclaimed = q.reclaimExpired(clock);
          if (!reclaimed.includes(created.task.id)) throw new Error('租约过期未回收');
          const alerts = q.listAlerts({ taskId: created.task.id });
          if (!alerts.some(a => a.kind === ALERT_KIND.LEASE_EXPIRED)) throw new Error('未生成 lease_expired 告警');
          q.close();
          return 'reclaimed+alerted';
        });

        // 2. 心跳超时（running 状态超 heartbeatTimeoutMs 必须生成 heartbeat_timeout 告警）
        recordCheck('heartbeat_timeout', '心跳超时告警', () => {
          let clock = baseNow;
          const q = new TaskQueue({
            file: path.join(tmpDir, 'hb-queue.json'),
            defaultLeaseMs: 60000,
            heartbeatTimeoutMs: 1000,
            heartbeatFlushMs: 0,
            dispatchMode: DISPATCH_MODES.AUTO,
            autoDispatchAllowlist: ['selftest'],
            now: () => clock
          });
          const created = q.create({
            title: 'selftest-hb',
            workspace: 'shared',
            createdBy: 'selftest',
            createdByRole: 'admin',
            allowAutoDispatch: true,
            payload: { idempotent: false }
          });
          const claimed = q.claim({ taskId: created.task.id, workerId: 'selftest-w', leaseMs: 60000 });
          const started = q.start(created.task.id, { workerId: 'selftest-w', leaseToken: claimed.task.leaseToken });
          if (!started.ok) throw new Error('启动测试任务失败');
          clock += 2000;
          q.reclaimExpired(clock);
          const alerts = q.listAlerts({ taskId: created.task.id });
          if (!alerts.some(a => a.kind === ALERT_KIND.HEARTBEAT_TIMEOUT)) throw new Error('未生成 heartbeat_timeout 告警');
          q.close();
          return 'hb_timeout+alerted';
        });

        // 3. worker 异常退出（abnormalExit=true 必须生成 worker_abnormal_exit 告警）
        recordCheck('worker_abnormal_exit', 'Worker 异常退出告警', () => {
          const q = new TaskQueue({
            file: path.join(tmpDir, 'exit-queue.json'),
            defaultLeaseMs: 60000,
            heartbeatFlushMs: 0,
            dispatchMode: DISPATCH_MODES.AUTO,
            autoDispatchAllowlist: ['selftest'],
            now: () => baseNow
          });
          const created = q.create({
            title: 'selftest-exit',
            workspace: 'shared',
            createdBy: 'selftest',
            createdByRole: 'admin',
            allowAutoDispatch: true,
            payload: { idempotent: false }
          });
          const claimed = q.claim({ taskId: created.task.id, workerId: 'selftest-w', leaseMs: 60000 });
          const failed = q.complete(created.task.id, {
            workerId: 'selftest-w',
            leaseToken: claimed.task.leaseToken,
            status: 'failed',
            error: 'executor_shutdown',
            abnormalExit: true
          });
          if (!failed.ok) throw new Error('回传异常退出失败');
          const alerts = q.listAlerts({ taskId: created.task.id });
          if (!alerts.some(a => a.kind === ALERT_KIND.WORKER_ABNORMAL_EXIT)) throw new Error('未生成 worker_abnormal_exit 告警');
          q.close();
          return 'abnormal_exit+alerted';
        });

        // 4. 告警落盘与确认闭环
        recordCheck('alert_persistence_ack', '告警持久化与确认', () => {
          const probeFile = path.join(tmpDir, 'probe-alerts.json');
          const store = new WatchdogStore({ file: probeFile, now: () => baseNow });
          const created = store.recordAlert({
            kind: ALERT_KIND.LEASE_EXPIRED,
            taskId: 'Q-0000',
            workspace: 'shared',
            reason: 'selftest_probe',
            message: 'selftest'
          });
          const reloaded = new WatchdogStore({ file: probeFile, now: () => baseNow });
          if (reloaded.countOpen() !== 1) throw new Error('重读后未见 open 告警');
          const ack = reloaded.acknowledge(created.id, { acknowledgedBy: 'selftest' });
          if (!ack.ok || reloaded.countOpen() !== 0) throw new Error('确认告警后 countOpen 未归零');
          return 'persist+reload+ack verified';
        });
      }
    });
  }

  getWatchdogSelfTest() {
    return this.watchdog.getSelfTestStatus();
  }

  cancel(id, options) {
    const now = this.now();
    this.reclaimExpired(now);
    const task = this._find(id);
    if (!task) return { ok: false, code: 404, error: `任务不存在：${id}` };
    if (TERMINAL_STATUSES.has(task.status) || task.status === QUEUE_STATUS.DONE_UNVERIFIED) {
      return { ok: false, code: 409, error: `任务当前状态为 ${task.status}，不可取消` };
    }
    const o = options || {};
    return this._mutate(() => {
      const prevStatus = task.status;
      task.status = QUEUE_STATUS.CANCELLED;
      task.error = String(o.reason || '').trim();
      task.workerId = null;
      task.leaseToken = null;
      task.leaseTokenHash = null;
      task.leaseExpiresAt = null;
      task.lastHeartbeatAt = null;
      task.finishedAt = now;
      task.updatedAt = now;
      this._enqueueLog(task.id, {
        at: now,
        from: prevStatus,
        to: QUEUE_STATUS.CANCELLED,
        reason: task.error || 'cancelled',
        ticketId: (task.ticket && task.ticket.ticketId) || ''
      });
      return { ok: true, task: this._clone(task) };
    });
  }

  /**
   * 主动释放租约并把任务退回 pending（超过 maxAttempts 则转 failed 死信）。
   */
  release(id, options) {
    const now = this.now();
    this.reclaimExpired(now);
    const task = this._find(id);
    if (!task) return { ok: false, code: 404, error: `任务不存在：${id}` };
    if (task.status !== QUEUE_STATUS.CLAIMED && task.status !== QUEUE_STATUS.RUNNING) {
      return { ok: false, code: 409, error: `任务当前状态为 ${task.status}，不可释放租约` };
    }
    const o = options || {};
    const workerId = String(o.workerId || '').trim();
    const leaseToken = String(o.leaseToken || '').trim();
    const check = this._checkLeaseOwner(task, workerId, leaseToken);
    if (!check.ok) return check;

    return this._mutate(() => {
      const prevStatus = task.status;
      const prevWorker = task.workerId || '';
      const attempts = Number(task.attempts) || 0;
      const exhausted = attempts >= this.maxAttempts;
      const reason = exhausted
        ? 'max_attempts_exceeded'
        : (String(o.reason || 'executor_shutdown').trim() || 'executor_shutdown');
      const nextStatus = exhausted ? QUEUE_STATUS.FAILED : QUEUE_STATUS.PENDING;
      task.status = nextStatus;
      task.workerId = null;
      task.leaseToken = null;
      task.leaseTokenHash = null;
      task.leaseExpiresAt = null;
      task.lastHeartbeatAt = null;
      task.claimedAt = null;
      task.startedAt = null;
      if (exhausted) {
        task.error = 'max_attempts_exceeded';
        task.finishedAt = now;
      }
      task.updatedAt = now;
      this._enqueueLog(task.id, {
        at: now,
        from: prevStatus,
        to: nextStatus,
        reason,
        workerId: prevWorker,
        ticketId: (task.ticket && task.ticket.ticketId) || ''
      });
      return { ok: true, task: this._clone(task) };
    });
  }

  /** 切换全局调度模式 observe / auto（可选将已 observe 的白名单任务批量放行生成工单） */
  setDispatchMode(mode, options) {
    const parsed = parseDispatchModeStrict(mode);
    if (!parsed) {
      return { ok: false, code: 400, error: 'mode 无效，仅允许 observe 或 auto' };
    }
    const o = options || {};
    const now = this.now();
    const prevMode = this.dispatchMode;
    const backup = JSON.stringify({ seq: this.state.seq, tasks: this.state.tasks });
    const releasedTaskIds = [];
    const logsToWrite = [];

    this.dispatchMode = parsed;
    if (parsed === DISPATCH_MODES.AUTO && o.releaseObserved === true) {
      for (const task of this.state.tasks) {
        if (task.status !== QUEUE_STATUS.PENDING) continue;
        if (!task.routing || task.routing.status !== ROUTE_STATUS.OBSERVED) continue;
        if (!task.routing.actionable || !task.routing.allowlisted) continue;
        const ticket = task.routing.plannedTicket
          ? Object.assign({}, task.routing.plannedTicket, { createdAt: now })
          : buildTicket(task, { targetExecutor: task.routing.targetExecutor, priority: task.routing.priority, seq: 1, now });
        task.routing.mode = DISPATCH_MODES.AUTO;
        task.routing.status = ROUTE_STATUS.DISPATCHED;
        task.routing.dispatchEligible = true;
        task.routing.blockReason = '';
        task.routing.plannedTicket = null;
        task.routing.ticket = ticket;
        task.routing.releasedAt = now;
        task.routing.releasedBy = String(o.by || '').trim();
        task.ticket = ticket;
        task.priority = task.routing.priority;
        task.updatedAt = now;
        releasedTaskIds.push(task.id);
        logsToWrite.push({
          taskId: task.id,
          entry: {
            at: now,
            event: 'routing_released',
            ticketId: ticket.ticketId,
            sessionId: ticket.sessionId,
            reason: `mode_switched_to_auto:${String(o.by || 'admin')}`
          }
        });
      }
    }

    try {
      this._persist();
    } catch (err) {
      this.dispatchMode = prevMode;
      const restored = JSON.parse(backup);
      this.state.seq = restored.seq;
      this.state.tasks = restored.tasks;
      throw err;
    }
    this._flushSideEffects({ logs: logsToWrite, alerts: [] });
    return { ok: true, mode: this.dispatchMode, releasedTaskIds };
  }

  /** 人工批准待确认任务（非白名单拦截或 observe 观察中），生成工单并允许领取 */
  approveTask(id, options) {
    const now = this.now();
    this.reclaimExpired(now);
    const task = this._find(id);
    if (!task) return { ok: false, code: 404, error: `任务不存在：${id}` };
    if (task.status !== QUEUE_STATUS.PENDING) {
      return { ok: false, code: 409, error: `任务当前状态为 ${task.status}，无法批准派发` };
    }
    const o = options || {};
    if (task.routing && task.routing.status === ROUTE_STATUS.REJECTED_NON_WORK && o.forceActionable !== true) {
      return { ok: false, code: 409, error: '该任务被路由判定为非可执行工作项，如需强行放行请显式设置 forceActionable=true' };
    }
    return this._mutate(() => {
      const prevRouting = task.routing || {};
      const ticket = prevRouting.plannedTicket
        ? Object.assign({}, prevRouting.plannedTicket, { createdAt: now })
        : buildTicket(task, { targetExecutor: prevRouting.targetExecutor, priority: task.priority, seq: 1, now });
      task.routing = Object.assign({}, prevRouting, {
        mode: this.dispatchMode,
        status: ROUTE_STATUS.DISPATCHED,
        actionable: true,
        allowlisted: prevRouting.allowlisted === true,
        wouldDispatch: true,
        dispatchEligible: true,
        blockReason: '',
        plannedTicket: null,
        ticket,
        approvedBy: String(o.approvedBy || 'admin').trim(),
        approvedAt: now
      });
      task.ticket = ticket;
      task.updatedAt = now;
      this._enqueueLog(task.id, {
        at: now,
        event: 'routing_approved',
        ticketId: ticket.ticketId,
        sessionId: ticket.sessionId,
        reason: `approved_by:${String(o.approvedBy || 'admin').trim()}`
      });
      return { ok: true, task: this._clone(task) };
    });
  }

  getTaskLogs(id) {
    return this.logStore.getTaskLogs(id);
  }

  pruneLogs(options) {
    return this.logStore.prune(options);
  }

  listAlerts(filter) {
    return this.watchdog.list(filter);
  }

  acknowledgeAlert(id, options) {
    return this.watchdog.acknowledge(id, options);
  }

  /** 从队列任务的 modelUsage 聚合当前自然月用量（结构与 MonitorStore.monthlyUsage 一致） */
  monthlyUsage(predicate, nowOverride) {
    this.reclaimExpired();
    const now = nowOverride ? new Date(nowOverride) : new Date(this.now());
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const byProvider = {};
    const byTier = {};
    let calls = 0;
    let totalTokens = 0;
    let estimatedCostUsd = 0;

    const list = typeof predicate === 'function'
      ? this.state.tasks.filter(predicate)
      : this.state.tasks;

    for (const task of list) {
      const mu = task && task.modelUsage;
      if (!mu || typeof mu !== 'object') continue;
      const ts = Number(task.finishedAt || task.updatedAt || task.createdAt || 0);
      if (ts < monthStart) continue;

      const u = (mu.usage && typeof mu.usage === 'object') ? mu.usage : mu;
      const tokens = Number.isFinite(Number(u.totalTokens))
        ? Number(u.totalTokens)
        : (Number.isFinite(Number(u.tokens))
          ? Number(u.tokens)
          : ((Number(u.promptTokens) || 0) + (Number(u.completionTokens) || 0)));
      const cost = Number.isFinite(Number(mu.estimatedCostUsd)) ? Number(mu.estimatedCostUsd) : 0;
      const isFailure = task.status === QUEUE_STATUS.FAILED;
      const providerId = String(mu.providerId || '(unknown)');
      const tier = String(mu.tier || task.tier || '').trim();

      calls += 1;
      totalTokens += tokens;
      estimatedCostUsd = Math.round((estimatedCostUsd + cost) * 1e6) / 1e6;

      const bp = byProvider[providerId] = byProvider[providerId] || {
        calls: 0, tokens: 0, failures: 0, estimatedCostUsd: 0, lastAt: null
      };
      bp.calls += 1;
      bp.tokens += tokens;
      bp.estimatedCostUsd = Math.round((bp.estimatedCostUsd + cost) * 1e6) / 1e6;
      if (isFailure) bp.failures += 1;
      if (ts && (!bp.lastAt || ts > bp.lastAt)) bp.lastAt = ts;

      if (tier) {
        const bt = byTier[tier] = byTier[tier] || {
          calls: 0, tokens: 0, failures: 0, estimatedCostUsd: 0
        };
        bt.calls += 1;
        bt.tokens += tokens;
        bt.estimatedCostUsd = Math.round((bt.estimatedCostUsd + cost) * 1e6) / 1e6;
        if (isFailure) bt.failures += 1;
      }
    }

    return { month, calls, totalTokens, estimatedCostUsd, byProvider, byTier };
  }

  stats(predicate) {
    this.reclaimExpired();
    const list = typeof predicate === 'function'
      ? this.state.tasks.filter(predicate)
      : this.state.tasks;
    const counts = {
      total: list.length,
      pending: 0,
      claimed: 0,
      running: 0,
      done_unverified: 0,
      verified: 0,
      done: 0,
      failed: 0,
      cancelled: 0
    };
    for (const t of list) {
      if (Object.prototype.hasOwnProperty.call(counts, t.status)) counts[t.status] += 1;
    }
    return counts;
  }
}

module.exports = {
  QUEUE_STATUS,
  TERMINAL_STATUSES,
  DISPATCH_MODES,
  ROUTE_STATUS,
  ALERT_KIND,
  TaskQueue,
  normalizeTaskPromptPayload,
  writeJsonAtomic,
  readQueueFile,
  sha256Hex,
  parseWorkspaceStrict,
  cleanupStaleTmpFiles
};

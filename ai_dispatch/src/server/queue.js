// AI Farm Cloud Server · 原子落盘任务队列
//
// 状态机：pending -> claimed -> running -> done | failed | cancelled
//   - 领取带租约超时（leaseExpiresAt）：
//     * 非幂等任务超时转 failed 待人工处理，不自动重跑
//     * 幂等任务超过 maxAttempts 转 failed 死信，否则回 pending
//   - JSON 文件原子写（mode 0600、tmp + fsync + rename + 目录 fsync），落盘失败回滚内存状态
//   - 磁盘仅存 leaseToken SHA-256 摘要（leaseTokenHash），不落明文租约凭证
//   - 队列损坏时复制备份并写 quarantine 标记，持续拒绝启动直至人工显式设置 AI_FARM_ALLOW_QUEUE_RESET=1
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const QUEUE_STATUS = Object.freeze({
  PENDING: 'pending',
  CLAIMED: 'claimed',
  RUNNING: 'running',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
});

const TERMINAL_STATUSES = new Set([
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

function tryFsyncDir(dir) {
  let fd = null;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch (e) {
    // Windows / 部分文件系统不支持对目录执行 fsync，尽力而为
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (e) { /* ignore */ }
    }
  }
}

function tryChmod(file, mode) {
  try { fs.chmodSync(file, mode); } catch (e) { /* ignore on Windows */ }
}

function cleanupStaleTmpFiles(file) {
  const dir = path.dirname(file);
  const prefix = path.basename(file) + '.';
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(prefix) && name.endsWith('.tmp')) {
        try {
          fs.unlinkSync(path.join(dir, name));
          removed += 1;
        } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { /* ignore */ }
  return removed;
}

function writeJsonAtomic(file, data) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmp = `${file}.${suffix}.tmp`;
  const payload = Buffer.from(JSON.stringify(data, null, 2), 'utf8');
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    let offset = 0;
    while (offset < payload.length) {
      offset += fs.writeSync(fd, payload, offset, payload.length - offset);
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

function serializeTaskForDisk(task) {
  const copy = Object.assign({}, task);
  delete copy.leaseToken;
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
    return { schemaVersion: 2, seq, tasks, migratedLegacyLeaseTokens: migrated };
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

    this._flushTimer = null;
    this._dirty = false;
    this._pendingHeartbeats = new Map();
    this._lastFlushError = null;
    this._onError = typeof o.onError === 'function' ? o.onError : null;

    this.cleanedTmpCount = cleanupStaleTmpFiles(this.file);
    const loaded = readQueueFile(this.file, { allowQueueReset: o.allowQueueReset });
    this.state = {
      schemaVersion: 2,
      seq: loaded.seq,
      tasks: loaded.tasks,
      recoveredFromCorrupt: loaded.recoveredFromCorrupt === true,
      corruptBackupName: loaded.corruptBackupName || ''
    };
    if (loaded.migratedLegacyLeaseTokens) {
      this._persist();
    }
  }

  _diskSnapshot() {
    return {
      schemaVersion: 2,
      seq: this.state.seq,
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

  /** 在变更前后快照内存状态；落盘失败时回滚内存状态再抛出 */
  _mutate(fn) {
    const backup = JSON.stringify({ seq: this.state.seq, tasks: this.state.tasks });
    const prevDirty = this._dirty;
    try {
      const result = fn();
      if (result && result.ok === false) return result;
      if (result && result._skipPersist) {
        delete result._skipPersist;
        return result;
      }
      this._persist();
      return result;
    } catch (err) {
      const restored = JSON.parse(backup);
      this.state.seq = restored.seq;
      this.state.tasks = restored.tasks;
      this._dirty = prevDirty;
      throw err;
    }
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
    return copy;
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
   * 回收所有租约已过期的 claimed / running 任务：
   *   - 非幂等任务转 failed（等待人工处理，不自动重跑）
   *   - 幂等任务且 attempts >= maxAttempts 转 failed 死信
   *   - 否则退回 pending 并记录 history
   */
  reclaimExpired(ts) {
    const now = Number.isFinite(Number(ts)) ? Number(ts) : this.now();
    const reclaimed = [];
    const backup = JSON.stringify({ seq: this.state.seq, tasks: this.state.tasks });
    for (const task of this.state.tasks) {
      if (task.status !== QUEUE_STATUS.CLAIMED && task.status !== QUEUE_STATUS.RUNNING) continue;
      if (task.leaseExpiresAt === null || task.leaseExpiresAt === undefined) continue;
      if (task.leaseExpiresAt <= now) {
        const prevStatus = task.status;
        const prevWorker = task.workerId || '';
        const isIdempotent = !!(task.payload && task.payload.idempotent === true);
        const attempts = Number(task.attempts) || 0;
        let nextStatus = QUEUE_STATUS.PENDING;
        let reason = 'lease_expired';

        if (!isIdempotent) {
          nextStatus = QUEUE_STATUS.FAILED;
          reason = 'lease_expired_non_idempotent';
          task.error = 'lease_expired_non_idempotent';
          task.finishedAt = now;
        } else if (attempts >= this.maxAttempts) {
          nextStatus = QUEUE_STATUS.FAILED;
          reason = 'max_attempts_exceeded';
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
        task.history = Array.isArray(task.history) ? task.history : [];
        task.history.push({
          at: now,
          from: prevStatus,
          to: nextStatus,
          reason,
          workerId: prevWorker
        });
        reclaimed.push(task.id);
      }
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

    const payload = data.payload !== undefined ? data.payload : {};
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
        createdAt: now,
        updatedAt: now,
        claimedAt: null,
        startedAt: null,
        finishedAt: null,
        history: [{ at: now, from: null, to: QUEUE_STATUS.PENDING, reason: 'created' }]
      };
      this.state.tasks.push(task);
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
      } else {
        const candidates = this.state.tasks.filter(t => {
          if (t.status !== QUEUE_STATUS.PENDING) return false;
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
      task.history = Array.isArray(task.history) ? task.history : [];
      task.history.push({ at: now, from: QUEUE_STATUS.PENDING, to: QUEUE_STATUS.CLAIMED, workerId, leaseMs });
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
      task.history.push({ at: now, from: QUEUE_STATUS.CLAIMED, to: QUEUE_STATUS.RUNNING, workerId: task.workerId });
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
    let targetStatus = QUEUE_STATUS.DONE;
    if (requested === QUEUE_STATUS.FAILED) targetStatus = QUEUE_STATUS.FAILED;
    else if (requested === QUEUE_STATUS.DONE) targetStatus = QUEUE_STATUS.DONE;
    else if (requested) return { ok: false, code: 400, error: `不支持的结果状态：${requested}` };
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

    return this._mutate(() => {
      const prevStatus = task.status;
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
      task.history.push({ at: now, from: prevStatus, to: targetStatus, workerId: task.workerId });
      return { ok: true, task: this._clone(task) };
    });
  }

  cancel(id, options) {
    const now = this.now();
    this.reclaimExpired(now);
    const task = this._find(id);
    if (!task) return { ok: false, code: 404, error: `任务不存在：${id}` };
    if (TERMINAL_STATUSES.has(task.status)) {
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
      task.history.push({ at: now, from: prevStatus, to: QUEUE_STATUS.CANCELLED, reason: task.error || 'cancelled' });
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
      task.history = Array.isArray(task.history) ? task.history : [];
      task.history.push({ at: now, from: prevStatus, to: nextStatus, reason, workerId: prevWorker });
      return { ok: true, task: this._clone(task) };
    });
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
  TaskQueue,
  writeJsonAtomic,
  readQueueFile,
  sha256Hex,
  parseWorkspaceStrict,
  cleanupStaleTmpFiles
};

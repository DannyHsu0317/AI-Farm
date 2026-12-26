// AI Farm Cloud Server · 执行日志独立存储（算存分离）
//
// 设计目标：
//   - 将执行历史/日志从 queue.json 任务状态中拆分到独立文件（默认 queue-logs.json）；
//   - 清理或压缩日志不影响任务状态、路由判定、租约与用量；
//   - 复用原子写（mode 0600、tmp + fsync + rename + 目录 fsync）与损坏备份恢复机制。
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_LOGS_PER_TASK = 500;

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

function deriveSiblingFile(baseFile, suffix) {
  const resolved = path.resolve(String(baseFile || ''));
  const dir = path.dirname(resolved);
  const ext = path.extname(resolved);
  const base = ext.toLowerCase() === '.json'
    ? path.basename(resolved, ext)
    : path.basename(resolved);
  return path.join(dir, base + suffix);
}

function cloneEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  return JSON.parse(JSON.stringify(entry));
}

function validateLogRoot(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('log store root schema invalid');
  }
  if (!parsed.logs || typeof parsed.logs !== 'object' || Array.isArray(parsed.logs)) {
    throw new Error('log store logs map invalid');
  }
  const cleanLogs = {};
  for (const [taskId, entries] of Object.entries(parsed.logs)) {
    if (!Array.isArray(entries)) {
      throw new Error(`log store entries for ${taskId} invalid`);
    }
    const validList = [];
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`log store entry ${taskId}[${i}] invalid`);
      }
      validList.push(item);
    }
    cleanLogs[taskId] = validList;
  }
  return cleanLogs;
}

class ExecutionLogStore {
  /**
   * @param {object} options
   * @param {string} options.file 日志文件路径
   * @param {number} [options.maxPerTask=500] 单任务保留最大日志条数
   * @param {boolean} [options.strictQuarantine=false] 为 true 时损坏拒绝启动直至 allowLogReset=true
   * @param {boolean} [options.allowLogReset=false]
   * @param {(msg: string) => void} [options.onWarn]
   * @param {() => number} [options.now]
   */
  constructor(options) {
    const o = options || {};
    if (!o.file) throw new Error('ExecutionLogStore requires options.file');
    this.file = path.resolve(o.file);
    this.quarantineFile = `${this.file}.quarantine`;
    this.maxPerTask = Number.isFinite(Number(o.maxPerTask))
      ? Math.max(1, Math.floor(Number(o.maxPerTask)))
      : MAX_LOGS_PER_TASK;
    this.strictQuarantine = o.strictQuarantine === true;
    this.allowLogReset = o.allowLogReset === true;
    this.onWarn = typeof o.onWarn === 'function' ? o.onWarn : null;
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();
    this.recoveredFromCorrupt = false;
    this.corruptBackupName = '';
    this.cleanedTmpCount = cleanupStaleTmpFiles(this.file);
    this.state = {
      schemaVersion: 1,
      updatedAt: this.now(),
      logs: {}
    };
    this._load();
  }

  _load() {
    if (this.strictQuarantine && fs.existsSync(this.quarantineFile)) {
      let marker = null;
      try { marker = JSON.parse(fs.readFileSync(this.quarantineFile, 'utf8')); } catch (e) { marker = null; }
      const backupName = (marker && marker.backupFile) ? path.basename(marker.backupFile) : '(unknown)';
      if (!this.allowLogReset) {
        throw new Error(`检测到日志存储隔离标记 ${path.basename(this.quarantineFile)}（损坏备份：${backupName}）；拒绝启动`);
      }
      this.recoveredFromCorrupt = true;
      this.corruptBackupName = backupName;
      this.state = { schemaVersion: 1, updatedAt: this.now(), logs: {} };
      this._persist();
      try { fs.unlinkSync(this.quarantineFile); } catch (e) { /* ignore */ }
      return;
    }

    if (!fs.existsSync(this.file)) return;

    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      const logs = validateLogRoot(parsed);
      this.state = {
        schemaVersion: 1,
        updatedAt: Number.isFinite(Number(parsed.updatedAt)) ? Number(parsed.updatedAt) : this.now(),
        logs
      };
    } catch (e) {
      const backup = `${this.file}.corrupt-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const backupName = path.basename(backup);
      try {
        fs.copyFileSync(this.file, backup);
        tryChmod(backup, 0o600);
      } catch (copyErr) { /* ignore */ }
      this.recoveredFromCorrupt = true;
      this.corruptBackupName = backupName;
      if (this.strictQuarantine && !this.allowLogReset) {
        try {
          writeJsonAtomic(this.quarantineFile, {
            createdAt: new Date().toISOString(),
            originalFile: this.file,
            backupFile: backup,
            reason: String((e && e.message) || 'corrupt log store')
          });
        } catch (markErr) { /* ignore */ }
        throw new Error(`执行日志存储损坏，已复制备份为 ${backupName} 并写入隔离标记`);
      }
      this.state = { schemaVersion: 1, updatedAt: this.now(), logs: {} };
      this._persist();
      if (this.onWarn) {
        try {
          this.onWarn(`执行日志存储 ${path.basename(this.file)} 损坏，已备份为 ${backupName} 并独立重建空日志库（queue.json 任务状态未受影响）。`);
        } catch (cbErr) { /* ignore */ }
      }
    }
  }

  _persist() {
    this.state.updatedAt = this.now();
    writeJsonAtomic(this.file, {
      schemaVersion: 1,
      updatedAt: this.state.updatedAt,
      logs: this.state.logs
    });
  }

  _normalizeEntry(entry) {
    const e = entry && typeof entry === 'object' ? entry : {};
    const out = {
      at: Number.isFinite(Number(e.at)) ? Number(e.at) : this.now()
    };
    if (e.from !== undefined) out.from = e.from;
    if (e.to !== undefined) out.to = e.to;
    if (e.reason !== undefined && e.reason !== '') out.reason = String(e.reason);
    if (e.workerId !== undefined && e.workerId !== '') out.workerId = String(e.workerId);
    if (e.ticketId !== undefined && e.ticketId !== '') out.ticketId = String(e.ticketId);
    if (e.sessionId !== undefined && e.sessionId !== '') out.sessionId = String(e.sessionId);
    if (e.event !== undefined && e.event !== '') out.event = String(e.event);
    if (e.detail !== undefined && e.detail !== '') out.detail = String(e.detail);
    if (Number.isFinite(Number(e.leaseMs))) out.leaseMs = Number(e.leaseMs);
    return out;
  }

  append(taskId, entry) {
    const tid = String(taskId || '').trim();
    if (!tid) return null;
    const res = this.appendMany([{ taskId: tid, entry }]);
    return res.length > 0 ? res[0] : null;
  }

  appendMany(items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const backup = new Map();
    const touched = [];
    const added = [];

    for (const item of items) {
      if (!item || !item.taskId) continue;
      const tid = String(item.taskId).trim();
      if (!tid) continue;
      if (!backup.has(tid)) {
        const had = Object.prototype.hasOwnProperty.call(this.state.logs, tid);
        backup.set(tid, had ? this.state.logs[tid].slice() : undefined);
        touched.push(tid);
      }
      const list = Array.isArray(this.state.logs[tid]) ? this.state.logs[tid].slice() : [];
      const norm = this._normalizeEntry(item.entry || item);
      list.push(norm);
      if (list.length > this.maxPerTask) {
        this.state.logs[tid] = list.slice(-this.maxPerTask);
      } else {
        this.state.logs[tid] = list;
      }
      added.push(cloneEntry(norm));
    }

    if (added.length === 0) return [];
    const prevUpdatedAt = this.state.updatedAt;
    try {
      this._persist();
    } catch (err) {
      for (const tid of touched) {
        const prev = backup.get(tid);
        if (prev === undefined) delete this.state.logs[tid];
        else this.state.logs[tid] = prev;
      }
      this.state.updatedAt = prevUpdatedAt;
      throw err;
    }
    return added;
  }

  getTaskLogs(taskId) {
    const tid = String(taskId || '').trim();
    if (!tid) return [];
    const list = this.state.logs[tid];
    if (!Array.isArray(list)) return [];
    return list.map(cloneEntry).filter(Boolean);
  }

  /** 将旧版 queue.json 中内嵌的 task.history 迁移到独立日志存储（幂等） */
  migrateFromTasks(tasks) {
    if (!Array.isArray(tasks) || tasks.length === 0) return 0;
    const toAppend = [];
    for (const t of tasks) {
      if (!t || typeof t !== 'object' || !t.id) continue;
      const tid = String(t.id);
      if (Array.isArray(this.state.logs[tid]) && this.state.logs[tid].length > 0) continue;
      if (!Array.isArray(t.history) || t.history.length === 0) continue;
      for (const h of t.history) {
        if (h && typeof h === 'object') {
          toAppend.push({ taskId: tid, entry: h });
        }
      }
    }
    if (toAppend.length === 0) return 0;
    const migrated = this.appendMany(toAppend);
    return migrated.length;
  }

  /** 独立清理/裁剪日志，绝不修改 queue.json 任务状态 */
  prune(options) {
    const o = options || {};
    const now = Number.isFinite(Number(o.now)) ? Number(o.now) : this.now();
    const clearAll = o.clearAll === true;
    const targetTaskId = o.taskId ? String(o.taskId).trim() : '';
    let cutoff = null;
    if (Number.isFinite(Number(o.beforeTs))) {
      cutoff = Number(o.beforeTs);
    } else if (Number.isFinite(Number(o.maxAgeDays)) && Number(o.maxAgeDays) >= 0) {
      cutoff = now - Number(o.maxAgeDays) * 24 * 60 * 60 * 1000;
    }

    const backup = JSON.stringify(this.state.logs);
    const prevUpdatedAt = this.state.updatedAt;
    let removedEntries = 0;
    let affectedTasks = 0;

    if (clearAll && !targetTaskId) {
      for (const [tid, list] of Object.entries(this.state.logs)) {
        if (Array.isArray(list) && list.length > 0) {
          removedEntries += list.length;
          affectedTasks += 1;
        }
        delete this.state.logs[tid];
      }
    } else {
      const keys = targetTaskId
        ? (Object.prototype.hasOwnProperty.call(this.state.logs, targetTaskId) ? [targetTaskId] : [])
        : Object.keys(this.state.logs);
      for (const tid of keys) {
        const list = Array.isArray(this.state.logs[tid]) ? this.state.logs[tid] : [];
        let kept = list;
        if (clearAll) {
          kept = [];
        } else if (cutoff !== null) {
          kept = list.filter(e => Number(e && e.at || 0) >= cutoff);
        }
        const diff = list.length - kept.length;
        if (diff > 0) {
          removedEntries += diff;
          affectedTasks += 1;
          if (kept.length === 0) delete this.state.logs[tid];
          else this.state.logs[tid] = kept;
        }
      }
    }

    if (removedEntries > 0) {
      try {
        this._persist();
      } catch (err) {
        this.state.logs = JSON.parse(backup);
        this.state.updatedAt = prevUpdatedAt;
        throw err;
      }
    }

    const remainingEntries = Object.values(this.state.logs).reduce(
      (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
      0
    );
    return { removedEntries, affectedTasks, remainingEntries };
  }

  stats() {
    const keys = Object.keys(this.state.logs);
    let totalEntries = 0;
    for (const k of keys) {
      const list = this.state.logs[k];
      if (Array.isArray(list)) totalEntries += list.length;
    }
    return {
      taskCount: keys.length,
      totalEntries,
      file: this.file,
      recoveredFromCorrupt: this.recoveredFromCorrupt,
      corruptBackupName: this.corruptBackupName
    };
  }
}

module.exports = {
  MAX_LOGS_PER_TASK,
  tryFsyncDir,
  tryChmod,
  cleanupStaleTmpFiles,
  writeJsonAtomic,
  deriveSiblingFile,
  ExecutionLogStore
};

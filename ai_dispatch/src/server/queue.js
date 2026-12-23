// AI Farm Cloud Server · 原子落盘任务队列
//
// 状态机：pending -> claimed -> running -> done | failed | cancelled
//   - 领取带租约超时（leaseExpiresAt），超时自动回到 pending 并记录 history
//   - JSON 文件原子写（临时文件 + rename），进程重启不丢任务、不撞编号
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

function writeJsonAtomic(file, data) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmp = `${file}.${suffix}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readQueueFile(file) {
  if (!fs.existsSync(file)) return { schemaVersion: 1, seq: 0, tasks: [] };
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('root is not an object');
    }
    const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
    let seq = Number.isFinite(Number(parsed.seq)) ? Number(parsed.seq) : 0;
    for (const t of tasks) {
      const m = /^Q-(\d+)$/.exec(String((t && t.id) || ''));
      if (m) seq = Math.max(seq, parseInt(m[1], 10));
    }
    return { schemaVersion: 1, seq, tasks };
  } catch (e) {
    // 损坏文件备份后重建空队列，避免 24h 云端服务崩溃循环（保留坏文件便于人工排查）
    const backup = `${file}.corrupt-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    try { fs.renameSync(file, backup); } catch (renameErr) { /* ignore */ }
    return {
      schemaVersion: 1,
      seq: 0,
      tasks: [],
      recoveredFromCorrupt: true,
      corruptBackupName: path.basename(backup)
    };
  }
}

function clampPriority(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 5;
  return Math.max(1, Math.min(10, Math.round(n)));
}

function normalizeLeaseMs(val, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(50, Math.min(24 * 60 * 60 * 1000, Math.round(n)));
}

function normalizeTier(val) {
  const t = String(val || 'cheap').trim().toLowerCase();
  return VALID_TIERS.has(t) ? t : 'cheap';
}

function normalizeWorkspace(val) {
  const w = String(val || 'shared').trim().toLowerCase();
  return VALID_WORKSPACES.has(w) ? w : 'shared';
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
    this.defaultLeaseMs = normalizeLeaseMs(o.defaultLeaseMs, 300000);
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();
    this.state = readQueueFile(this.file);
  }

  _persist() {
    writeJsonAtomic(this.file, this.state);
  }

  _find(id) {
    const key = String(id || '').trim();
    return this.state.tasks.find(t => t.id === key) || null;
  }

  _clone(task) {
    return task ? JSON.parse(JSON.stringify(task)) : null;
  }

  /** 回收所有租约已过期的 claimed / running 任务，自动退回 pending */
  reclaimExpired(ts) {
    const now = Number.isFinite(Number(ts)) ? Number(ts) : this.now();
    const reclaimed = [];
    for (const task of this.state.tasks) {
      if (task.status !== QUEUE_STATUS.CLAIMED && task.status !== QUEUE_STATUS.RUNNING) continue;
      if (task.leaseExpiresAt === null || task.leaseExpiresAt === undefined) continue;
      if (task.leaseExpiresAt <= now) {
        const prevStatus = task.status;
        const prevWorker = task.workerId || '';
        task.status = QUEUE_STATUS.PENDING;
        task.workerId = null;
        task.leaseToken = null;
        task.leaseExpiresAt = null;
        task.claimedAt = null;
        task.startedAt = null;
        task.updatedAt = now;
        task.history = Array.isArray(task.history) ? task.history : [];
        task.history.push({
          at: now,
          from: prevStatus,
          to: QUEUE_STATUS.PENDING,
          reason: 'lease_expired',
          workerId: prevWorker
        });
        reclaimed.push(task.id);
      }
    }
    if (reclaimed.length > 0) this._persist();
    return reclaimed;
  }

  create(input) {
    const data = input || {};
    const title = String(data.title || '').trim();
    if (!title) return { ok: false, code: 400, error: 'title 不能为空' };

    const now = this.now();
    this.state.seq += 1;
    const id = 'Q-' + String(this.state.seq).padStart(4, '0');
    const task = {
      id,
      title,
      priority: clampPriority(data.priority),
      tier: normalizeTier(data.tier || data.modelTier),
      important: data.important === true,
      workspace: normalizeWorkspace(data.workspace),
      owner: String(data.owner || '').trim(),
      createdBy: String(data.createdBy || '').trim(),
      templateId: String(data.templateId || '').trim(),
      payload: data.payload !== undefined ? data.payload : {},
      status: QUEUE_STATUS.PENDING,
      leaseMs: normalizeLeaseMs(data.leaseMs, this.defaultLeaseMs),
      workerId: null,
      leaseToken: null,
      leaseExpiresAt: null,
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
    this._persist();
    return { ok: true, task: this._clone(task) };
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
      if (!task) return { ok: true, task: null };
    }

    const leaseMs = normalizeLeaseMs(o.leaseMs, task.leaseMs || this.defaultLeaseMs);
    task.status = QUEUE_STATUS.CLAIMED;
    task.workerId = workerId;
    task.leaseToken = crypto.randomBytes(16).toString('hex');
    task.leaseExpiresAt = now + leaseMs;
    task.claimedAt = now;
    task.startedAt = null;
    task.attempts = (task.attempts || 0) + 1;
    task.updatedAt = now;
    task.history = Array.isArray(task.history) ? task.history : [];
    task.history.push({ at: now, from: QUEUE_STATUS.PENDING, to: QUEUE_STATUS.CLAIMED, workerId, leaseMs });
    this._persist();
    return { ok: true, task: this._clone(task) };
  }

  _checkLeaseOwner(task, workerId, leaseToken) {
    if (workerId && task.workerId && workerId !== task.workerId) {
      return { ok: false, code: 409, error: `workerId 不匹配，当前持有者为 ${task.workerId}` };
    }
    if (task.leaseToken && leaseToken && leaseToken !== task.leaseToken) {
      return { ok: false, code: 409, error: 'leaseToken 无效或租约已失效' };
    }
    if (task.leaseToken && !leaseToken) {
      return { ok: false, code: 409, error: '缺少 leaseToken' };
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

    const leaseMs = normalizeLeaseMs(o.leaseMs, task.leaseMs || this.defaultLeaseMs);
    task.status = QUEUE_STATUS.RUNNING;
    task.startedAt = now;
    task.leaseExpiresAt = now + leaseMs;
    task.updatedAt = now;
    task.history.push({ at: now, from: QUEUE_STATUS.CLAIMED, to: QUEUE_STATUS.RUNNING, workerId: task.workerId });
    this._persist();
    return { ok: true, task: this._clone(task) };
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

    const leaseMs = normalizeLeaseMs(o.leaseMs, task.leaseMs || this.defaultLeaseMs);
    task.leaseExpiresAt = now + leaseMs;
    task.updatedAt = now;
    this._persist();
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

    const prevStatus = task.status;
    task.status = targetStatus;
    task.result = o.result !== undefined ? o.result : null;
    task.error = targetStatus === QUEUE_STATUS.FAILED ? String(o.error || '执行失败') : '';
    task.modelUsage = o.modelUsage !== undefined ? o.modelUsage : task.modelUsage;
    task.finishedAt = now;
    task.updatedAt = now;
    task.leaseToken = null;
    task.leaseExpiresAt = null;
    task.history.push({ at: now, from: prevStatus, to: targetStatus, workerId: task.workerId });
    this._persist();
    return { ok: true, task: this._clone(task) };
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
    const prevStatus = task.status;
    task.status = QUEUE_STATUS.CANCELLED;
    task.error = String(o.reason || '').trim();
    task.workerId = null;
    task.leaseToken = null;
    task.leaseExpiresAt = null;
    task.finishedAt = now;
    task.updatedAt = now;
    task.history.push({ at: now, from: prevStatus, to: QUEUE_STATUS.CANCELLED, reason: task.error || 'cancelled' });
    this._persist();
    return { ok: true, task: this._clone(task) };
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
  readQueueFile
};

// AI Farm Cloud Server · Watchdog 异常告警存储
//
// 职责：
//   - 在 executor 心跳超时、租约过期、尝试次数耗尽、worker 异常退出时记录待人工处理的告警；
//   - 有副作用（非幂等）任务绝不自动重跑，仅标记并生成告警提醒人工；
//   - 独立原子写（mode 0600、tmp + fsync + rename），损坏时备份恢复不阻塞 queue.json。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { writeJsonAtomic, cleanupStaleTmpFiles, tryChmod } = require('./log-store');

const ALERT_KIND = Object.freeze({
  HEARTBEAT_TIMEOUT: 'heartbeat_timeout',
  LEASE_EXPIRED: 'lease_expired',
  WORKER_ABNORMAL_EXIT: 'worker_abnormal_exit',
  MAX_ATTEMPTS_EXCEEDED: 'max_attempts_exceeded',
  SCREEN_STALLED: 'screen_stalled',
  SCREEN_WAITING_CONFIRM: 'screen_waiting_confirm'
});

const ALERT_STATUS = Object.freeze({
  OPEN: 'open',
  ACKNOWLEDGED: 'acknowledged'
});

const MAX_ALERTS = 2000;
const VALID_KINDS = new Set(Object.values(ALERT_KIND));
const VALID_ALERT_STATUSES = new Set(Object.values(ALERT_STATUS));

function cloneAlert(a) {
  return a ? JSON.parse(JSON.stringify(a)) : null;
}

class WatchdogStore {
  /**
   * @param {object} options
   * @param {string} options.file 告警持久化路径
   * @param {number} [options.maxAlerts=2000]
   * @param {(msg: string) => void} [options.onWarn]
   * @param {() => number} [options.now]
   */
  constructor(options) {
    const o = options || {};
    if (!o.file) throw new Error('WatchdogStore requires options.file');
    this.file = path.resolve(o.file);
    this.maxAlerts = Number.isFinite(Number(o.maxAlerts))
      ? Math.max(1, Math.floor(Number(o.maxAlerts)))
      : MAX_ALERTS;
    this.onWarn = typeof o.onWarn === 'function' ? o.onWarn : null;
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();
    this.selfTestLogFile = o.selfTestLogFile
      ? path.resolve(o.selfTestLogFile)
      : path.join(path.dirname(this.file), path.basename(this.file, path.extname(this.file)) + '-selftest.log');
    // Fail-closed：自测通过证明会报警之前，守卫默认不启用，状态为 UNMEASURED
    this.enabled = false;
    this.selfTestResult = {
      status: 'UNMEASURED',
      enabled: false,
      ranAt: null,
      checks: [],
      error: '尚未执行守卫故障自测'
    };
    this.recoveredFromCorrupt = false;
    this.corruptBackupName = '';
    this.cleanedTmpCount = cleanupStaleTmpFiles(this.file);
    this.state = {
      schemaVersion: 1,
      seq: 0,
      alerts: []
    };
    this._load();
  }

  _load() {
    if (!fs.existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.alerts)) {
        throw new Error('watchdog alert root schema invalid');
      }
      let seq = Number.isFinite(Number(parsed.seq)) ? Number(parsed.seq) : 0;
      const alerts = [];
      for (let i = 0; i < parsed.alerts.length; i++) {
        const a = parsed.alerts[i];
        if (!a || typeof a !== 'object' || Array.isArray(a) || !a.id) {
          throw new Error(`alerts[${i}] invalid`);
        }
        const m = /^ALT-(\d+)$/.exec(String(a.id));
        if (m) seq = Math.max(seq, parseInt(m[1], 10));
        if (!VALID_ALERT_STATUSES.has(a.status)) {
          throw new Error(`alerts[${i}] status invalid`);
        }
        alerts.push(a);
      }
      this.state = { schemaVersion: 1, seq, alerts };
    } catch (e) {
      const backup = `${this.file}.corrupt-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const backupName = path.basename(backup);
      try {
        fs.copyFileSync(this.file, backup);
        tryChmod(backup, 0o600);
      } catch (copyErr) { /* ignore */ }
      this.recoveredFromCorrupt = true;
      this.corruptBackupName = backupName;
      this.state = { schemaVersion: 1, seq: 0, alerts: [] };
      this._persist();
      if (this.onWarn) {
        try {
          this.onWarn(`Watchdog 告警存储 ${path.basename(this.file)} 损坏，已备份为 ${backupName} 并重建空告警表（queue.json 未受影响）。`);
        } catch (cbErr) { /* ignore */ }
      }
    }
  }

  _persist() {
    writeJsonAtomic(this.file, {
      schemaVersion: 1,
      seq: this.state.seq,
      alerts: this.state.alerts
    });
  }

  _evictIfNeeded() {
    while (this.state.alerts.length > this.maxAlerts) {
      // 优先淘汰最早的已确认告警，避免未处理的 open 告警丢失
      const ackIdx = this.state.alerts.findIndex(a => a.status === ALERT_STATUS.ACKNOWLEDGED);
      if (ackIdx >= 0) {
        this.state.alerts.splice(ackIdx, 1);
      } else {
        this.state.alerts.shift();
      }
    }
  }

  recordAlert(input) {
    const d = input || {};
    const now = Number.isFinite(Number(d.now)) ? Number(d.now) : this.now();
    const kind = VALID_KINDS.has(d.kind) ? d.kind : ALERT_KIND.WORKER_ABNORMAL_EXIT;
    const backup = JSON.stringify(this.state);
    try {
      this.state.seq += 1;
      const id = 'ALT-' + String(this.state.seq).padStart(4, '0');
      const alert = {
        id,
        kind,
        severity: d.severity === 'warning' ? 'warning' : 'high',
        status: ALERT_STATUS.OPEN,
        taskId: String(d.taskId || '').trim(),
        workspace: String(d.workspace || 'shared').trim().toLowerCase() || 'shared',
        workerId: String(d.workerId || '').trim(),
        ticketId: String(d.ticketId || '').trim(),
        sideEffectTask: d.sideEffectTask === true,
        autoRerunBlocked: d.autoRerunBlocked === true,
        requiresHumanAction: d.requiresHumanAction !== false,
        reason: String(d.reason || kind).trim(),
        message: String(d.message || `任务 ${d.taskId || ''} 触发告警：${d.reason || kind}`).trim().slice(0, 500),
        createdAt: now,
        acknowledgedAt: null,
        acknowledgedBy: '',
        note: ''
      };
      this.state.alerts.push(alert);
      this._evictIfNeeded();
      this._persist();
      return cloneAlert(alert);
    } catch (err) {
      this.state = JSON.parse(backup);
      throw err;
    }
  }

  list(filter) {
    const f = filter || {};
    let items = this.state.alerts.slice();
    if (f.status) {
      const st = String(f.status).trim().toLowerCase();
      items = items.filter(a => a.status === st);
    }
    if (f.taskId) {
      const tid = String(f.taskId).trim();
      items = items.filter(a => a.taskId === tid);
    }
    if (f.workspace) {
      const ws = String(f.workspace).trim().toLowerCase();
      items = items.filter(a => (a.workspace || 'shared') === ws);
    }
    if (typeof f.predicate === 'function') {
      items = items.filter(f.predicate);
    }
    items.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    return items.map(cloneAlert);
  }

  get(id) {
    const key = String(id || '').trim();
    const found = this.state.alerts.find(a => a.id === key);
    return found ? cloneAlert(found) : null;
  }

  acknowledge(id, options) {
    const key = String(id || '').trim();
    const alert = this.state.alerts.find(a => a.id === key);
    if (!alert) return { ok: false, code: 404, error: `告警不存在：${key}` };
    if (alert.status === ALERT_STATUS.ACKNOWLEDGED) {
      return { ok: false, code: 409, error: `告警 ${key} 已确认` };
    }
    const o = options || {};
    const now = Number.isFinite(Number(o.now)) ? Number(o.now) : this.now();
    const backup = JSON.stringify(this.state);
    try {
      alert.status = ALERT_STATUS.ACKNOWLEDGED;
      alert.acknowledgedAt = now;
      alert.acknowledgedBy = String(o.acknowledgedBy || '').trim();
      alert.note = String(o.note || '').trim().slice(0, 300);
      this._persist();
      return { ok: true, alert: cloneAlert(alert) };
    } catch (err) {
      this.state = JSON.parse(backup);
      throw err;
    }
  }

  countOpen(predicate) {
    return this.state.alerts.filter(a => {
      if (a.status !== ALERT_STATUS.OPEN) return false;
      if (typeof predicate === 'function' && !predicate(a)) return false;
      return true;
    }).length;
  }

  appendSelfTestLog(record) {
    try {
      const dir = path.dirname(this.selfTestLogFile);
      fs.mkdirSync(dir, { recursive: true });
      const line = JSON.stringify(record) + '\n';
      fs.appendFileSync(this.selfTestLogFile, line, { encoding: 'utf8', mode: 0o600 });
      tryChmod(this.selfTestLogFile, 0o600);
    } catch (e) {
      if (this.onWarn) {
        try { this.onWarn(`Watchdog 自测日志写入失败：${e.message || e}`); } catch (_) { /* ignore */ }
      }
    }
  }

  readSelfTestLogs(limit) {
    const cap = Math.max(1, Math.min(200, Math.floor(Number(limit) || 20)));
    if (!fs.existsSync(this.selfTestLogFile)) return [];
    try {
      const lines = fs.readFileSync(this.selfTestLogFile, 'utf8').split(/\r?\n/).filter(Boolean);
      return lines.slice(-cap).reverse().map(line => {
        try { return JSON.parse(line); } catch (e) { return { raw: line }; }
      });
    } catch (e) {
      return [];
    }
  }

  /**
   * 隔离故障注入自测：证明 Watchdog 确实能检测故障并落盘告警后才置 enabled=true。
   * 所有探针均在 os.tmpdir() 临时目录运行，绝不向生产告警表写入假告警。
   */
  runSelfTest(options) {
    const o = options || {};
    const ranAt = this.now();
    const simulateFault = String(o.simulateFault || '').trim();
    const checks = [];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-wd-selftest-'));

    const recordCheck = (id, label, fn) => {
      const t0 = Date.now();
      try {
        if (simulateFault && simulateFault === id) {
          throw new Error(`注入故障：${id} 未触发预期告警`);
        }
        const detail = fn();
        checks.push({
          id,
          label,
          status: 'PASS',
          latencyMs: Date.now() - t0,
          detail: detail ? String(detail) : 'ok'
        });
      } catch (err) {
        checks.push({
          id,
          label,
          status: 'FAIL',
          latencyMs: Date.now() - t0,
          detail: String((err && err.message) || err)
        });
      }
    };

    try {
      if (typeof o.runQueueProbes === 'function') {
        o.runQueueProbes({ tmpDir, recordCheck, simulateFault });
      } else {
        // 独立 WatchdogStore 探针（不依赖 queue.js 避免循环引用）
        recordCheck('alert_persistence_ack', '告警持久化与确认', () => {
          const probeFile = path.join(tmpDir, 'probe-alerts.json');
          const store = new WatchdogStore({ file: probeFile, now: () => ranAt });
          const created = store.recordAlert({
            kind: ALERT_KIND.LEASE_EXPIRED,
            taskId: 'Q-0000',
            workspace: 'shared',
            reason: 'selftest_probe',
            message: 'selftest'
          });
          if (!created || !created.id) throw new Error('告警创建失败');
          const reloaded = new WatchdogStore({ file: probeFile, now: () => ranAt });
          if (reloaded.countOpen() !== 1) throw new Error('重读后未见 open 告警');
          const ack = reloaded.acknowledge(created.id, { acknowledgedBy: 'selftest' });
          if (!ack.ok || reloaded.countOpen() !== 0) throw new Error('确认告警后 countOpen 未归零');
          return 'persist+reload+ack verified';
        });
      }

      const failed = checks.filter(c => c.status !== 'PASS');
      const allPassed = checks.length > 0 && failed.length === 0;
      const result = {
        status: allPassed ? 'PASS' : 'FAIL',
        enabled: allPassed,
        ranAt,
        logFile: path.basename(this.selfTestLogFile),
        checks,
        error: allPassed ? '' : failed.map(c => `${c.id}: ${c.detail}`).join('; ')
      };
      this.enabled = allPassed;
      this.selfTestResult = result;
      this.appendSelfTestLog({
        ts: new Date(ranAt).toISOString(),
        status: result.status,
        enabled: result.enabled,
        simulatedFault: simulateFault || '',
        checks: checks.map(c => ({ id: c.id, status: c.status, latencyMs: c.latencyMs, detail: c.detail }))
      });
      if (!allPassed && this.onWarn) {
        try {
          this.onWarn(`Watchdog 故障自测未通过，守卫保持禁用状态（enabled=false）：${result.error}`);
        } catch (_) { /* ignore */ }
      }
      return JSON.parse(JSON.stringify(result));
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
  }

  getSelfTestStatus() {
    return JSON.parse(JSON.stringify(Object.assign({}, this.selfTestResult, {
      enabled: this.enabled === true,
      logFile: path.basename(this.selfTestLogFile)
    })));
  }
}

module.exports = {
  ALERT_KIND,
  ALERT_STATUS,
  MAX_ALERTS,
  WatchdogStore
};

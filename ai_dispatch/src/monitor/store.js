// AI Farm Monitor · 只读数据访问层
//
// 职责：
//   1. 读取调度台的数据文件（members / projects / history / logs），复用 src/core 的语义
//   2. 生成总览、成员、任务、日志、历史、结果、系统健康等只读视图
//   3. 任何方法都不写数据文件（只读）；只有访问日志 / 心跳由服务层处理
//
// 数据来源全部是真实文件与系统接口，没有模拟数据；取不到就如实返回 null / available:false。
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const config = require('../core/config');
const members = require('../core/members');
const tasksMod = require('../core/tasks');
const agentsMod = require('../core/agents');
const modelsMod = require('../core/models');
const workspacesMod = require('../core/workspaces');

const TEXT_EXTS = ['.txt', '.md', '.markdown', '.json', '.csv', '.log', '.xml', '.yml', '.yaml', '.html', '.htm', '.ini', '.tsv'];

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function fileStat(file) {
  try {
    const s = fs.statSync(file);
    return { exists: true, size: s.size, mtimeMs: s.mtimeMs };
  } catch (e) {
    return { exists: false, size: 0, mtimeMs: 0 };
  }
}

function truncate(s, n) {
  const t = String(s == null ? '' : s);
  if (t.length <= n) return { text: t, truncated: false };
  return { text: t.slice(0, n), truncated: true };
}

function startOfToday(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 与 ipc.js 相同的运行态回填规则：取成员最近更新的一条进行中任务 */
function hydrateRuntime(ps, ms) {
  const active = [config.TASK.HANDOFF, config.TASK.RUNNING, config.TASK.CONFIRM, config.TASK.FAILED];
  for (const name of Object.keys(ms)) {
    const r = members.rt(name);
    if (r.taskId) continue;
    let latest = null;
    for (const p of (ps && ps.projects) || []) {
      for (const t of p.tasks || []) {
        if (t.owner !== name) continue;
        if (!latest || (t.updatedAt || 0) > (latest.updatedAt || 0)) latest = t;
      }
    }
    if (!latest || !active.includes(latest.status)) continue;
    r.status = latest.status;
    r.taskId = latest.id;
    r.taskTitle = latest.title || '';
    r.startedAt = latest.startedAt || latest.updatedAt || null;
    r.updatedAt = latest.updatedAt || null;
    r.log = latest.log || '';
  }
}

/** 与 ipc.js 相同的成员统计规则 */
function memberStats(ps) {
  const map = {};
  for (const p of (ps && ps.projects) || []) {
    for (const t of p.tasks || []) {
      const k = t.owner;
      if (!k) continue;
      const s = map[k] = map[k] || { completed: 0, lastRunAt: null };
      if (config.zhStatus(t.status) === config.TASK.DONE) s.completed++;
      const ts = t.finishedAt || t.updatedAt || t.startedAt || 0;
      if (ts && ts > (s.lastRunAt || 0)) s.lastRunAt = ts;
    }
  }
  return map;
}

const STAGES = {
  '空闲': { stage: '待派发', percent: 0 },
  '等待交接': { stage: '等待交接', percent: 20 },
  '运行中': { stage: '执行中', percent: 55 },
  '等待人工确认': { stage: '等待人工确认', percent: 85 },
  '已完成': { stage: '已完成', percent: 100 },
  '失败': { stage: '失败', percent: 100 }
};

const PROGRESS_BASIS = '按任务状态阶段推算（任务记录中没有人工上报的百分比）';

function stageInfo(status) {
  const s = STAGES[status] || { stage: status || '未知', percent: 0 };
  return { stage: s.stage, progress: { percent: s.percent, label: s.stage, basis: PROGRESS_BASIS } };
}

class MonitorStore {
  /**
   * opts: { dataDir, userDataDir, appDir, tlsEnabled, staleDataSec, agentStaleSec, logPreviewBytes, tailscaleExe }
   */
  constructor(opts) {
    const o = opts || {};
    this.userDataDir = path.resolve(o.userDataDir || '');
    this.dataDir = path.resolve(o.dataDir || path.join(this.userDataDir, 'data'));
    this.logsDir = path.join(this.userDataDir, 'logs');
    this.appDir = o.appDir || path.join(__dirname, '..', '..');
    this.tlsEnabled = !!o.tlsEnabled;
    this.staleDataSec = Number(o.staleDataSec) || 120;
    this.agentStaleSec = Number(o.agentStaleSec) || 600;
    this.logPreviewBytes = Number(o.logPreviewBytes) || 204800;
    this.tailscaleExe = o.tailscaleExe || '';
    this.processCheck = o.processCheck !== false;   // 是否允许用 tasklist 兜底检测调度台进程

    this._coreCache = { sig: '', data: null };
    this._logCache = { sig: '', entries: null };
    this._procCache = { at: 0, value: null };
    this._tsCache = { at: 0, promise: null, value: null };
    this._cpuPrev = null;
    this._cpuUsage = null;
    this._cpuModel = (os.cpus()[0] && os.cpus()[0].model) || '';
    this._fileScanCache = new Map();
    this.boundAddresses = [];
  }

  // ---------- 路径 ----------
  get membersFile() { return path.join(this.dataDir, 'members.json'); }
  get projectsFile() { return path.join(this.dataDir, 'projects.json'); }
  get historyFile() { return path.join(this.dataDir, 'history.json'); }
  get mcpFile() { return path.join(this.dataDir, 'mcp.json'); }
  get heartbeatFile() { return path.join(this.dataDir, 'monitor-heartbeat.json'); }

  _defaultMembers() {
    const p = path.join(this.appDir, 'config', 'members.default.json');
    const raw = readJSON(p, {});
    const out = {};
    for (const k of Object.keys(raw || {})) {
      if (k.charAt(0) === '_') continue;
      out[k] = raw[k];
    }
    return out;
  }

  // ---------- 核心数据读取（带签名缓存） ----------
  _readCore() {
    const sig = [this.membersFile, this.projectsFile, this.historyFile, this.mcpFile]
      .map(f => { const s = fileStat(f); return s.exists ? s.size + ':' + s.mtimeMs : '-'; }).join('|');
    if (this._coreCache.data && this._coreCache.sig === sig) return this._coreCache.data;

    const ms = config.loadMembers(this.membersFile, this._defaultMembers());
    const ps = config.loadProjects(this.projectsFile);
    for (const p of ps.projects || []) {
      for (const t of p.tasks || []) t.status = config.zhStatus(t.status);
    }
    members.resetRuntime();
    hydrateRuntime(ps, ms);
    const stats = memberStats(ps);
    const names = Object.keys(ms);
    const views = {};
    for (const n of names) views[n] = members.memberView(n, ms[n], { stats: stats });

    const tasks = [];
    for (const p of ps.projects || []) {
      for (const t of p.tasks || []) {
        tasks.push(Object.assign({}, t, { projectId: p.id, projectName: p.name }));
      }
    }
    const historyRaw = readJSON(this.historyFile, []);
    const history = Array.isArray(historyRaw) ? historyRaw : [];
    let lastEventAt = 0;
    for (const e of history) if ((e.at || 0) > lastEventAt) lastEventAt = e.at || 0;

    // 数据新鲜度只看成员 / 项目 / 历史三类运行数据（mcp 为低频配置，不计入）
    const dataMtime = Math.max(
      fileStat(this.membersFile).mtimeMs, fileStat(this.projectsFile).mtimeMs,
      fileStat(this.historyFile).mtimeMs);

    const data = {
      members: ms, views: views, names: names, projects: ps.projects || [], tasks: tasks,
      history: history, lastEventAt: lastEventAt, dataMtime: dataMtime,
      stats: stats, mcp: readJSON(this.mcpFile, null)
    };
    this._coreCache = { sig: sig, data: data };
    return data;
  }

  _memberNames() {
    return this._readCore().names;
  }

  _isAdmin(viewer) {
    return !!(viewer && viewer.accessRole === 'admin');
  }

  _visibleTasks(st, viewer) {
    if (!viewer) return st.tasks;
    if (this._isAdmin(viewer)) return st.tasks;
    return st.tasks.filter(t => workspacesMod.canAccessWorkspace(viewer, t.workspace));
  }

  _buildTaskWsIndex(st) {
    const byKey = new Map();
    const byTaskId = new Map();
    for (const t of (st && st.tasks) || []) {
      const ws = t.workspace || 'shared';
      const pid = t.projectId || '';
      const tid = String(t.id || '').trim();
      if (!tid) continue;
      byKey.set(`${pid}::${tid}`, ws);
      if (!byTaskId.has(tid)) byTaskId.set(tid, new Set());
      byTaskId.get(tid).add(ws);
    }
    return { byKey, byTaskId };
  }

  _canAccessEntry(entry, taskIndex, viewer) {
    if (!viewer || this._isAdmin(viewer)) return true;
    if (entry && entry.workspace) {
      return workspacesMod.canAccessWorkspace(viewer, entry.workspace);
    }
    const tid = entry && entry.taskId ? String(entry.taskId).trim() : '';
    if (tid) {
      const pid = entry && entry.projectId ? String(entry.projectId).trim() : '';
      if (pid) {
        const key = `${pid}::${tid}`;
        if (!taskIndex || !taskIndex.byKey || !taskIndex.byKey.has(key)) return false;
        return workspacesMod.canAccessWorkspace(viewer, taskIndex.byKey.get(key));
      }
      // 无 projectId 时检查全部同名 taskId 候选；若跨工作区存在不可见候选则 fail-closed
      const wsSet = taskIndex && taskIndex.byTaskId ? taskIndex.byTaskId.get(tid) : null;
      if (!wsSet || wsSet.size === 0) return false;
      for (const ws of wsSet) {
        if (!workspacesMod.canAccessWorkspace(viewer, ws)) return false;
      }
      return true;
    }
    // 无 workspace 且无 taskId 的日志对非 admin 默认拒绝（已移除正文 #编号 回退归属）
    return false;
  }

  // ---------- 调度台心跳 / 进程检测 ----------
  _readHeartbeat() {
    const hb = readJSON(this.heartbeatFile, null);
    if (!hb || typeof hb !== 'object' || !hb.at) return null;
    return hb;
  }

  _processRunning() {
    const now = Date.now();
    if (!this.processCheck) return Promise.resolve(null);
    if (this._procCache.value && now - this._procCache.at < 5000) return Promise.resolve(this._procCache.value);
    if (process.platform !== 'win32') {
      this._procCache = { at: now, value: null };
      return Promise.resolve(null);
    }
    const names = ['AI 调度台.exe', 'ai-dispatch-studio.exe'];
    return new Promise(resolve => {
      let done = false;
      const finish = v => { if (done) return; done = true; this._procCache = { at: Date.now(), value: v }; resolve(v); };
      const timer = setTimeout(() => finish(null), 3500);
      try {
        execFile('tasklist', ['/FO', 'CSV', '/NH'], { timeout: 3000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
          (err, stdout) => {
            clearTimeout(timer);
            if (err || !stdout) return finish(null);
            const found = names.some(n => stdout.indexOf('"' + n + '"') >= 0 || stdout.indexOf(n) >= 0);
            finish(found);
          });
      } catch (e) { clearTimeout(timer); finish(null); }
    });
  }

  /** 调度台（Electron 主程序）是否在运行：心跳文件优先，进程检测兜底 */
  async dispatchStatus() {
    const now = Date.now();
    const hb = this._readHeartbeat();
    const fresh = hb && (now - hb.at) <= 15000;
    const base = {
      heartbeatAt: hb ? hb.at : null,
      heartbeatAgeSec: hb ? Math.max(0, Math.round((now - hb.at) / 1000)) : null,
      heartbeatFresh: !!fresh,
      pid: hb ? hb.pid || null : null,
      version: hb ? hb.version || '' : ''
    };
    if (fresh) {
      return Object.assign(base, { running: true, source: '心跳文件', note: '' });
    }
    const proc = await this._processRunning();
    if (proc === true) {
      return Object.assign(base, {
        running: true, source: '进程检测',
        note: hb ? '检测到调度台进程，但心跳文件已过期（进程可能刚启动或卡顿）'
          : '检测到调度台进程；未发现心跳文件（可能是未启用心跳的旧版本）'
      });
    }
    if (proc === null && !hb) {
      return Object.assign(base, { running: false, source: '无', note: '未检测到调度台心跳或进程（无法执行进程检测）' });
    }
    return Object.assign(base, {
      running: false, source: '无',
      note: hb ? '心跳文件已过期，且未检测到调度台进程' : '未检测到调度台心跳或进程'
    });
  }

  // ---------- Tailscale 状态 ----------
  _findTailscale() {
    if (this.tailscaleExe) return this.tailscaleExe;
    const cands = [];
    if (process.env.ProgramFiles) cands.push(path.join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe'));
    if (process.env['ProgramFiles(x86)']) cands.push(path.join(process.env['ProgramFiles(x86)'], 'Tailscale', 'tailscale.exe'));
    cands.push('C:\\Program Files\\Tailscale\\tailscale.exe');
    for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) { /* ignore */ } }
    return 'tailscale';
  }

  async tailscaleStatus() {
    const now = Date.now();
    if (this._tsCache.value && now - this._tsCache.at < 15000) return this._tsCache.value;
    if (this._tsCache.promise && now - this._tsCache.at < 15000) return this._tsCache.promise;
    const exe = this._findTailscale();
    this._tsCache.at = now;
    this._tsCache.promise = new Promise(resolve => {
      let done = false;
      const finish = v => { if (done) return; done = true; this._tsCache.value = v; this._tsCache.promise = null; resolve(v); };
      const timer = setTimeout(() => finish({ available: false, ok: false, note: 'tailscale status 超时' }), 4000);
      try {
        execFile(exe, ['status', '--json'], { timeout: 3500, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
          (err, stdout) => {
            clearTimeout(timer);
            if (err) {
              const enoent = err.code === 'ENOENT' || /ENOENT/.test(String(err.message || ''));
              return finish({
                available: !enoent, ok: false,
                note: enoent ? '未找到 tailscale 命令（可安装 Tailscale 或忽略此项）' : ('tailscale 命令执行失败：' + String(err.message || err).slice(0, 160)),
                exe: exe
              });
            }
            let j = null;
            try { j = JSON.parse(stdout); } catch (e) {
              return finish({ available: true, ok: false, note: 'tailscale 输出无法解析', exe: exe });
            }
            const self = j.Self || {};
            let peersOnline = 0, peersTotal = 0;
            for (const k of Object.keys(j.Peer || {})) {
              peersTotal++;
              if (j.Peer[k] && j.Peer[k].Online) peersOnline++;
            }
            finish({
              available: true, ok: j.BackendState === 'Running', exe: exe,
              backendState: j.BackendState || '',
              hostName: self.HostName || '',
              dnsName: self.DNSName || '',
              ips: Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : [],
              online: self.Online === undefined ? null : !!self.Online,
              peersOnline: peersOnline, peersTotal: peersTotal,
              note: j.BackendState === 'Running' ? '' : ('BackendState = ' + (j.BackendState || '未知'))
            });
          });
      } catch (e) { clearTimeout(timer); finish({ available: false, ok: false, note: 'tailscale 命令不可用' }); }
    });
    return this._tsCache.promise;
  }

  // ---------- CPU 采样 ----------
  _sampleCpu() {
    const cpus = os.cpus() || [];
    let idle = 0, total = 0;
    for (const c of cpus) {
      const t = c.times || {};
      idle += t.idle || 0;
      total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    }
    if (this._cpuPrev && total > this._cpuPrev.total) {
      const dIdle = idle - this._cpuPrev.idle;
      const dTotal = total - this._cpuPrev.total;
      const pct = (1 - dIdle / dTotal) * 100;
      this._cpuUsage = Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
    }
    this._cpuPrev = { idle: idle, total: total };
  }

  // ---------- 成员视图 ----------
  _agentView(st, name, now, viewer) {
    const v = st.views[name] || {};
    const m = st.members[name] || {};
    const visible = this._visibleTasks(st, viewer);
    const mine = visible.filter(t => t.owner === name);
    const matchingCurr = v.taskId ? st.tasks.filter(t => t.id === v.taskId) : [];
    const hideCurrentTask = !!(viewer && !this._isAdmin(viewer) && v.taskId &&
      (matchingCurr.length === 0 || matchingCurr.some(t => !workspacesMod.canAccessWorkspace(viewer, t.workspace))));

    let hbAt = 0, hbSource = '无';
    for (const t of mine) {
      const ts = Math.max(t.updatedAt || 0, t.startedAt || 0, t.assignedAt || 0, t.finishedAt || 0);
      if (ts > hbAt) { hbAt = ts; hbSource = '任务记录'; }
    }
    const r = members.rt(name);
    if (r.updatedAt && r.updatedAt > hbAt) { hbAt = r.updatedAt; hbSource = '运行态'; }
    if (m.lastUpdated && m.lastUpdated > hbAt) { hbAt = m.lastUpdated; hbSource = '成员配置'; }

    const done = mine.filter(t => t.status === config.TASK.DONE)
      .sort((a, b) => (b.finishedAt || b.updatedAt || 0) - (a.finishedAt || a.updatedAt || 0))[0] || null;
    const failed = mine.filter(t => t.status === config.TASK.FAILED)
      .sort((a, b) => (b.finishedAt || b.updatedAt || 0) - (a.finishedAt || a.updatedAt || 0))[0] || null;

    const connected = v.conn === config.CONN.OK;
    const heartbeatStale = connected ? (!hbAt || (now - hbAt) > this.agentStaleSec * 1000) : null;

    return {
      name: name,
      id: v.id || '',
      type: v.type || '',
      role: v.role || '',
      duty: v.duty || '',
      avatar: v.avatar || '',
      enabled: v.enabled !== false,
      permission: v.permission || '',
      capabilities: v.capabilities || [],
      suitableFor: v.suitableFor || [],
      notSuitableFor: v.notSuitableFor || [],
      tools: v.tools || [],
      deliverables: v.deliverables || [],

      access: v.access || '',
      conn: v.conn || '',
      connSource: v.connSource || '',
      connDetail: v.connDetail || '',
      webUrl: v.webUrl || '',

      agentState: v.agentState || '',
      taskStatus: hideCurrentTask ? config.TASK.IDLE : (v.status || ''),
      currentTask: (!hideCurrentTask && v.taskId) ? {
        id: v.taskId, title: v.taskTitle || '', status: v.status,
        projectId: matchingCurr.length === 1 ? (matchingCurr[0].projectId || null) : null,
        startedAt: v.startedAt || null,
        elapsedSec: v.startedAt ? Math.max(0, Math.round((now - v.startedAt) / 1000)) : null
      } : null,

      lastHeartbeat: hbAt || null,
      lastHeartbeatSource: hbSource,
      lastHeartbeatAgeSec: hbAt ? Math.max(0, Math.round((now - hbAt) / 1000)) : null,
      heartbeatApplicable: connected,
      heartbeatStale: heartbeatStale,
      heartbeatThresholdSec: this.agentStaleSec,

      lastCompletedTask: done ? {
        id: done.id, title: done.title || '', projectId: done.projectId,
        finishedAt: done.finishedAt || done.updatedAt || null
      } : null,
      lastError: failed ? {
        taskId: failed.id, title: failed.title || '', projectId: failed.projectId,
        failReason: failed.failReason || '', at: failed.finishedAt || failed.updatedAt || null
      } : null,

      completedCount: mine.filter(t => t.status === config.TASK.DONE).length,
      lastRunAt: mine.reduce((acc, t) => {
        const ts = t.finishedAt || t.updatedAt || t.startedAt || 0;
        return ts > acc ? ts : acc;
      }, 0) || null,
      updatedAt: v.updatedAt || null
    };
  }

  async agents(viewer) {
    const st = this._readCore();
    const now = Date.now();
    const names = (viewer && !this._isAdmin(viewer))
      ? st.names.filter(n => {
        const m = st.members[n] || {};
        return !m.workspace || workspacesMod.canAccessWorkspace(viewer, m.workspace);
      })
      : st.names;
    const items = names.map(n => this._agentView(st, n, now, viewer));
    const counts = {
      total: items.length,
      online: items.filter(a => a.agentState === config.AGENT_STATE.ONLINE || a.agentState === config.AGENT_STATE.EXECUTING || a.agentState === config.AGENT_STATE.WAITING_AUTH).length,
      executing: items.filter(a => a.agentState === config.AGENT_STATE.EXECUTING).length,
      waitingAuth: items.filter(a => a.agentState === config.AGENT_STATE.WAITING_AUTH).length,
      unconnected: items.filter(a => a.agentState === config.AGENT_STATE.UNCONNECTED).length,
      error: items.filter(a => a.agentState === config.AGENT_STATE.ERROR || a.agentState === config.AGENT_STATE.FAILED).length,
      disabled: items.filter(a => !a.enabled).length
    };
    return { serverTime: now, items: items, counts: counts };
  }

  /**
   * 统一 Agent Adapter 视图（v1 API）。
   * 三态状态分离：模型服务 / 平台连接 / 执行环境，全部按配置与任务记录如实推导。
   */
  async adapters(viewer) {
    const st = this._readCore();
    const now = Date.now();
    const agentsRes = await this.agents(viewer);
    const views = agentsRes.items;
    const visible = this._visibleTasks(st, viewer);
    const runtimeByName = {};
    for (const v of views) {
      runtimeByName[v.name] = {
        agentState: v.agentState,
        taskId: v.currentTask ? v.currentTask.id : '',
        taskTitle: v.currentTask ? (v.currentTask.title || '') : '',
        status: v.taskStatus || '',
        startedAt: v.currentTask ? v.currentTask.startedAt : null,
        updatedAt: v.updatedAt
      };
    }
    return views.map(v => agentsMod.buildAgentView(v.name, st.members[v.name], {
      stats: st.stats,
      tasks: visible,
      taskHistory: {},
      records: {},
      modelProbe: null,
      runtime: runtimeByName[v.name],
      now: now
    }));
  }

  /** 按 agentId 或名称取单个 adapter 视图 */
  async agentById(idOrName, viewer) {
    const list = await this.adapters(viewer);
    const key = String(idOrName || '');
    return list.find(a => a.agentId === key || a.displayName === key) || null;
  }

  // ---------- 任务 ----------
  _taskView(t, now) {
    const si = stageInfo(t.status);
    const out = truncate(t.output, 140);
    return {
      id: t.id,
      projectId: t.projectId,
      projectName: t.projectName,
      title: t.title || '',
      device: t.device || '',
      owner: t.owner || '',
      workspace: t.workspace || 'shared',
      status: t.status,
      stage: si.stage,
      progress: si.progress,
      review: t.review || '',
      assignedAt: t.assignedAt || null,
      startedAt: t.startedAt || null,
      updatedAt: t.updatedAt || null,
      finishedAt: t.finishedAt || null,
      failReason: t.failReason || '',
      hasOutput: !!(t.output && String(t.output).trim()),
      outputPreview: out.text,
      outputTruncated: out.truncated,
      elapsedSec: t.status === config.TASK.RUNNING && (t.startedAt || t.updatedAt)
        ? Math.max(0, Math.round((now - (t.startedAt || t.updatedAt)) / 1000)) : null
    };
  }

  _sortTasks(list, sort) {
    const key = sort === 'startedAt' ? 'startedAt' : sort === 'finishedAt' ? 'finishedAt' : sort === 'id' ? 'id' : 'updatedAt';
    return list.slice().sort((a, b) => {
      if (key === 'id') return String(a.id).localeCompare(String(b.id));
      const av = a[key] || a.updatedAt || a.startedAt || 0;
      const bv = b[key] || b.updatedAt || b.startedAt || 0;
      if (bv !== av) return bv - av;
      return String(a.id).localeCompare(String(b.id));
    });
  }

  async tasks(query, viewerOverride) {
    const q = query || {};
    const st = this._readCore();
    const now = Date.now();
    const status = q.status && q.status !== '全部' ? q.status : '';
    const agent = q.agent && q.agent !== '全部' ? q.agent : '';
    const projectId = q.projectId || '';
    const workspace = q.workspace && q.workspace !== '全部' ? q.workspace : '';
    // 服务端传入的 viewerOverride 始终优先；若未传且测试直接调用，才接受 query.viewerRole/viewerWorkspace
    const viewer = viewerOverride || ((q.viewerRole || q.viewerWorkspace)
      ? { accessRole: q.viewerRole || 'member', workspace: q.viewerWorkspace || 'shared' }
      : null);
    const visible = this._visibleTasks(st, viewer);
    const kw = String(q.q || '').trim().toLowerCase();
    let list = visible.filter(t => {
      if (status && t.status !== status) return false;
      if (agent && t.owner !== agent) return false;
      if (projectId && t.projectId !== projectId) return false;
      if (workspace && workspacesMod.normalizeWorkspace(t.workspace) !== workspacesMod.normalizeWorkspace(workspace)) return false;
      if (kw) {
        const hay = [t.id, t.title, t.device, t.owner, t.expect].join(' ').toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
      }
      return true;
    });
    list = this._sortTasks(list, q.sort);
    const pageSize = Math.max(1, Math.min(100, Number(q.pageSize) || 20));
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.max(1, Math.min(totalPages, Number(q.page) || 1));
    const items = list.slice((page - 1) * pageSize, page * pageSize).map(t => this._taskView(t, now));
    return {
      serverTime: now, items: items, page: page, pageSize: pageSize, total: total, totalPages: totalPages,
      counts: tasksMod.summarize(visible), projectId: projectId
    };
  }

  _historyForTask(st, taskId, projectId) {
    const pid = String(projectId || '').trim();
    const sameIdCount = st.tasks.filter(x => x.id === taskId).length;
    return st.history.filter(e => {
      if (!e || e.taskId !== taskId) return false;
      const ePid = String(e.projectId || '').trim();
      if (ePid) return !pid || ePid === pid;
      return sameIdCount <= 1;
    });
  }

  async taskDetail(id, viewer, projectId) {
    const st = this._readCore();
    const now = Date.now();
    const pid = String(projectId || '').trim();
    const matches = st.tasks.filter(x => x.id === id && (!pid || x.projectId === pid));
    if (!matches.length) return null;
    const accessible = (viewer && !this._isAdmin(viewer))
      ? matches.filter(x => workspacesMod.canAccessWorkspace(viewer, x.workspace))
      : matches;
    if (!accessible.length) return { forbidden: true };
    // 无 projectId 且存在多个可访问候选时，返回 404 防止串区
    if (!pid && accessible.length > 1) return { forbidden: true };
    const t = accessible[0];
    const proj = st.projects.find(p => p.id === t.projectId) || {};
    const events = this._historyForTask(st, id, t.projectId)
      .slice().sort((a, b) => (a.at || 0) - (b.at || 0));
    const files = this.filesForTask(proj, t);
    const resultFiles = files.filter(f => /_result_/.test(f.name));

    // 多 Agent 交接关系：负责人 + 事件流中的派发 / 交接 / 回收 / 审核记录
    const chain = [];
    const pushChain = (at, type, agent, content) => {
      if (!agent && !type) return;
      const last = chain[chain.length - 1];
      if (last && last.type === type && last.agent === agent && last.content === content) return;
      chain.push({ at: at || null, type: type || '', agent: agent || '', content: content || '' });
    };
    if (t.owner) pushChain(t.assignedAt || t.startedAt || t.updatedAt, '负责成员', t.owner, '任务记录中的负责人');
    for (const e of events) {
      if (/派发|交接|回收|审核|退回|结果|失败|完成/.test(String(e.type || ''))) {
        pushChain(e.at, e.type, e.member || t.owner || '', truncate(e.content, 160).text);
      }
    }

    let latestResult = null;
    for (const f of resultFiles) {
      try {
        const abs = path.resolve(this.userDataDir, proj.root || '', f.rel);
        const sz = fs.statSync(abs).size;
        if (sz <= this.logPreviewBytes && this._previewable(f.name)) {
          const c = truncate(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''), 2000);
          latestResult = { name: f.name, rel: f.rel, size: sz, content: c.text, truncated: c.truncated };
          break;
        }
      } catch (e) { /* ignore */ }
    }

    const base = this._taskView(t, now);
    return Object.assign(base, {
      project: { id: proj.id || t.projectId, name: proj.name || t.projectName, root: proj.root || '' },
      input: Array.isArray(t.input) ? t.input : [],
      expect: t.expect || '',
      basis: t.basis || '',
      output: t.output || '',
      log: truncate(t.log, 2000).text,
      authRecord: t.authRecord || '',
      finalResult: {
        status: t.status,
        review: t.review || '',
        outputPath: t.output || '',
        authRecord: t.authRecord || '',
        failReason: t.failReason || '',
        finishedAt: t.finishedAt || null,
        log: truncate(t.log, 500).text,
        resultFiles: resultFiles,
        latestResult: latestResult
      },
      handoffs: events.map(e => ({ at: e.at || null, type: e.type || '', member: e.member || '', content: e.content || '' })),
      handoffChain: chain,
      logs: events.slice(-30).map(e => ({ at: e.at || null, type: e.type || '', level: e.level || '', member: e.member || '', content: e.content || '' })),
      files: files
    });
  }

  // ---------- 日志 ----------
  _parseLogLine(line, baseName, lineNo) {
    const s = String(line || '').trim();
    if (!s) return null;
    // 格式：[ISO] [级别] [类型] 内容 @成员 #任务号   （类型可能缺省）
    const m = s.match(/^\[([^\]]+)\]\s*\[([^\]]+)\]\s*(.*)$/);
    if (!m) return null;
    const ts = Date.parse(m[1]);
    if (!Number.isFinite(ts)) return null;
    const level = m[2];
    let rest = m[3];
    let category = '';
    const cm = rest.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (cm) { category = cm[1]; rest = cm[2]; }
    let message = rest, agent = '', taskId = '';
    const ti = message.lastIndexOf(' #');
    if (ti >= 0 && /^ #\S+$/.test(message.slice(ti))) {
      taskId = message.slice(ti + 2).trim();
      message = message.slice(0, ti);
    }
    const ai = message.lastIndexOf(' @');
    if (ai >= 0) {
      const cand = message.slice(ai + 2).trim();
      if (cand && cand.length <= 40) { agent = cand; message = message.slice(0, ai); }
    }
    return {
      id: 'l-' + baseName + '-' + lineNo,
      ts: ts, iso: new Date(ts).toISOString(),
      level: level, category: category, agent: agent, taskId: taskId, projectId: '',
      message: message, source: '运行日志'
    };
  }

  _readLogEntries() {
    const st = this._readCore();
    // 历史事件
    const events = [];
    for (let i = 0; i < st.history.length; i++) {
      const e = st.history[i];
      if (!e) continue;
      const ts = e.at || 0;
      events.push({
        id: 'h' + i + '-' + ts,
        ts: ts, iso: ts ? new Date(ts).toISOString() : '',
        level: e.level || '信息', category: e.type || '',
        agent: e.member || '', taskId: e.taskId || '', projectId: e.projectId || '',
        workspace: e.workspace || '',
        message: String(e.content == null ? '' : e.content), source: '事件流'
      });
    }
    // 运行日志文件（最近 7 个）
    let files = [];
    try {
      files = fs.readdirSync(this.logsDir).filter(f => /^app-\d+\.log$/.test(f)).sort().slice(-7);
    } catch (e) { files = []; }
    const sig = files.map(f => { const s = fileStat(path.join(this.logsDir, f)); return f + ':' + s.size + ':' + s.mtimeMs; }).join('|')
      + '#' + st.history.length + ':' + st.lastEventAt;
    if (this._logCache.entries && this._logCache.sig === sig) return this._logCache.entries;

    // 去重签名：事件流与运行日志同源（record 同时写两处）
    const sigMap = new Map();
    for (const e of events) {
      const k = e.category + '|' + e.message + '|' + e.agent + '|' + e.taskId;
      if (!sigMap.has(k)) sigMap.set(k, []);
      sigMap.get(k).push(e.ts);
    }
    const logs = [];
    for (const f of files) {
      let lines = [];
      try { lines = fs.readFileSync(path.join(this.logsDir, f), 'utf8').split(/\r?\n/); } catch (e) { continue; }
      const base = f.replace(/\.log$/, '');
      for (let i = 0; i < lines.length; i++) {
        const le = this._parseLogLine(lines[i], base, i + 1);
        if (!le) continue;
        const k = le.category + '|' + le.message + '|' + le.agent + '|' + le.taskId;
        const tsList = sigMap.get(k);
        if (tsList && tsList.some(t => Math.abs(t - le.ts) <= 3000)) continue;   // 与事件流重复
        logs.push(le);
      }
    }
    const merged = events.concat(logs).sort((a, b) => (a.ts - b.ts) || (a.id < b.id ? -1 : 1));
    this._logCache = { sig: sig, entries: merged };
    return merged;
  }

  async logs(query, viewer) {
    const q = query || {};
    const st = this._readCore();
    const taskIndex = this._buildTaskWsIndex(st);
    const all = this._readLogEntries();
    const agent = q.agent && q.agent !== '全部' ? q.agent : '';
    const taskId = q.taskId || '';
    const projectId = q.projectId || '';
    const level = q.level && q.level !== '全部' ? q.level : '';
    const category = q.category || '';
    const limit = Math.max(1, Math.min(200, Number(q.limit) || 50));
    const matched = all.filter(e => {
      if (!this._canAccessEntry(e, taskIndex, viewer)) return false;
      if (agent && e.agent !== agent) return false;
      if (taskId && e.taskId !== taskId) return false;
      if (projectId && e.projectId !== projectId) return false;
      if (level && e.level !== level) return false;
      if (category && e.category !== category) return false;
      return true;
    });
    const since = q.since === undefined || q.since === null || q.since === '' ? null : Number(q.since);
    if (since !== null && Number.isFinite(since)) {
      const after = matched.filter(e => e.ts > since);
      const sliced = after.slice(0, limit);
      return {
        serverTime: Date.now(), items: sliced, order: 'asc', total: after.length,
        nextSince: sliced.length ? sliced[sliced.length - 1].ts : since,
        hasMore: after.length > limit, sources: ['事件流', '运行日志']
      };
    }
    let list = matched.slice().reverse();
    const before = q.before === undefined || q.before === null || q.before === '' ? null : Number(q.before);
    if (before !== null && Number.isFinite(before)) list = list.filter(e => e.ts < before);
    const sliced = list.slice(0, limit);
    return {
      serverTime: Date.now(), items: sliced, order: 'desc', total: matched.length,
      nextBefore: sliced.length ? sliced[sliced.length - 1].ts : null,
      hasMore: list.length > limit, sources: ['事件流', '运行日志']
    };
  }

  /** WebSocket 增量日志：返回 (ts, id) 之后的新条目（升序，支持按 viewer 过滤） */
  logsAfter(cursor, limit, viewer) {
    const c = cursor || { ts: 0, id: '' };
    const st = this._readCore();
    const taskIndex = this._buildTaskWsIndex(st);
    const all = this._readLogEntries();
    const out = [];
    for (const e of all) {
      if (e.ts > c.ts || (e.ts === c.ts && e.id > c.id)) {
        if (!this._canAccessEntry(e, taskIndex, viewer)) continue;
        out.push(e);
        if (out.length >= (limit || 100)) break;
      }
    }
    return out;
  }

  logCursorNow() {
    const all = this._readLogEntries();
    const last = all.length ? all[all.length - 1] : null;
    return last ? { ts: last.ts, id: last.id } : { ts: 0, id: '' };
  }

  // ---------- 历史 ----------
  async history(query, viewer) {
    const q = query || {};
    const st = this._readCore();
    const taskIndex = this._buildTaskWsIndex(st);
    const agent = (q.agent && q.agent !== '全部' ? q.agent : '') || q.member || '';
    const taskId = q.taskId || '';
    const projectId = q.projectId || '';
    const type = q.type && q.type !== '全部' ? q.type : '';
    const from = q.from ? Number(q.from) : null;
    const to = q.to ? Number(q.to) : null;
    let list = st.history.map((e, i) => ({
      id: 'h' + i + '-' + (e.at || 0), at: e.at || null, iso: e.at ? new Date(e.at).toISOString() : '',
      type: e.type || '', content: e.content || '', level: e.level || '', member: e.member || '',
      workspace: e.workspace || '',
      taskId: e.taskId || '', projectId: e.projectId || ''
    })).filter(e => {
      if (!this._canAccessEntry(e, taskIndex, viewer)) return false;
      if (agent && e.member !== agent) return false;
      if (taskId && e.taskId !== taskId) return false;
      if (projectId && e.projectId !== projectId) return false;
      if (type && e.type !== type) return false;
      if (from !== null && Number.isFinite(from) && (e.at || 0) < from) return false;
      if (to !== null && Number.isFinite(to) && (e.at || 0) > to) return false;
      return true;
    });
    list.sort((a, b) => (b.at || 0) - (a.at || 0));
    const pageSize = Math.max(1, Math.min(200, Number(q.pageSize) || 30));
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.max(1, Math.min(totalPages, Number(q.page) || 1));
    const items = list.slice((page - 1) * pageSize, page * pageSize);
    const types = Array.from(new Set(st.history.map(e => e.type).filter(Boolean)));
    return { serverTime: Date.now(), items: items, page: page, pageSize: pageSize, total: total, totalPages: totalPages, types: types };
  }

  // ---------- 结果与文件 ----------
  _previewable(name) {
    return TEXT_EXTS.indexOf(path.extname(String(name || '')).toLowerCase()) >= 0;
  }

  _projectDirs(proj) {
    const out = [];
    for (const key of ['outputDir', 'handoffDir', 'pendingDir']) {
      if (!proj[key]) continue;
      const abs = path.resolve(this.userDataDir, proj[key]);
      out.push({ key: key, rel: String(proj[key]).replace(/\\/g, '/'), abs: abs });
    }
    return out;
  }

  _scanProject(proj) {
    const now = Date.now();
    const cacheKey = proj.id || proj.name || '';
    const cached = this._fileScanCache.get(cacheKey);
    if (cached && now - cached.at < 1500) return cached.files;
    const files = [];
    const walk = (abs, relBase, depth) => {
      if (depth > 4 || files.length > 600) return;
      let ents = [];
      try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { return; }
      for (const e of ents) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(abs, e.name);
        const rel = relBase ? relBase + '/' + e.name : e.name;
        if (e.isDirectory()) { walk(p, rel, depth + 1); continue; }
        if (!e.isFile()) continue;
        let st = null;
        try { st = fs.statSync(p); } catch (err) { continue; }
        files.push({ name: e.name, rel: rel, size: st.size, mtime: st.mtimeMs, previewable: this._previewable(e.name) });
      }
    };
    const rootNorm = String(proj.root || '').replace(/\\/g, '/').replace(/\/+$/, '');
    for (const d of this._projectDirs(proj)) {
      // 对外返回的 rel 统一为「相对项目根目录」的路径（如 03_交接记录/T-001_xxx.md）
      const relStart = rootNorm && d.rel.indexOf(rootNorm + '/') === 0 ? d.rel.slice(rootNorm.length + 1) : d.rel;
      walk(d.abs, relStart, 0);
    }
    files.sort((a, b) => b.mtime - a.mtime);
    this._fileScanCache.set(cacheKey, { at: now, files: files });
    return files;
  }

  /** 找出与任务精确归属的文件（按任务编号前缀/子目录或精确 output 路径，禁用设备编号子串匹配） */
  filesForTask(proj, task) {
    if (!proj || !task) return [];
    const all = this._scanProject(proj);
    const tid = String(task.id || '').trim();
    const outNorm = String(task.output || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const rootNorm = String(proj.root || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const outRel = (rootNorm && outNorm.indexOf(rootNorm + '/') === 0) ? outNorm.slice(rootNorm.length + 1) : outNorm;
    const out = [];
    for (const f of all) {
      let matchedBy = '';
      if (tid && (f.name.indexOf(tid + '_') === 0 || f.name.indexOf(tid + '-') === 0 || f.rel.indexOf('/' + tid + '/') >= 0)) {
        matchedBy = '任务编号';
      } else if (outRel && f.rel === outRel) {
        matchedBy = '产物路径';
      }
      if (matchedBy) out.push(Object.assign({ matchedBy: matchedBy }, f));
    }
    return out;
  }

  async results(query, viewer) {
    const q = query || {};
    const st = this._readCore();
    const visible = this._visibleTasks(st, viewer);
    const status = q.status && q.status !== '全部' ? q.status : '';
    const agent = q.agent && q.agent !== '全部' ? q.agent : '';
    const kw = String(q.q || '').trim().toLowerCase();
    const list = visible.filter(t => {
      const hasResult = t.status === config.TASK.DONE || t.status === config.TASK.FAILED ||
        (t.output && String(t.output).trim()) || t.review === '已确认';
      if (!hasResult) return false;
      if (status && t.status !== status) return false;
      if (agent && t.owner !== agent) return false;
      if (kw) {
        const hay = [t.id, t.title, t.owner, t.output].join(' ').toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
      }
      return true;
    }).sort((a, b) => (b.finishedAt || b.updatedAt || 0) - (a.finishedAt || a.updatedAt || 0) || String(a.id).localeCompare(String(b.id)));

    const pageSize = Math.max(1, Math.min(50, Number(q.pageSize) || 15));
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.max(1, Math.min(totalPages, Number(q.page) || 1));
    const items = [];
    for (const t of list.slice((page - 1) * pageSize, page * pageSize)) {
      const proj = st.projects.find(p => p.id === t.projectId) || {};
      const files = this.filesForTask(proj, t);
      const resultFiles = files.filter(f => /_result_/.test(f.name));
      let preview = null;
      for (const f of resultFiles) {
        try {
          const abs = path.resolve(this.userDataDir, proj.root || '', f.rel);
          if (fs.statSync(abs).size <= this.logPreviewBytes && f.previewable) {
            const c = truncate(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''), 1200);
            preview = { name: f.name, rel: f.rel, content: c.text, truncated: c.truncated };
            break;
          }
        } catch (e) { /* ignore */ }
      }
      const out = truncate(t.output, 600);
      items.push({
        taskId: t.id, projectId: t.projectId, projectName: t.projectName,
        title: t.title || '', owner: t.owner || '', status: t.status, review: t.review || '',
        finishedAt: t.finishedAt || t.updatedAt || null, updatedAt: t.updatedAt || null,
        output: out.text, outputTruncated: out.truncated,
        authRecord: t.authRecord || '', failReason: t.failReason || '',
        files: files, resultPreview: preview, readOnly: true
      });
    }
    const counts = {
      done: visible.filter(t => t.status === config.TASK.DONE).length,
      failed: visible.filter(t => t.status === config.TASK.FAILED).length,
      withOutput: visible.filter(t => t.output && String(t.output).trim()).length
    };
    return { serverTime: Date.now(), items: items, page: page, pageSize: pageSize, total: total, totalPages: totalPages, counts: counts };
  }

  /**
   * 只读预览项目内文件。
   * 仅允许 02_输出_可写 / 03_交接记录 / 04_待确认 三个目录，拒绝绝对路径、.. 穿越、符号链接逃逸及跨工作区访问。
   */
  filePreview(projectId, rel, viewer) {
    const st = this._readCore();
    const proj = st.projects.find(p => p.id === projectId);
    if (!proj) return { status: 404, body: { ok: false, error: '项目不存在：' + projectId } };
    const raw = String(rel || '');
    if (!raw || raw.indexOf('\0') >= 0 || path.isAbsolute(raw) || /^[a-zA-Z]:/.test(raw)) {
      return { status: 400, body: { ok: false, error: '文件路径无效（必须为项目内相对路径）' } };
    }
    const norm = raw.replace(/\\/g, '/');
    if (norm.split('/').some(seg => seg === '..')) {
      return { status: 403, body: { ok: false, error: '拒绝访问：路径不允许包含 ..' } };
    }
    if (viewer && !this._isAdmin(viewer)) {
      const projTasks = Array.isArray(proj.tasks) ? proj.tasks : [];
      const baseName = path.basename(norm);
      const rootNorm = String(proj.root || '').replace(/\\/g, '/').replace(/\/+$/, '');
      const matchedTask = projTasks.find(t => {
        if (!t) return false;
        if (t.id && (baseName.indexOf(t.id + '_') === 0 || baseName.indexOf(t.id + '-') === 0 || norm.indexOf('/' + t.id + '/') >= 0)) {
          return true;
        }
        if (t.output) {
          const outNorm = String(t.output).replace(/\\/g, '/').replace(/^\/+/, '');
          const outRel = (rootNorm && outNorm.indexOf(rootNorm + '/') === 0) ? outNorm.slice(rootNorm.length + 1) : outNorm;
          if (outRel && norm === outRel) return true;
        }
        return false;
      });
      // 归属不明或项目任务已删空时，非 admin 一律拒绝（fail-closed）
      if (!matchedTask || !workspacesMod.canAccessWorkspace(viewer, matchedTask.workspace)) {
        return { status: 404, body: { ok: false, error: '资源不存在或无权访问' } };
      }
    }
    const allowed = this._projectDirs(proj);
    const candidate = path.resolve(this.userDataDir, proj.root || '', norm);
    const under = allowed.find(d => candidate === d.abs || candidate.indexOf(d.abs + path.sep) === 0);
    if (!under) {
      return { status: 403, body: { ok: false, error: '拒绝访问：只允许预览输出、交接记录、待确认目录内的文件' } };
    }
    let real = '';
    try {
      real = fs.realpathSync(candidate);
      const realRoot = fs.realpathSync(under.abs);
      if (real !== realRoot && real.indexOf(realRoot + path.sep) !== 0) {
        return { status: 403, body: { ok: false, error: '拒绝访问：文件解析后超出允许目录' } };
      }
    } catch (e) {
      return { status: 404, body: { ok: false, error: '文件不存在：' + norm } };
    }
    let stt = null;
    try { stt = fs.statSync(real); } catch (e) {
      return { status: 404, body: { ok: false, error: '文件不存在：' + norm } };
    }
    if (!stt.isFile()) return { status: 400, body: { ok: false, error: '目标不是文件' } };
    const name = path.basename(real);
    const base = { ok: true, name: name, rel: norm, size: stt.size, mtime: stt.mtimeMs, readOnly: true };
    if (!this._previewable(name)) {
      return { status: 200, body: Object.assign(base, { previewable: false, reason: '该文件类型不支持文本预览（仅支持 txt / md / json / csv / log / xml / yml / html 等文本文件）' }) };
    }
    if (stt.size > this.logPreviewBytes) {
      return { status: 200, body: Object.assign(base, { previewable: false, reason: '文件超过预览上限（' + Math.round(this.logPreviewBytes / 1024) + ' KB），请在电脑上查看' }) };
    }
    let content = '';
    try {
      content = fs.readFileSync(real, 'utf8').replace(/^\uFEFF/, '');
    } catch (e) {
      return { status: 500, body: { ok: false, error: '读取文件失败：' + e.message } };
    }
    return { status: 200, body: Object.assign(base, { previewable: true, mime: 'text/plain; charset=utf-8', content: content, truncated: false }) };
  }

  // ---------- 本月模型通道用量（按 viewer 工作区过滤，非 admin 对未知归属 fail-closed） ----------
  monthlyUsage(viewer) {
    if (!viewer || this._isAdmin(viewer)) {
      const s = modelsMod.usageSummary(this.userDataDir);
      return {
        month: s.month,
        calls: s.monthlyCalls,
        totalTokens: s.monthlyTotalTokens,
        estimatedCostUsd: s.monthlyEstimatedCostUsd,
        byProvider: s.monthlyByProvider,
        byTier: s.monthlyByTier
      };
    }
    const st = this._readCore();
    const taskIndex = this._buildTaskWsIndex(st);
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const entries = modelsMod.readUsage(this.userDataDir);
    let calls = 0, totalTokens = 0, estimatedCostUsd = 0;
    const byProvider = {};
    const byTier = {};
    for (const e of entries) {
      if (!e || (e.ts || 0) < monthStart) continue;
      if (!this._canAccessEntry(e, taskIndex, viewer)) continue;
      const tokens = Number.isFinite(e.totalTokens)
        ? e.totalTokens
        : ((e.promptTokens || 0) + (e.completionTokens || 0));
      const cost = Number.isFinite(Number(e.estimatedCostUsd)) ? Number(e.estimatedCostUsd) : 0;
      const pid = e.providerId || '(unknown)';
      calls += 1;
      totalTokens += tokens;
      estimatedCostUsd = Math.round((estimatedCostUsd + cost) * 1e6) / 1e6;
      const bp = byProvider[pid] = byProvider[pid] || { calls: 0, tokens: 0, failures: 0, estimatedCostUsd: 0, lastAt: null };
      bp.calls += 1;
      bp.tokens += tokens;
      bp.estimatedCostUsd = Math.round((bp.estimatedCostUsd + cost) * 1e6) / 1e6;
      if (!e.ok) bp.failures += 1;
      bp.lastAt = e.ts;
      if (e.tier) {
        const bt = byTier[e.tier] = byTier[e.tier] || { calls: 0, tokens: 0, failures: 0, estimatedCostUsd: 0 };
        bt.calls += 1;
        bt.tokens += tokens;
        bt.estimatedCostUsd = Math.round((bt.estimatedCostUsd + cost) * 1e6) / 1e6;
        if (!e.ok) bt.failures += 1;
      }
    }
    return { month, calls, totalTokens, estimatedCostUsd, byProvider, byTier };
  }

  // ---------- 总览 ----------
  _freshness(st, dispatch, now) {
    const dataUpdatedAt = Math.max(st.dataMtime || 0, dispatch.heartbeatFresh ? dispatch.heartbeatAt : 0, st.lastEventAt || 0);
    const dataAgeSec = dataUpdatedAt ? Math.max(0, Math.round((now - dataUpdatedAt) / 1000)) : null;
    const stale = dataAgeSec === null ? true : dataAgeSec > this.staleDataSec;
    return { dataUpdatedAt: dataUpdatedAt || null, dataAgeSec: dataAgeSec, stale: stale, staleThresholdSec: this.staleDataSec };
  }

  async overview(viewer) {
    const st = this._readCore();
    const now = Date.now();
    const dispatch = await this.dispatchStatus();
    const fresh = this._freshness(st, dispatch, now);
    const agentsRes = await this.agents(viewer);
    const visible = this._visibleTasks(st, viewer);
    const counts = tasksMod.summarize(visible);
    const dayStart = startOfToday(now);
    let todayCompleted = 0;
    for (const t of visible) {
      if (t.status === config.TASK.DONE) {
        const ts = t.finishedAt || t.updatedAt || 0;
        if (ts >= dayStart && ts <= now) todayCompleted++;
      }
    }
    const ac = agentsRes.counts;
    let code = 'ok', label = '运行正常', reasons = [];
    if (!dispatch.running) { code = 'dispatch_stopped'; label = '调度服务已停止'; reasons.push('未检测到调度台运行'); }
    if (fresh.stale) { reasons.push('数据更新时间超过 ' + this.staleDataSec + ' 秒'); if (code === 'ok') { code = 'stale'; label = '数据未更新'; } }
    if (ac.error > 0) { reasons.push(ac.error + ' 个 Agent 异常或执行失败'); if (code === 'ok') { code = 'degraded'; label = '部分异常'; } }
    if (counts.failed > 0) { reasons.push('存在 ' + counts.failed + ' 个失败任务'); if (code === 'ok') { code = 'degraded'; label = '部分异常'; } }
    if (code === 'dispatch_stopped' && fresh.stale) label = '调度服务已停止 · 数据已过期';

    const nics = this._readNics();
    const tailscaleIPs = nics.filter(n => n.kind === 'tailscale').map(n => n.address);
    return {
      serverTime: now,
      farm: { code: code, label: label, reasons: reasons },
      host: { online: true, hostname: os.hostname(), platform: process.platform, tailscaleIPs: tailscaleIPs },
      dispatch: dispatch,
      agents: {
        total: ac.total, online: ac.online, executing: ac.executing, waitingAuth: ac.waitingAuth,
        unconnected: ac.unconnected, error: ac.error, disabled: ac.disabled
      },
      tasks: {
        total: counts.total, executing: counts.running, queued: counts.handoff, pendingReview: counts.confirm,
        todayCompleted: todayCompleted, failed: counts.failed, idle: counts.total - counts.running - counts.handoff - counts.confirm - counts.done - counts.failed
      },
      agentsBrief: agentsRes.items.map(a => ({
        name: a.name, agentState: a.agentState, avatar: a.avatar, currentTaskId: a.currentTask ? a.currentTask.id : null,
        lastHeartbeat: a.lastHeartbeat
      })),
      dataUpdatedAt: fresh.dataUpdatedAt,
      dataAgeSec: fresh.dataAgeSec,
      stale: fresh.stale,
      staleThresholdSec: fresh.staleThresholdSec,
      modelUsage: this.monthlyUsage(viewer)
    };
  }

  _readNics() {
    try { return require('./config').listIPv4(); } catch (e) { return []; }
  }

  // ---------- 系统健康 ----------
  async system(viewer) {
    const st = this._readCore();
    const now = Date.now();
    this._sampleCpu();
    const dispatch = await this.dispatchStatus();
    const ts = await this.tailscaleStatus();
    const fresh = this._freshness(st, dispatch, now);
    const agentsRes = await this.agents(viewer);
    const totalMem = os.totalmem(), freeMem = os.freemem();
    let disk = null;
    try {
      const sf = fs.statfsSync(this.userDataDir);
      const total = sf.blocks * sf.bsize;
      const free = sf.bavail * sf.bsize;
      disk = {
        path: path.parse(this.userDataDir).root || this.userDataDir,
        totalBytes: total, freeBytes: free,
        usedPercent: total ? Math.round((1 - free / total) * 1000) / 10 : null
      };
    } catch (e) { disk = null; }
    const cpus = os.cpus() || [];
    return {
      serverTime: now,
      hostname: os.hostname(),
      platform: process.platform,
      osRelease: os.release(),
      arch: process.arch,
      hostOnline: true,
      uptimeSec: Math.round(os.uptime()),
      processUptimeSec: Math.round(process.uptime()),
      dispatch: dispatch,
      tailscale: ts,
      network: { interfaces: this._readNics(), boundAddresses: this.boundAddresses },
      cpu: {
        model: this._cpuModel, cores: cpus.length,
        usagePercent: this._cpuUsage,
        loadavg: process.platform === 'win32' ? null : os.loadavg().map(x => Math.round(x * 100) / 100),
        note: this._cpuUsage === null ? '首次采样中，稍后返回' : ''
      },
      memory: {
        totalBytes: totalMem, freeBytes: freeMem, usedBytes: totalMem - freeMem,
        usedPercent: totalMem ? Math.round((1 - freeMem / totalMem) * 1000) / 10 : null
      },
      disk: disk,
      agents: agentsRes.items.map(a => ({
        name: a.name, agentState: a.agentState, conn: a.conn,
        lastHeartbeat: a.lastHeartbeat, heartbeatStale: a.heartbeatStale,
        currentTaskId: a.currentTask ? a.currentTask.id : null
      })),
      dataUpdatedAt: fresh.dataUpdatedAt,
      dataAgeSec: fresh.dataAgeSec,
      stale: fresh.stale,
      staleThresholdSec: fresh.staleThresholdSec,
      tls: { enabled: this.tlsEnabled },
      modelUsage: this.monthlyUsage(viewer)
    };
  }

  // ---------- 快照（WebSocket 全量同步 & 变更检测） ----------
  async snapshot(viewer) {
    const overview = await this.overview(viewer);
    const agents = await this.agents(viewer);
    const tasks = await this.tasks({ page: 1, pageSize: 100 }, viewer);
    // 快照包含全部可见任务（上限 500），超过时如实标注
    let allTasks = tasks.items;
    if (tasks.total > tasks.pageSize) {
      const st = this._readCore();
      const visible = this._visibleTasks(st, viewer);
      const now = Date.now();
      allTasks = this._sortTasks(visible, 'updatedAt').slice(0, 500).map(t => this._taskView(t, now));
    }
    const system = await this.system(viewer);
    return {
      serverTime: Date.now(),
      overview: overview,
      agents: agents.items,
      agentCounts: agents.counts,
      tasks: { items: allTasks, total: tasks.total, counts: tasks.counts, truncated: tasks.total > allTasks.length },
      system: system
    };
  }

  /** 去掉易变字段后的状态指纹（用于变更检测） */
  static fingerprintOf(snap) {
    const stripAgent = a => {
      const c = Object.assign({}, a);
      delete c.currentTask; // 含 elapsedSec
      return c;
    };
    const stripTask = t => {
      const c = Object.assign({}, t);
      delete c.elapsedSec;
      return c;
    };
    const o = snap.overview;
    return JSON.stringify({
      farm: o.farm, dispatch: { running: o.dispatch.running, source: o.dispatch.source, heartbeatAt: o.dispatch.heartbeatAt },
      agents: o.agents, tasks: o.tasks, dataUpdatedAt: o.dataUpdatedAt, stale: o.stale,
      agentList: snap.agents.map(stripAgent),
      taskList: snap.tasks.items.map(stripTask)
    });
  }
}

module.exports = { MonitorStore, stageInfo, hydrateRuntime, memberStats, truncate, startOfToday, TEXT_EXTS };

// IPC 注册层：渲染进程与主进程之间的全部接口
//
// 约定：
//   1. 所有文件操作经由 src/core/bridge.js，渲染进程不得直接碰文件系统
//   2. 所有数据写操作统一走 project.js / config.js，日志统一走 logger.js
//   3. 返回值统一为 { ok, ... } 或 { ok:false, error }，错误一律给中文可读信息
'use strict';

const { ipcMain, shell, dialog, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const config = require('./core/config');
const memberRegistry = require('./core/member-registry');
const statusDict = require('./core/status-dict');
const paths = require('./paths');
const logger = require('./core/logger');
const members = require('./core/members');
const tasks = require('./core/tasks');
const results = require('./core/results');
const bridge = require('./core/bridge');
const mcpMod = require('./core/mcp');
const agentsMod = require('./core/agents');
const modelsMod = require('./core/models');
const schedulerMod = require('./core/scheduler');
const platformsMod = require('./core/platforms');
const workspacesMod = require('./core/workspaces');
const templatesMod = require('./core/templates');
const routerMod = require('./core/router');
const raceMod = require('./core/race');
const annotationsMod = require('./core/annotations');
const taskWorkdirMod = require('./core/task-workdir');
const netGuard = require('./core/net-guard');
const workflow = require('./core/workflow');
const cloudMod = require('./core/cloud');
const { buildDispatchPreview } = require('./core/dispatch-preview');
const tierRoutingMod = require('./core/task-tier-routing');
const executorGeminiMod = require('./core/executor-gemini');
const providerPanelMod = require('./core/provider-panel');
const agyDirectMod = require('./core/agy-direct');
let providerRefreshHandle = null;
const { ExecutorManager } = require('./core/executor-manager');
const ai = require('./core/ai');
const project = require('./project');
const appMain = require('./main');

/** 中央 IPC 包装：fail-closed，必须来自主窗口本地 index.html（或仅 naiwa:* 来自独立悬浮窗 naiwa-float.html） */
function isTrustedIpcEvent(event, channel) {
  if (!event || !event.senderFrame || !event.senderFrame.url) return false;
  const norm = String(event.senderFrame.url).split('#')[0].split('?')[0].toLowerCase();
  const mainUrl = pathToFileURL(path.join(appMain.ROOT, 'index.html')).href.toLowerCase();
  const floatUrl = pathToFileURL(path.join(appMain.ROOT, 'naiwa-float.html')).href.toLowerCase();
  const allowFloat = String(channel || '').startsWith('naiwa:');
  if (allowFloat && norm === floatUrl) {
    if (appMain.naiwaWin && !appMain.naiwaWin.isDestroyed()) {
      return event.sender === appMain.naiwaWin.webContents;
    }
    return true;
  }
  if (appMain.win && !appMain.win.isDestroyed()) {
    if (!event.sender || event.sender !== appMain.win.webContents) return false;
  }
  return norm === mainUrl;
}

/** 统一校验成员连接配置（member:create / member:update / members:save 共用） */
function validateMemberConnection(conn, memberName) {
  const c = conn || {};
  const mode = c.mode === 'api' ? 'api' : 'manual';
  if (c.url) {
    if (mode === 'api') {
      const uv = netGuard.validateApiUrl(c.url, { allowLocalHttp: c.allowLocalHttp === true, requireLocalOptIn: true });
      if (!uv.ok) return { ok: false, error: `成员 ${memberName} 接口地址无效：${uv.error}` };
    } else {
      const wv = netGuard.validateExternalHttpsUrl(c.url);
      if (!wv.ok) return { ok: false, error: `成员 ${memberName} 网页入口地址无效：${wv.error}` };
    }
  }
  if (c.env) {
    const ev = netGuard.validateApiKeyEnv(c.env, c.providerId || '');
    if (!ev.ok) return { ok: false, error: `成员 ${memberName} 环境变量无效：${ev.error}` };
  }
  if (c.url && mode === 'api') {
    const hv = netGuard.validateProviderHost(c.url, c.providerId || '', c.env || '', { allowCustomHost: c.allowCustomHost === true });
    if (!hv.ok) return { ok: false, error: `成员 ${memberName} 接口域名不匹配：${hv.error}` };
  }
  if (c.client) {
    const cv = bridge.validateClientExePath(c.client);
    if (!cv.ok) return { ok: false, error: `成员 ${memberName} 客户端路径无效：${cv.error}` };
  }
  return { ok: true };
}

const rawIpcHandle = ipcMain.handle.bind(ipcMain);
const ipc = {
  handle(channel, fn) {
    return rawIpcHandle(channel, (event, ...args) => {
      if (!isTrustedIpcEvent(event, channel)) {
        return { ok: false, error: 'IPC 调用来源未授权' };
      }
      return fn(event, ...args);
    });
  }
};

/** 当前项目 ID（界面切换项目时更新） */
let currentProjectId = null;
/** 项目数据缓存：保证「改对象 → 存盘」作用于同一份数据 */
let projectsCache = null;
/** 桌面端执行器子进程管理器 */
const executorManager = new ExecutorManager();

/** 取当前项目对象（带缓存，优先读取持久化的 currentProjectId，回退到首个未归档项目） */
function currentProject() {
  if (!projectsCache) projectsCache = project.loadProjects();
  const list = Array.isArray(projectsCache.projects) ? projectsCache.projects : [];
  if (!currentProjectId && projectsCache.currentProjectId) {
    currentProjectId = projectsCache.currentProjectId;
  }
  if (currentProjectId) {
    const hit = list.find(p => p.id === currentProjectId);
    if (hit) return hit;
  }
  const firstActive = list.find(p => !p.archived) || null;
  currentProjectId = firstActive ? firstActive.id : null;
  return firstActive;
}

/** 校验当前项目存在且未归档（已归档项目为只读，拒绝写入类操作） */
function assertProjectWritable(proj) {
  if (!proj) return { ok: false, error: '没有当前项目，请先新建或选择项目' };
  if (proj.archived === true) return { ok: false, error: '已归档项目为只读，请先恢复后再操作' };
  return { ok: true };
}

/** 取项目数据（带缓存） */
function currentProjects() {
  if (!projectsCache) projectsCache = project.loadProjects();
  return projectsCache;
}

/** 保存项目数据（写缓存的那一份，保证修改被持久化） */
function saveProjects() {
  if (!projectsCache) projectsCache = project.loadProjects();
  project.saveProjects(projectsCache);
}

// ============ 协作闭环：派发台账、工作区视图过滤与工作流视图 ============
//
// 身份口径说明：
//   桌面端 IPC 属于单操作者本机可信模型（调用来源由 isTrustedIpcEvent 校验主窗口本地 index.html）。
//   payload 中的 viewer / viewerRole / viewerWorkspace 仅用于本地 UI 视图过滤与派发规则提示，
//   不构成多用户安全鉴权；真实的多成员工作区隔离由云端队列服务的 Bearer 令牌强制执行。

function ledgerFile() {
  return path.join(paths.context().userDataDir, 'dispatch-ledger.json');
}

function loadDispatchLedger() {
  return workflow.loadLedger(ledgerFile());
}

function saveDispatchLedger(ledger) {
  workflow.saveLedger(ledgerFile(), ledger);
}

function safeLoadLedger() {
  try {
    return { ok: true, ledger: loadDispatchLedger() };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function safeSaveLedger(ledger) {
  try {
    saveDispatchLedger(ledger);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

/** 分配单调递增且不复用的任务 ID（结合当前任务、持久化 lastTaskSeq 与派发台账历史） */
function allocateTaskId(proj) {
  const ledgerIds = [];
  const lr = safeLoadLedger();
  if (lr.ok && lr.ledger && Array.isArray(lr.ledger.entries)) {
    for (const e of lr.ledger.entries) {
      if (e && e.projectId === proj.id && e.taskId) ledgerIds.push(e.taskId);
    }
  }
  const prevSeq = Number(proj.lastTaskSeq) || 0;
  const id = tasks.nextTaskId(proj.tasks || [], { lastSeq: prevSeq, extraIds: ledgerIds });
  proj.lastTaskSeq = Math.max(prevSeq, tasks.parseTaskSeq(id));
  return id;
}

function closeDispatch(projectId, taskId, status, extra) {
  const loaded = safeLoadLedger();
  if (!loaded.ok) return loaded;
  if (workflow.closeActive(loaded.ledger, projectId, taskId, status, extra)) {
    return safeSaveLedger(loaded.ledger);
  }
  return { ok: true };
}

/** 仅用于本地 UI 视图过滤（非安全鉴权；真隔离在云端队列令牌） */
function resolveViewerFromPayload(payload) {
  const p = payload || {};
  const raw = p.viewer || ((p.viewerRole || p.viewerWorkspace) ? {
    accessRole: p.viewerRole || 'member',
    workspace: p.viewerWorkspace
  } : null);
  if (!raw) return { ok: true, viewer: null };
  const rawWs = raw.workspace;
  if (rawWs !== undefined && rawWs !== null && String(rawWs).trim() !== '') {
    const parsedWs = workspacesMod.parseWorkspaceStrict(rawWs);
    if (!parsedWs) return { ok: false, error: 'viewerWorkspace 无效，仅允许 engineering / accounting / shared' };
    return { ok: true, viewer: { accessRole: workspacesMod.normalizeAccessRole(raw.accessRole), workspace: parsedWs } };
  }
  return { ok: true, viewer: { accessRole: workspacesMod.normalizeAccessRole(raw.accessRole), workspace: 'shared' } };
}

/** 本地 UI 视图过滤校验（桌面端单操作者可信模型下不作多用户安全鉴权） */
function assertTaskWorkspaceAccess(task, payload) {
  const vr = resolveViewerFromPayload(payload);
  if (!vr.ok) return vr;
  if (!vr.viewer) return { ok: true, viewer: null };
  if (!workspacesMod.canAccessWorkspace(vr.viewer, (task && task.workspace) || 'shared')) {
    return { ok: false, error: '当前工作区视图无权操作该任务' };
  }
  return { ok: true, viewer: vr.viewer };
}

/** 按当前视图角色检查 review 档位派发上限（prompt / mark / dispatch 三路统一校验） */
function assertReviewTierAllowed(task, viewer) {
  if (viewer && viewer.accessRole === 'member' && task && task.modelTier === 'review') {
    return { ok: false, error: '当前视图角色（member）不允许派发 review 档位任务' };
  }
  return { ok: true };
}

function clientExistsOf(m) {
  const c = (m && m.connection && m.connection.client) || '';
  if (!c) return false;
  try {
    return fs.existsSync(members.resolveClient(c));
  } catch (e) { return false; }
}

function execOptionsOf(m) {
  return {
    clientExists: clientExistsOf(m),
    appDir: paths.context().appDir,
    userDataDir: paths.context().userDataDir
  };
}

function buildWorkflowList(proj, ms, ledger) {
  if (!proj || !Array.isArray(proj.tasks)) return [];
  const l = ledger || loadDispatchLedger();
  const all = ms || project.loadMembers();
  return proj.tasks.map(t => {
    const m = all[t.owner] || null;
    const active = workflow.activeEntry(l, proj.id, t.id);
    return workflow.workflowView(t, proj, m, {
      activeDispatch: active,
      validation: tasks.validateForDispatch(t, t.owner),
      depPending: tasks.dependenciesReady(t, proj.tasks).pending,
      deliverable: results.checkDeliverable(t),
      clientExists: clientExistsOf(m),
      appDir: paths.context().appDir,
      userDataDir: paths.context().userDataDir
    });
  });
}

function handoffOptionsOf(proj, task, memberName, ms, ledger, requestedMode) {
  const m = (ms || project.loadMembers())[memberName] || null;
  const l = ledger || loadDispatchLedger();
  const exec = workflow.resolveExecMode(task, m, requestedMode, execOptionsOf(m));
  const dependencies = Array.isArray(task.dependsOn) ? task.dependsOn : [];
  const upstreamTasks = dependencies.map(id => tasks.findTask(proj, id)).filter(Boolean).map(dep => {
    const entry = workflow.latestEntry(l, proj.id, dep.id);
    if (entry?.status !== workflow.LEDGER.DONE || entry.reviewVerdict !== results.REVIEW.APPROVED) return dep;
    return Object.assign({}, dep, {
      output: dep.output || entry.resultFile,
      lastResult: entry.resultPreview || dep.lastResult
    });
  });
  return {
    upstreamTasks,
    previousResults: workflow.priorResults(l, proj.id, task.id, 3),
    execMode: exec.mode
  };
}

/** 广播给渲染进程 */
function broadcast(channel, payload) {
  const w = appMain.win;
  if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
}

/** 统一错误响应 */
function fail(msg) { return { ok: false, error: msg }; }

/** 成员名称合法性：非空、≤40 字、不能以 _ 开头（保留给内部字段）、不含路径/控制字符 */
function validateMemberName(raw) {
  const name = String(raw == null ? '' : raw).trim();
  if (!name) return { ok: false, error: 'Agent 名称不能为空' };
  if (name.length > 40) return { ok: false, error: 'Agent 名称不能超过 40 个字符' };
  if (name.charAt(0) === '_') return { ok: false, error: 'Agent 名称不能以下划线开头' };
  if (/[\u0000-\u001f\u007f\\/:*?"<>|]/.test(name)) return { ok: false, error: 'Agent 名称不能包含路径或特殊字符' };
  return { ok: true, name };
}

/** 将表单里的连接字段整理为成员连接结构（选模型服务商时自动补全缺失的地址/模型/密钥变量名） */
function mergeConnection(base, input) {
  const b = base || {};
  const i = input || {};
  const c = {
    mode: (i.mode || b.mode || 'manual') === 'api' ? 'api' : 'manual',
    access: b.access,
    conn: b.conn,
    source: b.source,
    detail: b.detail,
    client: i.client !== undefined ? String(i.client || '').trim() : (b.client || ''),
    url: i.url !== undefined ? String(i.url || '').trim() : (b.url || ''),
    model: i.model !== undefined ? String(i.model || '').trim() : (b.model || ''),
    env: i.env !== undefined ? String(i.env || '').trim() : (b.env || ''),
    providerId: i.providerId !== undefined ? String(i.providerId || '').trim() : (b.providerId || ''),
    allowLocalHttp: i.allowLocalHttp !== undefined ? i.allowLocalHttp === true : (b.allowLocalHttp === true),
    allowCustomHost: i.allowCustomHost !== undefined ? i.allowCustomHost === true : (b.allowCustomHost === true)
  };
  if (c.providerId) {
    const ctx = paths.context();
    const loaded = modelsMod.loadModels(ctx.userDataDir, appMain.ROOT);
    const pr = modelsMod.findProvider(loaded.registry, c.providerId);
    if (pr) {
      if (!c.url) c.url = pr.baseUrl || '';
      if (!c.model) c.model = pr.defaultModel || '';
      if (!c.env) c.env = pr.apiKeyEnv || '';
      if (i.allowLocalHttp === undefined && pr.allowLocalHttp === true) c.allowLocalHttp = true;
      if (i.allowCustomHost === undefined && pr.allowCustomHost === true) c.allowCustomHost = true;
    }
  }
  return c;
}

/** 清洗自定义头像：只允许内置相对路径或受限大小的 data:image，不允许任意 URL/路径穿越 */
function sanitizeAvatar(raw) {
  const v = String(raw == null ? '' : raw).trim();
  if (!v) return '';
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v)) {
    return v.length <= 420000 ? v : '';
  }
  if (/^[A-Za-z0-9_-][A-Za-z0-9_./-]*$/.test(v) && v.indexOf('..') < 0 && !/^\//.test(v)) return v;
  return '';
}

/** 成员视图（自动附带最新运行态与统计） */
function memberViewOf(name, ms) {
  const ps = currentProjects();
  hydrateRuntime(ps, ms);
  const stats = memberStats(ps);
  const current = currentProject();
  const records = results.recordsByOwner((current && current.tasks) || []);
  return members.memberView(name, ms[name], {
    taskHistory: logger.taskHistoryByMember(),
    records: records[name] || [],
    stats: stats
  });
}

/** 是否为默认成员配置中预置的 Agent（用于删除/改名后的墓碑记录） */
function isDefaultMember(name) {
  const seed = config.readJSON(path.join(appMain.ROOT, 'config', 'members.default.json'), {});
  return Object.prototype.hasOwnProperty.call(seed, name) && name.charAt(0) !== '_';
}

/**
 * 用任务级持久状态回填成员运行态。
 * 应用重启后内存态为空，若不回填，成员卡片会全部显示「空闲」，
 * 与任务清单里的「等待交接 / 等待人工确认」不一致。
 * 规则：取该成员最近更新的一条任务；若它仍在进行中（等待交接/运行中/等待人工确认/失败）则回填，
 * 否则保持空闲。内存态里已有当前任务的成员不覆盖（内存态更新）。
 */
function hydrateRuntime(ps, ms, currentProj) {
  const active = [config.TASK.HANDOFF, config.TASK.RUNNING, config.TASK.CONFIRM, config.TASK.FAILED];
  const scopeProjects = currentProj ? [currentProj] : ((ps && ps.projects) || []);
  for (const name of Object.keys(ms)) {
    const r = members.rt(name);
    if (r.taskId && currentProj && !tasks.findTask(currentProj, r.taskId)) {
      r.taskId = null; r.taskTitle = ''; r.status = config.TASK.IDLE; r.startedAt = null; r.log = '';
    }
    if (r.taskId) continue;
    let latest = null;
    for (const p of scopeProjects) {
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

/**
 * 按成员汇总任务统计：已完成数量、最近执行时间（传入 currentProj 时仅统计当前项目）。
 */
function memberStats(ps, currentProj) {
  const map = {};
  const scopeProjects = currentProj ? [currentProj] : ((ps && ps.projects) || []);
  for (const p of scopeProjects) {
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

// ============ 接入通道探测 ============

/**
 * 探测全部成员的接入通道。
 * 探测结果写回成员配置，但不改变「已收到的执行反馈」类运行态。
 */
async function probeAll() {
  const ms = project.loadMembers();
  const names = Object.keys(ms);

  // WorkBuddy 走官方 CLI 通道（真实探测；停用成员跳过）
  if (ms['WorkBuddy'] && ms['WorkBuddy'].enabled !== false) {
    const wb = await members.probeWorkBuddy(ms['WorkBuddy'].connection.client);
    ms['WorkBuddy'].connection.conn = wb.conn;
    ms['WorkBuddy'].connection.source = wb.source;
    ms['WorkBuddy'].connection.detail = wb.detail;
    // 探测到 CLI 但未授权时仍是手动交接；只有真实可派发才算官方接口
    ms['WorkBuddy'].connection.access = wb.conn === config.CONN.OK
      ? config.ACCESS.API : config.ACCESS.MANUAL;
  }

  // 其余启用成员按配置判定（停用成员跳过）
  for (const n of names) {
    if (n === 'WorkBuddy') continue;
    if (ms[n].enabled === false) continue;
    ms[n].connection = members.classifyMember(ms[n]);
  }
  project.saveMembers(ms);
  broadcast('probe:done', null);
  logger.record('接入探测', '已完成启用成员的通道探测',
    { level: logger.LEVEL.INFO });
  // 启动时及每 6 小时异步刷新模型供应商实时缓存（不阻塞界面）
  if (!providerRefreshHandle && paths.context().userDataDir) {
    try {
      providerRefreshHandle = providerPanelMod.startPeriodicRefresh({
        userDataDir: paths.context().userDataDir,
        safeStorage,
        appDir: appMain.ROOT,
        onRefreshed: () => broadcast('providerPanel:updated', null)
      });
    } catch (e) { /* 刷新失败仅记录在面板状态内 */ }
  }
  return true;
}

// ============ 数据读取 ============

ipc.handle('data:load', (e, payload) => {
  const vr = resolveViewerFromPayload(payload);
  if (!vr.ok) return fail(vr.error);
  const ms = project.loadMembers();
  const ps = (projectsCache = projectsCache || project.loadProjects());
  const mcp = mcpMod.load(paths.context().files.mcp);

  // 任务状态中文化（兼容英文旧值）
  for (const p of ps.projects || []) {
    for (const t of p.tasks || []) t.status = config.zhStatus(t.status);
  }

  const history = logger.taskHistoryByMember();
  const current = currentProject();
  hydrateRuntime(ps, ms, current);
  const records = results.recordsByOwner(
    (current && current.tasks) || []
  );
  const stats = memberStats(ps, current);
  const firstProjId = (ps.projects && ps.projects[0] && ps.projects[0].id) || '';
  const allEv = logger.allEvents();
  const projectHistory = current
    ? allEv.filter(ev => ev.projectId === current.id || (!ev.projectId && current.id === firstProjId))
    : [];

  const list = Object.keys(ms).map(n =>
    members.memberView(n, ms[n], { taskHistory: history, records: records[n] || [], stats: stats }));

  let workflowList = [];
  let ledgerError = '';
  if (current) {
    const lr = safeLoadLedger();
    if (lr.ok) {
      workflowList = buildWorkflowList(current, ms, lr.ledger);
      if (vr.viewer && vr.viewer.accessRole !== 'admin') {
        workflowList = workflowList.filter(w => {
          const t = tasks.findTask(current, w.taskId);
          return t && workspacesMod.canAccessWorkspace(vr.viewer, t.workspace || 'shared');
        });
      }
    } else {
      ledgerError = lr.error;
    }
  }

  return {
    members: list,
    adapters: buildAdapters(),
    projects: ps,
    history: projectHistory,
    agents: ms,
    mcp: mcp,
    access: config.ACCESS,
    conn: config.CONN,
    connSource: config.CONN_SOURCE,
    task: config.TASK,
    memberType: config.MEMBER_TYPE,
    agentState: config.AGENT_STATE,
    permission: config.PERMISSION,
    permissionScope: config.PERMISSION_SCOPE,
    scheduler: schedulerMod.loadScheduler(paths.context().userDataDir, appMain.ROOT).settings,
    platforms: platformsMod.loadPlatforms(paths.context().userDataDir, appMain.ROOT).adapters,
    workflow: workflowList,
    ledgerError: ledgerError,
    currentProjectId: current ? current.id : null,
    projectArchived: !!(current && current.archived === true),
    projectDisabledMembers: current && Array.isArray(current.disabledMembers) ? current.disabledMembers : []
  };
});

/** 协作闭环状态（单操作者桌面 IPC；viewer 仅作本地 UI 工作区视图过滤） */
ipc.handle('workflow:get', (e, payload) => {
  const proj = currentProject();
  if (!proj) return fail('没有当前项目');
  const vr = resolveViewerFromPayload(payload);
  if (!vr.ok) return fail(vr.error);
  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const ledger = lr.ledger;
  let list = buildWorkflowList(proj, project.loadMembers(), ledger);
  const taskId = payload && payload.taskId;
  if (taskId) list = list.filter(x => x.taskId === taskId);
  if (vr.viewer && vr.viewer.accessRole !== 'admin') {
    list = list.filter(w => {
      const t = tasks.findTask(proj, w.taskId);
      return t && workspacesMod.canAccessWorkspace(vr.viewer, t.workspace || 'shared');
    });
  }
  const activeDispatches = ledger.entries.filter(x => {
    if (x.projectId !== proj.id) return false;
    if (!workflow.IN_FLIGHT.includes(x.status)) return false;
    if (!vr.viewer || vr.viewer.accessRole === 'admin') return true;
    const t = tasks.findTask(proj, x.taskId);
    return t && workspacesMod.canAccessWorkspace(vr.viewer, t.workspace || 'shared');
  });
  return { ok: true, items: list, activeDispatches };
});

// ============ 接入探测 ============

ipc.handle('probe:all', async () => {
  await probeAll();
  return { ok: true };
});

// ============ 配置写入 ============

ipc.handle('members:save', (e, m) => {
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    return fail('成员配置必须是对象');
  }
  const clean = {};
  for (const key of Object.keys(m)) {
    if (key.charAt(0) === '_') continue;
    const raw = m[key];
    if (!raw || typeof raw !== 'object') return fail('成员条目格式无效：' + key);
    const vn = validateMemberName(raw.name || key);
    if (!vn.ok) return fail(vn.error);
    const secCheck = memberRegistry.assertNoSecretsInMember(raw, vn.name);
    if (!secCheck.ok) return fail(secCheck.error);
    const conn = raw.connection || {};
    const urlVal = conn.url !== undefined ? conn.url : raw.url;
    const modeVal = conn.mode !== undefined ? conn.mode : raw.mode;
    const envVal = conn.env !== undefined ? conn.env : raw.env;
    const clientVal = conn.client !== undefined ? conn.client : raw.client;
    const vc = validateMemberConnection({
      mode: modeVal,
      url: urlVal,
      env: envVal,
      client: clientVal,
      providerId: conn.providerId || raw.providerId || '',
      allowLocalHttp: conn.allowLocalHttp === true || raw.allowLocalHttp === true,
      allowCustomHost: conn.allowCustomHost === true || raw.allowCustomHost === true
    }, vn.name);
    if (!vc.ok) return fail(vc.error);
    clean[vn.name] = config.normalizeMember(Object.assign({}, raw, {
      name: vn.name,
      avatar: sanitizeAvatar(raw.avatar)
    }), vn.name);
  }
  const idCheck = config.validateUniqueMemberIds(clean);
  if (!idCheck.ok) return fail('成员 ID 重复：' + idCheck.duplicates.map(d => d.id).join(', '));
  const prevMembers = project.loadMembers();
  const immRaw = memberRegistry.assertImmutableMemberIds(prevMembers, m);
  if (!immRaw.ok) return fail(immRaw.error);
  const immClean = memberRegistry.assertImmutableMemberIds(prevMembers, clean);
  if (!immClean.ok) return fail(immClean.error);
  try {
    project.saveMembers(clean);
  } catch (err) {
    return fail(err && err.message ? err.message : '成员保存失败');
  }
  logger.record('保存成员配置', '共 ' + Object.keys(clean).length + ' 名成员',
    { level: logger.LEVEL.ACTION });
  return { ok: true };
});

/** 新增 Agent（名称/ID 唯一，数量不固定为 6） */
ipc.handle('member:create', (e, spec) => {
  const s = spec || {};
  const vn = validateMemberName(s.name);
  if (!vn.ok) return fail(vn.error);
  const ms = project.loadMembers();
  if (ms[vn.name]) return fail('已存在同名 Agent：' + vn.name);
  const secCheck = memberRegistry.assertNoSecretsInMember(s, vn.name);
  if (!secCheck.ok) return fail(secCheck.error);
  const rawIdInput = String(s.memberId || s.id || '').trim();
  const id = rawIdInput ? memberRegistry.normalizeMemberId(rawIdInput) : ('agent_' + Date.now().toString(36));
  if (!id) return fail('Agent memberId 仅支持字母、数字、点、下划线和连字符（1-48 位）');
  if (Object.values(ms).some(x => String(x.memberId || x.id || '').toLowerCase() === id.toLowerCase())) {
    return fail('Agent memberId 已存在：' + id);
  }

  const conn = mergeConnection({
    mode: 'manual', access: config.ACCESS.MANUAL, conn: config.CONN.UNVERIFIED,
    source: config.CONN_SOURCE.MANUAL, detail: ''
  }, s.connection || {});
  const vc = validateMemberConnection(conn, vn.name);
  if (!vc.ok) return fail(vc.error);
  const raw = Object.assign({}, s, {
    name: vn.name,
    displayName: vn.name,
    memberId: id,
    id: id,
    avatar: sanitizeAvatar(s.avatar),
    enabled: s.enabled !== false && s.enabled !== 'false',
    role: s.role || s.duty || '',
    duty: s.duty || s.role || '',
    platform: s.platform || '',
    schedulingPriority: s.schedulingPriority,
    maxConcurrency: s.maxConcurrency,
    costLimit: s.costLimit,
    specialties: Array.isArray(s.specialties) ? s.specialties : [],
    taskTypes: Array.isArray(s.taskTypes) ? s.taskTypes : [],
    connection: conn
  });
  const m = config.normalizeMember(raw, vn.name);
  m.connection = members.classifyMember(m);
  ms[vn.name] = m;
  project.saveMembers(ms);
  logger.record('新增 Agent', vn.name + '（' + id + '）', { member: vn.name, level: logger.LEVEL.ACTION });
  return { ok: true, name: vn.name, id: id, member: memberViewOf(vn.name, ms) };
});

/** 编辑 Agent（支持改名、头像、角色、连接方式、模型服务商、任务分配规则等） */
ipc.handle('member:update', (e, payload) => {
  const { name, patch } = payload || {};
  const p = patch || {};
  const ms = project.loadMembers();
  const cur = ms[name];
  if (!cur) return fail('成员不存在：' + name);
  const secCheck = memberRegistry.assertNoSecretsInMember(p, p.name || name);
  if (!secCheck.ok) return fail(secCheck.error);
  const immutableMemberId = memberRegistry.deriveMemberId(cur, name);
  const requestedId = p.memberId !== undefined ? memberRegistry.normalizeMemberId(p.memberId)
    : (p.id !== undefined && String(p.id || '').trim() ? memberRegistry.normalizeMemberId(p.id) : '');
  if (p.memberId !== undefined && String(p.memberId || '').trim() && requestedId !== immutableMemberId) {
    return fail(`memberId 一经创建不可修改（当前为 ${immutableMemberId}）`);
  }
  const vn = validateMemberName(p.displayName !== undefined ? p.displayName : (p.name !== undefined ? p.name : name));
  if (!vn.ok) return fail(vn.error);
  const newName = vn.name;
  let deleted = project.loadDeletedMembers();

  if (newName !== name) {
    if (ms[newName]) return fail('已存在同名 Agent：' + newName);
    // 改名：保留不可变 memberId，旧名写入 legacyNames；任务负责人与运行态一并迁移；旧名记墓碑防默认配置补回
    cur.legacyNames = memberRegistry.recordRenameLegacyName(cur, name, newName);
    for (const proj of currentProjects().projects || []) {
      for (const t of proj.tasks || []) {
        if (t.owner === name) t.owner = newName;
      }
    }
    saveProjects();
    members.renameRuntime(name, newName);
    delete ms[name];
    if (isDefaultMember(name) && !deleted.includes(name)) deleted.push(name);
    deleted = deleted.filter(n => n !== newName);
    cur.name = newName;
    cur.displayName = newName;
    cur.memberId = immutableMemberId;
    cur.id = immutableMemberId;
    ms[newName] = cur;
  }
  const target = ms[newName];
  const arrays = ['capabilities', 'specialties', 'taskTypes', 'suitableFor', 'notSuitableFor', 'tools', 'deliverables'];
  for (const k of ['type', 'role', 'duty', 'permission', 'platform']) {
    if (p[k] !== undefined) target[k] = String(p[k] == null ? '' : p[k]).trim();
  }
  if (p.enabled !== undefined) {
    target.enabled = (p.enabled === true || p.enabled === 'true');
  }
  for (const k of ['schedulingPriority', 'maxConcurrency']) {
    if (p[k] !== undefined) target[k] = p[k];
  }
  if (p.costLimit !== undefined) target.costLimit = config.normalizeCostLimit(p.costLimit);
  if (p.role !== undefined && p.duty === undefined) target.duty = p.role || '';
  if (p.duty !== undefined && p.role === undefined) target.role = p.duty || '';
  for (const k of arrays) {
    if (Array.isArray(p[k])) target[k] = p[k].map(String).map(x => x.trim()).filter(Boolean);
  }
  if (p.id !== undefined) {
    const nid = memberRegistry.normalizeMemberId(p.id);
    if (nid && nid !== immutableMemberId) {
      return fail(`memberId 一经创建不可修改（当前为 ${immutableMemberId}）`);
    }
  }
  target.memberId = immutableMemberId;
  target.id = immutableMemberId;
  target.displayName = newName;
  if (p.avatar !== undefined) target.avatar = sanitizeAvatar(p.avatar);
  if (p.connection !== undefined) {
    const mergedConn = mergeConnection(target.connection, p.connection);
    const vc = validateMemberConnection(mergedConn, newName);
    if (!vc.ok) return fail(vc.error);
    target.connection = mergedConn;
  }
  if (p.mode !== undefined && (!p.connection || p.connection.mode === undefined)) {
    target.connection.mode = p.mode === 'api' ? 'api' : 'manual';
  }
  const normalized = config.normalizeMember(target, newName);
  normalized.name = newName;
  // 接入方式与连接状态始终由配置重新推导，不手工指定
  normalized.connection = members.classifyMember(normalized, normalized.connection);
  // 保留运行时证据但清空过期的探测详情？classifyMember 会按配置重算，不伪造可用。
  ms[newName] = normalized;
  project.saveMembers(ms, deleted);
  logger.record('编辑 Agent', newName + (newName !== name ? '（原名 ' + name + '）' : ''),
    { member: newName, level: logger.LEVEL.ACTION });
  return { ok: true, name: newName, renamed: newName !== name, member: memberViewOf(newName, ms) };
});

/** 删除 Agent（进行中任务需先处理；默认 Agent 删除后不会被升级逻辑补回） */
ipc.handle('member:delete', (e, payload) => {
  const name = String((payload && payload.name) || '');
  const ms = project.loadMembers();
  if (!ms[name]) return fail('成员不存在：' + name);
  const active = [];
  for (const proj of currentProjects().projects || []) {
    for (const t of proj.tasks || []) {
      if (t.owner === name && ['等待交接', '运行中', '等待人工确认'].includes(config.zhStatus(t.status))) {
        active.push(t.id);
      }
    }
  }
  if (active.length) return fail('该 Agent 还有进行中的任务（' + active.join('、') + '），请先完成、取消或改派后再删除');
  delete ms[name];
  members.clearRuntime(name);
  let deleted = project.loadDeletedMembers();
  if (!deleted.includes(name)) deleted.push(name);
  project.saveMembers(ms, deleted);
  logger.record('删除 Agent', name, { member: name, level: logger.LEVEL.ACTION });
  return { ok: true, name: name };
});

/** 选择本地图片作为自定义头像（仅读取图片为 data URL，不复制/不改写源文件） */
ipc.handle('member:pickAvatar', async () => {
  try {
    const r = await dialog.showOpenDialog(appMain.win || null, {
      title: '选择 Agent 头像',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
    });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
    const file = r.filePaths[0];
    const st = fs.statSync(file);
    if (st.size > 300 * 1024) return fail('头像图片不能超过 300 KB（请先压缩）');
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    if (!['png', 'jpeg', 'webp', 'gif'].includes(mime)) return fail('仅支持 PNG / JPG / WEBP / GIF 图片');
    const dataUrl = 'data:image/' + mime + ';base64,' + fs.readFileSync(file).toString('base64');
    return { ok: true, dataUrl: dataUrl, name: path.basename(file) };
  } catch (err) {
    return fail('选择头像失败：' + String(err.message || err).slice(0, 120));
  }
});

ipc.handle('projects:save', (e, p) => {
  if (!p || typeof p !== 'object' || !Array.isArray(p.projects)) {
    return fail('项目配置格式无效');
  }
  const base = paths.context().baseDir;
  const cleanProjects = [];
  for (const raw of p.projects) {
    if (!raw || typeof raw !== 'object') return fail('存在无效的项目条目');
    const vn = project.validateProjectName(raw.name);
    if (!vn.ok) return fail(vn.error);
    for (const dk of ['root', 'sourceDir', 'outputDir', 'handoffDir', 'pendingDir']) {
      if (!String(raw[dk] || '').trim()) {
        return fail(`项目 ${vn.name} 缺少必填目录：${dk}`);
      }
    }
    const dirCheck = project.assertProjectDirsSafe(raw, base);
    if (!dirCheck.ok) return fail(`项目 ${vn.name} 目录校验失败：${dirCheck.errors.join('；')}`);
    const cleanTasks = [];
    for (const t of (Array.isArray(raw.tasks) ? raw.tasks : [])) {
      if (!t || typeof t !== 'object' || !t.id) continue;
      if (t.workspace !== undefined && t.workspace !== null && String(t.workspace).trim() !== '') {
        if (!workspacesMod.parseWorkspaceStrict(t.workspace)) {
          return fail(`任务 ${t.id} 的 workspace 无效：${String(t.workspace)}`);
        }
      }
      const baseTask = tasks.taskTemplate(String(t.id), String(t.owner || ''));
      tasks.applyPatch(baseTask, t);
      cleanTasks.push(baseTask);
    }
    let maxTaskSeq = Math.max(0, Number(raw.lastTaskSeq) || 0);
    for (const t of cleanTasks) {
      const seq = tasks.parseTaskSeq(t.id);
      if (seq > maxTaskSeq) maxTaskSeq = seq;
    }
    cleanProjects.push({
      id: String(raw.id || '').trim(),
      name: vn.name,
      root: raw.root || '',
      sourceDir: raw.sourceDir || '',
      outputDir: raw.outputDir || '',
      handoffDir: raw.handoffDir || '',
      pendingDir: raw.pendingDir || '',
      standards: Array.isArray(raw.standards) ? raw.standards.map(String) : [],
      description: String(raw.description || '').slice(0, 500),
      archived: raw.archived === true,
      archivedAt: raw.archived === true ? (raw.archivedAt || Date.now()) : null,
      disabledMembers: Array.isArray(raw.disabledMembers) ? raw.disabledMembers.map(String).filter(Boolean) : [],
      lastTaskSeq: maxTaskSeq,
      updatedAt: Number(raw.updatedAt) || Date.now(),
      tasks: cleanTasks
    });
  }
  const next = {
    currentProjectId: (projectsCache && projectsCache.currentProjectId) || p.currentProjectId || null,
    projects: cleanProjects
  };
  projectsCache = next;
  project.saveProjects(next);
  return { ok: true };
});

ipc.handle('mcp:save', (e, m) => {
  if (!m || typeof m !== 'object' || !Array.isArray(m.capabilities)) {
    return fail('MCP 配置格式无效');
  }
  const cleanCaps = [];
  for (const c of m.capabilities) {
    if (!c || typeof c !== 'object' || !c.id || !c.name) {
      return fail('MCP 能力条目缺少 id 或 name');
    }
    cleanCaps.push({
      id: String(c.id).trim().slice(0, 64),
      name: String(c.name).trim().slice(0, 80),
      impl: String(c.impl || '').trim().slice(0, 120),
      source: String(c.source || '').trim().slice(0, 80),
      scope: String(c.scope || '').trim().slice(0, 80),
      state: String(c.state || '待验证').trim().slice(0, 40)
    });
  }
  mcpMod.save(paths.context().files.mcp, { capabilities: cleanCaps });
  return { ok: true };
});

ipc.handle('project:select', (e, id) => {
  const ps = currentProjects();
  const proj = ps.projects.find(p => p.id === id);
  if (!proj) return fail('项目不存在');
  currentProjectId = id;
  ps.currentProjectId = id;
  project.saveProjects(ps);
  logger.record('切换项目', proj.name, { projectId: id, level: logger.LEVEL.ACTION });
  return { ok: true, projectId: id, archived: proj.archived === true };
});

ipc.handle('project:create', (e, spec) => {
  const r = project.createProject(spec);
  if (r.ok) {
    // 新建项目写盘后同步缓存，避免下一次 data:load 读到旧缓存
    projectsCache = project.loadProjects();
    currentProjectId = r.project.id;
  }
  return r;
});

ipc.handle('project:rename', (e, payload) => {
  const p = payload || {};
  const r = project.renameProject(p.projectId || currentProjectId, p.name);
  if (r.ok) projectsCache = project.loadProjects();
  return r;
});

ipc.handle('project:archive', (e, payload) => {
  const p = payload || {};
  const r = project.setProjectArchived(p.projectId || currentProjectId, p.archived === true);
  if (r.ok) {
    projectsCache = project.loadProjects();
    currentProjectId = r.currentProjectId;
  }
  return r;
});

ipc.handle('project:setMemberEnabled', (e, payload) => {
  const p = payload || {};
  const pid = p.projectId || (currentProject() && currentProject().id);
  const r = project.setProjectMemberEnabled(pid, p.member, p.enabled !== false);
  if (r.ok) projectsCache = project.loadProjects();
  return r;
});

ipc.handle('project:delete', (e, id) => {
  const r = project.deleteProject(id);
  if (r.ok) {
    projectsCache = project.loadProjects();
    if (currentProjectId === id) currentProjectId = null;
  }
  return r;
});

// ============ 任务操作 ============

ipc.handle('task:update', (e, payload) => {
  const { taskId, patch } = payload || {};
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在');
  // 服务端状态机校验：非法流转直接拒绝（含已取消）
  const TERMINAL_STATUSES = [config.TASK.DONE, config.TASK.FAILED, config.TASK.CANCELLED];
  let effectivePatch = patch;
  let ledgerForClose = null;
  if (patch && 'review' in patch && patch.review === results.REVIEW.APPROVED && task.review !== results.REVIEW.APPROVED) {
    return fail('审核确认必须经由 result:review 完成，禁止通过 task:update 直接设为已确认');
  }
  if (patch && 'status' in patch) {
    const from = config.zhStatus(task.status);
    const to = config.zhStatus(patch.status);
    if (from !== to && !tasks.canTransition(from, to)) {
      return fail('状态流转不合法：' + from + ' → ' + to);
    }
    if (to === config.TASK.DONE && task.review !== results.REVIEW.APPROVED) {
      return fail('任务尚未通过人工审核确认，禁止通过 task:update 直接置为已完成');
    }
    // 派发 / 开始执行前检查依赖：dependsOn 中的任务必须全部已完成
    if (to === config.TASK.HANDOFF || to === config.TASK.RUNNING) {
      const dep = tasks.dependenciesReady(task, proj.tasks || []);
      if (!dep.ok) return fail('依赖未就绪：' + dep.pending.join('、') + ' 需先完成');
    }
    if (to === config.TASK.DONE || to === config.TASK.FAILED || to === config.TASK.CANCELLED) {
      const lr = safeLoadLedger();
      if (!lr.ok) return fail(lr.error);
      ledgerForClose = lr.ledger;
    }
    // 离开终态（已完成/失败/已取消）时强制清除 review 状态，防止绕过人工复核直达已完成
    if (TERMINAL_STATUSES.includes(from) && !TERMINAL_STATUSES.includes(to)) {
      effectivePatch = Object.assign({}, effectivePatch, { review: results.REVIEW.PENDING });
    }
  }
  // 改派负责人时校验目标 Agent 存在、未停用、未命中不适合规则；有在途派发须走 task:transfer
  if (patch && patch.owner !== undefined && patch.owner !== task.owner) {
    const ms = project.loadMembers();
    const om = ms[patch.owner];
    if (!om) return fail('负责人不存在：' + patch.owner);
    if (om.enabled === false) return fail('该 Agent 已停用，无法接收任务：' + patch.owner);
    if (!project.isMemberEnabledInProject(proj, patch.owner)) return fail('该成员在当前项目中已停用，无法改派：' + patch.owner);
    const hit = members.assignmentRuleHit(om, [task.title || '', task.device || '', task.expect || '', task.basis || ''].join(' '));
    if (hit) return fail('任务分配规则拦截：该任务涉及「' + hit + '」，不适合改派给 ' + patch.owner);
    const lr = ledgerForClose ? { ok: true, ledger: ledgerForClose } : safeLoadLedger();
    if (!lr.ok) return fail(lr.error);
    const curSt = config.zhStatus(task.status);
    const isActive = [config.TASK.HANDOFF, config.TASK.RUNNING, config.TASK.CONFIRM].includes(curSt);
    if (workflow.activeEntry(lr.ledger, proj.id, taskId) || isActive) {
      return fail('该任务存在在途派发或待确认记录，请通过「转交任务（task:transfer）」改派负责人');
    }
  }
  if (patch && 'workspace' in patch) {
    const parsedWs = workspacesMod.parseWorkspaceStrict(patch.workspace);
    if (!parsedWs) return fail('workspace 无效，仅允许 engineering / accounting / shared');
    if (effectivePatch === patch) effectivePatch = Object.assign({}, patch, { workspace: parsedWs });
    else effectivePatch.workspace = parsedWs;
  }
  if (ledgerForClose && patch && 'status' in patch) {
    const to = config.zhStatus(patch.status);
    const closedStatus = to === config.TASK.DONE ? workflow.LEDGER.DONE
      : (to === config.TASK.FAILED ? workflow.LEDGER.FAILED : workflow.LEDGER.CANCELLED);
    if (workflow.closeActive(ledgerForClose, proj.id, taskId, closedStatus)) {
      const sr = safeSaveLedger(ledgerForClose);
      if (!sr.ok) return fail(sr.error);
    }
  }
  tasks.applyPatch(task, effectivePatch);
  saveProjects();
  logger.record('更新任务', taskId + '：' + Object.keys(effectivePatch || {}).join(','),
    { taskId, member: task.owner, workspace: task.workspace || '', level: logger.LEVEL.ACTION });
  return { ok: true, task };
});

// ============ 智能调度中心（规则引擎 + 调度配置） ============

/** 汇总当前调度上下文（成员、全部任务、本月 Token 用量、调度配置） */
function schedulerBundle() {
  const ctx = paths.context();
  const loaded = schedulerMod.loadScheduler(ctx.userDataDir, appMain.ROOT);
  const allMs = project.loadMembers();
  const proj = currentProject();
  const ms = {};
  for (const name of Object.keys(allMs)) {
    ms[name] = Object.assign({}, allMs[name], {
      enabled: allMs[name].enabled !== false && project.isMemberEnabledInProject(proj, name)
    });
  }
  const usage = modelsMod.usageSummary(ctx.userDataDir);
  const sc = schedulerMod.buildContext(ms, allTasksFlat(), usage, loaded.settings);
  return { loaded: loaded, ms: ms, ctx: sc, usage: usage };
}

ipc.handle('scheduler:get', () => {
  const b = schedulerBundle();
  return { ok: true, settings: b.loaded.settings, source: b.loaded.source, context: b.ctx };
});

ipc.handle('scheduler:save', (e, patch) => {
  const p = patch || {};
  const ctx = paths.context();
  const ms = project.loadMembers();
  const cur = schedulerMod.loadScheduler(ctx.userDataDir, appMain.ROOT).settings;
  if (p.coordinator !== undefined) {
    const c = String(p.coordinator || '').trim();
    if (c && !ms[c]) return fail('总调度官必须是已存在的 Agent：' + c);
  }
  if (p.parallelLimit !== undefined) {
    const n = Number(p.parallelLimit);
    if (!Number.isFinite(n) || n < 1 || n > 20) return fail('全局并行上限需在 1–20 之间');
  }
  const saved = schedulerMod.saveScheduler(ctx.userDataDir, {
    coordinator: p.coordinator !== undefined ? String(p.coordinator || '').trim() : cur.coordinator,
    parallelLimit: p.parallelLimit !== undefined ? Number(p.parallelLimit) : cur.parallelLimit,
    autoRecommend: p.autoRecommend !== undefined ? p.autoRecommend !== false : cur.autoRecommend
  }, appMain.ROOT);
  logger.record('保存调度配置', '总调度官=' + saved.settings.coordinator + ' · 并行上限=' + saved.settings.parallelLimit,
    { level: logger.LEVEL.ACTION });
  return { ok: true, settings: saved.settings, source: 'user' };
});

/** 规则推荐：返回可解释的打分与是否可参与调度（不自动写负责人） */
ipc.handle('scheduler:recommend', (e, payload) => {
  const p = payload || {};
  const b = schedulerBundle();
  const proj = currentProject();
  let task = p.task || null;
  if (!task && p.taskId && proj) task = tasks.findTask(proj, p.taskId);
  if (!task) return fail('缺少待推荐的任务');
  if (!task.status) task.status = config.TASK.IDLE;
  const results = schedulerMod.recommend(b.ms, task, b.ctx).map(r => {
    const m = b.ms[r.name] || {};
    return Object.assign({}, r, {
      role: m.role || m.duty || '',
      type: m.type || '',
      platform: m.platform || '',
      connection: m.connection && m.connection.access || config.ACCESS.NONE,
      priority: m.schedulingPriority || 5
    });
  });
  return { ok: true, settings: b.loaded.settings, results: results };
});

ipc.handle('platforms:list', () => {
  const ctx = paths.context();
  const loaded = platformsMod.loadPlatforms(ctx.userDataDir, appMain.ROOT);
  return { ok: true, source: loaded.source, adapters: loaded.adapters };
});

ipc.handle('platforms:add', (e, raw) => {
  const ctx = paths.context();
  const r = platformsMod.addPlatform(ctx.userDataDir, appMain.ROOT, raw);
  if (r.ok) logger.record('新增平台适配器配置', r.adapter.id + ' · ' + r.adapter.connectionType, { level: logger.LEVEL.ACTION });
  return r;
});

// ============ 任务拆解 / 转交 / 重试 / 结果汇总 ============

ipc.handle('task:split', (e, payload) => {
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const p = payload || {};
  const parent = tasks.findTask(proj, p.parentTaskId);
  if (!parent) return fail('父任务不存在：' + (p.parentTaskId || ''));
  const access = assertTaskWorkspaceAccess(parent, p);
  if (!access.ok) return fail(access.error);
  const rawSteps = Array.isArray(p.steps) ? p.steps : [];
  if (!rawSteps.length) return fail('至少填写一个子任务');
  if (rawSteps.length > 20) return fail('单次最多拆解 20 个子任务');
  const mode = p.mode === 'parallel' ? 'parallel' : 'serial';
  const b = schedulerBundle();
  const ms = b.ms;
  const children = [];
  const parentInput = Array.isArray(parent.input) ? parent.input.slice(0, 30) : [];

  for (let i = 0; i < rawSteps.length; i++) {
    const raw = typeof rawSteps[i] === 'string' ? { title: rawSteps[i] } : (rawSteps[i] || {});
    const title = String(raw.title || '').trim();
    if (!title) return fail('第 ' + (i + 1) + ' 个子任务缺少标题');
    const expect = String(raw.expect || parent.expect || '待补充').trim();
    const basis = String(raw.basis || parent.basis || '待补充').trim();
    const taskType = String(raw.taskType || '').trim().slice(0, 40);
    const acceptance = String(raw.acceptance || p.acceptance || parent.acceptance || '').trim().slice(0, 1000);
    const input = Array.isArray(raw.input) ? raw.input.map(String).filter(Boolean).slice(0, 30) : parentInput.slice();
    const execMode = workflow.normalizeExecMode(raw.execMode, '');
    const probeTask = { title: title, device: parent.device || '', expect: expect, basis: basis, taskType: taskType, status: config.TASK.IDLE };
    const text = [title, parent.device || '', expect, basis, taskType, acceptance].join(' ');
    let owner = String(raw.owner || '').trim();
    if (owner) {
      const om = ms[owner];
      if (!om) return fail('子任务「' + title + '」的负责人不存在：' + owner);
      if (om.enabled === false) return fail('子任务「' + title + '」的负责人已停用：' + owner);
      const hit = members.assignmentRuleHit(om, text);
      if (hit) return fail('子任务「' + title + '」命中 ' + owner + ' 的不适合规则：' + hit);
    } else {
      const best = schedulerMod.pickBest(ms, probeTask, b.ctx);
      if (!best) return fail('子任务「' + title + '」找不到可用 Agent（可能全部停用/满载/命中规则），请手动指派');
      owner = best.name;
    }
    children.push({ title, owner, expect, basis, taskType, acceptance, input, execMode });
  }

  let aggregateOwner = '';
  if (p.aggregate === true) {
    const coord = b.loaded.settings.coordinator;
    const prefer = (coord && ms[coord] && ms[coord].enabled !== false) ? coord
      : (ms[parent.owner] && ms[parent.owner].enabled !== false ? parent.owner : '');
    aggregateOwner = prefer;
    if (!aggregateOwner) {
      const first = Object.values(ms).find(m => m.enabled !== false);
      aggregateOwner = first ? first.name : '';
    }
    if (!aggregateOwner) return fail('没有可承接汇总任务的可用 Agent');
  }

  const created = [];
  let prevId = '';
  for (const c of children) {
    const id = allocateTaskId(proj);
    const t = tasks.taskTemplate(id, c.owner);
    t.title = c.title;
    t.device = parent.device || t.device;
    t.expect = c.expect;
    t.basis = c.basis;
    t.taskType = c.taskType;
    t.parentTaskId = parent.id;
    t.workspace = parent.workspace || 'shared';
    t.templateId = parent.templateId || '';
    t.acceptance = c.acceptance;
    t.input = c.input;
    t.execMode = c.execMode;
    t.dependsOn = (mode === 'serial' && prevId) ? [prevId] : [];
    proj.tasks.push(t);
    created.push(t);
    prevId = id;
  }
  let aggregateTask = null;
  if (p.aggregate === true) {
    const id = allocateTaskId(proj);
    aggregateTask = tasks.taskTemplate(id, aggregateOwner);
    aggregateTask.title = '汇总：' + (parent.title || '项目任务');
    aggregateTask.device = parent.device || aggregateTask.device;
    aggregateTask.expect = parent.expect || '汇总全部子任务结果与待确认事项';
    aggregateTask.basis = parent.basis || '各子任务结果';
    aggregateTask.taskType = 'analyze';
    aggregateTask.parentTaskId = parent.id;
    aggregateTask.workspace = parent.workspace || 'shared';
    aggregateTask.templateId = parent.templateId || '';
    aggregateTask.acceptance = String(p.acceptance || parent.acceptance || '').trim().slice(0, 1000);
    aggregateTask.input = parentInput;
    aggregateTask.dependsOn = created.map(t => t.id);
    proj.tasks.push(aggregateTask);
  }
  saveProjects();
  logger.record('任务拆解',
    parent.id + ' → ' + created.map(t => t.id + ':' + t.owner).join('、') + (aggregateTask ? '；汇总 ' + aggregateTask.id + ':' + aggregateOwner : ''),
    { taskId: parent.id, member: parent.owner, projectId: proj.id, workspace: parent.workspace || 'shared', level: logger.LEVEL.ACTION });
  return {
    ok: true, mode: mode,
    tasks: created.map(t => ({ id: t.id, title: t.title, owner: t.owner, dependsOn: t.dependsOn })),
    aggregate: aggregateTask ? { id: aggregateTask.id, owner: aggregateTask.owner, dependsOn: aggregateTask.dependsOn } : null
  };
});

ipc.handle('task:transfer', (e, payload) => {
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const { taskId, to, reason } = payload || {};
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在：' + (taskId || ''));
  const ms = project.loadMembers();
  const from = task.owner;
  const target = String(to || '').trim();
  const om = ms[target];
  if (!om) return fail('目标 Agent 不存在：' + target);
  if (om.enabled === false) return fail('目标 Agent 已停用：' + target);
  if (!project.isMemberEnabledInProject(proj, target)) return fail('目标成员在当前项目中已停用：' + target);
  if (target === from) return fail('目标 Agent 与当前负责人相同');
  const hit = members.assignmentRuleHit(om, [task.title || '', task.device || '', task.expect || '', task.basis || ''].join(' '));
  if (hit) return fail('任务分配规则拦截：该任务涉及「' + hit + '」，不适合转交给 ' + target);
  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const wasActive = [config.TASK.HANDOFF, config.TASK.RUNNING, config.TASK.CONFIRM].includes(config.zhStatus(task.status));
  const patch = { owner: target };
  if (wasActive) {
    patch.status = config.TASK.IDLE;
    patch.finishedAt = null;
    patch.failReason = '';
  }
  if (workflow.closeActive(lr.ledger, proj.id, task.id, workflow.LEDGER.CANCELLED, { note: '已改派给 ' + target })) {
    const sr = safeSaveLedger(lr.ledger);
    if (!sr.ok) return fail(sr.error);
  }
  tasks.applyPatch(task, patch);
  saveProjects();
  logger.record('转交任务', task.id + '：' + from + ' → ' + target + (reason ? '（' + String(reason).slice(0, 120) + '）' : ''),
    { taskId: task.id, member: target, projectId: proj.id, level: logger.LEVEL.ACTION });
  return { ok: true, task: task, from: from, to: target, resetStatus: wasActive };
});

ipc.handle('task:retry', (e, payload) => {
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const taskId = payload && payload.taskId;
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在');
  const st = config.zhStatus(task.status);
  if (st !== config.TASK.FAILED && st !== config.TASK.CANCELLED) return fail('只有「失败」或「已取消」的任务可以重试');
  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  if (workflow.closeActive(lr.ledger, proj.id, task.id, workflow.LEDGER.CANCELLED, { note: '重试归零' })) {
    const sr = safeSaveLedger(lr.ledger);
    if (!sr.ok) return fail(sr.error);
  }
  tasks.applyPatch(task, { status: config.TASK.IDLE, finishedAt: null, failReason: '' });
  task.retryCount = (task.retryCount || 0) + 1;
  saveProjects();
  logger.record('重试任务', task.id + '（第 ' + task.retryCount + ' 次重试）', { taskId: task.id, member: task.owner, projectId: proj.id, level: logger.LEVEL.ACTION });
  return { ok: true, task: task };
});

/** 显式重开终态任务（已完成 / 已取消 / 失败）→ 空闲，清空审核确认并关闭残留台账 */
ipc.handle('task:reopen', (e, payload) => {
  const p = payload || {};
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const taskId = p.taskId;
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在');
  const st = config.zhStatus(task.status);
  if (st !== config.TASK.DONE && st !== config.TASK.CANCELLED && st !== config.TASK.FAILED) {
    return fail('只有终态任务（已完成 / 已取消 / 失败）需要显式重开，当前状态：' + st);
  }
  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const note = '显式重开' + (p.reason ? '：' + String(p.reason).slice(0, 120) : '');
  if (workflow.closeActive(lr.ledger, proj.id, task.id, workflow.LEDGER.CANCELLED, { note })) {
    const sr = safeSaveLedger(lr.ledger);
    if (!sr.ok) return fail(sr.error);
  }
  tasks.applyPatch(task, {
    status: config.TASK.IDLE,
    review: results.REVIEW.PENDING,
    finishedAt: null,
    failReason: '',
    returnReason: ''
  });
  saveProjects();
  if (task.owner) {
    const r = members.rt(task.owner);
    if (r.taskId === taskId) {
      r.taskId = null; r.taskTitle = ''; r.status = config.TASK.IDLE;
      r.startedAt = null; r.updatedAt = Date.now(); r.log = '';
      const m = project.loadMembers()[task.owner];
      if (m) broadcast('member:update', members.memberView(task.owner, m));
    }
  }
  logger.record('重开任务', task.id + (p.reason ? '（' + String(p.reason).slice(0, 120) + '）' : ''),
    { taskId: task.id, member: task.owner, projectId: proj.id, workspace: task.workspace || 'shared', level: logger.LEVEL.ACTION });
  return { ok: true, task: task };
});

ipc.handle('project:aggregate', (e) => {
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const list = proj.tasks || [];
  const sum = tasks.summarize(list);
  const lines = [];
  lines.push('# 项目结果汇总 · ' + proj.name);
  lines.push('');
  lines.push('- 生成时间：' + new Date().toISOString());
  lines.push('- 任务总数：' + sum.total + '（运行中 ' + sum.running + ' / 等待交接 ' + sum.handoff + ' / 待确认 ' + sum.confirm + ' / 已完成 ' + sum.done + ' / 失败 ' + sum.failed + ' / 已取消 ' + sum.cancelled + '）');
  lines.push('');
  const wfMap = Object.create(null);
  const lrAgg = safeLoadLedger();
  const aggLedger = lrAgg.ok ? lrAgg.ledger : { version: 1, entries: [] };
  for (const w of buildWorkflowList(proj, project.loadMembers(), aggLedger)) wfMap[w.taskId] = w;
  lines.push('| 编号 | 任务 | 类型 | 负责人 | 执行方式 | 状态 | 审核 | 依赖 | 产物路径 | 验收标准 | 阻塞 / 下一步 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const t of list) {
    const w = wfMap[t.id] || {};
    lines.push('| ' + [t.id, t.title, t.taskType || '—', t.owner, w.execMode || '—', t.status, t.review || '—',
      (t.dependsOn || []).join('、') || '—', t.output || '—', t.acceptance || '—',
      [w.blocker, w.nextAction].filter(Boolean).join(' / ') || '—']
      .map(x => String(x || '').replace(/\|/g, '/').replace(/\n/g, ' ')).join(' | ') + ' |');
  }
  lines.push('');
  lines.push('## 待确认与失败事项');
  lines.push('');
  const pending = list.filter(t => t.review === '待确认' || t.status === '失败' || t.status === '等待人工确认');
  if (!pending.length) lines.push('- 无');
  for (const t of pending) {
    lines.push('- ' + t.id + ' ' + (t.title || '') + '：状态 ' + t.status + '，审核 ' + (t.review || '待确认') + (t.failReason ? '，原因：' + t.failReason : ''));
  }
  lines.push('');
  lines.push('> 本汇总由调度台按任务记录只读生成，写入 02_输出_可写，不修改任务与原始资料。');
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const rel = '项目结果汇总_' + stamp + '.md';
  try {
    const abs = path.resolve(paths.context().baseDir, proj.outputDir, rel);
    const target = bridge.writeFile(proj, abs, lines.join('\n'));
    logger.record('结果汇总', proj.id + ' → ' + rel, { projectId: proj.id, level: logger.LEVEL.ACTION });
    return { ok: true, file: rel, path: paths.relative(paths.context().baseDir, target), count: list.length };
  } catch (err) {
    return fail('汇总生成失败：' + String(err.message || err).slice(0, 160));
  }
});

ipc.handle('task:create', (e, spec) => {
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const s = spec || {};
  const ms = project.loadMembers();
  const om = ms[s.owner];
  if (!om) return fail('负责人不存在：' + (s.owner || '（未填写）'));
  if (om.enabled === false) return fail('该 Agent 已停用，无法创建任务：' + s.owner);
  if (!project.isMemberEnabledInProject(proj, s.owner)) return fail('该成员在当前项目中已停用，无法创建任务：' + s.owner);
  // 自定义任务分配规则：命中「不适合派发」关键词时服务端强制拦截
  const hit = members.assignmentRuleHit(om, [s.title || '', s.device || '', s.expect || '', s.basis || ''].join(' '));
  if (hit) return fail('任务分配规则拦截：该任务涉及「' + hit + '」，不适合派给 ' + s.owner);
  const id = allocateTaskId(proj);
  const t = tasks.taskTemplate(id, s.owner);
  if (s.title) t.title = s.title;
  if (s.device) t.device = s.device;
  if (s.expect) t.expect = s.expect;
  if (s.basis) t.basis = s.basis;
  if (Array.isArray(s.input)) t.input = s.input;
  // AI Farm 2.0：任务类型 / 父子任务 / 依赖
  if (s.taskType) t.taskType = String(s.taskType).slice(0, 40);
  if (s.parentTaskId) t.parentTaskId = String(s.parentTaskId);
  if (Array.isArray(s.dependsOn)) t.dependsOn = s.dependsOn.filter(x => x && x !== id).slice(0, 20);
  // 云端化扩展：模板 / 工作区 / 模型三档路由 / important
  let tpl = null;
  if (s.templateId) {
    try {
      tpl = templatesMod.getTemplate(s.templateId, { userDataDir: paths.context().userDataDir });
    } catch (err) {
      return fail(String(err.message || err));
    }
  }
  if (s.workspace !== undefined && s.workspace !== null && String(s.workspace).trim() !== '') {
    const parsedWs = workspacesMod.parseWorkspaceStrict(s.workspace);
    if (!parsedWs) return fail('workspace 无效，仅允许 engineering / accounting / shared');
    t.workspace = parsedWs;
  } else if (tpl) {
    t.workspace = tpl.workspace;
  } else {
    t.workspace = 'shared';
  }
  if (tpl) {
    t.templateId = tpl.id;
    t.modelTier = routerMod.normalizeTier(s.modelTier || tpl.defaultTier);
    if (!t.expect && tpl.outputFormat) t.expect = tpl.outputFormat;
  } else {
    if (s.templateId) t.templateId = String(s.templateId).slice(0, 60);
    t.modelTier = routerMod.normalizeTier(s.modelTier || 'cheap');
  }
  t.important = s.important === true;
  if (s.acceptance) t.acceptance = String(s.acceptance).slice(0, 1000);
  if (s.execMode) t.execMode = workflow.normalizeExecMode(s.execMode, '');
  proj.tasks.push(t);
  saveProjects();
  logger.record('创建任务', id + ' ' + t.title, { taskId: id, member: t.owner, workspace: t.workspace || '', level: logger.LEVEL.ACTION });
  return { ok: true, task: t };
});

ipc.handle('task:delete', (e, taskId) => {
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const idx = proj.tasks.findIndex(t => t.id === taskId);
  if (idx < 0) return fail('任务不存在');
  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const [removed] = proj.tasks.splice(idx, 1);
  proj.lastTaskSeq = Math.max(Number(proj.lastTaskSeq) || 0, tasks.parseTaskSeq(removed.id));
  if (workflow.closeActive(lr.ledger, proj.id, taskId, workflow.LEDGER.CANCELLED, { note: '任务已删除' })) {
    const sr = safeSaveLedger(lr.ledger);
    if (!sr.ok) {
      proj.tasks.splice(idx, 0, removed);
      return fail(sr.error);
    }
  }
  saveProjects();
  // 被删任务若是某成员当前任务，同步把该成员运行态清回空闲
  if (removed.owner) {
    const r = members.rt(removed.owner);
    if (r.taskId === taskId) {
      r.taskId = null; r.taskTitle = ''; r.status = config.TASK.IDLE;
      r.startedAt = null; r.updatedAt = Date.now(); r.log = '';
      const m = project.loadMembers()[removed.owner];
      if (m) broadcast('member:update', members.memberView(removed.owner, m));
    }
  }
  logger.record('删除任务', taskId, { taskId, level: logger.LEVEL.ACTION });
  return { ok: true, removed: removed.id };
});

// ============ 交接与执行 ============

ipc.handle('handoff:prompt', (e, payload) => {
  const p = payload || {};
  const taskId = p.taskId;
  const memberName = p.member;
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在');
  const access = assertTaskWorkspaceAccess(task, p);
  if (!access.ok) return fail(access.error);
  const tierChk = assertReviewTierAllowed(task, access.viewer);
  if (!tierChk.ok) return fail(tierChk.error);
  const ms = project.loadMembers();
  const om = ms[memberName];
  if (!om) return fail('成员不存在：' + memberName);
  if (om.enabled === false) return fail('该 Agent 已停用，无法派发：' + memberName);
  if (!project.isMemberEnabledInProject(proj, memberName)) return fail('该成员在当前项目中已停用，无法派发：' + memberName);

  const v = tasks.validateForDispatch(task, memberName);
  if (!v.ok) return fail('任务信息不完整：' + v.errors.join('；'));

  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const ledger = lr.ledger;
  const opts = handoffOptionsOf(proj, task, memberName, ms, ledger, p.execMode);
  try {
    const ctx = paths.context();
    const rules = tierRoutingMod.loadTierRules(ctx.userDataDir);
    const snap = providerPanelMod.getPublicSnapshot(ctx.userDataDir, safeStorage, ctx.appDir || appMain.ROOT);
    opts.tierRouting = tierRoutingMod.classifyTaskTier(task, rules, p.tierOverride, {
      providerPanel: snap,
      manualModel: p.manualModel
    });
  } catch (e) { /* 分档或面板读取失败时仍正常生成提示词 */ }
  const prompt = tasks.buildPrompt(task, memberName, proj, opts);

  // 交接内容只落盘到本机已校验的 03_交接记录（净化文件名组件 + 目录越界/空值硬拦截 + 独占创建），绝不自动外发
  const base = paths.context().baseDir;
  const dirCheck = project.assertHandoffDirSafe(proj, base);
  if (!dirCheck.ok) return fail('交接目录越界或为空，已拒绝写入：' + dirCheck.errors.join('；'));
  try {
    const dir = path.resolve(base, String(proj.handoffDir).trim());
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const safeId = netGuard.sanitizeFileSegment(task.id, 'task');
    const safeMember = netGuard.sanitizeFileSegment(memberName, 'member');
    let fname = `${safeId}_${safeMember}_${Date.now()}.md`;
    let fullPath = path.resolve(dir, fname);
    if (!bridge.isWithinRealRoots(fullPath, [dir])) {
      return fail('交接文件路径越界，已拒绝写入');
    }
    try {
      fs.writeFileSync(fullPath, prompt, { encoding: 'utf8', flag: 'wx' });
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        fname = `${safeId}_${safeMember}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}.md`;
        fullPath = path.resolve(dir, fname);
        if (!bridge.isWithinRealRoots(fullPath, [dir])) return fail('交接文件路径越界，已拒绝写入');
        fs.writeFileSync(fullPath, prompt, { encoding: 'utf8', flag: 'wx' });
      } else {
        throw e;
      }
    }
    logger.record('生成交接', task.id + ' → ' + memberName + '（' + opts.execMode + '）',
      { taskId, member: memberName, projectId: proj.id, workspace: task.workspace || 'shared', level: logger.LEVEL.ACTION });
    return {
      ok: true, prompt, file: path.join(String(proj.handoffDir).trim(), fname), warnings: v.errors,
      execMode: opts.execMode,
      context: {
        hasPriorResults: opts.previousResults.length > 0,
        hasAcceptance: !!task.acceptance
      }
    };
  } catch (err) {
    return fail('交接文件写入失败：' + String((err && err.message) || err).slice(0, 120));
  }
});

function buildDesktopDispatchPreview(proj, task, memberName, om, channel, promptText, tierOverride, manualModel) {
  let monthlyTokens = 0;
  let provider = null;
  let tierRouting = null;
  try {
    const userDataDir = paths.context().userDataDir;
    const summary = modelsMod.usageSummary(userDataDir);
    if (summary && summary.monthlyTokensByMember && Number.isFinite(Number(summary.monthlyTokensByMember[memberName]))) {
      monthlyTokens = Number(summary.monthlyTokensByMember[memberName]);
    }
    if (om && om.providerId) {
      const reg = modelsMod.loadModels(userDataDir);
      provider = modelsMod.findProvider(reg, om.providerId) || null;
    }
    const rules = tierRoutingMod.loadTierRules(userDataDir);
    const snap = providerPanelMod.getPublicSnapshot(userDataDir, safeStorage, appMain.ROOT);
    tierRouting = tierRoutingMod.classifyTaskTier(task, rules, tierOverride, {
      providerPanel: snap,
      manualModel
    });
  } catch (e) { /* 无法读取用量或模型登记时保持 0 / null，由 preview 标 UNMEASURED */ }
  return buildDispatchPreview({
    task: Object.assign({}, task, { projectId: proj.id }),
    member: Object.assign({ id: memberName, name: memberName }, om),
    channel,
    promptText,
    provider,
    route: { tier: task.modelTier || 'cheap' },
    usage: { monthlyTokens },
    tierRouting
  });
}

/**
 * 派工 dry-run 预览（不改台账、不改任务状态、不发起真实执行）。
 */
ipc.handle('handoff:preview', (e, payload) => {
  const p = payload || {};
  const taskId = p.taskId;
  const memberName = p.member;
  const proj = currentProject();
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在');
  const access = assertTaskWorkspaceAccess(task, p);
  if (!access.ok) return fail(access.error);
  const ms = project.loadMembers();
  const om = ms[memberName];
  if (!om) return fail('成员不存在：' + memberName);
  const channel = p.channel === 'api' ? 'api' : 'handoff';
  const promptText = p.prompt || task.desc || task.title || '';
  const preview = buildDesktopDispatchPreview(proj, task, memberName, om, channel, promptText, p.tierOverride, p.manualModel);
  return { ok: true, dryRun: true, dispatched: false, preview };
});

/**
 * 手动交接 / 本地客户端执行：默认 dry-run 预览，仅 confirm===true 时写入派发台账并置「等待交接」。
 * 幂等：同一任务已有未回收/待审核的派发记录时不重复派发、不重置计时。
 */
ipc.handle('handoff:mark', (e, payload) => {
  const p = payload || {};
  const taskId = p.taskId;
  const memberName = p.member;
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在');
  const access = assertTaskWorkspaceAccess(task, p);
  if (!access.ok) return fail(access.error);
  const tierChk = assertReviewTierAllowed(task, access.viewer);
  if (!tierChk.ok) return fail(tierChk.error);
  const ms = project.loadMembers();
  const om = ms[memberName];
  if (!om) return fail('成员不存在：' + memberName);
  if (om.enabled === false) return fail('该 Agent 已停用，无法派发：' + memberName);
  if (!project.isMemberEnabledInProject(proj, memberName)) return fail('该成员在当前项目中已停用，无法派发：' + memberName);
  const st = config.zhStatus(task.status);
  if (st === config.TASK.DONE || st === config.TASK.CANCELLED) {
    return fail('终态任务（' + st + '）不可直接标记派发，请先显式重开或重试');
  }
  if (st === config.TASK.CONFIRM) {
    return fail('任务正在等待人工确认，请先完成审核，不可重复派发');
  }
  if (st === config.TASK.FAILED) {
    return fail('失败任务请先重试后再派发');
  }
  if (st !== config.TASK.IDLE && st !== config.TASK.HANDOFF) {
    return fail('当前状态（' + st + '）不允许标记交接派发');
  }
  // 依赖检查：dependsOn 中的任务必须全部已完成，否则拒绝派发
  const dep = tasks.dependenciesReady(task, proj.tasks || []);
  if (!dep.ok) return fail('依赖未就绪：' + dep.pending.join('、') + ' 需先完成');

  const exec = workflow.resolveExecMode(task, om, p.execMode, execOptionsOf(om));
  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const ledger = lr.ledger;
  const active = workflow.activeEntry(ledger, proj.id, taskId);
  if (active) {
    if (active.status === workflow.LEDGER.AWAITING_REVIEW) {
      return fail('该任务结果已回收并处于待审核状态，请先完成审核，不可重复派发');
    }
    if (active.member === memberName && active.execMode === exec.mode) {
      return {
        ok: true, alreadyDispatched: true, status: task.status,
        execMode: exec.mode, attempt: active.attempt,
        blocker: '已有未回收的派发记录，不重复派发', nextAction: workflow.NEXT.IMPORT_RESULT
      };
    }
    return fail('该任务已有进行中的派发记录（' + active.member + ' / ' + active.execMode +
      '），请先回收结果或取消后再改派，避免重复执行');
  }
  if (!exec.ready) return fail('执行方式不可用：' + exec.blocker);

  // 与 prompt/dispatch/import 同一标准：交接目录越界或为空时不建立在途派发记录
  const dirCheck = project.assertHandoffDirSafe(proj, paths.context().baseDir);
  if (!dirCheck.ok) return fail('交接目录越界或为空，已拒绝标记派发：' + dirCheck.errors.join('；'));

  // 派工默认 dry-run：未传 confirm:true 时仅返回预览，不写台账、不改状态
  if (p.confirm !== true) {
    const preview = buildDesktopDispatchPreview(proj, task, memberName, om, 'handoff', task.desc || task.title || '');
    return { ok: true, dryRun: true, dispatched: false, preview };
  }

  const rec = workflow.recordDispatch(ledger, {
    projectId: proj.id, taskId: taskId, member: memberName,
    execMode: exec.mode, promptFile: p.promptFile || ''
  });
  const sr = safeSaveLedger(ledger);
  if (!sr.ok) return fail(sr.error);
  // 派发瞬间只能置「等待交接」，不是「运行中」
  members.markHandoff(memberName, taskId, task.title);
  tasks.applyPatch(task, {
    status: config.TASK.HANDOFF,
    execMode: exec.mode,
    assignedAt: task.assignedAt || Date.now(),
    startedAt: task.startedAt || Date.now()
  });
  saveProjects();
  const after = project.loadMembers()[memberName];
  if (after) broadcast('member:update', members.memberView(memberName, after));
  return { ok: true, status: task.status, alreadyDispatched: false, execMode: exec.mode, attempt: rec.entry.attempt };
});

/**
 * 官方接口派发（仅当成员连接状态 = 可用时执行）。
 * 未授权时如实返回失败原因，不伪装成功，不产生虚假进度；
 * 收到真实结果后重读台账并复核任务/负责人/attempt 一致，再进入「等待人工确认」。
 */
ipc.handle('member:dispatch', async (e, payload) => {
  const p = payload || {};
  const taskId = p.taskId;
  const memberName = p.member;
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在');
  const access = assertTaskWorkspaceAccess(task, p);
  if (!access.ok) return fail(access.error);
  const tierChk = assertReviewTierAllowed(task, access.viewer);
  if (!tierChk.ok) return fail(tierChk.error);
  const ms = project.loadMembers();
  const m = ms[memberName];
  if (!m) return fail('成员不存在：' + memberName);
  if (m.enabled === false) return fail('该 Agent 已停用，无法派发：' + memberName);
  if (!project.isMemberEnabledInProject(proj, memberName)) return fail('该成员在当前项目中已停用，无法派发：' + memberName);
  const st = config.zhStatus(task.status);
  if (st === config.TASK.DONE || st === config.TASK.CANCELLED) {
    return fail('终态任务（' + st + '）不可直接派发，请先显式重开或重试');
  }
  if (st === config.TASK.CONFIRM) {
    return fail('任务正在等待人工确认，请先完成审核，不可重复派发');
  }
  if (st === config.TASK.FAILED) {
    return fail('失败任务请先重试后再派发');
  }
  if (st !== config.TASK.IDLE && st !== config.TASK.HANDOFF) {
    return fail('当前状态（' + st + '）不允许发起派发');
  }
  // 依赖检查：前置任务未完成时拒绝派发
  const dep = tasks.dependenciesReady(task, proj.tasks || []);
  if (!dep.ok) return fail('依赖未就绪：' + dep.pending.join('、') + ' 需先完成');

  const exec = workflow.resolveExecMode(task, m, workflow.EXEC_MODE.API, execOptionsOf(m));
  if (!exec.ready) return fail('官方接口派发不可用：' + exec.blocker + '；请改用手动交接');

  // 记台账之前先校验交接目录安全且非空（与 prompt / import 同一标准）
  const base = paths.context().baseDir;
  const dirCheck = project.assertHandoffDirSafe(proj, base);
  if (!dirCheck.ok) return fail('交接目录越界或为空，已拒绝派发：' + dirCheck.errors.join('；'));

  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const ledger = lr.ledger;
  const active = workflow.activeEntry(ledger, proj.id, taskId);
  if (active) {
    if (active.status === workflow.LEDGER.AWAITING_REVIEW) {
      return fail('该任务结果已回收并处于待审核状态，请先完成审核，不可重复派发');
    }
    return fail('该任务已有进行中的派发记录（' + active.member + ' / ' + active.execMode +
      '），不重复派发；请先回收结果或取消后再试');
  }

  const projectId = proj.id;
  const opts = handoffOptionsOf(proj, task, memberName, ms, ledger, workflow.EXEC_MODE.API);
  const prompt = p.prompt || tasks.buildPrompt(task, memberName, proj, opts);
  // 派工默认 dry-run：未传 confirm:true 时仅返回预览，不写台账、不调用外部 CLI
  if (p.confirm !== true) {
    const preview = buildDesktopDispatchPreview(proj, task, memberName, m, 'api', prompt);
    return { ok: true, dryRun: true, dispatched: false, preview };
  }
  const rec = workflow.recordDispatch(ledger, {
    projectId: projectId, taskId: taskId, member: memberName,
    execMode: workflow.EXEC_MODE.API
  });
  const dispatchedAttempt = rec.entry.attempt;
  const sr0 = safeSaveLedger(ledger);
  if (!sr0.ok) return fail(sr0.error);

  // 先置「等待交接」——尚未收到执行反馈
  members.markHandoff(memberName, taskId, task.title);
  tasks.applyPatch(task, {
    status: config.TASK.HANDOFF,
    execMode: workflow.EXEC_MODE.API,
    assignedAt: task.assignedAt || Date.now(),
    startedAt: Date.now()
  });
  saveProjects();
  broadcast('member:update', members.memberView(memberName, m));

  try {
    let taskCwd = '';
    try {
      const dirs = taskWorkdirMod.ensureTaskWorkdir(paths.context().userDataDir, taskId);
      taskCwd = dirs && dirs.root ? String(dirs.root) : '';
    } catch (e) { taskCwd = ''; }
    const out = await ai.dispatchViaCli(members.runCli, prompt, {
      cwd: taskCwd,
      explicitPath: (m.connection && m.connection.client) || '',
      allowEdits: p.allowEdits === true
    });
    // await 后重读最新项目/任务/台账并复核归属与 attempt，禁止用旧快照整表覆盖
    const curProj = (currentProjects().projects || []).find(pr => pr.id === projectId) || null;
    const curTask = curProj && tasks.findTask(curProj, taskId);
    const freshRes = safeLoadLedger();
    if (!freshRes.ok) return fail(freshRes.error);
    const freshLedger = freshRes.ledger;
    const curEntry = workflow.dispatchedEntry(freshLedger, projectId, taskId);
    const curStatus = curTask ? config.zhStatus(curTask.status) : '';
    if (!curProj || !curTask || curTask.owner !== memberName ||
        (curStatus !== config.TASK.HANDOFF && curStatus !== config.TASK.RUNNING) ||
        !curEntry || curEntry.member !== memberName || curEntry.attempt !== dispatchedAttempt) {
      return fail('派发冲突：执行期间任务已删除、负责人已变更或已被新派发取代，本次结果已丢弃');
    }
    const postDirCheck = project.assertHandoffDirSafe(curProj, paths.context().baseDir);
    if (!postDirCheck.ok) {
      curEntry.status = workflow.LEDGER.FAILED;
      curEntry.closedAt = Date.now();
      curEntry.note = '交接目录越界或为空';
      safeSaveLedger(freshLedger);
      return fail('交接目录越界或为空，已拒绝写入结果：' + postDirCheck.errors.join('；'));
    }
    // 收到真实结果 → 进入「等待人工确认」，人工审核后才允许置为「已完成」
    const content = String((out && out.raw) || '');
    const r = results.importResult(curProj, curTask, memberName, content, '', paths.context().baseDir);
    if (!r.ok) {
      curEntry.status = workflow.LEDGER.FAILED;
      curEntry.closedAt = Date.now();
      curEntry.note = r.error;
      safeSaveLedger(freshLedger);
      return fail(r.error);
    }
    curEntry.status = workflow.LEDGER.AWAITING_REVIEW;
    curEntry.resultPreview = content.slice(0, 300);
    curEntry.resultFile = r.file;
    curEntry.resultAt = Date.now();
    const sr1 = safeSaveLedger(freshLedger);
    if (!sr1.ok) return fail(sr1.error);
    saveProjects();
    members.markConfirm(memberName);
    logger.record('执行结果 ' + memberName, content.slice(0, 500),
      { taskId, member: memberName, projectId: projectId, workspace: curTask.workspace || 'shared', level: logger.LEVEL.INFO });
    const afterMem = project.loadMembers()[memberName];
    if (afterMem) broadcast('member:update', members.memberView(memberName, afterMem));
    return { ok: true, result: content, payload: out && out.payload, status: curTask.status, needsReview: true };
  } catch (err) {
    const code = err.code || '';
    const reason = code === 'AUTH_REQUIRED'
      ? 'CLI 未授权：需在终端执行 codebuddy /login 或配置 API Key'
      : code === 'UNSUPPORTED'
        ? '桌面端内置 CLI 不支持该接口'
        : ('派发失败：' + (err.message || err)).slice(0, 200);
    const curProj = (currentProjects().projects || []).find(pr => pr.id === projectId) || null;
    const curTask = curProj && tasks.findTask(curProj, taskId);
    const freshRes = safeLoadLedger();
    if (curProj && curTask && curTask.owner === memberName && freshRes.ok) {
      const curEntry = workflow.dispatchedEntry(freshRes.ledger, projectId, taskId);
      if (curEntry && curEntry.member === memberName && curEntry.attempt === dispatchedAttempt) {
        curEntry.status = workflow.LEDGER.FAILED;
        curEntry.closedAt = Date.now();
        curEntry.note = reason;
        safeSaveLedger(freshRes.ledger);
        members.markFailed(memberName, reason);
        tasks.applyPatch(curTask, { status: config.TASK.FAILED, failReason: reason, finishedAt: Date.now() });
        saveProjects();
        logger.record('派发失败 ' + memberName, reason,
          { taskId, member: memberName, projectId: projectId, workspace: curTask.workspace || 'shared', level: logger.LEVEL.ERROR });
        const afterMem = project.loadMembers()[memberName];
        if (afterMem) broadcast('member:update', members.memberView(memberName, afterMem));
      }
    }
    return fail(reason);
  }
});

// ============ 结果回收与审核 ============

ipc.handle('result:import', (e, payload) => {
  const p = payload || {};
  const { taskId, member: memberName, content, outputPath, authRecord } = p;
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在');
  const access = assertTaskWorkspaceAccess(task, p);
  if (!access.ok) return fail(access.error);
  if (!String(content == null ? '' : content).trim()) {
    return fail('导入内容不能为空');
  }
  const ms = project.loadMembers();
  if (!memberName || !ms[memberName]) {
    return fail('成员不存在：' + (memberName || '（未填写）'));
  }
  const dirCheck = project.assertHandoffDirSafe(proj, paths.context().baseDir);
  if (!dirCheck.ok) return fail('交接目录越界或为空，已拒绝导入：' + dirCheck.errors.join('；'));

  const st = config.zhStatus(task.status);
  if (st === config.TASK.DONE || st === config.TASK.CANCELLED) {
    return fail('终态任务（' + st + '）不可导入结果复活');
  }
  if (st === config.TASK.IDLE) {
    return fail('任务尚未派发，不可直接导入结果');
  }
  if (st === config.TASK.CONFIRM) {
    return fail('任务已处于等待人工确认状态，不可重复导入覆盖');
  }
  if (st !== config.TASK.HANDOFF && st !== config.TASK.RUNNING) {
    return fail('当前状态（' + st + '）不允许导入结果');
  }

  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const ledger = lr.ledger;
  const active = workflow.activeEntry(ledger, proj.id, taskId);
  if (!active) {
    return fail('任务无在途派发记录，不可直接导入结果');
  }
  if (active.status === workflow.LEDGER.AWAITING_REVIEW) {
    return fail('任务已有待审核的结果记录，不可重复导入覆盖');
  }
  if (active.member !== memberName || (task.owner && task.owner !== memberName)) {
    return fail('导入成员与当前派发成员不一致（预期 ' + active.member + '，收到 ' + memberName + '）');
  }

  // 若指定了产物路径，同时写入输出目录（受权限边界约束）
  if (outputPath) {
    const rel = outputPath.replace(/^02_输出_可写\//, '').replace(/^02_输出_可写\\/, '');
    const abs = path.resolve(paths.context().baseDir, proj.outputDir, rel);
    try {
      bridge.writeFile(proj, abs, content);
    } catch (err) {
      return fail(err.message);
    }
  }

  const r = results.importResult(proj, task, memberName, content, outputPath,
    paths.context().baseDir);
  if (!r.ok) return fail(r.error);
  if (authRecord) tasks.applyPatch(task, { authRecord: String(authRecord).slice(0, 500) });
  // 同步派发台账：结果回收后转为待审核，防止重复派发与覆盖
  active.status = workflow.LEDGER.AWAITING_REVIEW;
  active.resultPreview = String(content || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  active.resultFile = r.file;
  active.resultAt = Date.now();
  const sr = safeSaveLedger(ledger);
  if (!sr.ok) return fail(sr.error);
  saveProjects();
  members.markConfirm(memberName);
  logger.record('导入结果 ' + memberName, String(content || '').slice(0, 300),
    { taskId, member: memberName, projectId: proj.id, workspace: task.workspace || 'shared', level: logger.LEVEL.INFO });
  const after = project.loadMembers()[memberName];
  if (after) broadcast('member:update', members.memberView(memberName, after));
  return { ok: true, file: r.file, status: r.status };
});

ipc.handle('result:review', (e, payload) => {
  const p = payload || {};
  const taskId = p.taskId;
  const verdict = p.verdict;
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  const task = tasks.findTask(proj, taskId);
  if (!task) return fail('任务不存在');
  const access = assertTaskWorkspaceAccess(task, p);
  if (!access.ok) return fail(access.error);
  const st = config.zhStatus(task.status);
  if (st === config.TASK.DONE || st === config.TASK.CANCELLED || st === config.TASK.FAILED) {
    return fail('终态任务（' + st + '）不可重复审核或反转，如需重开请走 task:reopen 或 task:retry');
  }
  if (st !== config.TASK.CONFIRM) {
    return fail('仅「等待人工确认」状态的任务可审核，当前状态：' + st);
  }
  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const ledger = lr.ledger;
  if (!workflow.awaitingReviewEntry(ledger, proj.id, taskId)) {
    return fail('缺少待审核的派发台账条目，拒绝审核');
  }
  const r = results.applyReview(task, verdict, { reason: p.reason });
  if (!r.ok) return fail(r.error);
  // 审核结果同步到成员运行态与派发台账（关闭全部在途条目，避免遗留残留待审核）
  if (verdict === results.REVIEW.APPROVED) {
    workflow.closeActive(ledger, proj.id, taskId, workflow.LEDGER.DONE, { reviewVerdict: verdict, reviewAt: Date.now() });
    members.markDone(task.owner, '审核通过，任务已完成');
  } else if (verdict === results.REVIEW.RETURNED) {
    workflow.closeActive(ledger, proj.id, taskId, workflow.LEDGER.RETURNED,
      { reviewVerdict: verdict, reviewAt: Date.now(), returnReason: task.returnReason });
    members.markHandoff(task.owner, task.id, task.title);
  }
  const sr = safeSaveLedger(ledger);
  if (!sr.ok) return fail(sr.error);
  saveProjects();
  logger.record('审核 ' + taskId, verdict + (task.returnReason ? '：' + task.returnReason : ''),
    { taskId, member: task.owner, projectId: proj.id, workspace: task.workspace || 'shared', level: logger.LEVEL.ACTION });
  const after = project.loadMembers()[task.owner];
  if (after) broadcast('member:update', members.memberView(task.owner, after));
  return { ok: true, review: r.review, status: r.status, returnReason: task.returnReason || '' };
});

// ============ 文件与目录（经由本机能力接口） ============

ipc.handle('file:write', (e, payload) => {
  const { relPath, content } = payload || {};
  const proj = currentProject();
  const pw = assertProjectWritable(proj);
  if (!pw.ok) return fail(pw.error);
  try {
    const outRoot = path.resolve(paths.context().baseDir, proj.outputDir);
    const abs = path.resolve(outRoot, relPath || '');
    if (!bridge.isWithinRealRoots(abs, [outRoot])) {
      return fail('写入路径越界或包含符号链接');
    }
    const target = bridge.writeFile(proj, abs, content);
    return { ok: true, path: paths.relative(paths.context().baseDir, target) };
  } catch (err) {
    return fail(err.message);
  }
});

ipc.handle('file:list', (e, payload) => {
  const { which } = payload || {};
  const proj = currentProject();
  if (!proj) return fail('没有当前项目');
  const map = {
    source: proj.sourceDir, output: proj.outputDir,
    handoff: proj.handoffDir, pending: proj.pendingDir
  };
  const dir = path.resolve(paths.context().baseDir, map[which] || proj.outputDir);
  try {
    return {
      ok: true,
      items: bridge.listDir(proj, dir),
      dir: paths.relative(paths.context().baseDir, dir)
    };
  } catch (err) {
    return fail(err.message);
  }
});

ipc.handle('folder:open', (e, payload) => {
  const { which } = payload || {};
  const proj = currentProject();
  if (!proj) return fail('没有当前项目');
  const map = {
    source: proj.sourceDir, output: proj.outputDir,
    handoff: proj.handoffDir, pending: proj.pendingDir
  };
  const abs = path.resolve(paths.context().baseDir, map[which] || proj.outputDir);
  const check = project.assertProjectDirsSafe(proj, paths.context().baseDir);
  if (!check.ok) return fail('项目目录校验失败：' + check.errors.join('；'));
  try {
    bridge.assertReadable(proj, abs);
    if (!fs.existsSync(abs)) fs.mkdirSync(abs, { recursive: true });
    const st = fs.statSync(abs);
    if (!st.isDirectory()) return fail('目标路径不是目录');
  } catch (err) {
    return fail(err.message);
  }
  shell.openPath(abs);
  logger.record('打开目录', which, { projectId: proj.id, level: logger.LEVEL.ACTION });
  return { ok: true, dir: paths.relative(paths.context().baseDir, abs) };
});

// ============ 客户端启动 ============

ipc.handle('client:open', (e, payload) => {
  const { client } = payload || {};
  const v = bridge.validateClientExePath(client);
  if (!v.ok) return fail(v.error);
  const ms = project.loadMembers();
  const registered = Object.values(ms).some(m => {
    const mc = m && m.connection && m.connection.client;
    if (!mc) return false;
    const mv = bridge.validateClientExePath(mc);
    return mv.ok && mv.resolved.toLowerCase() === v.resolved.toLowerCase();
  });
  if (!registered) return fail('仅允许启动已登记成员的客户端可执行文件');
  const r = bridge.launchClient(v.resolved);
  if (r.ok) {
    logger.record('启动客户端', client, { level: logger.LEVEL.ACTION });
  }
  return r;
});

/**
 * 打开网页端入口（仅 https，使用 new URL() 严格解析）。
 */
ipc.handle('web:open', (e, payload) => {
  const v = netGuard.validateExternalHttpsUrl((payload && payload.url) || '');
  if (!v.ok) return fail(v.error);
  try {
    shell.openExternal(v.url);
  } catch (err) {
    return fail('打开网页入口失败：' + String(err.message || err).slice(0, 120));
  }
  logger.record('打开网页入口', v.url, { level: logger.LEVEL.ACTION });
  return { ok: true, note: '已在浏览器打开网页入口；调度台无法验证登录状态，不代表已连接' };
});

ipc.handle('client:detect', () => {
  return { ok: true, found: bridge.detectClients() };
});

// ============ MCP 管理 ============

ipc.handle('mcp:register', (e, cap) => {
  const r = mcpMod.register(paths.context().files.mcp, cap);
  if (r.ok) logger.record('登记 MCP 能力', cap.name || cap.id, { level: logger.LEVEL.ACTION });
  return r;
});

ipc.handle('mcp:update', (e, payload) => {
  const { id, patch } = payload || {};
  const r = mcpMod.update(paths.context().files.mcp, id, patch);
  if (r.ok) logger.record('更新 MCP 能力', id, { level: logger.LEVEL.ACTION });
  return r;
});

ipc.handle('mcp:reset', () => {
  mcpMod.resetToDefault(paths.context().files.mcp);
  logger.record('恢复默认 MCP 清单', '', { level: logger.LEVEL.ACTION });
  return { ok: true };
});

// ============ 配置导入导出与备份 ============

ipc.handle('config:export', (e, opts) => {
  const o = opts || {};
  const bundle = config.exportBundle({
    members: project.loadMembers(),
    mcp: mcpMod.load(paths.context().files.mcp),
    projects: currentProjects()
  }, o);
  return { ok: true, bundle };
});

ipc.handle('config:import', (e, payload) => {
  const { bundle, mode, previewOnly, confirmedFields } = payload || {};
  const v = config.validateBundle(bundle);
  if (!v.ok) return fail('配置包校验失败：' + v.errors.join('；'));
  const cur = {
    members: project.loadMembers(),
    projects: currentProjects(),
    mcp: mcpMod.load(paths.context().files.mcp)
  };
  const next = config.importBundle(bundle, cur, mode || 'merge', { confirmedFields });
  if (previewOnly === true) {
    return { ok: true, preview: true, warnings: v.warnings, sensitiveDiff: next.sensitiveDiff };
  }
  project.saveMembers(next.members, undefined, { allowReplace: (mode || 'merge') === 'replace' });
  project.saveProjects(next.projects);
  mcpMod.save(paths.context().files.mcp, next.mcp);
  projectsCache = next.projects;
  if (currentProjectId && !(next.projects.projects || []).some(p => p.id === currentProjectId)) {
    currentProjectId = null;
  }
  logger.record('导入配置', '模式：' + (mode || 'merge') +
    '，成员 ' + Object.keys(next.members).length + ' 名',
    { level: logger.LEVEL.ACTION });
  return { ok: true, warnings: v.warnings, sensitiveDiff: next.sensitiveDiff };
});

ipc.handle('config:resetMembers', () => {
  const seed = config.readJSON(path.join(appMain.ROOT, 'config', 'members.default.json'), {});
  const m = {};
  for (const k of Object.keys(seed)) {
    if (k.charAt(0) === '_') continue; // 跳过 _说明 / _字段说明
    m[k] = config.normalizeMember(seed[k], k);
  }
  project.saveMembers(m, undefined, { allowReplace: true });
  logger.record('恢复默认成员配置', Object.keys(m).length + ' 名成员', { level: logger.LEVEL.ACTION });
  return { ok: true, count: Object.keys(m).length };
});

ipc.handle('config:resetProjects', () => {
  const seed = config.readJSON(path.join(appMain.ROOT, 'config', 'projects.default.json'), { projects: [] });
  project.saveProjects(seed);
  // 清空缓存，下次读取时从磁盘重新载入默认项目
  projectsCache = null;
  currentProjectId = null;
  logger.record('恢复默认项目配置', '', { level: logger.LEVEL.ACTION });
  return { ok: true };
});

ipc.handle('config:backup', (e, opts) => {
  const o = opts || {};
  const ps = currentProjects();
  const data = {
    format: 'ai-dispatch-backup',
    formatVersion: 1,
    createdAt: new Date().toISOString(),
    members: project.loadMembers(),
    projects: ps,
    mcp: mcpMod.load(paths.context().files.mcp),
    history: logger.exportEvents()
  };
  try {
    const dir = path.join(paths.context().userDataDir, 'backups');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const fname = 'backup-' + Date.now() + '.json';
    fs.writeFileSync(path.join(dir, fname), JSON.stringify(data, null, 2), 'utf8');
    logger.record('创建备份', fname, { level: logger.LEVEL.ACTION });
    return { ok: true, file: path.join(dir, fname), name: fname };
  } catch (err) {
    return fail(err.message);
  }
});

ipc.handle('config:backupList', () => {
  const dir = path.join(paths.context().userDataDir, 'backups');
  try {
    const items = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => {
        const st = fs.statSync(path.join(dir, f));
        return { name: f, size: st.size, mtime: st.mtimeMs };
      }).sort((a, b) => b.mtime - a.mtime)
      : [];
    return { ok: true, items };
  } catch (err) {
    return { ok: true, items: [] };
  }
});

// ============ AI 调用 ============

ipc.handle('ask', async (e, name, prompt) => {
  const ms = project.loadMembers();
  const m = ms[name];
  if (!m) return fail('成员不存在：' + name);
  if (m.enabled === false) return fail('该 Agent 已停用：' + name);
  const a = Object.assign({}, m.connection, { name });
  try {
    const out = await ai.ask(a, prompt);
    logger.record('AI 调用 ' + name, String(out || '').slice(0, 300),
      { member: name, level: logger.LEVEL.INFO });
    return { ok: true, content: out };
  } catch (err) {
    logger.record('AI 调用失败 ' + name, err.message,
      { member: name, level: logger.LEVEL.ERROR });
    return fail(err.message);
  }
});

// ============ 系统信息 ============

ipc.handle('system:info', () => {
  const info = bridge.systemInfo();
  info.paths = {
    appDir: appMain.ROOT,
    userDataDir: paths.context().userDataDir,
    dataDir: paths.context().dataDir,
    baseDir: paths.context().baseDir
  };
  info.version = require(path.join(appMain.ROOT, 'package.json')).version;
  info.productName = 'AI Farm · AI 调度台';
  info.electronVersion = (process.versions && process.versions.electron) || '';
  info.nodeVersion = (process.versions && process.versions.node) || '';
  info.chromeVersion = (process.versions && process.versions.chrome) || '';
  info.isPackaged = require('electron').app.isPackaged;
  return { ok: true, info };
});

// ============ 窗口控制 ============

ipc.handle('win:fold', () => {
  const r = appMain.foldWindow();
  return r || { ok: false };
});
ipc.handle('win:expand', () => { appMain.expandWindow(); return { ok: true }; });
ipc.handle('win:pin', () => ({ ok: true, pinned: appMain.togglePin() }));
ipc.handle('win:hide', () => { if (appMain.win) appMain.win.hide(); return { ok: true }; });
ipc.handle('win:maximize', () => {
  const w = appMain.win;
  if (!w) return { ok: false };
  if (w.isMaximized()) w.unmaximize(); else w.maximize();
  return { ok: true };
});
ipc.handle('win:setTitleBarTheme', (_e, opts) => {
  const isDark = Boolean(opts && opts.isDark);
  if (typeof appMain.updateTitleBarOverlay === 'function') {
    appMain.updateTitleBarOverlay(isDark);
    return { ok: true, isDark };
  }
  return { ok: false };
});
ipc.handle('win:quit', () => {
  require('electron').app.quit();
  return { ok: true };
});
ipc.handle('win:state', () => ({
  ok: true, folded: appMain.folded, pinned: appMain.pinned
}));

// ============ 统一 Agent Adapter 与模型服务（AI Farm 2.0） ============

/** 模型探针结果缓存（内存态；真实探测后才写入，绝不伪造） */
const modelProbes = { providers: {}, members: {} };

/** 汇总全部项目的任务为扁平列表（附项目信息，状态中文化） */
function allTasksFlat() {
  const ps = currentProjects();
  const out = [];
  for (const p of (ps && ps.projects) || []) {
    for (const t of p.tasks || []) {
      out.push(Object.assign({}, t, {
        projectId: p.id,
        projectName: p.name,
        status: config.zhStatus(t.status)
      }));
    }
  }
  return out;
}

/** 组装统一 Agent Adapter 视图（桌面工作台 / 监控 API / iOS 三端共用） */
function buildAdapters() {
  const ms = project.loadMembers();
  const ps = currentProjects();
  hydrateRuntime(ps, ms);
  const stats = memberStats(ps);
  const history = logger.taskHistoryByMember();
  const cur = currentProject();
  const records = results.recordsByOwner((cur && cur.tasks) || []);
  const all = allTasksFlat();
  return Object.keys(ms).map(n => agentsMod.buildAgentView(n, ms[n], {
    stats: stats,
    tasks: all,
    taskHistory: history,
    records: records[n] || [],
    modelProbe: modelProbes.members[n] || null,
    runtime: Object.assign({}, members.rt(n), {
      agentState: members.agentStateOf(ms[n].connection, members.rt(n))
    })
  }));
}

ipc.handle('agents:adapter', () => buildAdapters());

ipc.handle('models:list', () => {
  const ctx = paths.context();
  const loaded = modelsMod.loadModels(ctx.userDataDir, appMain.ROOT);
  return {
    schemaVersion: loaded.registry.schemaVersion,
    source: loaded.source,
    providers: loaded.registry.providers.map(p =>
      modelsMod.providerView(p, modelProbes.providers[p.id] || null)),
    usage: modelsMod.usageSummary(ctx.userDataDir),
    recent: modelsMod.readUsage(ctx.userDataDir, 50)
  };
});

/**
 * 真实探测：模型服务商 + API 直连成员。
 * 无密钥的服务商返回「未配置密钥」，绝不伪造可用。
 */
ipc.handle('models:probe', async () => {
  const ctx = paths.context();
  const loaded = modelsMod.loadModels(ctx.userDataDir, appMain.ROOT);
  for (const p of loaded.registry.providers) {
    if (!p.enabled) continue;
    modelProbes.providers[p.id] = await modelsMod.probeProvider(p, ctx.userDataDir);
  }
  const ms = project.loadMembers();
  for (const n of Object.keys(ms)) {
    if (ms[n].enabled === false) continue;
    const c = ms[n].connection;
    if (c.mode !== 'api' || !c.url || !c.model) continue;
    modelProbes.members[n] = await modelsMod.probeProvider({
      id: 'member:' + n,
      name: n,
      baseUrl: c.url,
      apiKeyEnv: c.env || '',
      allowLocalHttp: c.allowLocalHttp === true,
      allowCustomHost: c.allowCustomHost === true,
      defaultModel: c.model,
      capabilities: [],
      timeoutMs: 20000,
      retry: { maxAttempts: 1, backoffMs: 0 },
      usageTracking: true,
      enabled: true
    }, ctx.userDataDir);
  }
  logger.record('模型探测', '已探测模型服务商与成员接口可用性', { level: logger.LEVEL.ACTION });
  return { ok: true, providers: modelProbes.providers, members: modelProbes.members };
});

/**
 * 统一模型调用。
 * 工具（tools）仅透传给模型；返回的 toolCalls 一律交回调度中心 / 人工审批，
 * 本层与渲染层都不会自动执行任何工具。
 */
ipc.handle('models:call', async (e, params) => {
  const ctx = paths.context();
  const loaded = modelsMod.loadModels(ctx.userDataDir, appMain.ROOT);
  const p = params || {};
  let provider = null;
  let providerId = p.providerId || '';
  if (p.memberName) {
    const ms = project.loadMembers();
    const m = ms[p.memberName];
    if (!m) return fail('成员不存在：' + p.memberName);
    if (m.enabled === false) return fail('该 Agent 已停用：' + p.memberName);
    const c = m.connection;
    if (c.mode !== 'api') {
      return fail('该成员不是 API 直连模式（' + (c.access || '手动交接') + '），无法通过模型层调用');
    }
    // 成本与用量限制：月度 Token 上限阻断；单次调用上限截断 maxTokens
    const cl = m.costLimit || {};
    const usage = modelsMod.usageSummary(ctx.userDataDir);
    const usedMonthly = (usage.monthlyTokensByMember || {})[p.memberName] || 0;
    if (cl.monthlyTokens > 0 && usedMonthly >= cl.monthlyTokens) {
      return fail('该 Agent 本月 Token 额度已用尽（' + usedMonthly + '/' + cl.monthlyTokens + '），已阻止调用');
    }
    if (cl.maxTokensPerCall > 0 && (!Number.isFinite(p.maxTokens) || p.maxTokens > cl.maxTokensPerCall)) {
      p.maxTokens = cl.maxTokensPerCall;
    }
    providerId = 'member:' + p.memberName;
    provider = modelsMod.normalizeProvider({
      id: providerId,
      name: p.memberName + '（成员接口）',
      baseUrl: c.url,
      apiKeyEnv: c.env || '',
      allowLocalHttp: c.allowLocalHttp === true,
      allowCustomHost: c.allowCustomHost === true,
      defaultModel: c.model,
      capabilities: ['chat', 'function-calling'],
      timeoutMs: 60000,
      retry: { maxAttempts: 1, backoffMs: 0 },
      usageTracking: true,
      enabled: true
    });
  } else {
    provider = modelsMod.findProvider(loaded.registry, providerId);
    if (!provider) return fail('未登记的模型服务商：' + providerId);
    if (!provider.enabled) return fail('该模型服务商未启用，请先在「模型服务」页启用');
  }
  const toolNames = (Array.isArray(p.tools) ? p.tools : [])
    .map(t => (t && t.function && t.function.name) || (t && t.name) || '')
    .filter(Boolean);
  logger.record('模型调用',
    (provider.name || providerId) + ' · ' + (p.modelOverride || provider.defaultModel) +
    (toolNames.length ? ' · 请求工具 ' + toolNames.join('/') : ''),
    { level: logger.LEVEL.ACTION });
  const r = await modelsMod.callModel({ providers: [provider] }, ctx.userDataDir, {
    providerId: provider.id,
    messages: Array.isArray(p.messages) && p.messages.length
      ? p.messages
      : [{ role: 'user', content: String(p.prompt || '') }],
    tools: Array.isArray(p.tools) ? p.tools : undefined,
    temperature: p.temperature,
    maxTokens: p.maxTokens,
    modelOverride: p.modelOverride,
    responseFormat: p.responseFormat,
    member: p.memberName || ''
  });
  if (r.ok && Array.isArray(r.toolCalls) && r.toolCalls.length) {
    logger.record('工具调用请求（待审批）',
      '模型请求调用工具：' + r.toolCalls.map(t => t.name).join(', ') + '，尚未执行',
      { level: logger.LEVEL.WARN });
  }
  return r;
});

ipc.handle('models:save', (e, patch) => {
  const ctx = paths.context();
  const p = patch || {};
  const loaded = modelsMod.loadModels(ctx.userDataDir, appMain.ROOT);
  const registry = loaded.registry;
  const id = String(p.id || '').trim();

  // 删除自定义/默认模型服务商；被 Agent 引用时拒绝删除，避免悬空配置
  if (p.delete === true) {
    if (!id) return fail('缺少服务商 ID');
    const idx = registry.providers.findIndex(x => x.id === id);
    if (idx < 0) return fail('未登记的模型服务商：' + id);
    const ms = project.loadMembers();
    const refs = Object.values(ms).filter(m => m.connection && m.connection.providerId === id).map(m => m.name);
    if (refs.length) return fail('仍有 Agent 使用该模型服务商（' + refs.join('、') + '），请先修改这些 Agent 的连接方式');
    registry.providers.splice(idx, 1);
    modelsMod.saveModels(ctx.userDataDir, registry);
    delete modelProbes.providers[id];
    logger.record('删除模型服务商', id, { level: logger.LEVEL.ACTION });
    return { ok: true, source: 'user', file: path.join(ctx.userDataDir, 'models.json') };
  }

  const existing = modelsMod.findProvider(registry, id);
  const isCreate = !existing;

  if (isCreate) {
    if (!p.create) return fail('未登记的模型服务商');
    if (registry.providers.some(x => x.id === id)) return fail('服务商 ID 已存在：' + id);
  }

  // 构造候选配置并校验（只保存字段，不接受/不落盘任何密钥值）
  const base = existing || {};
  const candidate = modelsMod.normalizeProvider(Object.assign({}, base, {
    id: id,
    name: p.name !== undefined ? p.name : base.name,
    baseUrl: p.baseUrl !== undefined ? p.baseUrl : base.baseUrl,
    apiKeyEnv: p.apiKeyEnv !== undefined ? p.apiKeyEnv : base.apiKeyEnv,
    allowLocalHttp: p.allowLocalHttp !== undefined ? p.allowLocalHttp === true : base.allowLocalHttp === true,
    allowCustomHost: p.allowCustomHost !== undefined ? p.allowCustomHost === true : base.allowCustomHost === true,
    defaultModel: p.defaultModel !== undefined ? p.defaultModel : base.defaultModel,
    models: p.models !== undefined ? p.models : base.models,
    capabilities: p.capabilities !== undefined ? p.capabilities : base.capabilities,
    timeoutMs: p.timeoutMs !== undefined ? Number(p.timeoutMs) : base.timeoutMs,
    retry: p.retry !== undefined ? p.retry : (p.maxAttempts !== undefined || p.backoffMs !== undefined
      ? Object.assign({}, base.retry, {
        maxAttempts: p.maxAttempts !== undefined ? Number(p.maxAttempts) : (base.retry && base.retry.maxAttempts),
        backoffMs: p.backoffMs !== undefined ? Number(p.backoffMs) : (base.retry && base.retry.backoffMs)
      })
      : base.retry),
    usageTracking: p.usageTracking !== undefined ? p.usageTracking !== false : base.usageTracking,
    enabled: p.enabled !== undefined ? p.enabled === true : base.enabled === true,
    note: p.note !== undefined ? p.note : base.note
  }));
  const v = modelsMod.validateProvider(candidate);
  if (!v.ok) return fail('模型服务商配置不合法：' + v.errors.join('；'));

  if (isCreate) registry.providers.push(candidate);
  else registry.providers[registry.providers.findIndex(x => x.id === id)] = candidate;
  modelsMod.saveModels(ctx.userDataDir, registry);
  logger.record(isCreate ? '新增模型服务商' : '保存模型服务商配置',
    candidate.id + ' · enabled=' + candidate.enabled + ' · model=' + candidate.defaultModel,
    { level: logger.LEVEL.ACTION });
  return { ok: true, created: isCreate, source: 'user', file: path.join(ctx.userDataDir, 'models.json') };
});

ipc.handle('models:usage', () => {
  const ctx = paths.context();
  return {
    summary: modelsMod.usageSummary(ctx.userDataDir),
    recent: modelsMod.readUsage(ctx.userDataDir, 50)
  };
});

// ============ 模板 / 工作区视图过滤 / 三档路由 / 赛马 / 逐段批注（IPC 数据通路） ============

ipc.handle('templates:list', (e, viewer) => {
  const v = (viewer && (viewer.accessRole || viewer.workspace)) ? viewer : null;
  try {
    return { ok: true, templates: templatesMod.listTemplates(v, { userDataDir: paths.context().userDataDir }) };
  } catch (err) {
    return fail(String(err.message || err));
  }
});

ipc.handle('templates:prompt', (e, payload) => {
  const p = payload || {};
  const v = (p.viewer && (p.viewer.accessRole || p.viewer.workspace)) ? p.viewer : null;
  try {
    const prompt = templatesMod.buildTemplatePrompt(p.templateId, p.context || {}, v, { userDataDir: paths.context().userDataDir });
    return { ok: true, prompt };
  } catch (err) {
    return fail(String(err.message || err));
  }
});

ipc.handle('task:listByWorkspace', (e, payload) => {
  const proj = currentProject();
  if (!proj) return fail('没有当前项目');
  const p = payload || {};
  const list = Array.isArray(proj.tasks) ? proj.tasks : [];
  if (p.viewerRole || p.viewerWorkspace || (p.viewer && (p.viewer.accessRole || p.viewer.workspace))) {
    const vRole = p.viewerRole || (p.viewer && p.viewer.accessRole) || 'member';
    const rawVw = p.viewerWorkspace !== undefined ? p.viewerWorkspace : (p.viewer && p.viewer.workspace);
    const parsedVw = rawVw ? workspacesMod.parseWorkspaceStrict(rawVw) : 'shared';
    if (!parsedVw) return fail('viewerWorkspace 无效');
    const filtered = workspacesMod.filterTasksForMember(list, {
      accessRole: vRole,
      workspace: parsedVw
    });
    return { ok: true, tasks: filtered };
  }
  // 无显式 viewer 时 fail-closed 直接拒绝
  return fail('缺少有效的 viewer 身份参数');
});

ipc.handle('models:route', async (e, payload) => {
  const p = payload || {};
  const ctx = paths.context();
  const loaded = modelsMod.loadModels(ctx.userDataDir, appMain.ROOT);
  const proj = currentProject();
  const task = (p.taskId && proj) ? (tasks.findTask(proj, p.taskId) || { id: p.taskId }) : (p.task || {});
  if (p.modelTier) task.modelTier = routerMod.normalizeTier(p.modelTier);
  if (typeof p.important === 'boolean') task.important = p.important;
  if (p.dryRun) {
    return { ok: true, dryRun: true, chain: routerMod.planTierChain(task) };
  }
  const res = await routerMod.routeAndCall({
    registry: loaded.registry,
    userDataDir: ctx.userDataDir,
    task,
    messages: Array.isArray(p.messages) ? p.messages : []
  });
  if (p.taskId && proj && res.ok) saveProjects();
  return res;
});

ipc.handle('models:race', async (e, payload) => {
  const p = payload || {};
  const ctx = paths.context();
  const loaded = modelsMod.loadModels(ctx.userDataDir, appMain.ROOT);
  const proj = currentProject();
  const task = (p.taskId && proj) ? (tasks.findTask(proj, p.taskId) || { id: p.taskId }) : (p.task || {});
  if (p.taskId && proj && task && task.workspace) {
    const access = assertTaskWorkspaceAccess(task, p);
    if (!access.ok) return fail(access.error);
  }

  let candidates = Array.isArray(p.candidates) ? p.candidates.filter(c => c && c.providerId).slice(0, 2) : [];
  if (candidates.length < 2 && Array.isArray(p.tiers) && p.tiers.length >= 2) {
    const enabled = ((loaded.registry && loaded.registry.providers) || []).filter(pr => pr && pr.enabled);
    if (enabled.length < 2) {
      return fail('当前已启用的模型服务商不足 2 个，请先在「模型服务」页启用至少 2 个服务商并配置环境变量密钥');
    }
    candidates = p.tiers.slice(0, 2).map((tier, idx) => {
      const match = enabled.find(pr => pr.tier === tier) || enabled[idx % enabled.length];
      return { providerId: match.id, model: match.defaultModel || '', tier: String(tier || 'main') };
    });
  }
  if (candidates.length < 2) {
    return fail('双模型赛马至少需要 2 个候选模型，请先在「模型服务」页启用至少 2 个服务商');
  }

  const messages = Array.isArray(p.messages) && p.messages.length
    ? p.messages
    : [{ role: 'user', content: tasks.buildPrompt(task, task.owner || '待定', proj || {}, {}) }];

  try {
    return await raceMod.runDualModelRace({
      registry: loaded.registry,
      userDataDir: ctx.userDataDir,
      task,
      messages,
      candidates
    });
  } catch (err) {
    return fail('双模型赛马执行失败：' + String((err && err.message) || err).slice(0, 160));
  }
});

/** 人工选定双模型赛马胜者：写入结果进入「等待人工确认」并记录赛马历史与派发台账 */
ipc.handle('task:raceSelect', (e, payload) => {
  const p = payload || {};
  const proj = currentProject();
  if (!proj) return fail('没有当前项目');
  if (proj.archived === true) return fail('已归档项目为只读，请先恢复后再操作');
  const task = tasks.findTask(proj, p.taskId);
  if (!task) return fail('任务不存在');
  const access = assertTaskWorkspaceAccess(task, p);
  if (!access.ok) return fail(access.error);
  const cand = p.candidate || {};
  const content = String(cand.content || '').trim();
  if (!content) return fail('所选候选结果为空，无法写入');
  const dirCheck = project.assertHandoffDirSafe(proj, paths.context().baseDir);
  if (!dirCheck.ok) return fail('交接目录越界或为空，已拒绝写入：' + dirCheck.errors.join('；'));

  const lr = safeLoadLedger();
  if (!lr.ok) return fail(lr.error);
  const ledger = lr.ledger;
  const active = workflow.activeEntry(ledger, proj.id, task.id);
  const st = config.zhStatus(task.status);
  if (st === config.TASK.DONE || st === config.TASK.CANCELLED) {
    return fail('终态任务（' + st + '）不可写入赛马结果，请先显式重开或重试');
  }

  const memberName = task.owner || '赛马选定';
  const r = results.importResult(proj, task, memberName, content, '', paths.context().baseDir);
  if (!r.ok) return fail(r.error);

  const raceHistory = Array.isArray(task.raceHistory) ? task.raceHistory.slice(-9) : [];
  raceHistory.push({
    selectedAt: Date.now(),
    providerId: String(cand.providerId || ''),
    model: String(cand.model || ''),
    latencyMs: Number(cand.latencyMs) || 0,
    estimatedCostUsd: Number(cand.estimatedCostUsd) || 0,
    tokenUsage: cand.usage || null,
    summary: String(p.raceSummary || '').slice(0, 600)
  });
  tasks.applyPatch(task, {
    raceHistory,
    actualProvider: String(cand.providerId || ''),
    actualModel: String(cand.model || ''),
    estimatedCostUsd: Number(cand.estimatedCostUsd) || 0,
    tokenUsage: cand.usage || null
  });

  if (!active) {
    workflow.recordDispatch(ledger, {
      projectId: proj.id,
      taskId: task.id,
      member: memberName,
      execMode: task.execMode || workflow.EXEC_MODE.API
    });
  }
  const latest = workflow.activeEntry(ledger, proj.id, task.id);
  if (latest) {
    latest.status = workflow.LEDGER.AWAITING_REVIEW;
    latest.resultPreview = content.replace(/\s+/g, ' ').trim().slice(0, 300);
    latest.resultAt = Date.now();
  }
  const sr = safeSaveLedger(ledger);
  if (!sr.ok) return fail(sr.error);
  saveProjects();
  logger.record('赛马选胜', task.id + ' → ' + String(cand.providerId || '') + '/' + String(cand.model || ''),
    { taskId: task.id, member: memberName, projectId: proj.id, workspace: task.workspace || 'shared', level: logger.LEVEL.ACTION });
  return { ok: true, file: r.file, status: task.status, task };
});

ipc.handle('task:annotate', (e, payload) => {
  const p = payload || {};
  const proj = currentProject();
  const task = (p.taskId && proj) ? (tasks.findTask(proj, p.taskId) || {}) : (p.task || {});
  if (p.taskId && proj && task && task.workspace) {
    const access = assertTaskWorkspaceAccess(task, p);
    if (!access.ok) return fail(access.error);
  }
  const round = annotationsMod.createAnnotationRound({
    round: p.round || ((Array.isArray(task.annotationRounds) ? task.annotationRounds.length : 0) + 1),
    previousResult: p.previousResult || '',
    annotations: Array.isArray(p.annotations) ? p.annotations : []
  });
  const prompt = annotationsMod.buildRevisionPrompt({
    task,
    annotationRound: round,
    summaryNote: p.summaryNote || ''
  });
  return { ok: true, round, prompt };
});

/** 段落批注汇总并打回重派：持久化 annotationRounds，若任务在待确认则走现有退回流 */
ipc.handle('task:annotateReturn', (e, payload) => {
  const p = payload || {};
  const proj = currentProject();
  if (!proj) return fail('没有当前项目');
  if (proj.archived === true) return fail('已归档项目为只读，请先恢复后再操作');
  const task = tasks.findTask(proj, p.taskId);
  if (!task) return fail('任务不存在');
  const access = assertTaskWorkspaceAccess(task, p);
  if (!access.ok) return fail(access.error);

  const existingRounds = Array.isArray(task.annotationRounds) ? task.annotationRounds : [];
  const round = annotationsMod.createAnnotationRound({
    round: existingRounds.length + 1,
    previousResult: p.previousResult || '',
    annotations: Array.isArray(p.annotations) ? p.annotations : []
  });
  const summaryNote = String(p.summaryNote || '').trim();
  if (!round.annotations.length && !summaryNote) {
    return fail('请至少填写一条段落批注或总体意见');
  }
  const revisionPrompt = annotationsMod.buildRevisionPrompt({
    task,
    annotationRound: round,
    summaryNote
  });
  const nextRounds = existingRounds.slice(-19).concat([round]);
  const returnSummary = summaryNote || round.annotations.map(a => `[${a.paragraphId}][${a.kindLabel}] ${a.comment}`).join('；');

  let returned = false;
  const st = config.zhStatus(task.status);
  if (st === config.TASK.CONFIRM) {
    const lr = safeLoadLedger();
    if (!lr.ok) return fail(lr.error);
    const ledger = lr.ledger;
    const hasAwaiting = !!workflow.awaitingReviewEntry(ledger, proj.id, task.id);
    if (hasAwaiting) {
      const rv = results.applyReview(task, results.REVIEW.RETURNED, { reason: returnSummary });
      if (!rv.ok) return fail(rv.error);
      workflow.closeActive(ledger, proj.id, task.id, workflow.LEDGER.RETURNED, {
        reviewVerdict: results.REVIEW.RETURNED,
        reviewAt: Date.now(),
        returnReason: task.returnReason
      });
      const sr = safeSaveLedger(ledger);
      if (!sr.ok) return fail(sr.error);
      if (task.owner) members.markHandoff(task.owner, task.id, task.title);
      returned = true;
    }
  }

  tasks.applyPatch(task, {
    annotationRounds: nextRounds,
    returnReason: returnSummary.slice(0, 500)
  });
  saveProjects();
  logger.record('段落批注打回', task.id + '（第 ' + round.round + ' 轮，' + round.annotations.length + ' 条批注）',
    { taskId: task.id, member: task.owner, projectId: proj.id, workspace: task.workspace || 'shared', level: logger.LEVEL.ACTION });
  return { ok: true, round, revisionPrompt, returned, status: task.status, task };
});

// ============ 云端队列面板与执行器管理 ============

function buildCloud3D(userDataDir, cloudStatusOverride) {
  const pubCfg = cloudMod.getPublicConfig(userDataDir, safeStorage);
  return statusDict.evaluateCloud3DStatus(pubCfg, cloudStatusOverride || null, executorManager.getStatus());
}

ipc.handle('cloud:configGet', () => {
  const ctx = paths.context();
  const cfg = cloudMod.getPublicConfig(ctx.userDataDir, safeStorage);
  return { ok: true, config: cfg, statusDimensions: buildCloud3D(ctx.userDataDir, null) };
});

function startExecutorWithCurrentConfig(opts) {
  const ctx = paths.context();
  const o = opts || {};
  const secrets = cloudMod.getDecryptedSecrets(ctx.userDataDir, safeStorage);
  if (!secrets.serverUrl) return fail('尚未配置云端服务器 URL');
  if (secrets.decryptError && !secrets.executorToken) return fail(secrets.decryptError);
  if (!secrets.executorToken) return fail('尚未配置执行器令牌');
  if (o.handlerMode === 'echo' && !cloudMod.isLoopbackUrl(secrets.serverUrl)) {
    return fail('禁止对远端云端队列启动 echo 回显处理器（防假完成），请使用 default 真执行通道');
  }
  const handlerMode = (o.handlerMode === 'echo' || o.handlerMode === 'default')
    ? o.handlerMode : secrets.handlerMode;
  if (secrets.coercedFromEcho && !o.handlerMode) {
    logger.record('执行器模式切换', '检测到远端队列旧配置 handler=echo，已自动切换为 default 真执行通道',
      { level: logger.LEVEL.WARN });
  }
  const gem = executorGeminiMod.getDecryptedKey(ctx.userDataDir, safeStorage);
  const arkApiKey = providerPanelMod.getCardDecryptedKey(ctx.userDataDir, 'doubao', safeStorage);
  const adaptionApiKey = providerPanelMod.getCardDecryptedKey(ctx.userDataDir, 'adaption', safeStorage);
  const amdApiKey = providerPanelMod.getCardDecryptedKey(ctx.userDataDir, 'amd', safeStorage);
  const groqApiKey = providerPanelMod.getCardDecryptedKey(ctx.userDataDir, 'groq', safeStorage);
  const autoReconnect = o.autoReconnect !== undefined ? o.autoReconnect === true : secrets.autoClaim === true;
  const r = executorManager.start({
    appDir: ctx.appDir || appMain.ROOT,
    resourcesPath: process.resourcesPath,
    userDataDir: ctx.userDataDir,
    serverUrl: secrets.serverUrl,
    executorToken: secrets.executorToken,
    adminToken: secrets.adminToken,
    geminiApiKey: (gem.enabled && gem.apiKey) ? gem.apiKey : '',
    geminiMonthlyCapHkd: gem.monthlyCapHkd,
    arkApiKey: arkApiKey || '',
    adaptionApiKey: adaptionApiKey || '',
    amdApiKey: amdApiKey || '',
    groqApiKey: groqApiKey || '',
    autoReconnect,
    handlerMode,
    onStatus: st => broadcast('executor:status', Object.assign({}, st, {
      statusDimensions: buildCloud3D(ctx.userDataDir, null)
    }))
  });
  if (r.ok) {
    logger.record('启动执行器', 'handler=' + handlerMode + ' · autoReconnect=' + autoReconnect + ' · url=' + secrets.serverUrl,
      { level: logger.LEVEL.ACTION });
  }
  return r;
}

function maybeAutoStartExecutor() {
  try {
    const ctx = paths.context();
    if (!ctx || !ctx.userDataDir) return { ok: false, skipped: true, reason: 'no_user_data' };
    const secrets = cloudMod.getDecryptedSecrets(ctx.userDataDir, safeStorage);
    if (!secrets.autoClaim) return { ok: false, skipped: true, reason: 'auto_claim_disabled' };
    if (!secrets.serverUrl || !secrets.executorToken) {
      return { ok: false, skipped: true, reason: 'missing_url_or_token' };
    }
    const st = executorManager.getStatus();
    if (st.running || st.state === 'starting' || st.state === 'reconnecting') {
      return { ok: true, skipped: true, status: st };
    }
    return startExecutorWithCurrentConfig({ autoReconnect: true });
  } catch (e) {
    return { ok: false, skipped: true, reason: String((e && e.message) || e).slice(0, 120) };
  }
}

ipc.handle('cloud:configSave', async (e, patch) => {
  const ctx = paths.context();
  const p = patch || {};
  const r = cloudMod.saveConfig(ctx.userDataDir, p, safeStorage);
  if (r.ok) {
    logger.record('保存云端队列配置', 'url=' + (r.config.serverUrl || '（空）') + ' · handler=' + r.config.handlerMode + ' · autoClaim=' + r.config.autoClaim,
      { level: logger.LEVEL.ACTION });
    if (p.syncExecutor === true) {
      if (r.config.autoClaim && r.config.serverUrl && r.config.executorTokenConfigured) {
        const curSt = executorManager.getStatus();
        if (!curSt.running && curSt.state !== 'starting' && curSt.state !== 'reconnecting') {
          startExecutorWithCurrentConfig({ autoReconnect: true });
        }
      } else if (!r.config.autoClaim) {
        const curSt = executorManager.getStatus();
        if (curSt.running || curSt.state === 'starting' || curSt.state === 'reconnecting') {
          await executorManager.stop(5000);
        }
      }
      r.executorStatus = executorManager.getStatus();
    }
    r.statusDimensions = buildCloud3D(ctx.userDataDir, null);
  }
  return r;
});

ipc.handle('cloud:testConnection', async (e, payload) => {
  const ctx = paths.context();
  const p = payload || {};
  const res = await cloudMod.probeCloudConnection(ctx.userDataDir, safeStorage, {
    serverUrl: p.serverUrl,
    token: p.token
  });
  const synthStatus = res && res.gateStatus
    ? { health: { ok: res.gateStatus === 'PASS', error: res.gateStatus === 'FAIL' ? (res.error || '连接失败') : '' } }
    : null;
  res.statusDimensions = buildCloud3D(ctx.userDataDir, synthStatus);
  return res;
});

ipc.handle('cloud:status', async () => {
  const ctx = paths.context();
  const res = await cloudMod.fetchCloudStatus(ctx.userDataDir, safeStorage);
  if (res && typeof res === 'object') {
    res.statusDimensions = buildCloud3D(ctx.userDataDir, res);
  }
  return res;
});

ipc.handle('cloud:taskDetail', async (e, payload) => {
  return cloudMod.fetchCloudTaskDetail(paths.context().userDataDir, safeStorage, payload);
});

ipc.handle('cloud:alertAck', async (e, payload) => {
  const ctx = paths.context();
  const r = await cloudMod.ackCloudAlert(ctx.userDataDir, safeStorage, payload || {});
  if (r.ok) {
    logger.record('确认云端告警', String((payload && payload.alertId) || ''), { level: logger.LEVEL.ACTION });
  }
  return r;
});

ipc.handle('cloud:taskApprove', async (e, payload) => {
  const ctx = paths.context();
  const r = await cloudMod.approveCloudTask(ctx.userDataDir, safeStorage, payload || {});
  if (r.ok) {
    logger.record('批准云端任务', String((payload && payload.taskId) || ''), { level: logger.LEVEL.ACTION });
  }
  return r;
});

ipc.handle('cloud:taskReject', async (e, payload) => {
  const ctx = paths.context();
  const r = await cloudMod.rejectCloudTask(ctx.userDataDir, safeStorage, payload || {});
  if (r.ok) {
    logger.record('拒绝云端任务', String((payload && payload.taskId) || ''), { level: logger.LEVEL.ACTION });
  }
  return r;
});

ipc.handle('cloud:taskVerify', async (e, payload) => {
  const ctx = paths.context();
  const r = await cloudMod.verifyCloudTask(ctx.userDataDir, safeStorage, payload || {});
  if (r.ok) {
    logger.record('复核云端任务', String((payload && payload.taskId) || '') + ' · ' + String((payload && payload.verdict) || 'approve'), { level: logger.LEVEL.ACTION });
  }
  return r;
});

ipc.handle('cloud:watchdogSelfTest', async () => {
  const ctx = paths.context();
  return cloudMod.fetchWatchdogSelfTest(ctx.userDataDir, safeStorage);
});

ipc.handle('cloud:watchdogSelfTestRun', async (e, payload) => {
  const ctx = paths.context();
  const r = await cloudMod.runWatchdogSelfTest(ctx.userDataDir, safeStorage, payload || {});
  logger.record('重跑 Watchdog 守卫自测', r.ok ? 'PASS' : 'FAIL', { level: logger.LEVEL.ACTION });
  return r;
});

ipc.handle('cloud:dispatch', async (e, payload) => {
  const ctx = paths.context();
  const r = await cloudMod.dispatchCloudTask(ctx.userDataDir, safeStorage, payload || {});
  if (r.ok && r.dispatched) {
    logger.record('确认派发云端任务', String((r.task && r.task.id) || ''), { level: logger.LEVEL.ACTION });
  }
  return r;
});

ipc.handle('cloud:setDispatchMode', async (e, payload) => {
  const ctx = paths.context();
  const r = await cloudMod.setCloudDispatchMode(ctx.userDataDir, safeStorage, payload || {});
  if (r.ok) {
    logger.record('切换云端调度模式', 'mode=' + r.mode, { level: logger.LEVEL.ACTION });
  }
  return r;
});

ipc.handle('cloud:screenshots', async (e, payload) => {
  const ctx = paths.context();
  return cloudMod.fetchCloudScreenshots(ctx.userDataDir, safeStorage, payload || {});
});

ipc.handle('cloud:screenshotImage', async (e, payload) => {
  const ctx = paths.context();
  return cloudMod.fetchCloudScreenshotImage(ctx.userDataDir, safeStorage, payload || {});
});

ipc.handle('cloud:localScreenState', () => {
  const ctx = paths.context();
  return cloudMod.readLocalScreenState(ctx.userDataDir);
});

ipc.handle('cloud:executorStatus', () => {
  const ctx = paths.context();
  return { ok: true, status: executorManager.getStatus(), statusDimensions: buildCloud3D(ctx.userDataDir, null) };
});

ipc.handle('cloud:executorStart', (e, opts) => {
  const ctx = paths.context();
  const r = startExecutorWithCurrentConfig(opts || {});
  if (r && typeof r === 'object') {
    r.statusDimensions = buildCloud3D(ctx.userDataDir, null);
  }
  return r;
});

ipc.handle('cloud:executorStop', async () => {
  const ctx = paths.context();
  const r = await executorManager.stop(5000);
  if (r && typeof r === 'object') {
    r.statusDimensions = buildCloud3D(ctx.userDataDir, null);
  }
  logger.record('停止执行器', '已发送优雅退出信号', { level: logger.LEVEL.ACTION });
  return r;
});

// ============ 奶蛙桌面悬浮窗 IPC ============

ipc.handle('naiwa:getState', () => {
  return { ok: true, state: appMain.getNaiwaPayload ? appMain.getNaiwaPayload() : null };
});

ipc.handle('naiwa:sync', (e, patch) => {
  const st = appMain.syncNaiwaState ? appMain.syncNaiwaState(patch || {}) : null;
  return { ok: true, state: st };
});

ipc.handle('naiwa:setPrefs', (e, patch) => {
  const st = appMain.updateNaiwaPrefs ? appMain.updateNaiwaPrefs(patch || {}) : null;
  return { ok: true, state: st };
});

ipc.handle('naiwa:setDockEdge', (e, payload) => {
  const p = payload || {};
  const st = appMain.setNaiwaDockEdge ? appMain.setNaiwaDockEdge(p.edge, p.peeked) : null;
  return { ok: true, state: st };
});

ipc.handle('naiwa:toggleMain', () => {
  return appMain.toggleMainWindowVisibility ? appMain.toggleMainWindowVisibility() : { ok: false };
});

if (ipcMain && typeof ipcMain.on === 'function') {
  ipcMain.on('naiwa:pointerDown', (e, payload) => {
    if (!isTrustedIpcEvent(e, 'naiwa:pointerDown')) return;
    const p = payload || {};
    if (appMain.handleNaiwaPointerDown) appMain.handleNaiwaPointerDown(p.screenX, p.screenY);
  });
  ipcMain.on('naiwa:pointerMove', (e, payload) => {
    if (!isTrustedIpcEvent(e, 'naiwa:pointerMove')) return;
    const p = payload || {};
    if (appMain.handleNaiwaPointerMove) appMain.handleNaiwaPointerMove(p.screenX, p.screenY);
  });
  ipcMain.on('naiwa:pointerUp', e => {
    if (!isTrustedIpcEvent(e, 'naiwa:pointerUp')) return;
    if (appMain.handleNaiwaPointerUp) appMain.handleNaiwaPointerUp();
  });
  ipcMain.on('naiwa:hover', (e, payload) => {
    if (!isTrustedIpcEvent(e, 'naiwa:hover')) return;
    const p = payload || {};
    if (appMain.handleNaiwaHover) appMain.handleNaiwaHover(p.entering === true);
  });
  ipcMain.on('naiwa:contextMenu', e => {
    if (!isTrustedIpcEvent(e, 'naiwa:contextMenu')) return;
    if (appMain.showNaiwaContextMenu) appMain.showNaiwaContextMenu();
  });
}

// ============ 轻活 / 重活分档路由 ============

ipc.handle('tierRouting:get', () => {
  const ctx = paths.context();
  return { ok: true, rules: tierRoutingMod.loadTierRules(ctx.userDataDir) };
});

ipc.handle('tierRouting:save', (e, patch) => {
  const ctx = paths.context();
  const rules = tierRoutingMod.saveTierRules(ctx.userDataDir, patch || {});
  logger.record('保存分档路由规则', 'enabled=' + rules.enabled + ' · light=' + rules.lightTarget.member + ' · review=' + (rules.reviewTarget ? rules.reviewTarget.member : '') + ' · heavy=' + rules.heavyTarget.member,
    { level: logger.LEVEL.ACTION });
  return { ok: true, rules };
});

ipc.handle('tierRouting:classify', (e, payload) => {
  const ctx = paths.context();
  const p = payload || {};
  const rules = tierRoutingMod.loadTierRules(ctx.userDataDir);
  const snap = providerPanelMod.getPublicSnapshot(ctx.userDataDir, safeStorage, ctx.appDir || appMain.ROOT);
  return {
    ok: true,
    result: tierRoutingMod.classifyTaskTier(p.task || {}, rules, p.override, {
      providerPanel: snap,
      manualModel: p.manualModel
    })
  };
});

// ============ 模型供应商实时管理面板 ============

ipc.handle('providerPanel:get', () => {
  const ctx = paths.context();
  return { ok: true, snapshot: providerPanelMod.getPublicSnapshot(ctx.userDataDir, safeStorage, ctx.appDir || appMain.ROOT) };
});

ipc.handle('providerPanel:save', (e, payload) => {
  const ctx = paths.context();
  const r = providerPanelMod.saveProviderCard(ctx.userDataDir, payload || {}, safeStorage, ctx.appDir || appMain.ROOT);
  if (r.ok && r.card) {
    logger.record('保存模型供应商卡片',
      `id=${r.card.id} · model=${r.card.model || '—'} · effort=${r.card.thinkingEffort} · key=${r.card.keyConfigured ? 'configured' : 'empty'}`,
      { level: logger.LEVEL.ACTION });
  }
  return r;
});

ipc.handle('providerPanel:refresh', async (e, payload) => {
  const ctx = paths.context();
  const p = payload || {};
  const r = await providerPanelMod.refreshAll({
    userDataDir: ctx.userDataDir,
    safeStorage,
    appDir: ctx.appDir || appMain.ROOT,
    providerId: p.id || ''
  });
  logger.record('刷新模型供应商状态', `target=${p.id || 'all'} · ok=${r.ok}`, { level: logger.LEVEL.ACTION });
  return r;
});

ipc.handle('providerPanel:ping', async (e, payload) => {
  const ctx = paths.context();
  const p = payload || {};
  const r = await providerPanelMod.pingProvider({
    userDataDir: ctx.userDataDir,
    safeStorage,
    appDir: ctx.appDir || appMain.ROOT,
    providerId: p.id || '',
    modelOverride: p.model
  });
  logger.record('模型供应商 Ping 测试', `id=${p.id || ''} · ok=${r.ok} · status=${r.status}`, { level: logger.LEVEL.ACTION });
  return r;
});

// ============ Antigravity（agy CLI）直派通道 ============

ipc.handle('agyDirect:run', async (e, payload) => {
  const p = payload || {};
  const readonly = p.readonly !== false;
  if (!readonly && p.confirm !== true) {
    return fail('非只读直派需要显式 confirm:true 人工确认');
  }
  const r = await agyDirectMod.runAgyDirectTask({
    prompt: p.prompt,
    model: p.model,
    effort: p.effort,
    readonly,
    timeoutSec: p.timeoutSec,
    measureUsage: p.measureUsage !== false
  });
  const totalTok = (r.usage && r.usage.totalTokens) || 0;
  logger.record('agy 直派任务',
    `ok=${r.ok} · readonly=${readonly} · latency=${r.latencyMs}ms · tokens=${totalTok}`,
    { level: logger.LEVEL.ACTION });
  return r;
});

// ============ 执行器 Gemini API 配置与月上限 ============

ipc.handle('executorGemini:get', () => {
  const ctx = paths.context();
  return { ok: true, config: executorGeminiMod.getPublicConfig(ctx.userDataDir, safeStorage) };
});

ipc.handle('executorGemini:save', (e, payload) => {
  const ctx = paths.context();
  const r = executorGeminiMod.saveConfig(ctx.userDataDir, payload || {}, safeStorage, ctx.appDir || appMain.ROOT);
  if (r.ok) {
    logger.record('保存执行器 Gemini 配置',
      `enabled=${r.config.enabled} · model=${r.config.model} · cap=HK$${r.config.monthlyCapHkd} · key=${r.config.keyConfigured ? 'configured' : 'empty'}`,
      { level: logger.LEVEL.ACTION });
  }
  return r;
});

ipc.handle('executorGemini:test', async (e, payload) => {
  const ctx = paths.context();
  const p = payload || {};
  const r = await executorGeminiMod.runMinimalTest({
    userDataDir: ctx.userDataDir,
    safeStorage,
    appDir: ctx.appDir || appMain.ROOT,
    modelOverride: p.model
  });
  logger.record('执行器 Gemini 最小连通测试', `ok=${r.ok} · status=${r.status}`, { level: logger.LEVEL.ACTION });
  return r;
});

module.exports = {
  probeAll,
  broadcast,
  currentProject,
  maybeAutoStartExecutor,
  stopExecutor: () => {
    if (providerRefreshHandle) { try { providerRefreshHandle.stop(); } catch (e) { /* ignore */ } providerRefreshHandle = null; }
    return executorManager.stop(3000);
  },
  _executorManager: executorManager
};

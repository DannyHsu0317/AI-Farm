// 配置管理：统一管理成员、项目、MCP 三类配置的读写、校验、导入导出与默认值恢复
//
// 设计原则：
// 1. 配置与源码分离 —— 默认配置在 config/ 目录，运行期配置在用户数据目录。
// 2. 全部使用相对路径 —— 成员客户端路径允许使用 ${APP} / ${HOME} / ${USERPROFILE} 等占位符。
// 3. 敏感凭证不入库 —— 只保存环境变量名（env），不保存密钥本身。
'use strict';

const fs = require('fs');
const path = require('path');
const memberRegistry = require('./member-registry');

// ---------- 状态语义常量（严格区分真实连接 / 手动交接 / 模拟） ----------

/** 接入方式：官方接口 / 手动交接 / 未配置 */
const ACCESS = {
  API: '官方接口',
  MANUAL: '手动交接',
  NONE: '未配置'
};

/** 连接状态：未验证 / 可用 / 连接失败 */
const CONN = {
  UNVERIFIED: '未验证',
  OK: '可用',
  FAILED: '连接失败'
};

/** 连接来源：真实探测 / 手动交接 / 模拟测试 —— 三者不可混淆 */
const CONN_SOURCE = {
  REAL: '真实探测',
  MANUAL: '手动交接',
  MOCK: '模拟测试'
};

/** 任务状态 */
const TASK = {
  IDLE: '空闲',
  HANDOFF: '等待交接',
  RUNNING: '运行中',
  CONFIRM: '等待人工确认',
  DONE: '已完成',
  FAILED: '失败',
  CANCELLED: '已取消'
};

/** 成员类型 */
const MEMBER_TYPE = {
  ORCHESTRATOR: '总指挥',
  WORKER: '执行',
  REVIEWER: '审查',
  WRITER: '文案',
  EXTERNAL: '外部 AI Agent'
};

/**
 * 外部 AI Agent 展示状态（只按事实推导，不手工指定）：
 *   未连接   —— 没有可用的官方授权连接（如 Meta Muse 无公开 API，恒为未连接）
 *   在线     —— 官方接口已验证可用且当前空闲
 *   执行中   —— 官方接口可用且任务运行中
 *   等待授权 —— 任务已回收结果，等待人工确认/授权
 *   执行失败 —— 任务执行失败
 *   异常     —— 连接失败或配置异常
 */
const AGENT_STATE = {
  UNCONNECTED: '未连接',
  ONLINE: '在线',
  EXECUTING: '执行中',
  WAITING_AUTH: '等待授权',
  FAILED: '执行失败',
  ERROR: '异常'
};

/** 权限等级 */
const PERMISSION = {
  READONLY: '只读',
  EDITOR: '可编辑',
  ADMIN: '管理员'
};

/** 账户角色（双成员隔离，与中文职责描述 role 独立） */
const ACCOUNT_ROLE = {
  ADMIN: 'admin',
  MEMBER: 'member'
};

/** 工作区（多成员隔离：工程 / 受控 / 共享） */
const WORKSPACE = {
  ENGINEERING: 'engineering',
  ACCOUNTING: 'accounting',
  SHARED: 'shared'
};

/** 统一权限体系（AI Farm 2.0）：READ / ANALYZE / EXECUTE / APPROVE，服务端统一检查 */
const PERMISSION_SCOPE = {
  READ: 'READ',
  ANALYZE: 'ANALYZE',
  EXECUTE: 'EXECUTE',
  APPROVE: 'APPROVE'
};

/** 任务状态中文化（兼容历史英文值） */
const STATUS_ZH = {
  idle: TASK.IDLE, handoff: TASK.HANDOFF, running: TASK.RUNNING,
  confirm: TASK.CONFIRM, done: TASK.DONE, failed: TASK.FAILED,
  cancelled: TASK.CANCELLED,
  '空闲': TASK.IDLE, '等待交接': TASK.HANDOFF, '运行中': TASK.RUNNING,
  '等待人工确认': TASK.CONFIRM, '已完成': TASK.DONE, '失败': TASK.FAILED,
  '已取消': TASK.CANCELLED
};

function zhStatus(s) {
  return STATUS_ZH[s] || s || TASK.IDLE;
}

// ---------- 路径占位符解析 ----------
// 避免把某台电脑的绝对路径写死在配置里

/**
 * 展开路径中的占位符。
 * 支持：${APP} 程序所在目录、${USERDATA} 用户数据目录、${HOME} 用户目录、
 *       ${TEMP} 临时目录、${APPDATA} Windows 应用数据目录
 */
function expandPath(p, ctx) {
  if (!p || typeof p !== 'string') return '';
  const env = ctx && ctx.env ? ctx.env : process.env;
  const map = {
    APP: ctx && ctx.appDir ? ctx.appDir : '',
    USERDATA: ctx && ctx.userDataDir ? ctx.userDataDir : '',
    HOME: env.USERPROFILE || env.HOME || '',
    TEMP: env.TEMP || env.TMP || '',
    APPDATA: env.APPDATA || ''
  };
  return p.replace(/\$\{(\w+)\}/g, (m, key) => (map[key] !== undefined ? map[key] : m));
}

/** 读取 JSON，失败返回 fallback */
function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

/** 原子写入 JSON（先写临时文件再改名，避免写一半断电损坏） */
function writeJSON(file, obj) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// ---------- 成员标准化 ----------

/**
 * 把任意来源的成员配置补全为标准结构。
 * 缺少的字段用默认值补齐，保证旧配置也能被读取。
 */
function clampInt(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function normalizeCostLimit(v) {
  const c = v || {};
  return {
    monthlyTokens: clampInt(c.monthlyTokens, 0, 1000000000, 0),
    maxTokensPerCall: clampInt(c.maxTokensPerCall, 0, 1000000, 0)
  };
}

function normalizeMember(raw, fallbackName) {
  const a = raw || {};
  const name = a.displayName || a.name || fallbackName || '未命名成员';
  const memberId = memberRegistry.deriveMemberId(a, name);
  const legacyNames = memberRegistry.normalizeLegacyNames(a.legacyNames, name);
  const conn = a.connection || {};
  const access = conn.access || a.access || ACCESS.MANUAL;
  return {
    memberId: memberId,
    id: memberId,
    displayName: name,
    name: name,
    legacyNames: legacyNames,
    type: a.type || MEMBER_TYPE.WORKER,
    role: a.role || a.duty || '',
    duty: a.duty || a.role || '',
    deliverables: Array.isArray(a.deliverables) ? a.deliverables : [],
    capabilities: Array.isArray(a.capabilities) ? a.capabilities : [],
    specialties: Array.isArray(a.specialties) ? a.specialties : [],
    taskTypes: Array.isArray(a.taskTypes) ? a.taskTypes : [],
    suitableFor: Array.isArray(a.suitableFor) ? a.suitableFor : [],
    notSuitableFor: Array.isArray(a.notSuitableFor) ? a.notSuitableFor : [],
    platform: a.platform || '',
    schedulingPriority: clampInt(a.schedulingPriority, 1, 10, 5),
    maxConcurrency: clampInt(a.maxConcurrency, 1, 20, 1),
    costLimit: normalizeCostLimit(a.costLimit),
    connection: {
      mode: conn.mode || a.mode || 'manual',
      access: access,
      conn: conn.conn || a.conn || CONN.UNVERIFIED,
      source: conn.source || a.connSource || CONN_SOURCE.MANUAL,
      detail: conn.detail || a.connDetail || '',
      client: conn.client || a.client || '',
      url: conn.url || a.url || '',
      model: conn.model || a.model || '',
      env: conn.env || a.env || '',
      providerId: conn.providerId || a.providerId || '',
      allowLocalHttp: conn.allowLocalHttp === true || a.allowLocalHttp === true,
      allowCustomHost: conn.allowCustomHost === true || a.allowCustomHost === true
    },
    permission: (a.permission === PERMISSION.READONLY || a.permission === PERMISSION.EDITOR || a.permission === PERMISSION.ADMIN)
      ? a.permission : PERMISSION.READONLY,
    accessRole: (a.accessRole === ACCOUNT_ROLE.ADMIN || a.accessRole === ACCOUNT_ROLE.MEMBER)
      ? a.accessRole
      : ((a.role === ACCOUNT_ROLE.ADMIN || a.role === ACCOUNT_ROLE.MEMBER) ? a.role : ACCOUNT_ROLE.MEMBER),
    workspace: (() => {
      const w = String(a.workspace || '').trim().toLowerCase();
      return (w === WORKSPACE.ENGINEERING || w === WORKSPACE.ACCOUNTING || w === WORKSPACE.SHARED) ? w : WORKSPACE.SHARED;
    })(),
    tools: Array.isArray(a.tools) ? a.tools : [],
    avatar: a.avatar || '',
    enabled: a.enabled !== false && a.enabled !== 'false',
    // 运行态字段（内存态为主，落盘为辅）
    status: a.status || TASK.IDLE,
    currentTask: a.currentTask || null,
    lastUpdated: a.lastUpdated || null
  };
}

/**
 * 把标准成员结构转成扁平对象（与旧版 agents.json 兼容，保证老数据能继续读）。
 * 运行时状态字段不落盘到 agents.json，避免污染配置。
 */
function denormalizeMember(m) {
  const memberId = memberRegistry.deriveMemberId(m, m && m.name);
  const displayName = (m && (m.displayName || m.name)) || '未命名成员';
  const legacyNames = memberRegistry.normalizeLegacyNames(m && m.legacyNames, displayName);
  return memberRegistry.stripRuntimeAndSecretFields({
    memberId: memberId,
    id: memberId,
    displayName: displayName,
    name: displayName,
    legacyNames: legacyNames,
    type: m.type,
    mode: m.connection.mode,
    url: m.connection.url,
    model: m.connection.model,
    env: m.connection.env,
    providerId: m.connection.providerId || '',
    allowLocalHttp: m.connection.allowLocalHttp === true,
    allowCustomHost: m.connection.allowCustomHost === true,
    role: m.role,
    duty: m.duty,
    deliverables: m.deliverables,
    capabilities: m.capabilities || [],
    specialties: m.specialties || [],
    taskTypes: m.taskTypes || [],
    suitableFor: m.suitableFor || [],
    notSuitableFor: m.notSuitableFor || [],
    platform: m.platform || '',
    schedulingPriority: m.schedulingPriority || 5,
    maxConcurrency: m.maxConcurrency || 1,
    costLimit: m.costLimit || { monthlyTokens: 0, maxTokensPerCall: 0 },
    client: m.connection.client,
    access: m.connection.access,
    conn: m.connection.conn,
    connSource: m.connection.source,
    connDetail: m.connection.detail,
    permission: m.permission || PERMISSION.READONLY,
    accessRole: (m.accessRole === ACCOUNT_ROLE.ADMIN || m.accessRole === ACCOUNT_ROLE.MEMBER) ? m.accessRole : ACCOUNT_ROLE.MEMBER,
    workspace: m.workspace || WORKSPACE.SHARED,
    tools: m.tools,
    avatar: m.avatar,
    enabled: m.enabled
  });
}

/**
 * 载入成员集合并标准化。
 * defaults 提供默认配置时，会用它补齐缺失的结构化字段（升级旧配置）。
 */
function loadMembers(file, defaults) {
  const raw = readJSON(file, {});
  const deleted = Array.isArray(raw._deleted) ? raw._deleted.map(String) : [];
  const rawMap = {};
  for (const key of Object.keys(raw)) {
    if (key.charAt(0) === '_') continue;
    const entry = (raw[key] && typeof raw[key] === 'object') ? raw[key] : {};
    const name = entry.name || key || '未命名成员';
    rawMap[name] = Object.assign({}, entry, { name });
  }
  if (defaults && Object.keys(defaults).length) {
    return upgradeMembers(rawMap, defaults, deleted);
  }
  const validWs = new Set([WORKSPACE.ENGINEERING, WORKSPACE.ACCOUNTING, WORKSPACE.SHARED]);
  const migratedWorkspaces = [];
  const out = {};
  for (const name of Object.keys(rawMap)) {
    if (deleted.includes(name)) continue;
    const entry = rawMap[name];
    const rawWs = entry.workspace;
    let resolvedWs = WORKSPACE.SHARED;
    if (rawWs === undefined || rawWs === null || String(rawWs).trim() === '') {
      migratedWorkspaces.push({ name, from: '', to: WORKSPACE.SHARED });
    } else {
      const normWs = String(rawWs).trim().toLowerCase();
      if (!validWs.has(normWs)) {
        throw new Error(`成员 ${name} 的 workspace 无效：${String(rawWs)}`);
      }
      resolvedWs = normWs;
    }
    out[name] = normalizeMember(Object.assign({}, entry, { workspace: resolvedWs }), name);
  }
  if (migratedWorkspaces.length) {
    Object.defineProperty(out, '_migratedWorkspaces', { value: migratedWorkspaces, enumerable: false });
  }
  return out;
}

/**
 * 保存成员集合（转回扁平结构，保持与旧版文件格式一致）。
 * deleted 为用户主动删除的默认成员名：不传时保留文件里已有的删除标记，
 * 避免 loadMembers 时被默认配置重新补回；已重新创建的成员会自动移出标记。
 */
function saveMembers(file, members, deleted, opts) {
  const flat = {};
  for (const name of Object.keys(members || {})) {
    if (name.charAt(0) === '_') continue;
    flat[name] = denormalizeMember(members[name]);
  }
  const prev = readJSON(file, {});
  if (!(opts && opts.allowReplace === true)) {
    const immCheck = memberRegistry.assertImmutableMemberIds(prev, flat);
    if (!immCheck.ok) {
      throw new Error(immCheck.error);
    }
  }
  const prevDeleted = Array.isArray(prev._deleted) ? prev._deleted : [];
  const tomb = Array.isArray(deleted) ? deleted : prevDeleted;
  const list = Array.from(new Set(tomb.map(String).filter(n => n && !flat[n])));
  if (list.length) flat._deleted = list;
  writeJSON(file, flat);
}

/** 读取用户主动删除的默认成员名（内部用于保存时保留墓碑标记） */
function loadDeletedMemberNames(file) {
  const raw = readJSON(file, {});
  return Array.isArray(raw._deleted) ? raw._deleted.map(String) : [];
}

/** 载入项目集合 */
function loadProjects(file) {
  const p = readJSON(file, { projects: [] });
  if (!Array.isArray(p.projects)) p.projects = [];
  return p;
}

/** 保存项目集合 */
function saveProjects(file, projects) {
  writeJSON(file, projects);
}

/** 载入 MCP 工具登记 */
function loadMcp(file) {
  const m = readJSON(file, { capabilities: [] });
  if (!Array.isArray(m.capabilities)) m.capabilities = [];
  return m;
}

/** 保存 MCP 工具登记 */
function saveMcp(file, mcp) {
  writeJSON(file, mcp);
}

// ---------- 导入 / 导出 ----------

/**
 * 判断 connection.env 是否被误填成了密钥本身（正常应只填环境变量名）。
 * 环境变量名只允许字母、数字、下划线，且不以常见密钥前缀开头。
 */
function looksLikeSecret(value) {
  const v = String(value || '').trim();
  if (!v) return false;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) return true;
  return /^(sk|pk|ghp|xoxb|AKIA)[_-]/i.test(v);
}

/** 去掉 URL 里可能携带的账号密码（https://user:pass@host → https://host） */
function stripUrlCredentials(url) {
  return String(url || '').replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]+@/i, '$1');
}

/**
 * 导出配置包：把成员、MCP、项目任务打包成一个 JSON。
 * projectIds 为空表示导出全部项目；'tasks-only' 表示只导出任务不含目录结构。
 * 导出前做密钥断言：env 只允许是变量名，URL 不允许内嵌账号密码；命中则清空并记入 warnings。
 */
function exportBundle({ members, mcp, projects }, opts) {
  const o = opts || {};
  const warnings = [];
  const exportedMembers = Object.values(members || {}).map(denormalizeMember).map(m => {
    const copy = Object.assign({}, m);
    if (looksLikeSecret(copy.env)) {
      warnings.push(`成员 ${copy.name} 的 env 字段疑似填入了密钥值，导出时已清空（只应填环境变量名）`);
      copy.env = '';
    }
    if (copy.url && stripUrlCredentials(copy.url) !== copy.url) {
      warnings.push(`成员 ${copy.name} 的接口地址包含账号密码，导出时已移除`);
      copy.url = stripUrlCredentials(copy.url);
    }
    return copy;
  });
  const bundle = {
    format: 'ai-dispatch-bundle',
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    warnings: warnings,
    members: exportedMembers,
    mcp: mcp || { capabilities: [] },
    projects: (projects && projects.projects ? projects.projects : [])
      .filter(p => !o.projectIds || o.projectIds.includes(p.id))
      .map(p => {
        const copy = JSON.parse(JSON.stringify(p));
        if (o.tasksOnly) {
          copy.sourceDir = '';
          copy.outputDir = '';
          copy.handoffDir = '';
          copy.pendingDir = '';
        }
        return copy;
      })
  };
  return bundle;
}

/**
 * 校验成员配置中非空 id 是否唯一。
 */
function validateUniqueMemberIds(membersMap) {
  const seen = new Map();
  const duplicates = [];
  for (const name of Object.keys(membersMap || {})) {
    if (name.charAt(0) === '_') continue;
    const m = membersMap[name];
    const id = String((m && (m.memberId || m.id)) || '').trim().toLowerCase();
    if (!id) continue;
    if (seen.has(id)) duplicates.push({ id, members: [seen.get(id), name] });
    else seen.set(id, name);
  }
  return { ok: duplicates.length === 0, duplicates };
}

/**
 * 导入配置包：按 mode 决定合并策略。
 * mode: 'replace' 覆盖同名条目 / 'merge' 只补充缺失项 / 'append' 全部追加
 * 安全策略：对于与 current 不同（或新增）的敏感字段（任意模式 url/env、client、项目目录、
 * admin/管理员权限），若未出现在 opts.confirmedFields 中，默认清空/禁用/降级并返回 sensitiveDiff。
 */
function importBundle(bundle, current, mode, opts) {
  const m = mode || 'merge';
  const o = opts || {};
  const confirmed = new Set(Array.isArray(o.confirmedFields) ? o.confirmedFields : []);
  const members = Object.assign({}, current.members || {});
  const curProjects = (current.projects && Array.isArray(current.projects.projects))
    ? current.projects.projects : [];
  const projects = { projects: curProjects.slice() };
  const mcp = {
    capabilities: (current.mcp && Array.isArray(current.mcp.capabilities))
      ? current.mcp.capabilities.slice()
      : []
  };
  const sensitiveDiff = [];

  const incoming = Array.isArray(bundle.members) ? bundle.members : [];
  for (const raw of incoming) {
    const nm = normalizeMember(raw, raw.name);
    const existing = members[nm.name];
    let memberHasUnconfirmedDiff = false;
    const memberConfirmedFields = new Set();

    if (nm.connection.client) {
      const sameClient = !!(existing && existing.connection && existing.connection.client === nm.connection.client);
      const key = `member:${nm.name}:client`;
      if (!sameClient && !confirmed.has(key)) {
        sensitiveDiff.push({ kind: 'member.client', key, name: nm.name, value: nm.connection.client, action: 'cleared_and_disabled' });
        nm.connection.client = '';
        nm.enabled = false;
        memberHasUnconfirmedDiff = true;
      } else if (!sameClient && confirmed.has(key)) {
        memberConfirmedFields.add('client');
      }
    }
    // 全模式（api 与 manual）均校验 url 与 env（含 host 变更标记）
    if (nm.connection.url) {
      const sameUrl = !!(existing && existing.connection && existing.connection.url === nm.connection.url);
      let hostChanged = false;
      try {
        const incHost = new URL(nm.connection.url).hostname.toLowerCase().replace(/\.+$/, '');
        const exHost = (existing && existing.connection && existing.connection.url)
          ? new URL(existing.connection.url).hostname.toLowerCase().replace(/\.+$/, '')
          : '';
        if (exHost && incHost !== exHost) hostChanged = true;
        else if (!exHost) hostChanged = true;
      } catch (e) { hostChanged = true; }
      const key = `member:${nm.name}:url`;
      if (!sameUrl && !confirmed.has(key)) {
        sensitiveDiff.push({ kind: 'member.url', key, name: nm.name, value: nm.connection.url, hostChanged, action: 'cleared_and_disabled' });
        nm.connection.url = '';
        nm.enabled = false;
        memberHasUnconfirmedDiff = true;
      } else if (!sameUrl && confirmed.has(key)) {
        memberConfirmedFields.add('url');
      }
    }
    if (nm.connection.env) {
      const sameEnv = !!(existing && existing.connection && existing.connection.env === nm.connection.env);
      const key = `member:${nm.name}:env`;
      if (!sameEnv && !confirmed.has(key)) {
        sensitiveDiff.push({ kind: 'member.env', key, name: nm.name, value: nm.connection.env, action: 'cleared_and_disabled' });
        nm.connection.env = '';
        nm.enabled = false;
        memberHasUnconfirmedDiff = true;
      } else if (!sameEnv && confirmed.has(key)) {
        memberConfirmedFields.add('env');
      }
    }
    if (nm.accessRole === ACCOUNT_ROLE.ADMIN) {
      const sameAdmin = !!(existing && existing.accessRole === ACCOUNT_ROLE.ADMIN);
      const key = `member:${nm.name}:accessRole`;
      if (!sameAdmin && !confirmed.has(key)) {
        sensitiveDiff.push({ kind: 'member.accessRole', key, name: nm.name, value: ACCOUNT_ROLE.ADMIN, action: 'downgraded_to_member' });
        nm.accessRole = ACCOUNT_ROLE.MEMBER;
        memberHasUnconfirmedDiff = true;
      } else if (!sameAdmin && confirmed.has(key)) {
        memberConfirmedFields.add('accessRole');
      }
    }
    if (nm.permission === PERMISSION.ADMIN) {
      const samePerm = !!(existing && existing.permission === PERMISSION.ADMIN);
      const key = `member:${nm.name}:permission`;
      if (!samePerm && !confirmed.has(key)) {
        sensitiveDiff.push({ kind: 'member.permission', key, name: nm.name, value: PERMISSION.ADMIN, action: 'downgraded_to_readonly' });
        nm.permission = PERMISSION.READONLY;
        memberHasUnconfirmedDiff = true;
      } else if (!samePerm && confirmed.has(key)) {
        memberConfirmedFields.add('permission');
      }
    }

    if (m === 'replace') members[nm.name] = nm;
    else if (m === 'merge' && !members[nm.name]) members[nm.name] = nm;
    else if (m === 'merge' && existing && memberConfirmedFields.size > 0) {
      // merge 模式下，对同名成员已显式确认的敏感字段执行更新，并保留既有不可变 memberId
      const updated = JSON.parse(JSON.stringify(existing));
      const keepId = memberRegistry.deriveMemberId(existing, existing.name || nm.name);
      updated.memberId = keepId;
      updated.id = keepId;
      updated.connection = Object.assign({}, updated.connection || {});
      if (memberConfirmedFields.has('client')) updated.connection.client = nm.connection.client;
      if (memberConfirmedFields.has('url')) updated.connection.url = nm.connection.url;
      if (memberConfirmedFields.has('env')) updated.connection.env = nm.connection.env;
      if (memberConfirmedFields.has('url') || memberConfirmedFields.has('env')) {
        updated.connection.mode = nm.connection.mode;
        if (nm.connection.model) updated.connection.model = nm.connection.model;
        if (nm.connection.providerId) updated.connection.providerId = nm.connection.providerId;
        updated.connection.allowLocalHttp = nm.connection.allowLocalHttp === true;
        updated.connection.allowCustomHost = nm.connection.allowCustomHost === true;
      }
      if (memberConfirmedFields.has('accessRole')) updated.accessRole = nm.accessRole;
      if (memberConfirmedFields.has('permission')) updated.permission = nm.permission;
      if (!memberHasUnconfirmedDiff) updated.enabled = nm.enabled;
      members[nm.name] = updated;
    } else if (m === 'append') {
      const key = nm.name + ' (导入)';
      nm.name = key;
      members[key] = nm;
    }
  }

  const incProjects = Array.isArray(bundle.projects) ? bundle.projects : [];
  const dirKeys = ['root', 'sourceDir', 'outputDir', 'handoffDir', 'pendingDir'];
  for (const rawP of incProjects) {
    const p = JSON.parse(JSON.stringify(rawP || {}));
    const idx = projects.projects.findIndex(x => x.id === p.id);
    const exProj = idx >= 0 ? projects.projects[idx] : null;
    const confirmedProjDirs = new Set();
    for (const dk of dirKeys) {
      if (!p[dk]) continue;
      const val = String(p[dk]).trim();
      const sameDir = !!(exProj && exProj[dk] === val);
      const key = `project:${p.id}:${dk}`;
      const isDot = val === '.' || val === './' || val === '.\\';
      const isBad = isDot || path.isAbsolute(val) || /^[a-zA-Z]:/.test(val) || /^(\\\\|\/\/)/.test(val) ||
        val.replace(/\\/g, '/').split('/').some(seg => seg === '..');
      if (isBad) {
        sensitiveDiff.push({ kind: `project.${dk}`, key, name: p.name || p.id, value: val, action: 'rejected_cleared' });
        p[dk] = '';
      } else if (!sameDir && !confirmed.has(key)) {
        sensitiveDiff.push({ kind: `project.${dk}`, key, name: p.name || p.id, value: val, action: 'cleared' });
        p[dk] = '';
      } else if (!sameDir && confirmed.has(key)) {
        confirmedProjDirs.add(dk);
      }
    }
    // 对保留的目录组合再执行与 assertProjectDirsSafe 等价的边界与重叠校验
    const normSeg = s => path.posix.normalize(String(s || '').replace(/\\/g, '/')).replace(/\/+$/, '');
    const pRoot = p.root ? normSeg(p.root) : '';
    const pSrc = p.sourceDir ? normSeg(p.sourceDir) : '';
    for (const wk of ['outputDir', 'handoffDir', 'pendingDir']) {
      if (pSrc && p[wk] && (normSeg(p[wk]) === pSrc || normSeg(p[wk]).startsWith(pSrc + '/') || pSrc.startsWith(normSeg(p[wk]) + '/'))) {
        const key = `project:${p.id}:${wk}`;
        sensitiveDiff.push({ kind: `project.${wk}`, key, name: p.name || p.id, value: p[wk], action: 'rejected_cleared' });
        p[wk] = '';
        confirmedProjDirs.delete(wk);
      }
    }
    if (pRoot) {
      for (const ck of ['sourceDir', 'outputDir', 'handoffDir', 'pendingDir']) {
        if (p[ck] && !normSeg(p[ck]).startsWith(pRoot + '/')) {
          const key = `project:${p.id}:${ck}`;
          sensitiveDiff.push({ kind: `project.${ck}`, key, name: p.name || p.id, value: p[ck], action: 'rejected_cleared' });
          p[ck] = '';
          confirmedProjDirs.delete(ck);
        }
      }
    }
    if (idx >= 0 && m === 'replace') projects.projects[idx] = p;
    else if (idx >= 0 && m === 'merge' && confirmedProjDirs.size > 0) {
      const mergedProj = JSON.parse(JSON.stringify(exProj));
      for (const dk of confirmedProjDirs) {
        if (p[dk]) mergedProj[dk] = p[dk];
      }
      // 对合并后的最终目录组合校验；违规时只回退造成违规的已确认目录
      const overlap = (a, b) => a && b && (a === b || a.startsWith(b + '/') || b.startsWith(a + '/'));
      for (let guard = 0; guard < 6; guard++) {
        const root = mergedProj.root ? normSeg(mergedProj.root) : '';
        const src = mergedProj.sourceDir ? normSeg(mergedProj.sourceDir) : '';
        let culprit = null;
        for (const wk of ['outputDir', 'handoffDir', 'pendingDir']) {
          if (src && mergedProj[wk] && overlap(normSeg(mergedProj[wk]), src)) {
            culprit = confirmedProjDirs.has(wk) && !confirmedProjDirs.has('sourceDir') ? wk
              : confirmedProjDirs.has('sourceDir') ? 'sourceDir' : wk;
            break;
          }
        }
        if (!culprit && root) {
          for (const ck of ['sourceDir', 'outputDir', 'handoffDir', 'pendingDir']) {
            if (mergedProj[ck] && !normSeg(mergedProj[ck]).startsWith(root + '/')) {
              culprit = confirmedProjDirs.has(ck) && !confirmedProjDirs.has('root') ? ck
                : confirmedProjDirs.has('root') ? 'root' : ck;
              break;
            }
          }
        }
        if (!culprit) break;
        sensitiveDiff.push({ kind: `project.${culprit}`, key: `project:${p.id}:${culprit}`, name: p.name || p.id, value: p[culprit], action: 'rejected_cleared' });
        mergedProj[culprit] = exProj[culprit];
        confirmedProjDirs.delete(culprit);
      }
      projects.projects[idx] = mergedProj;
    } else if (idx < 0) projects.projects.push(p);
  }

  // 未提供 mcp 字段时保留现有登记，不清空
  if (bundle.mcp && Array.isArray(bundle.mcp.capabilities)) {
    mcp.capabilities = bundle.mcp.capabilities.filter(c => c && typeof c === 'object' && c.id && c.name).map(c => ({
      id: String(c.id).trim(),
      name: String(c.name).trim(),
      impl: String(c.impl || '').trim(),
      source: String(c.source || '').trim(),
      scope: String(c.scope || '').trim(),
      state: String(c.state || '待验证').trim()
    }));
  }
  return { members, projects, mcp, sensitiveDiff };
}

/**
 * 校验配置包结构（逐项 schema 校验），给出可读的错误列表。
 */
function validateBundle(bundle) {
  const errors = [];
  const warnings = [];
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return { ok: false, errors: ['文件不是有效的 JSON 对象'], warnings };
  }
  if (bundle.format !== 'ai-dispatch-bundle') {
    errors.push('不是本调度台的配置包（format 应为 ai-dispatch-bundle）');
  }
  if (bundle.members !== undefined && !Array.isArray(bundle.members)) {
    errors.push('members 字段必须是数组');
  }
  for (const m of (Array.isArray(bundle.members) ? bundle.members : [])) {
    if (!m || typeof m !== 'object') { errors.push('存在非对象的成员条目'); continue; }
    if (!m.name || typeof m.name !== 'string') errors.push('存在缺少 name 的成员条目');
    const secCheck = memberRegistry.assertNoSecretsInMember(m, m.name);
    if (!secCheck.ok) errors.push(secCheck.error);
    const conn = m.connection || {};
    const mode = conn.mode !== undefined ? conn.mode : m.mode;
    if (mode !== undefined && mode !== 'manual' && mode !== 'api') {
      errors.push(`成员 ${m.name} 的 connection.mode 无效（仅支持 manual / api）`);
    }
    const envName = conn.env !== undefined ? conn.env : m.env;
    if (envName && typeof envName !== 'string') {
      errors.push(`成员 ${m.name} 的 env 必须是字符串`);
    } else if (envName && looksLikeSecret(envName)) {
      errors.push(`成员 ${m.name} 的 env 字段疑似填入密钥值`);
    } else if (envName && /^[A-Za-z0-9_]{1,64}$/.test(envName) === false) {
      warnings.push(`成员 ${m.name} 的密钥环境变量名格式异常：${envName}`);
    }
    const urlVal = conn.url !== undefined ? conn.url : m.url;
    if (urlVal) {
      try {
        const u = new URL(String(urlVal));
        if (u.username || u.password) errors.push(`成员 ${m.name} 的接口地址不允许包含账号密码`);
        if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(u.hostname))) {
          errors.push(`成员 ${m.name} 的接口地址必须使用 https（或本机回环 http）`);
        }
      } catch (e) {
        errors.push(`成员 ${m.name} 的接口地址不是有效的 URL`);
      }
    }
    const wsVal = m.workspace;
    if (wsVal !== undefined && wsVal !== null && String(wsVal).trim() !== '' &&
        !['engineering', 'accounting', 'shared'].includes(String(wsVal).trim().toLowerCase())) {
      errors.push(`成员 ${m.name} 的 workspace 无效`);
    }
    const clientVal = conn.client !== undefined ? conn.client : m.client;
    if (clientVal !== undefined && clientVal !== '' && typeof clientVal !== 'string') {
      errors.push(`成员 ${m.name} 的 client 必须是字符串`);
    } else if (clientVal) {
      const cs = String(clientVal).trim();
      if (/^(\\\\|\/\/)/.test(cs)) errors.push(`成员 ${m.name} 的 client 不允许使用 UNC 网络路径`);
      if (!/\.exe$/i.test(cs)) errors.push(`成员 ${m.name} 的 client 必须是 .exe 文件路径`);
    }
  }
  if (bundle.projects !== undefined && !Array.isArray(bundle.projects)) {
    errors.push('projects 字段必须是数组');
  }
  const dirKeys = ['root', 'sourceDir', 'outputDir', 'handoffDir', 'pendingDir'];
  for (const p of (Array.isArray(bundle.projects) ? bundle.projects : [])) {
    if (!p || typeof p !== 'object') { errors.push('存在非对象的项目条目'); continue; }
    if (!p.id || !p.name) errors.push('项目条目缺少 id 或 name');
    for (const dk of dirKeys) {
      const v = p[dk];
      if (!v) continue;
      if (typeof v !== 'string') { errors.push(`项目 ${p.name || p.id} 的 ${dk} 必须是字符串`); continue; }
      const vs = String(v).trim();
      if (vs === '.' || vs === './' || vs === '.\\' || path.isAbsolute(v) || /^[a-zA-Z]:/.test(v) || /^(\\\\|\/\/)/.test(v) ||
          v.replace(/\\/g, '/').split('/').some(seg => seg === '..')) {
        errors.push(`项目 ${p.name || p.id} 的 ${dk} 目录不安全（必须是相对子路径，不能为 . 或含 ..）`);
      }
    }
  }
  if (bundle.mcp !== undefined) {
    if (!bundle.mcp || typeof bundle.mcp !== 'object' || Array.isArray(bundle.mcp)) {
      errors.push('mcp 字段必须是对象');
    } else if (bundle.mcp.capabilities !== undefined && !Array.isArray(bundle.mcp.capabilities)) {
      errors.push('mcp.capabilities 必须是数组');
    } else {
      for (const c of (bundle.mcp.capabilities || [])) {
        if (!c || typeof c !== 'object' || !c.id || !c.name) {
          errors.push('mcp.capabilities 存在缺少 id 或 name 的条目');
        }
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

// ---------- 时长格式化（前后端共用） ----------

function fmtDuration(ms) {
  if (!ms || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60;
  if (h > 0) return h + '时' + m + '分';
  if (m > 0) return m + '分' + ss + '秒';
  return ss + '秒';
}

/**
 * 把成员集合升级为最新结构。
 * 用于从旧版本配置迁移：保留用户改过的值（职责、客户端路径、接口配置等），
 * 同时补齐新版本新增的结构化字段（类型、权限、工具、头像）。
 */
function upgradeMembers(members, defaults, deleted) {
  const out = {};
  const def = defaults || {};
  const removed = Array.isArray(deleted) ? deleted.map(String) : [];
  const migratedWorkspaces = [];
  const validWs = new Set([WORKSPACE.ENGINEERING, WORKSPACE.ACCOUNTING, WORKSPACE.SHARED]);
  for (const name of Object.keys(members)) {
    const rawM = members[name] || {};
    const rawWs = rawM.workspace;
    let resolvedWs = '';
    if (rawWs === undefined || rawWs === null || String(rawWs).trim() === '') {
      const defWs = String((def[name] && def[name].workspace) || '').trim().toLowerCase();
      resolvedWs = validWs.has(defWs) ? defWs : WORKSPACE.SHARED;
      migratedWorkspaces.push({ name, from: '', to: resolvedWs });
    } else {
      const normWs = String(rawWs).trim().toLowerCase();
      if (!validWs.has(normWs)) {
        throw new Error(`成员 ${name} 的 workspace 无效：${String(rawWs)}`);
      }
      resolvedWs = normWs;
    }
    const cur = normalizeMember(Object.assign({}, rawM, { workspace: resolvedWs }), name);
    const d = normalizeMember(def[name], name);
    out[name] = Object.assign({}, d, cur, {
      // 角色与职责：用户改过就保留用户的，没改就用默认的
      role: (cur.role && cur.role !== '未命名成员') ? cur.role : d.role,
      duty: (cur.duty && cur.duty !== '未命名成员') ? cur.duty : d.duty,
      // 结构化字段：只在用户没设置时才用默认值（保留旧配置原有显式权限与角色）
      type: cur.type && cur.type !== MEMBER_TYPE.WORKER ? cur.type : (d.type || cur.type),
      permission: (members[name] && members[name].permission) ? cur.permission : (d.permission || PERMISSION.READONLY),
      accessRole: (members[name] && (members[name].accessRole === ACCOUNT_ROLE.ADMIN || members[name].accessRole === ACCOUNT_ROLE.MEMBER))
        ? cur.accessRole : (d.accessRole || ACCOUNT_ROLE.MEMBER),
      workspace: resolvedWs,
      tools: (cur.tools && cur.tools.length) ? cur.tools : (d.tools || []),
      avatar: cur.avatar || d.avatar || '',
      deliverables: (cur.deliverables && cur.deliverables.length)
        ? cur.deliverables : (d.deliverables || []),
      // 外部 Agent 字段：标识、能力标签、任务分配规则
      id: cur.id || d.id || '',
      capabilities: (cur.capabilities && cur.capabilities.length)
        ? cur.capabilities : (d.capabilities || []),
      specialties: (cur.specialties && cur.specialties.length)
        ? cur.specialties : (d.specialties || []),
      taskTypes: (cur.taskTypes && cur.taskTypes.length)
        ? cur.taskTypes : (d.taskTypes || []),
      platform: cur.platform || d.platform || '',
      schedulingPriority: cur.schedulingPriority || d.schedulingPriority || 5,
      maxConcurrency: cur.maxConcurrency || d.maxConcurrency || 1,
      costLimit: cur.costLimit || d.costLimit || { monthlyTokens: 0, maxTokensPerCall: 0 },
      suitableFor: (cur.suitableFor && cur.suitableFor.length)
        ? cur.suitableFor : (d.suitableFor || []),
      notSuitableFor: (cur.notSuitableFor && cur.notSuitableFor.length)
        ? cur.notSuitableFor : (d.notSuitableFor || []),
      // 连接配置：保留用户改过的
      connection: Object.assign({}, d.connection, cur.connection, {
        client: cur.connection.client || d.connection.client || '',
        url: cur.connection.url || d.connection.url || '',
        model: cur.connection.model || d.connection.model || '',
        env: cur.connection.env || d.connection.env || '',
        providerId: cur.connection.providerId || '',
        allowLocalHttp: cur.connection.allowLocalHttp === true,
        allowCustomHost: cur.connection.allowCustomHost === true
      })
    });
  }
  // 默认配置里有、当前没有的成员，补进来（用户主动删除的除外）
  for (const name of Object.keys(def)) {
    if (removed.includes(name)) continue;
    if (!out[name]) out[name] = normalizeMember(def[name], name);
  }
  if (migratedWorkspaces.length) {
    Object.defineProperty(out, '_migratedWorkspaces', { value: migratedWorkspaces, enumerable: false });
  }
  return out;
}

module.exports = {
  ACCESS, CONN, CONN_SOURCE, TASK, MEMBER_TYPE, AGENT_STATE, PERMISSION, PERMISSION_SCOPE, STATUS_ZH,
  ACCOUNT_ROLE, WORKSPACE,
  zhStatus, expandPath, readJSON, writeJSON,
  normalizeMember, denormalizeMember, upgradeMembers, normalizeCostLimit,
  loadMembers, saveMembers, loadDeletedMemberNames, loadProjects, saveProjects, loadMcp, saveMcp,
  validateUniqueMemberIds,
  exportBundle, importBundle, validateBundle, looksLikeSecret, stripUrlCredentials,
  fmtDuration
};

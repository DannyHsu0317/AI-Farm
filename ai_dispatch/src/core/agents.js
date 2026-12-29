// 统一 Agent Adapter（AI Farm 2.0 阶段 2）
//
// 目标：不同成员使用不同平台 / 模型 / 执行方式，但向调度中心、监控 API、iOS 端
// 提供统一的数据结构（schema_version = 2）。
//
// 关键原则（与任务书一致）：
// 1. 三态状态分离 —— 模型服务 / 平台连接 / 执行环境，不合并成一个「在线」。
// 2. 一切状态按事实推导：没有探测过就写「未探测」，没有接入就写「未接入」，
//    绝不把未连接伪装成在线。
// 3. 权限体系 READ / ANALYZE / EXECUTE / APPROVE 由服务端统一检查。
'use strict';

const { ACCESS, CONN, MEMBER_TYPE, PERMISSION, PERMISSION_SCOPE } = require('./config');
const memberRegistry = require('./member-registry');
const statusDict = require('./status-dict');

/** Adapter 数据结构版本号：字段变更时递增（v3 增加不可变 memberId 与三维状态字典 statusDimensions，兼容全部 v2 字段） */
const SCHEMA_VERSION = 3;

/** Provider 识别表：按连接 URL 主机名推导（推导不出时如实返回空串） */
const PROVIDER_HOSTS = [
  [/openai\.com$/i, 'OpenAI'],
  [/anthropic\.com$/i, 'Anthropic'],
  [/googleapis\.com$|gemini/i, 'Google Gemini'],
  [/bigmodel\.cn$/i, '智谱 GLM'],
  [/deepseek\.com$/i, 'DeepSeek'],
  [/volces\.com$|doubao/i, '字节豆包'],
  [/mistral\.ai$/i, 'Mistral'],
  [/moonshot\.cn$/i, 'Moonshot'],
  [/dashscope\.aliyuncs\.com$/i, '阿里通义'],
];

/** connection_type 取值 */
const CONNECTION_TYPE = {
  API: 'api',                  // 官方接口直连（模型服务即执行环境）
  MANUAL_WEB: 'manual-web',    // 手动交接（平台网页）
  MANUAL_CLIENT: 'manual-client', // 手动交接（本机客户端程序）
  MANUAL: 'manual',            // 手动交接（纯人工）
  NONE: 'none'                 // 未配置
};

function providerOf(conn) {
  const c = conn || {};
  const url = String(c.url || '');
  const m = /^https?:\/\/([^/:?#]+)/i.exec(url);
  if (m) {
    const host = m[1].toLowerCase();
    for (const [re, name] of PROVIDER_HOSTS) {
      if (re.test(host)) return name;
    }
    // 未登记的 API 主机名：返回主机名本身，不猜测厂商
    if (c.mode === 'api') return c.customProviderName || host;
    return '';
  }
  if (c.mode === 'api') return c.providerId || '';
  if (c.mode === 'manual') return c.client ? '本机客户端' : '';
  return '';
}

function connectionTypeOf(conn) {
  const c = conn || {};
  if (c.access === ACCESS.NONE) return CONNECTION_TYPE.NONE;
  if (c.mode === 'api') return CONNECTION_TYPE.API;
  if (c.mode === 'manual') {
    if (c.client) return CONNECTION_TYPE.MANUAL_CLIENT;
    if (/^https:\/\//i.test(c.url || '')) return CONNECTION_TYPE.MANUAL_WEB;
    return CONNECTION_TYPE.MANUAL;
  }
  return CONNECTION_TYPE.NONE;
}

/**
 * 模型服务状态（三态之一）：
 *   平台内建        —— 手动交接 / 外部平台，模型由平台管理，本端不直连
 *   未配置          —— API 模式但缺 url 或 model
 *   未探测          —— API 模式配置齐全但还没有真实探测结果
 *   可用 / 密钥无效 / 连接失败 —— 来自真实探针结果（models.js / members probe）
 */
function modelStatusOf(conn, probe) {
  const c = conn || {};
  if (c.mode !== 'api') return '平台内建';
  if (!c.url || !c.model) return '未配置';
  if (probe && probe.status) return String(probe.status);
  return '未探测';
}

/**
 * 执行环境状态（三态之一）：
 *   模型接口        —— API 直连
 *   本机客户端      —— 配置了客户端程序（Native Bridge 可辅助）
 *   外部平台        —— 外部 AI Agent，在其平台应用内执行
 *   人工交接        —— 无客户端、无接口，由人执行
 */
function executionEnvironmentStatusOf(conn) {
  const c = conn || {};
  const t = connectionTypeOf(c);
  if (t === CONNECTION_TYPE.API) return '模型接口';
  if (t === CONNECTION_TYPE.MANUAL_CLIENT) return '本机客户端';
  if (t === CONNECTION_TYPE.MANUAL_WEB) return '外部平台';
  if (t === CONNECTION_TYPE.MANUAL) return '人工交接';
  return '未接入';
}

/**
 * 权限范围：由成员配置的 permission 推导，服务端统一检查。
 *   只读   → READ + ANALYZE
 *   可编辑 → READ + ANALYZE + EXECUTE
 *   管理员 → READ + ANALYZE + EXECUTE + APPROVE
 */
function permissionScopeOf(member) {
  const p = (member && member.permission) || PERMISSION.EDITOR;
  const scope = [PERMISSION_SCOPE.READ, PERMISSION_SCOPE.ANALYZE];
  if (p === PERMISSION.EDITOR || p === PERMISSION.ADMIN) scope.push(PERMISSION_SCOPE.EXECUTE);
  if (p === PERMISSION.ADMIN) scope.push(PERMISSION_SCOPE.APPROVE);
  return scope;
}

function hasScope(scope, need) {
  return Array.isArray(scope) && scope.includes(need);
}

/**
 * 组装统一 Agent 视图。
 * opts: { stats, tasks, records, taskHistory, modelProbe, now }
 *   stats       —— memberStats 输出（completed / failed / lastRunAt ...）
 *   tasks       —— 全部任务（用于 usageStatistics 与 lastError）
 *   records     —— results.js 的结果记录（按 owner 分组）
 *   modelProbe  —— 模型探针结果 { status, at, detail }（无则视为未探测）
 */
function buildAgentView(name, member, opts) {
  const o = opts || {};
  const m = member || {};
  const conn = m.connection || {};
  const st = (o.stats && o.stats[name]) || {};
  const tasks = Array.isArray(o.tasks) ? o.tasks : [];
  const mine = tasks.filter(t => {
    if (!t) return false;
    if (o.membersMap) {
      const ownerHit = memberRegistry.resolveTaskOwner(o.membersMap, t);
      if (ownerHit) return ownerHit.memberId === memberRegistry.deriveMemberId(m, name);
    }
    return t.owner === name || memberRegistry.matchesMemberRef(Object.assign({}, m, { name }), t.owner);
  });
  const lastFailed = mine.filter(t => t.status === '失败')
    .sort((a, b) => (b.finishedAt || b.updatedAt || 0) - (a.finishedAt || a.updatedAt || 0))[0] || null;
  const lastDone = mine.filter(t => t.status === '已完成')
    .sort((a, b) => (b.finishedAt || b.updatedAt || 0) - (a.finishedAt || a.updatedAt || 0))[0] || null;
  const r = o.runtime || {};
  const now = o.now || Date.now();

  const memberId = memberRegistry.deriveMemberId(m, name);
  const legacyNames = memberRegistry.normalizeLegacyNames(m.legacyNames, name);
  const statusDimensions = statusDict.evaluateMember3DStatus(m, r, o.modelProbe, { lastFailedTask: lastFailed });

  return {
    // 标识
    memberId,
    agentId: memberId,
    displayName: name,
    legacyNames,
    type: m.type || MEMBER_TYPE.WORKER,
    role: m.role || '',
    description: m.duty || m.role || '',
    avatar: m.avatar || '',
    enabled: m.enabled !== false,

    // 能力与工具
    capabilities: Array.isArray(m.capabilities) ? m.capabilities : [],
    specialties: Array.isArray(m.specialties) ? m.specialties : [],
    taskTypes: Array.isArray(m.taskTypes) ? m.taskTypes : [],
    availableTools: Array.isArray(m.tools) ? m.tools : [],
    supportedTaskTypes: Array.isArray(m.suitableFor) ? m.suitableFor : [],
    notSuitableFor: Array.isArray(m.notSuitableFor) ? m.notSuitableFor : [],
    deliverables: Array.isArray(m.deliverables) ? m.deliverables : [],
    platform: m.platform || '',
    schedulingPriority: m.schedulingPriority || 5,
    maxConcurrency: m.maxConcurrency || 1,
    costLimit: m.costLimit || { monthlyTokens: 0, maxTokensPerCall: 0 },

    // 连接与三态状态（保留 v2 旧字段，增量附加三维正交状态字典与根因遮罩）
    connectionType: connectionTypeOf(conn),
    connectionStatus: conn.access === ACCESS.NONE ? '未配置' : (conn.conn || CONN.UNVERIFIED),
    connectionSource: conn.source || '',
    connectionDetail: conn.detail || '',
    webUrl: /^https:\/\//i.test(conn.url || '') && conn.mode === 'manual' ? conn.url : '',
    modelStatus: modelStatusOf(conn, o.modelProbe),
    executionEnvironmentStatus: executionEnvironmentStatusOf(conn),
    statusDimensions,
    provider: providerOf(conn),
    providerId: conn.providerId || '',
    apiUrl: conn.mode === 'api' ? (conn.url || '') : '',
    apiModel: conn.mode === 'api' ? (conn.model || '') : '',

    // 运行态
    agentState: r.agentState || '未连接',
    currentTask: r.taskId ? {
      id: r.taskId,
      title: r.taskTitle || '',
      status: r.status || '',
      startedAt: r.startedAt || null
    } : null,
    heartbeatAt: st.lastRunAt || r.updatedAt || null,
    lastError: lastFailed ? {
      taskId: lastFailed.id,
      title: lastFailed.title || '',
      failReason: lastFailed.failReason || '',
      at: lastFailed.finishedAt || lastFailed.updatedAt || null
    } : null,
    lastCompletedTask: lastDone ? {
      id: lastDone.id,
      title: lastDone.title || '',
      finishedAt: lastDone.finishedAt || lastDone.updatedAt || null
    } : null,

    // 使用统计（来自任务记录，非估算）
    usageStatistics: {
      total: mine.length,
      completed: mine.filter(t => t.status === '已完成').length,
      failed: mine.filter(t => t.status === '失败').length,
      running: mine.filter(t => t.status === '运行中').length,
      queued: mine.filter(t => t.status === '等待交接').length,
      lastRunAt: st.lastRunAt || null
    },

    // 权限
    permission: m.permission || PERMISSION.EDITOR,
    permissionScope: permissionScopeOf(m),

    // 累积记录
    taskHistory: o.taskHistory ? o.taskHistory[name] || [] : [],
    records: o.records ? o.records[name] || [] : [],

    schemaVersion: SCHEMA_VERSION,
    generatedAt: now
  };
}

module.exports = {
  SCHEMA_VERSION,
  CONNECTION_TYPE,
  PERMISSION_SCOPE,
  providerOf,
  connectionTypeOf,
  modelStatusOf,
  executionEnvironmentStatusOf,
  permissionScopeOf,
  hasScope,
  buildAgentView
};

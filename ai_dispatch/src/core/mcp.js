// MCP 接入模块：工具能力登记、连接状态判定
//
// 原则（来自需求）：先查各客户端已有工具，缺什么再接什么 MCP，
// 不要求五个成员重复安装；未接入的能力必须显式标注「未接入」。
//
// 本模块只管理「登记与展示」，真正的 MCP 连接由 WorkBuddy 侧的连接器负责，
// 调度台不重复实现连接逻辑。
'use strict';

const fs = require('fs');
const path = require('path');

/** 能力状态 */
const CAP_STATE = {
  AVAILABLE: '可用',
  CONNECTED: '已连接',
  NOT_INSTALLED: '未安装',
  NOT_CONNECTED: '未连接',
  BLOCKED: '未接入',
  PENDING: '待验证'
};

/**
 * 默认能力清单。
 * 这是一份「登记表」而不是检测结果 —— 实际状态需由探测或用户确认后更新。
 */
function defaultCapabilities() {
  return {
    capabilities: [
      { id: 'file', name: '项目文件读写', impl: '本地文件读写 + 项目目录权限边界',
        state: CAP_STATE.AVAILABLE, source: '内置', scope: '项目目录内',
        note: '原件只读，输出可写' },
      { id: 'pdf', name: 'PDF / OCR', impl: 'workbuddy-pdf 技能、buddy-image-processing',
        state: CAP_STATE.AVAILABLE, source: 'WorkBuddy 技能', scope: '项目目录内',
        note: '需 WorkBuddy 客户端已安装对应技能' },
      { id: 'office', name: 'Office 文档', impl: 'workbuddy-docx / pptx / sheetagent',
        state: CAP_STATE.AVAILABLE, source: 'WorkBuddy 技能', scope: '项目目录内', note: '' },
      { id: 'xmind', name: '思维导图', impl: 'workbuddy-xmind',
        state: CAP_STATE.AVAILABLE, source: 'WorkBuddy 技能', scope: '项目目录内', note: '' },
      { id: 'image', name: '图像处理', impl: 'buddy-image-processing',
        state: CAP_STATE.AVAILABLE, source: 'WorkBuddy 技能', scope: '项目目录内', note: '' },
      { id: 'search', name: '标准与资料检索', impl: 'domain_search / knowledge_search / WebSearch',
        state: CAP_STATE.AVAILABLE, source: 'WorkBuddy 内置', scope: '网络',
        note: '技术结论须注明标准版本与条款' },
      { id: 'lexiang', name: '乐享知识库', impl: 'MCP 连接器',
        state: CAP_STATE.CONNECTED, source: 'MCP 连接器', scope: '组织知识库', note: '' },
      { id: 'tencent-docs', name: '腾讯文档', impl: 'MCP 连接器',
        state: CAP_STATE.CONNECTED, source: 'MCP 连接器', scope: '云文档', note: '' },
      { id: 'tmeet', name: '腾讯会议', impl: 'MCP 连接器',
        state: CAP_STATE.CONNECTED, source: 'MCP 连接器', scope: '会议', note: '' },
      { id: 'wecom', name: '企业微信', impl: 'MCP 连接器',
        state: CAP_STATE.CONNECTED, source: 'MCP 连接器', scope: '通讯与消息', note: '' },
      { id: 'mes', name: 'MES / PLC / 设备控制网络', impl: '按要求暂不接入',
        state: CAP_STATE.BLOCKED, source: '—', scope: '生产网络', note: '需求明确排除' },
      { id: 'mail', name: '公司邮箱', impl: '按要求暂不接入',
        state: CAP_STATE.BLOCKED, source: '—', scope: '外部通信', note: '需求明确排除' }
    ]
  };
}

/** 载入能力清单（不存在时用默认值） */
function load(file) {
  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && Array.isArray(raw.capabilities)) return raw;
    }
  } catch (e) { /* 损坏则回退默认 */ }
  return defaultCapabilities();
}

/** 保存能力清单 */
function save(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

/** 恢复默认能力清单 */
function resetToDefault(file) {
  const d = defaultCapabilities();
  save(file, d);
  return d;
}

/**
 * 登记一条新能力。
 * id 重复则拒绝，避免登记表出现重复项。
 */
function register(file, capability) {
  const data = load(file);
  const c = capability || {};
  if (!c.id) return { ok: false, error: '缺少能力 id' };
  if (data.capabilities.some(x => x.id === c.id)) {
    return { ok: false, error: '能力 id 已存在：' + c.id };
  }
  data.capabilities.push({
    id: c.id,
    name: c.name || c.id,
    impl: c.impl || '',
    state: c.state || CAP_STATE.NOT_CONNECTED,
    source: c.source || 'MCP 连接器',
    scope: c.scope || '',
    note: c.note || ''
  });
  save(file, data);
  return { ok: true, count: data.capabilities.length };
}

/** 更新一条能力的登记信息 */
function update(file, id, patch) {
  const data = load(file);
  const idx = data.capabilities.findIndex(x => x.id === id);
  if (idx < 0) return { ok: false, error: '能力不存在：' + id };
  const allowed = ['name', 'impl', 'state', 'source', 'scope', 'note'];
  for (const k of allowed) {
    if (patch && patch[k] !== undefined) data.capabilities[idx][k] = patch[k];
  }
  save(file, data);
  return { ok: true, capability: data.capabilities[idx] };
}

/** 按状态统计 */
function summarize(data) {
  const s = {};
  for (const c of (data && data.capabilities) || []) {
    s[c.state] = (s[c.state] || 0) + 1;
  }
  return s;
}

/** 导出为模板行（供团队登记新工具时复制） */
function toTemplateRows(data) {
  return (data && data.capabilities || []).map(c =>
    [c.id, c.name, c.impl, c.state, c.source, c.scope, c.note].join(' | '));
}

module.exports = {
  CAP_STATE, defaultCapabilities, load, save, resetToDefault,
  register, update, summarize, toTemplateRows
};

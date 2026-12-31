// AI Farm Cloud Server · Router / Worker 两级任务路由与准入控制
//
// 职责：
//   - 新任务入队先经过路由判定（是否是可执行工作 / 目标执行器 / 优先级）；
//   - 支持全局 observe / auto 开关（默认 observe，仅记录本来会怎么派，不真派发）；
//   - 支持创建者白名单（allowlist），非白名单任务停留在 pending_approval，不自动执行；
//   - 放行后生成工单（ticket）并分配独立会话 ID 与工作目录键（workdirKey）。
'use strict';

const crypto = require('crypto');

const DISPATCH_MODES = Object.freeze({
  OBSERVE: 'observe',
  AUTO: 'auto'
});

const ROUTE_STATUS = Object.freeze({
  OBSERVED: 'observed',
  PENDING_APPROVAL: 'pending_approval',
  DISPATCHED: 'dispatched',
  REJECTED_NON_WORK: 'rejected_non_work'
});

const VALID_MODES = new Set(Object.values(DISPATCH_MODES));
const NON_WORK_KINDS = new Set(['note', 'fyi', 'chat', 'non_work', 'memo', 'ping']);
const INFO_PREFIX_RE = /^(\[?(fyi|note|memo|non-work|仅供知悉|纯备忘|纯通知)\]?[:：\s])/i;

function normalizeDispatchMode(raw, fallback) {
  const fb = VALID_MODES.has(fallback) ? fallback : DISPATCH_MODES.OBSERVE;
  if (raw === undefined || raw === null || String(raw).trim() === '') return fb;
  const v = String(raw).trim().toLowerCase();
  return VALID_MODES.has(v) ? v : fb;
}

/** 严格解析调度模式：空值返回 ''，非法非空值返回 null，合法返回 'observe' | 'auto' */
function parseDispatchModeStrict(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return '';
  const v = String(raw).trim().toLowerCase();
  return VALID_MODES.has(v) ? v : null;
}

/**
 * 解析自动派发创建者白名单。
 *   - 空值/未配置：fail-closed（空集合，无人可自动派发）
 *   - '*'：显式放行全部成员（仅供受控测试或管理员显式配置）
 *   - 数组 / Set / JSON 数组字符串 / 逗号分隔字符串：成员 memberId 集合
 */
function parseAllowlist(raw) {
  if (raw && typeof raw === 'object' && typeof raw.wildcard === 'boolean' && raw.members instanceof Set) {
    return raw;
  }
  const empty = { wildcard: false, members: new Set() };
  if (raw === undefined || raw === null) return empty;
  if (raw instanceof Set) {
    const members = new Set();
    for (const item of raw) {
      const s = String(item || '').trim();
      if (s === '*') return { wildcard: true, members: new Set() };
      if (s) members.add(s);
    }
    return { wildcard: false, members };
  }
  if (Array.isArray(raw)) {
    const members = new Set();
    for (const item of raw) {
      const s = String(item || '').trim();
      if (s === '*') return { wildcard: true, members: new Set() };
      if (s) members.add(s);
    }
    return { wildcard: false, members };
  }
  const str = String(raw).trim();
  if (!str) return empty;
  if (str === '*') return { wildcard: true, members: new Set() };
  if (str.startsWith('[')) {
    try {
      const arr = JSON.parse(str);
      if (Array.isArray(arr)) return parseAllowlist(arr);
    } catch (e) { /* fall through to comma split */ }
  }
  const members = new Set();
  for (const part of str.split(',')) {
    const s = part.trim();
    if (s === '*') return { wildcard: true, members: new Set() };
    if (s) members.add(s);
  }
  return { wildcard: false, members };
}

function isCreatorAllowlisted({ createdBy, allowAutoDispatch, allowlist }) {
  // 显式拒绝优先
  if (allowAutoDispatch === false) return false;
  if (allowlist && allowlist.wildcard === true) return true;
  if (allowAutoDispatch === true) return true;
  const id = String(createdBy || '').trim();
  if (id && allowlist && allowlist.members instanceof Set && allowlist.members.has(id)) {
    return true;
  }
  return false;
}

function evaluateActionable(task) {
  const t = task || {};
  const payload = (t.payload && typeof t.payload === 'object' && !Array.isArray(t.payload)) ? t.payload : {};
  if (payload.actionable === false) {
    return { actionable: false, reason: 'explicit_non_work' };
  }
  const kind = typeof payload.kind === 'string' ? payload.kind.trim().toLowerCase() : '';
  if (kind && NON_WORK_KINDS.has(kind)) {
    return { actionable: false, reason: 'non_work_kind' };
  }
  const hasTemplate = Boolean(String(t.templateId || '').trim());
  const hasMessages = Array.isArray(payload.messages) && payload.messages.length > 0;
  const hasGuiAction = !!(payload.guiAction && typeof payload.guiAction === 'object');
  if (!hasTemplate && !hasMessages && !hasGuiAction && INFO_PREFIX_RE.test(String(t.title || ''))) {
    return { actionable: false, reason: 'informational_only' };
  }
  if (hasTemplate) return { actionable: true, reason: 'has_template' };
  if (hasGuiAction) return { actionable: true, reason: 'has_gui_action' };
  if (hasMessages) return { actionable: true, reason: 'has_messages' };
  return { actionable: true, reason: 'standard_task' };
}

function selectTargetExecutor(task, executors) {
  const t = task || {};
  const payload = (t.payload && typeof t.payload === 'object' && !Array.isArray(t.payload)) ? t.payload : {};
  if (typeof payload.targetExecutor === 'string' && payload.targetExecutor.trim()) {
    return payload.targetExecutor.trim();
  }
  const ws = String(t.workspace || 'shared').trim().toLowerCase() || 'shared';
  if (Array.isArray(executors) && executors.length > 0) {
    const exact = executors.find(e => e && e.memberId && String(e.workspace || '').toLowerCase() === ws);
    if (exact) return String(exact.memberId);
    const shared = executors.find(e => e && e.memberId && String(e.workspace || '').toLowerCase() === 'shared');
    if (shared) return String(shared.memberId);
    const first = executors.find(e => e && e.memberId);
    if (first) return String(first.memberId);
  }
  return `executor:${ws}`;
}

function extractTaskPromptText(task) {
  const t = (task && typeof task === 'object') ? task : {};
  const payload = (t.payload && typeof t.payload === 'object' && !Array.isArray(t.payload)) ? t.payload : {};
  const parts = [];
  const seen = new Set();
  for (const src of [payload, t]) {
    for (const k of ['prompt', 'instructions', 'description', 'desc']) {
      const val = src[k];
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed);
          parts.push(trimmed);
        }
      }
    }
  }
  return parts.join('\n\n');
}

function buildTicket(task, opts) {
  const o = opts || {};
  const seq = Number.isFinite(Number(o.seq)) && Number(o.seq) > 0 ? Math.floor(Number(o.seq)) : 1;
  const taskId = String((task && task.id) || 'Q-0000');
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const suffix = crypto.randomBytes(2).toString('hex');
  const promptText = extractTaskPromptText(task);
  return {
    ticketId: `TKT-${taskId}-${seq}`,
    taskId,
    sessionId: `sess-${taskId}-${suffix}`,
    workdirKey: `${taskId}-${seq}`,
    targetExecutor: String(o.targetExecutor || selectTargetExecutor(task)),
    workspace: String((task && task.workspace) || 'shared'),
    priority: Number.isFinite(Number(o.priority)) ? Number(o.priority) : Number((task && task.priority) || 5),
    tier: String((task && task.tier) || 'cheap'),
    hasPrompt: promptText.length > 0,
    promptChars: promptText.length,
    createdAt: now
  };
}

function evaluateRoute(task, ctx) {
  const c = ctx || {};
  const dispatchMode = normalizeDispatchMode(c.dispatchMode, DISPATCH_MODES.OBSERVE);
  const now = Number.isFinite(Number(c.now)) ? Number(c.now) : Date.now();
  const { actionable, reason: actionableReason } = evaluateActionable(task);
  const targetExecutor = selectTargetExecutor(task, c.executors);
  const requestedPriority = Number.isFinite(Number(task && task.priority)) ? Number(task.priority) : 5;
  const priority = !actionable
    ? 1
    : (task && task.important === true ? Math.max(requestedPriority, 8) : requestedPriority);

  const allowlisted = isCreatorAllowlisted({
    createdBy: (task && task.createdBy) || '',
    allowAutoDispatch: c.allowAutoDispatch,
    allowlist: c.allowlist
  });

  if (!actionable) {
    return {
      mode: dispatchMode,
      status: ROUTE_STATUS.REJECTED_NON_WORK,
      actionable: false,
      actionableReason,
      targetExecutor: '',
      requestedPriority,
      priority,
      allowlisted,
      wouldDispatch: false,
      dispatchEligible: false,
      blockReason: 'non_actionable_task',
      plannedTicket: null,
      ticket: null,
      decidedAt: now
    };
  }

  const candidateTicket = buildTicket(task, { targetExecutor, priority, seq: c.ticketSeq || 1, now });

  if (!allowlisted) {
    return {
      mode: dispatchMode,
      status: ROUTE_STATUS.PENDING_APPROVAL,
      actionable: true,
      actionableReason,
      targetExecutor,
      requestedPriority,
      priority,
      allowlisted: false,
      wouldDispatch: false,
      dispatchEligible: false,
      blockReason: 'creator_not_in_allowlist',
      plannedTicket: candidateTicket,
      ticket: null,
      decidedAt: now
    };
  }

  if (dispatchMode === DISPATCH_MODES.OBSERVE) {
    return {
      mode: dispatchMode,
      status: ROUTE_STATUS.OBSERVED,
      actionable: true,
      actionableReason,
      targetExecutor,
      requestedPriority,
      priority,
      allowlisted: true,
      wouldDispatch: true,
      dispatchEligible: false,
      blockReason: 'observe_mode',
      plannedTicket: candidateTicket,
      ticket: null,
      decidedAt: now
    };
  }

  return {
    mode: dispatchMode,
    status: ROUTE_STATUS.DISPATCHED,
    actionable: true,
    actionableReason,
    targetExecutor,
    requestedPriority,
    priority,
    allowlisted: true,
    wouldDispatch: true,
    dispatchEligible: true,
    blockReason: '',
    plannedTicket: null,
    ticket: candidateTicket,
    decidedAt: now
  };
}

module.exports = {
  DISPATCH_MODES,
  ROUTE_STATUS,
  NON_WORK_KINDS,
  normalizeDispatchMode,
  parseDispatchModeStrict,
  parseAllowlist,
  isCreatorAllowlisted,
  evaluateActionable,
  selectTargetExecutor,
  extractTaskPromptText,
  buildTicket,
  evaluateRoute
};

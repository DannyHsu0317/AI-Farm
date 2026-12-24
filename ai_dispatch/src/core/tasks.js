// 任务调度模块：任务的创建、更新、状态流转与派发
//
// 任务记录字段（需求规定，缺一不可）：
//   设备编号、负责人、输入文件、预期交付物、依据页码、结果路径、审核状态
//
// 状态流转规则：
//   空闲 → 等待交接（已派发但未收到反馈）
//   等待交接 → 运行中（仅在收到真实执行反馈后）
//   运行中 → 已完成 / 失败
//   等待人工确认 → 已完成（人工审核通过）
'use strict';

const { TASK, zhStatus } = require('./config');
const workflow = require('./workflow');

/** 任务字段模板 —— 新建任务时的默认值 */
function taskTemplate(id, owner) {
  return {
    id,
    device: '设备编号待补',
    title: '未命名任务',
    owner: owner || '',
    input: [],
    expect: '',
    basis: '',
    output: '',
    review: '待确认',
    status: TASK.IDLE,
    // AI Farm 2.0：任务类型 / 父子任务 / 依赖（旧数据缺省自动兼容）
    taskType: '',
    parentTaskId: '',
    dependsOn: [],
    // 双成员隔离与内置模板（缺省 shared，兼容旧数据）
    workspace: 'shared',
    templateId: '',
    // 模型三档路由与消耗记录（缺省 cheap，兼容旧数据）
    modelTier: 'cheap',
    important: false,
    actualModel: '',
    actualProvider: '',
    actualTier: '',
    estimatedCostUsd: 0,
    tokenUsage: null,
    // 协作闭环：验收标准 / 执行方式 / 退回原因 / 审核轮次 / 赛马历史 / 段落批注（旧数据缺省自动兼容）
    acceptance: '',
    execMode: '',
    returnReason: '',
    reviewCount: 0,
    raceHistory: [],
    annotationRounds: [],
    assignedAt: null,
    startedAt: null,
    finishedAt: null,
    failReason: '',
    authRecord: '',
    retryCount: 0,
    updatedAt: null,
    log: ''
  };
}

/** 提取任务编号序号：T-001 -> 1，非标准编号 -> 0 */
function parseTaskSeq(id) {
  const m = /^T-(\d+)$/.exec(String(id || ''));
  return m ? parseInt(m[1], 10) : 0;
}

/** 生成下一个任务编号：T-001, T-002 ...（支持持久化 lastSeq 与台账历史 extraIds，单调递增不复用） */
function nextTaskId(tasks, opts) {
  let max = 0;
  for (const t of (tasks || [])) {
    const n = parseTaskSeq(t && t.id);
    if (n > max) max = n;
  }
  const o = opts || {};
  if (Number.isInteger(o.lastSeq) && o.lastSeq > max) max = o.lastSeq;
  if (Array.isArray(o.extraIds)) {
    for (const id of o.extraIds) {
      const n = parseTaskSeq(id);
      if (n > max) max = n;
    }
  }
  return 'T-' + String(max + 1).padStart(3, '0');
}

/** 查找任务 */
function findTask(project, taskId) {
  if (!project || !Array.isArray(project.tasks)) return null;
  return project.tasks.find(t => t.id === taskId) || null;
}

/**
 * 校验任务是否可以派发。
 * 返回 { ok, errors[] } —— 缺关键信息时给出明确提示，不静默放行。
 */
function validateForDispatch(task, memberName) {
  const errors = [];
  if (!task) { errors.push('任务不存在'); return { ok: false, errors }; }
  if (!task.title) errors.push('缺少任务标题');
  if (!task.owner) errors.push('缺少负责人');
  if (memberName && task.owner !== memberName) {
    errors.push(`负责人为 ${task.owner}，与派发对象 ${memberName} 不一致`);
  }
  if (!task.expect) errors.push('缺少预期交付物');
  if (!task.basis) errors.push('缺少依据（标准版本条款，或原始资料文件名与页码）');
  return { ok: errors.length === 0, errors };
}

/**
 * 更新任务（唯一写入口）。
 * patch 只允许覆盖白名单字段，避免渲染进程写入任意键。
 */
const PATCHABLE = new Set([
  'device', 'title', 'owner', 'input', 'expect', 'basis',
  'output', 'review', 'status', 'assignedAt', 'startedAt', 'finishedAt',
  'failReason', 'authRecord', 'updatedAt', 'log',
  'taskType', 'parentTaskId', 'dependsOn',
  'workspace', 'templateId',
  'modelTier', 'important', 'actualModel', 'actualProvider', 'actualTier', 'estimatedCostUsd', 'tokenUsage',
  'acceptance', 'execMode', 'returnReason', 'reviewCount',
  'raceHistory', 'annotationRounds'
]);

function applyPatch(task, patch) {
  for (const key of Object.keys(patch || {})) {
    if (!PATCHABLE.has(key)) continue;
    if (key === 'status') {
      task.status = zhStatus(patch.status);
    } else {
      task[key] = patch[key];
    }
  }
  // 结束时间 / 返工清理：只在调用方未显式指定时自动维护
  const p = patch || {};
  if ('status' in p) {
    const st = zhStatus(p.status);
    if ((st === TASK.DONE || st === TASK.FAILED || st === TASK.CANCELLED) && !('finishedAt' in p) && !task.finishedAt) {
      task.finishedAt = Date.now();
    }
    if ((st === TASK.HANDOFF || st === TASK.RUNNING) && !('finishedAt' in p)) {
      task.finishedAt = null;
    }
  }
  task.updatedAt = Date.now();
  return task;
}

/**
 * 状态流转合法性检查。
 * 用于避免出现「失败 → 运行中」这类不合逻辑的跳变。
 */
const ALLOWED_TRANSITIONS = {
  [TASK.IDLE]: [TASK.HANDOFF, TASK.RUNNING, TASK.FAILED, TASK.CANCELLED],
  [TASK.HANDOFF]: [TASK.RUNNING, TASK.DONE, TASK.FAILED, TASK.CONFIRM, TASK.CANCELLED],
  [TASK.RUNNING]: [TASK.DONE, TASK.FAILED, TASK.CONFIRM, TASK.CANCELLED],
  [TASK.CONFIRM]: [TASK.DONE, TASK.FAILED, TASK.CANCELLED],
  [TASK.DONE]: [TASK.HANDOFF, TASK.RUNNING],
  [TASK.FAILED]: [TASK.HANDOFF, TASK.RUNNING],
  [TASK.CANCELLED]: [TASK.HANDOFF, TASK.RUNNING]
};

function canTransition(from, to) {
  const f = zhStatus(from), t = zhStatus(to);
  if (f === t) return true;
  return (ALLOWED_TRANSITIONS[f] || []).includes(t);
}

/** 按负责人归集任务 */
function tasksByOwner(tasks) {
  const map = {};
  for (const t of tasks || []) {
    const k = t.owner || '未分配';
    (map[k] = map[k] || []).push(t);
  }
  return map;
}

/** 统计各状态任务数 */
function summarize(tasks) {
  const s = { total: (tasks || []).length, running: 0, handoff: 0, done: 0, failed: 0, confirm: 0, cancelled: 0 };
  for (const t of tasks || []) {
    const st = zhStatus(t.status);
    if (st === TASK.RUNNING) s.running++;
    else if (st === TASK.HANDOFF) s.handoff++;
    else if (st === TASK.DONE) s.done++;
    else if (st === TASK.FAILED) s.failed++;
    else if (st === TASK.CONFIRM) s.confirm++;
    else if (st === TASK.CANCELLED) s.cancelled++;
  }
  return s;
}

/**
 * 子任务依赖是否就绪：dependsOn 中的任务必须全部为「已完成」。
 * 返回 { ok, pending: [未就绪任务编号] }，用于派发前的服务端检查。
 */
function dependenciesReady(task, allTasks) {
  const deps = Array.isArray(task && task.dependsOn) ? task.dependsOn.filter(Boolean) : [];
  if (!deps.length) return { ok: true, pending: [] };
  const list = allTasks || [];
  const pending = [];
  for (const depId of deps) {
    const dep = list.find(t => t.id === depId);
    if (!dep || zhStatus(dep.status) !== TASK.DONE) pending.push(depId);
  }
  return { ok: pending.length === 0, pending };
}

/**
 * 生成交接提示词。
 * 内容必须包含：项目、任务、设备编号、负责人、预期交付物、输入文件、
 * 依据要求、涉及标准、工作目录约束。
 */
function buildPrompt(task, memberName, project, options) {
  return workflow.assemblePrompt(task, memberName, project, options);
}

module.exports = {
  taskTemplate, parseTaskSeq, nextTaskId, findTask, validateForDispatch,
  applyPatch, canTransition, tasksByOwner, summarize, buildPrompt,
  dependenciesReady
};

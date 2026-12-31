// 协作闭环核心逻辑：执行方式判定、交接上下文组装、阻塞/下一步推导、派发幂等台账
//
// 事实约束：
//   1. 「官方接口自动执行」只有在成员连接状态 = 可用时才算就绪，否则一律给出阻塞原因；
//   2. 「本地客户端执行」与「手动交接」均需人工在外部执行并回收结果，不声称自动完成；
//   3. 交接提示词只落盘到本地 03_交接记录，绝不自动向外部平台发送原件或敏感文件；
//   4. 派发记录持久化，重启后按任务回填并阻止同一任务重复派发。
'use strict';

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const config = require('./config');
const templatesMod = require('./templates');
const { canAccessWorkspace } = require('./workspaces');

/** 三种执行方式（与 UI 展示一致，不虚构能力） */
const EXEC_MODE = {
  API: '官方接口自动执行',
  LOCAL_CLIENT: '本地客户端执行',
  MANUAL: '手动交接'
};

const EXEC_ALIAS = {
  api: EXEC_MODE.API,
  API: EXEC_MODE.API,
  '官方接口': EXEC_MODE.API,
  '官方接口自动执行': EXEC_MODE.API,
  local_client: EXEC_MODE.LOCAL_CLIENT,
  local: EXEC_MODE.LOCAL_CLIENT,
  '本地客户端': EXEC_MODE.LOCAL_CLIENT,
  '本地客户端执行': EXEC_MODE.LOCAL_CLIENT,
  manual: EXEC_MODE.MANUAL,
  '手动交接': EXEC_MODE.MANUAL
};

/** 下一步操作（只列可执行动作，无法自动推进的只给提示） */
const NEXT = {
  COMPLETE_INFO: '完善任务信息',
  WAIT_DEPS: '等待前置任务',
  TRANSFER: '改派负责人',
  API_DISPATCH: '官方接口派发',
  LOCAL_CLIENT: '本地客户端执行',
  MANUAL_HANDOFF: '手动交接',
  IMPORT_RESULT: '回收结果',
  REVIEW: '审核结果',
  RETRY: '重试',
  AGGREGATE: '项目汇总',
  NONE: '—'
};

/** 派发台账状态 */
const LEDGER = {
  DISPATCHED: '已派发',
  AWAITING_REVIEW: '待审核',
  RETURNED: '已退回',
  DONE: '已完成',
  FAILED: '失败',
  CANCELLED: '已取消'
};

const ACTIVE_LEDGER = [LEDGER.DISPATCHED];
const IN_FLIGHT = [LEDGER.DISPATCHED, LEDGER.AWAITING_REVIEW];
const VALID_LEDGER_STATUSES = new Set(Object.values(LEDGER));
const LEDGER_CORRUPT_CODE = 'LEDGER_CORRUPT';
const MAX_ENTRIES = 600;

function normalizeExecMode(raw, fallback) {
  const k = String(raw == null ? '' : raw).trim();
  return EXEC_ALIAS[k] || fallback || EXEC_MODE.MANUAL;
}

function clip(s, n) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || 400);
}

/**
 * 判定某任务当前可采用的真实执行方式。
 * 返回 { mode, ready, apiReady, clientReady, blocker, fallbackMode }
 */
function resolveExecMode(task, member, requested, options) {
  const t = task || {};
  const m = member || null;
  const conn = (m && m.connection) || {};
  const o = options || {};
  const mode = normalizeExecMode(requested || t.execMode, EXEC_MODE.MANUAL);
  const reasons = [];

  if (!m) reasons.push('负责人不存在：' + (t.owner || '未分配'));
  else if (m.enabled === false) reasons.push('负责人已停用：' + m.name);

  const apiReady = !!(m && m.enabled !== false && conn.mode === 'api' &&
    conn.access === config.ACCESS.API && conn.conn === config.CONN.OK);
  let clientReady = false;
  if (conn.client) {
    if (typeof o.clientExists === 'boolean') clientReady = o.clientExists;
    else {
      const expanded = config.expandPath(conn.client, {
        appDir: o.appDir || '', userDataDir: o.userDataDir || '', env: process.env
      });
      try { clientReady = fs.existsSync(expanded); } catch (e) { clientReady = false; }
    }
  }

  let ready = reasons.length === 0;
  let blocker = '';
  if (mode === EXEC_MODE.API && !apiReady) {
    ready = false;
    blocker = m && conn.detail
      ? '官方接口未授权/未验证：' + clip(conn.detail, 120)
      : '该成员未配置可用的官方接口，无法自动派发';
  } else if (mode === EXEC_MODE.LOCAL_CLIENT && !clientReady) {
    ready = false;
    blocker = '本地客户端路径未配置或不存在，无法按本地客户端执行';
  }
  if (!ready && !blocker) blocker = reasons.join('；');

  return {
    mode: mode,
    ready: ready,
    apiReady: apiReady,
    clientReady: clientReady,
    blocker: blocker,
    fallbackMode: mode === EXEC_MODE.API ? EXEC_MODE.MANUAL : mode
  };
}

/**
 * 组装交接上下文（目标 / 必要上下文 / 已有成果 / 验收标准）。
 * options: { upstreamTasks, previousResults, execMode, extraContext }
 */
function buildHandoffContext(task, memberName, project, options) {
  const t = task || {};
  const p = project || {};
  const o = options || {};
  const std = (p.standards || []).join('、');
  const context = [];
  const dependsOn = Array.isArray(t.dependsOn) ? t.dependsOn : [];
  const upstreamTasks = (o.upstreamTasks || []).filter(dep =>
    dep && dependsOn.includes(dep.id) && canAccessWorkspace({ workspace: t.workspace }, dep.workspace));
  if (t.taskType) context.push('任务类型：' + t.taskType);
  if (dependsOn.length) {
    const depInfo = dependsOn.map(id => {
      const dep = upstreamTasks.find(x => x.id === id);
      if (!dep) return id + '（记录缺失）';
      return id + ' ' + (dep.title || '') + '［' + config.zhStatus(dep.status) +
        (config.zhStatus(dep.status) === config.TASK.DONE && dep.output ? '，产物 ' + dep.output : '') + '］';
    });
    context.push('前置依赖：' + depInfo.join('；'));
  }
  const extras = Array.isArray(o.extraContext) ? o.extraContext.filter(Boolean) : [];
  for (const line of extras) context.push(line);

  // 已有成果：已完成前置任务的产物/结论 + 本任务历史回收与退回记录
  const prior = [];
  for (const dep of upstreamTasks) {
    if (config.zhStatus(dep.status) !== config.TASK.DONE) continue;
    if (dep.output || dep.lastResult) {
      prior.push('前置 ' + dep.id + '「' + (dep.title || '') + '」：' +
        (dep.output ? '产物 ' + dep.output : '') +
        (dep.lastResult ? '；结论摘要 ' + clip(dep.lastResult, 240) : ''));
    }
  }
  for (const item of (o.previousResults || [])) prior.push(clip(item, 300));
  if (t.returnReason) prior.push('上轮审核退回原因：' + clip(t.returnReason, 200));
  if (t.failReason) prior.push('上轮失败原因：' + clip(t.failReason, 200));

  const acceptance = [];
  if (t.acceptance) acceptance.push(clip(t.acceptance, 600));
  else if (t.expect) acceptance.push('交付物满足预期：' + clip(t.expect, 300));
  if (t.basis) acceptance.push('依据要求：' + clip(t.basis, 300));
  if (std) {
    acceptance.push(std +
      '：技术结论须注明标准版本及条款，或原始资料的文件名与页码；没有依据的标为「待确认」。');
  }
  acceptance.push('产物路径明确、可被人工复核；未经人工审核通过不得视为最终完成。');

  return {
    goal: { id: t.id || '', title: t.title || '未命名任务', expect: t.expect || '' },
    context: context,
    prior: prior,
    acceptance: acceptance
  };
}

/**
 * 生成交接提示词（兼容旧调用：仅传 task / memberName / project）。
 * 始终携带任务目标、必要上下文、已有成果、验收标准与安全边界。
 */
function assemblePrompt(task, memberName, project, options) {
  const t = task || {};
  const p = project || {};
  const o = options || {};
  const ctx = buildHandoffContext(t, memberName, p, o);
  const std = (p.standards || []).join('、');
  const lines = [];
  lines.push('【项目】' + (p.name || ''));
  lines.push('【任务 / 目标】' + ctx.goal.title + (ctx.goal.id ? '（' + ctx.goal.id + '）' : ''));
  lines.push('【设备编号】' + (t.device || '待补'));
  lines.push('【负责人】' + memberName);
  if (o.execMode) lines.push('【执行方式】' + o.execMode + '（结果需人工回收并审核）');
  const tr = o.tierRouting || null;
  const briefModel = (tr && tr.model) || o.recommendedModel || '';
  const briefEffort = (tr && tr.thinkingEffort) || o.thinkingEffort || '';
  if (tr || briefModel || briefEffort) {
    lines.push('【模型与思考强度】' +
      ((tr && tr.label) ? tr.label + ' · ' : '') +
      '模型：' + (briefModel || '未指定（UNMEASURED）') +
      ' · 思考强度：' + (briefEffort || 'auto'));
  }
  lines.push('【预期交付物】' + (ctx.goal.expect || ''));
  if ((t.input || []).length) lines.push('【输入文件】\n- ' + t.input.join('\n- '));
  if (t.basis) lines.push('【依据要求】' + t.basis);
  if (std) {
    lines.push('【涉及标准】' + std +
      '：技术结论须注明标准版本及条款，或原始资料的文件名与页码；无依据的标注「待确认」。');
  }
  lines.push('【必要上下文】\n- ' + (ctx.context.length ? ctx.context.join('\n- ') : '无额外前置上下文，按本任务目标与验收标准执行'));
  lines.push('【已有成果】\n' + (ctx.prior.length ? '- ' + ctx.prior.join('\n- ') : '- 暂无前置成果，本轮为首轮执行'));
  lines.push('【验收标准】\n- ' + ctx.acceptance.join('\n- '));
  lines.push('【工作目录】原件只读，产物写入输出目录（02_输出_可写）。');
  if (String(t.workspace || '').toLowerCase() === 'accounting' || t.templateId) {
    lines.push('【通用护栏规则（不可违反）】\n' + templatesMod.GUARDRAIL_RULES.map((r, i) => (i + 1) + '. ' + r).join('\n'));
  }
  lines.push('【安全边界】不自动向外部平台发送敏感文件（原件、密钥、证书、客户数据等）；' +
    '发送邮件、下单、提交重要表单、付款等敏感操作必须由本人在对方端逐次批准，并登记授权记录。');
  lines.push('');
  lines.push('请按上述任务目标、上下文与验收标准执行，返回结果与产物路径；无法确认的结论标注「待确认」。');
  return lines.join('\n');
}

/**
 * 推导任务的桌面端进度、当前负责人、阻塞原因与下一步操作。
 * options: { activeDispatch, validation, deliverable, upstreamTasks }
 */
function workflowView(task, project, member, options) {
  const t = task || {};
  const o = options || {};
  const st = config.zhStatus(t.status);
  const exec = resolveExecMode(t, member, t.execMode, o);
  const progress = {
    空闲: 0, 等待交接: 35, 运行中: 60, 等待人工确认: 85, 已完成: 100,
    失败: 35, 已取消: 0
  }[st] || 0;

  let blocker = '';
  let nextAction = NEXT.NONE;
  const depPending = (o.depPending || []).slice();
  const missing = (o.validation && o.validation.errors) || [];

  if (st === config.TASK.DONE) {
    const chk = o.deliverable || { ready: true, issues: [] };
    if (!chk.ready) {
      blocker = '验收信息不全：' + chk.issues.join('；');
      nextAction = NEXT.COMPLETE_INFO;
    } else {
      nextAction = NEXT.AGGREGATE;
    }
  } else if (st === config.TASK.FAILED) {
    blocker = t.failReason || '执行失败，原因未记录';
    nextAction = NEXT.RETRY;
  } else if (st === config.TASK.CANCELLED) {
    blocker = '任务已取消';
    nextAction = NEXT.RETRY;
  } else if (st === config.TASK.CONFIRM) {
    blocker = '结果已回收，等待人工审核（未审核通过不算完成）';
    nextAction = NEXT.REVIEW;
  } else if (st === config.TASK.HANDOFF || st === config.TASK.RUNNING) {
    blocker = o.activeDispatch
      ? '已派发（执行方式：' + (o.activeDispatch.execMode || exec.mode) + '），等待结果回收；不重复派发'
      : '已标记等待交接，等待结果回收';
    nextAction = NEXT.IMPORT_RESULT;
  } else {
    // 空闲：按前置条件逐项给出明确阻塞原因，不伪造可执行按钮
    if (depPending.length) {
      blocker = '依赖未就绪：' + depPending.join('、') + ' 需先完成';
      nextAction = NEXT.WAIT_DEPS;
    } else if (!exec.ready && exec.mode === EXEC_MODE.API) {
      blocker = exec.blocker;
      nextAction = NEXT.MANUAL_HANDOFF;
    } else if (!exec.ready) {
      blocker = exec.blocker;
      nextAction = NEXT.TRANSFER;
    } else if (missing.length) {
      blocker = '任务信息不完整：' + missing.join('；');
      nextAction = NEXT.COMPLETE_INFO;
    } else if (exec.mode === EXEC_MODE.API) {
      nextAction = NEXT.API_DISPATCH;
    } else if (exec.mode === EXEC_MODE.LOCAL_CLIENT) {
      nextAction = NEXT.LOCAL_CLIENT;
    } else {
      nextAction = NEXT.MANUAL_HANDOFF;
    }
  }

  return {
    taskId: t.id || '',
    owner: t.owner || '',
    execMode: exec.mode,
    execReady: exec.ready,
    status: st,
    review: t.review || '待确认',
    acceptance: t.acceptance || '',
    returnReason: t.returnReason || '',
    progress: progress,
    blocker: blocker,
    nextAction: nextAction,
    duplicateDispatchBlocked: !!(o.activeDispatch && (st === config.TASK.HANDOFF || st === config.TASK.RUNNING || st === config.TASK.CONFIRM)),
    activeDispatch: o.activeDispatch || null
  };
}

// ---------- 派发台账（持久化，fail-closed，重启后防重复派发） ----------

function quarantinePathOf(file) {
  return String(file) + '.quarantine';
}

function makeCorruptError(msg, backupFile, quarantineFile) {
  const err = new Error(msg);
  err.code = LEDGER_CORRUPT_CODE;
  err.backupFile = backupFile || '';
  err.quarantineFile = quarantineFile || '';
  return err;
}

function validateLedgerEntry(e, idx) {
  const label = '第 ' + (idx + 1) + ' 条台账条目非法：';
  if (!e || typeof e !== 'object' || Array.isArray(e)) {
    return { ok: false, error: label + '条目必须是对象' };
  }
  if (typeof e.key !== 'string' || !e.key.trim()) {
    return { ok: false, error: label + '缺少有效 key' };
  }
  if (typeof e.status !== 'string' || !VALID_LEDGER_STATUSES.has(e.status)) {
    return { ok: false, error: label + 'status 非法（' + String(e.status) + '）' };
  }
  if (e.attempt !== undefined && (!Number.isInteger(e.attempt) || e.attempt < 1)) {
    return { ok: false, error: label + 'attempt 必须是正整数' };
  }
  if (e.member !== undefined && typeof e.member !== 'string') {
    return { ok: false, error: label + 'member 必须是字符串' };
  }
  if (e.projectId !== undefined && typeof e.projectId !== 'string') {
    return { ok: false, error: label + 'projectId 必须是字符串' };
  }
  if (e.taskId !== undefined && typeof e.taskId !== 'string') {
    return { ok: false, error: label + 'taskId 必须是字符串' };
  }
  return { ok: true };
}

function validateLedger(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '台账根节点必须是对象' };
  }
  if (raw.version !== undefined && raw.version !== 1) {
    return { ok: false, error: '不支持的台账版本：' + String(raw.version) };
  }
  if (!Array.isArray(raw.entries)) {
    return { ok: false, error: 'entries 必须是数组' };
  }
  for (let i = 0; i < raw.entries.length; i++) {
    const chk = validateLedgerEntry(raw.entries[i], i);
    if (!chk.ok) return chk;
  }
  return { ok: true };
}

function quarantineLedgerFile(file, reason) {
  const markerPath = quarantinePathOf(file);
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
  let backupPath = file + '.corrupt-' + stamp;
  if (fs.existsSync(backupPath)) {
    backupPath = backupPath + '-' + crypto.randomBytes(2).toString('hex');
  }
  let renamed = false;
  if (fs.existsSync(file)) {
    fs.renameSync(file, backupPath);
    renamed = true;
  }
  const backupName = renamed ? path.basename(backupPath) : '';
  const marker = {
    quarantinedAt: new Date().toISOString(),
    backupFile: backupName,
    reason: String(reason || '台账损坏或格式非法').slice(0, 300)
  };
  try {
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    fs.writeFileSync(markerPath, JSON.stringify(marker, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch (e) { /* keep throwing corrupt error even if marker write fails */ }
  return { backupPath: renamed ? backupPath : '', backupName, markerPath };
}

function loadLedger(file) {
  const markerPath = quarantinePathOf(file);
  if (fs.existsSync(markerPath)) {
    let info = {};
    try { info = JSON.parse(fs.readFileSync(markerPath, 'utf8')) || {}; } catch (e) { info = {}; }
    const backupName = info.backupFile || '（见隔离目录）';
    throw makeCorruptError(
      '派发台账已损坏并隔离（备份：' + backupName + '），已拒绝派发与覆盖写，请人工恢复并清理隔离标记后再试',
      backupName, markerPath
    );
  }
  if (!fs.existsSync(file)) {
    return { version: 1, entries: [] };
  }
  let raw;
  try {
    const text = fs.readFileSync(file, 'utf8');
    raw = JSON.parse(text);
  } catch (err) {
    const reason = 'JSON 解析失败：' + String((err && err.message) || err).slice(0, 120);
    const q = quarantineLedgerFile(file, reason);
    throw makeCorruptError(
      '派发台账损坏或格式非法（' + reason + '），已隔离备份至 ' + (q.backupName || '未知') + '，已拒绝派发与覆盖写',
      q.backupPath, q.markerPath
    );
  }
  const chk = validateLedger(raw);
  if (!chk.ok) {
    const q = quarantineLedgerFile(file, chk.error);
    throw makeCorruptError(
      '派发台账损坏或格式非法（' + chk.error + '），已隔离备份至 ' + (q.backupName || '未知') + '，已拒绝派发与覆盖写',
      q.backupPath, q.markerPath
    );
  }
  return { version: 1, entries: raw.entries };
}

function saveLedger(file, ledger) {
  const markerPath = quarantinePathOf(file);
  if (fs.existsSync(markerPath)) {
    let info = {};
    try { info = JSON.parse(fs.readFileSync(markerPath, 'utf8')) || {}; } catch (e) { info = {}; }
    const backupName = info.backupFile || '（见隔离目录）';
    throw makeCorruptError(
      '派发台账处于隔离状态（备份：' + backupName + '），拒绝覆盖写，请人工恢复并清理隔离标记后再试',
      backupName, markerPath
    );
  }
  const chk = validateLedger(ledger);
  if (!chk.ok) {
    throw makeCorruptError('派发台账结构非法，拒绝写入：' + chk.error, '', markerPath);
  }
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' + crypto.randomBytes(2).toString('hex');
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: ledger.entries }, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
    throw err;
  }
}

function entryKey(projectId, taskId) {
  return String(projectId || '') + '::' + String(taskId || '');
}

/** 查询在途条目（覆盖「已派发」与「待审核」，用于统一防重复派发） */
function activeEntry(ledger, projectId, taskId) {
  const key = entryKey(projectId, taskId);
  const list = (ledger && ledger.entries) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e && e.key === key && IN_FLIGHT.includes(e.status)) return e;
  }
  return null;
}

/** 仅查询状态为「已派发」的最新条目 */
function dispatchedEntry(ledger, projectId, taskId) {
  const key = entryKey(projectId, taskId);
  const list = (ledger && ledger.entries) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e && e.key === key && ACTIVE_LEDGER.includes(e.status)) return e;
  }
  return null;
}

/** 仅查询状态为「待审核」的最新条目 */
function awaitingReviewEntry(ledger, projectId, taskId) {
  const key = entryKey(projectId, taskId);
  const list = (ledger && ledger.entries) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e && e.key === key && e.status === LEDGER.AWAITING_REVIEW) return e;
  }
  return null;
}

function latestEntry(ledger, projectId, taskId) {
  const key = entryKey(projectId, taskId);
  const list = (ledger && ledger.entries) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] && list[i].key === key) return list[i];
  }
  return null;
}

function pruneClosedEntries(entries, maxEntries) {
  if (!Array.isArray(entries) || entries.length <= maxEntries) return entries;
  let needDrop = entries.length - maxEntries;
  const kept = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const inFlight = e && IN_FLIGHT.includes(e.status);
    if (needDrop > 0 && !inFlight) {
      needDrop--;
      continue;
    }
    kept.push(e);
  }
  return kept;
}

function recordDispatch(ledger, info) {
  const key = entryKey(info.projectId, info.taskId);
  const existing = activeEntry(ledger, info.projectId, info.taskId);
  if (existing) return { duplicate: true, entry: existing };
  const attempt = (ledger.entries || []).filter(e => e && e.key === key).length + 1;
  const entry = {
    key: key,
    projectId: info.projectId || '',
    taskId: info.taskId || '',
    member: info.member || '',
    execMode: info.execMode || EXEC_MODE.MANUAL,
    status: LEDGER.DISPATCHED,
    attempt: attempt,
    dispatchedAt: Date.now(),
    promptFile: info.promptFile || '',
    resultPreview: '',
    reviewVerdict: '',
    closedAt: null
  };
  ledger.entries.push(entry);
  if (ledger.entries.length > MAX_ENTRIES) {
    ledger.entries = pruneClosedEntries(ledger.entries, MAX_ENTRIES);
  }
  return { duplicate: false, entry: entry };
}

function updateEntry(ledger, projectId, taskId, patch) {
  const e = activeEntry(ledger, projectId, taskId) || latestEntry(ledger, projectId, taskId);
  if (!e) return null;
  Object.assign(e, patch || {});
  return e;
}

/** 关闭指定任务的全部在途条目（已派发 + 待审核），避免遗留孤儿待审核条目 */
function closeActive(ledger, projectId, taskId, status, extra) {
  const key = entryKey(projectId, taskId);
  const list = (ledger && ledger.entries) || [];
  const now = Date.now();
  let lastClosed = null;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e && e.key === key && IN_FLIGHT.includes(e.status)) {
      e.status = status;
      e.closedAt = now;
      if (extra) Object.assign(e, extra);
      if (!lastClosed) lastClosed = e;
    }
  }
  return lastClosed;
}

function priorResults(ledger, projectId, taskId, limit) {
  const key = entryKey(projectId, taskId);
  const out = [];
  const list = (ledger && ledger.entries) || [];
  for (let i = list.length - 1; i >= 0 && out.length < (limit || 3); i--) {
    const e = list[i];
    if (!e || e.key !== key) continue;
    const parts = [];
    if (e.resultPreview) parts.push('第 ' + (e.attempt || 1) + ' 轮结果：' + e.resultPreview);
    if (e.reviewVerdict === '退回' || e.status === LEDGER.RETURNED) parts.push('审核退回，需返工');
    if (parts.length) out.push(parts.join('；'));
  }
  return out;
}

module.exports = {
  EXEC_MODE, NEXT, LEDGER, IN_FLIGHT, LEDGER_CORRUPT_CODE,
  normalizeExecMode, resolveExecMode, buildHandoffContext, assemblePrompt,
  workflowView, quarantinePathOf, validateLedgerEntry, validateLedger,
  loadLedger, saveLedger, activeEntry, dispatchedEntry, awaitingReviewEntry,
  latestEntry, recordDispatch, updateEntry, closeActive, priorResults
};

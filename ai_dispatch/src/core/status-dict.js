'use strict';

/**
 * 三维正交状态字典与根因遮罩（P1）。
 *
 * 三个正交维度（严格上游 → 下游优先级）：
 *   1. config（配置维）     —— 启用状态、必填参数/URL/模型/密钥配置
 *   2. connection（连接维） —— 通道探测、CLI 可用性、云端心跳/探活
 *   3. execution（执行维）  —— 当前运行态、任务失败、预算超限、执行器进程状态
 *
 * 诚实门禁：每维取值 FAIL / UNMEASURED / PASS，聚合优先级 FAIL > UNMEASURED > PASS。
 * 根因遮罩：
 *   - 若 config FAIL 或阻断（blocking=true）→ 下游 connection、execution 置灰（blocked=true, blockedBy='config', displayTone='muted'）；
 *   - 否则若 connection FAIL 或阻断（blocking=true）→ 下游 execution 置灰（blocked=true, blockedBy='connection', displayTone='muted'）。
 */

const { GATE_STATUS, GATE_PRIORITY, normalizeGateStatus } = require('./honest-status');

const STATUS_DIM = Object.freeze({
  CONFIG: 'config',
  CONNECTION: 'connection',
  EXECUTION: 'execution'
});

const DIM_ORDER = Object.freeze([STATUS_DIM.CONFIG, STATUS_DIM.CONNECTION, STATUS_DIM.EXECUTION]);

const DIM_LABEL = Object.freeze({
  config: '配置',
  connection: '连接',
  execution: '执行'
});

const STATUS_KIND = Object.freeze({
  OK: 'ok',
  DISABLED: 'disabled',
  UNCONFIGURED: 'unconfigured',
  FAULT: 'fault',
  HISTORICAL_FAILURE: 'historical_failure'
});

const REASON_CODE = Object.freeze({
  MEMBER_DISABLED: 'member_disabled',
  PROVIDER_DISABLED: 'provider_disabled',
  TASK_FAILED: 'task_failed',
  HISTORICAL_FAILURE: 'historical_failure'
});

function toneOfGate(gate, kind) {
  if (kind === STATUS_KIND.DISABLED) return 'muted';
  if (gate === GATE_STATUS.FAIL) return 'danger';
  if (gate === GATE_STATUS.PASS) return 'success';
  return 'warning';
}

function normalizeRawDim(dim, raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const gate = normalizeGateStatus(r.gate);
  const code = String(r.code || gate.toLowerCase());
  const kind = r.kind
    ? String(r.kind)
    : (code === REASON_CODE.MEMBER_DISABLED || code === REASON_CODE.PROVIDER_DISABLED
      ? STATUS_KIND.DISABLED
      : (gate === GATE_STATUS.FAIL ? STATUS_KIND.FAULT : (gate === GATE_STATUS.PASS ? STATUS_KIND.OK : STATUS_KIND.UNCONFIGURED)));
  const isDisabled = kind === STATUS_KIND.DISABLED;
  const isFault = isDisabled ? false : Boolean(r.isFault !== undefined ? r.isFault : gate === GATE_STATUS.FAIL);
  const out = {
    dimension: dim,
    gate,
    effectiveGate: gate,
    code,
    kind,
    isFault,
    label: String(r.label || (DIM_LABEL[dim] + ' · ' + gate)),
    reason: String(r.reason || ''),
    blocking: Boolean(r.blocking === true || gate === GATE_STATUS.FAIL),
    blocked: false,
    blockedBy: '',
    displayTone: toneOfGate(gate, kind)
  };
  if (r.hasHistoricalFailure) {
    out.hasHistoricalFailure = true;
    out.historicalFailure = r.historicalFailure || null;
  }
  return out;
}

/**
 * 统一评估三维状态并执行根因遮罩（配置 > 连接 > 执行）。
 */
function evaluate3DStatus(input) {
  const src = (input && typeof input === 'object') ? input : {};
  const config = normalizeRawDim(STATUS_DIM.CONFIG, src.config);
  const connection = normalizeRawDim(STATUS_DIM.CONNECTION, src.connection);
  const execution = normalizeRawDim(STATUS_DIM.EXECUTION, src.execution);

  let rootCause = null;

  if (config.gate === GATE_STATUS.FAIL || config.blocking) {
    rootCause = {
      dimension: STATUS_DIM.CONFIG,
      gate: config.gate,
      kind: config.kind,
      isFault: config.isFault,
      code: config.code,
      label: config.label,
      reason: config.reason || '上游配置未就绪'
    };
    const maskText = `受阻（上游配置：${config.reason || config.label}）`;
    connection.blocked = true;
    connection.blockedBy = STATUS_DIM.CONFIG;
    connection.effectiveGate = GATE_STATUS.UNMEASURED;
    connection.displayTone = 'muted';
    connection.isFault = false;
    connection.label = '受阻';
    connection.reason = maskText;

    execution.blocked = true;
    execution.blockedBy = STATUS_DIM.CONFIG;
    execution.effectiveGate = GATE_STATUS.UNMEASURED;
    execution.displayTone = 'muted';
    execution.isFault = false;
    execution.label = '受阻';
    execution.reason = maskText;
  } else if (connection.gate === GATE_STATUS.FAIL || connection.blocking) {
    rootCause = {
      dimension: STATUS_DIM.CONNECTION,
      gate: connection.gate,
      kind: connection.kind,
      isFault: connection.isFault,
      code: connection.code,
      label: connection.label,
      reason: connection.reason || '上游连接异常'
    };
    const maskText = `受阻（上游连接：${connection.reason || connection.label}）`;
    execution.blocked = true;
    execution.blockedBy = STATUS_DIM.CONNECTION;
    execution.effectiveGate = GATE_STATUS.UNMEASURED;
    execution.displayTone = 'muted';
    execution.isFault = false;
    execution.label = '受阻';
    execution.reason = maskText;
  } else if (execution.gate === GATE_STATUS.FAIL) {
    rootCause = {
      dimension: STATUS_DIM.EXECUTION,
      gate: execution.gate,
      kind: execution.kind,
      isFault: execution.isFault,
      code: execution.code,
      label: execution.label,
      reason: execution.reason || '执行异常'
    };
  }

  // overallGate 严格按未受阻维度执行 FAIL > UNMEASURED > PASS
  const dims = [config, connection, execution];
  let overallGate = GATE_STATUS.PASS;
  let worstRank = GATE_PRIORITY.PASS;
  for (const d of dims) {
    if (d.blocked) continue;
    const rank = GATE_PRIORITY[d.effectiveGate] || GATE_PRIORITY.UNMEASURED;
    if (rank > worstRank) {
      worstRank = rank;
      overallGate = d.effectiveGate;
    }
    if (overallGate === GATE_STATUS.FAIL) break;
  }

  // 清除内部临时 blocking 字段
  for (const d of dims) delete d.blocking;

  return {
    schemaVersion: 3,
    overallGate,
    rootCause,
    config,
    connection,
    execution
  };
}

/** 成员三维状态推导（不落盘；停用≠故障，历史失败与当前故障分离） */
function evaluateMember3DStatus(member, runtime, modelProbe, opts) {
  const m = (member && typeof member === 'object') ? member : {};
  const conn = (m.connection && typeof m.connection === 'object') ? m.connection : {};
  const rt = (runtime && typeof runtime === 'object') ? runtime : {};
  const o = (opts && typeof opts === 'object') ? opts : {};

  // 1. config 维
  let cfg;
  if (m.enabled === false) {
    cfg = {
      gate: GATE_STATUS.UNMEASURED,
      blocking: true,
      kind: STATUS_KIND.DISABLED,
      isFault: false,
      code: REASON_CODE.MEMBER_DISABLED,
      label: '已停用',
      reason: '成员已停用（非故障）'
    };
  } else if (conn.access === '未配置' || conn.mode === 'none') {
    cfg = { gate: GATE_STATUS.UNMEASURED, blocking: true, kind: STATUS_KIND.UNCONFIGURED, isFault: false, code: 'unconfigured', label: '未配置', reason: '尚未配置接入方式' };
  } else if (conn.mode === 'api' && (!conn.url || !conn.model)) {
    cfg = { gate: GATE_STATUS.FAIL, blocking: true, kind: STATUS_KIND.FAULT, isFault: true, code: 'missing_api_fields', label: '配置缺失', reason: 'API 模式缺少 URL 或模型名' };
  } else if (conn.mode === 'manual' && !conn.client && !conn.url) {
    cfg = { gate: GATE_STATUS.PASS, blocking: false, kind: STATUS_KIND.OK, isFault: false, code: 'manual_ready', label: '手动就绪', reason: '纯手动交接配置已就绪' };
  } else {
    cfg = { gate: GATE_STATUS.PASS, blocking: false, kind: STATUS_KIND.OK, isFault: false, code: 'configured', label: '已配置', reason: '成员配置齐全' };
  }

  // 2. connection 维
  let con;
  if (conn.conn === '连接失败') {
    con = { gate: GATE_STATUS.FAIL, blocking: true, kind: STATUS_KIND.FAULT, isFault: true, code: 'conn_failed', label: '连接失败', reason: conn.detail || '通道探测失败' };
  } else if (conn.conn === '可用') {
    con = { gate: GATE_STATUS.PASS, blocking: false, kind: STATUS_KIND.OK, isFault: false, code: 'connected', label: '可用', reason: conn.source || '真实探测可用' };
  } else if (modelProbe && modelProbe.status === '可用') {
    con = { gate: GATE_STATUS.PASS, blocking: false, kind: STATUS_KIND.OK, isFault: false, code: 'probe_ok', label: '可用', reason: '模型探针通过' };
  } else if (modelProbe && (modelProbe.status === '连接失败' || modelProbe.status === '密钥无效')) {
    con = { gate: GATE_STATUS.FAIL, blocking: true, kind: STATUS_KIND.FAULT, isFault: true, code: 'probe_fail', label: modelProbe.status, reason: modelProbe.detail || modelProbe.status };
  } else if (conn.mode === 'manual' && !conn.client && /^https:\/\//i.test(conn.url || '')) {
    con = { gate: GATE_STATUS.UNMEASURED, blocking: false, kind: STATUS_KIND.UNCONFIGURED, isFault: false, code: 'external_unverified', label: '未验证', reason: '外部平台无公开探针 API，需人工交接' };
  } else {
    con = { gate: GATE_STATUS.UNMEASURED, blocking: false, kind: STATUS_KIND.UNCONFIGURED, isFault: false, code: 'unverified', label: '未验证', reason: conn.detail || '尚未完成连接探测' };
  }

  // 3. execution 维（严格分离当前活动故障与历史失败记录）
  let exe;
  const st = String(rt.status || '空闲');
  const lastFailed = o.lastFailedTask || rt.lastFailedTask || null;
  if (st === '失败') {
    exe = { gate: GATE_STATUS.FAIL, kind: STATUS_KIND.FAULT, isFault: true, code: REASON_CODE.TASK_FAILED, label: '执行失败', reason: rt.log || '最近任务执行失败' };
  } else {
    if (st === '运行中') {
      exe = { gate: GATE_STATUS.PASS, kind: STATUS_KIND.OK, isFault: false, code: 'running', label: '运行中', reason: rt.taskId ? `正在执行 ${rt.taskId}` : '运行中' };
    } else if (st === '已完成') {
      exe = { gate: GATE_STATUS.PASS, kind: STATUS_KIND.OK, isFault: false, code: 'done', label: '已完成', reason: rt.taskId ? `已完成 ${rt.taskId}` : '执行完成' };
    } else if (st === '等待交接' || st === '等待人工确认') {
      exe = { gate: GATE_STATUS.UNMEASURED, kind: STATUS_KIND.UNCONFIGURED, isFault: false, code: 'waiting', label: st, reason: rt.taskId ? `${rt.taskId} ${st}` : st };
    } else {
      exe = { gate: GATE_STATUS.PASS, kind: STATUS_KIND.OK, isFault: false, code: 'idle', label: '空闲', reason: '当前空闲待命' };
    }
    if (lastFailed) {
      exe.hasHistoricalFailure = true;
      exe.historicalFailure = {
        taskId: String(lastFailed.id || lastFailed.taskId || ''),
        reason: String(lastFailed.failReason || lastFailed.reason || ''),
        at: lastFailed.finishedAt || lastFailed.updatedAt || lastFailed.at || null
      };
    }
  }

  return evaluate3DStatus({ config: cfg, connection: con, execution: exe });
}

/** 真实 Model Provider 卡片三维状态推导（停用≠故障） */
function evaluateProvider3DStatus(card) {
  const c = (card && typeof card === 'object') ? card : {};
  const isCli = c.kind === 'agy-cli';
  const hasKey = Boolean(c.keyConfigured || c.envKeyPresent);
  const capReached = Boolean(c.budget && c.budget.capReached);

  let cfg;
  if (c.enabled === false) {
    cfg = {
      gate: GATE_STATUS.UNMEASURED,
      blocking: true,
      kind: STATUS_KIND.DISABLED,
      isFault: false,
      code: REASON_CODE.PROVIDER_DISABLED,
      label: '已停用',
      reason: '模型通道已停用（非故障）'
    };
  } else if (!isCli && !hasKey) {
    cfg = { gate: GATE_STATUS.UNMEASURED, blocking: true, kind: STATUS_KIND.UNCONFIGURED, isFault: false, code: 'missing_key', label: '缺密钥', reason: '尚未配置加密 API Key 或环境变量' };
  } else if (!c.model && c.kind !== 'agy-cli') {
    cfg = { gate: GATE_STATUS.FAIL, blocking: true, kind: STATUS_KIND.FAULT, isFault: true, code: 'missing_model', label: '缺模型', reason: '尚未选择模型或推理接入点' };
  } else {
    cfg = { gate: GATE_STATUS.PASS, blocking: false, kind: STATUS_KIND.OK, isFault: false, code: 'configured', label: '已配置', reason: c.model ? `模型：${c.model}` : 'CLI 配置已就绪' };
  }

  let con;
  if (c.lastPing && c.lastPing.gateStatus === GATE_STATUS.FAIL) {
    con = { gate: GATE_STATUS.FAIL, blocking: true, code: 'ping_fail', label: '探针失败', reason: c.lastPing.error || c.lastPing.status || 'Ping 失败' };
  } else if (c.lastPing && c.lastPing.gateStatus === GATE_STATUS.PASS) {
    con = { gate: GATE_STATUS.PASS, blocking: false, code: 'ping_ok', label: '已连通', reason: `${c.lastPing.latencyMs || 0}ms` };
  } else if (c.modelsGateStatus === GATE_STATUS.PASS) {
    con = { gate: GATE_STATUS.PASS, blocking: false, code: 'models_ok', label: '已拉取', reason: c.modelsGateReason || '实时列表已获取' };
  } else if (c.modelsGateStatus === GATE_STATUS.FAIL) {
    con = { gate: GATE_STATUS.FAIL, blocking: true, code: 'models_fail', label: '拉取失败', reason: c.modelsGateReason || c.lastError || '刷新失败' };
  } else {
    con = { gate: GATE_STATUS.UNMEASURED, blocking: false, code: 'untested', label: '未探测', reason: '尚未运行 Ping 或实时刷新' };
  }

  let exe;
  if (capReached) {
    exe = { gate: GATE_STATUS.FAIL, code: 'budget_exceeded', label: '超月上限', reason: `本月已达 HK$${c.monthlyCapHkd || 78} 上限` };
  } else if (c.quotaGateStatus === GATE_STATUS.PASS) {
    exe = { gate: GATE_STATUS.PASS, code: 'quota_ok', label: '额度可用', reason: c.quotaGateReason || '额度实测可用' };
  } else {
    exe = { gate: GATE_STATUS.UNMEASURED, code: 'quota_unmeasured', label: '额度未测', reason: c.quotaGateReason || '无公开额度 API（UNMEASURED）' };
  }

  return evaluate3DStatus({ config: cfg, connection: con, execution: exe });
}

/** 云端队列与桌面执行器三维状态推导 */
function evaluateCloud3DStatus(cloudConfig, cloudStatus, executorStatus) {
  const cc = (cloudConfig && typeof cloudConfig === 'object') ? cloudConfig : {};
  const cs = (cloudStatus && typeof cloudStatus === 'object') ? cloudStatus : null;
  const ex = (executorStatus && typeof executorStatus === 'object') ? executorStatus : null;

  let cfg;
  if (!cc.serverUrl) {
    cfg = { gate: GATE_STATUS.UNMEASURED, blocking: true, code: 'missing_url', label: '未配URL', reason: '尚未配置云端服务器 URL' };
  } else if (!cc.executorTokenConfigured && !cc.adminTokenConfigured) {
    cfg = { gate: GATE_STATUS.UNMEASURED, blocking: true, code: 'missing_token', label: '未配令牌', reason: '尚未配置执行器或管理员令牌' };
  } else {
    cfg = { gate: GATE_STATUS.PASS, blocking: false, code: 'configured', label: '已配置', reason: cc.serverUrl };
  }

  let con;
  if (cs && cs.health && cs.health.ok === false && cs.health.error) {
    con = { gate: GATE_STATUS.FAIL, blocking: true, code: 'cloud_offline', label: '云端断连', reason: cs.health.error };
  } else if (cs && cs.health && cs.health.ok === true) {
    con = { gate: GATE_STATUS.PASS, blocking: false, code: 'cloud_online', label: '云端在线', reason: `mode=${cs.health.dispatchMode || '—'}` };
  } else {
    con = { gate: GATE_STATUS.UNMEASURED, blocking: false, code: 'unqueried', label: '未查询', reason: '尚未查询云端健康状态' };
  }

  let exe;
  if (ex && ex.state === 'crashed') {
    exe = { gate: GATE_STATUS.FAIL, code: 'exec_crashed', label: '执行器崩溃', reason: ex.lastError || '进程异常退出' };
  } else if (ex && ex.state === 'reconnecting') {
    exe = { gate: GATE_STATUS.UNMEASURED, code: 'exec_reconnecting', label: '重连中', reason: ex.lastError || '退避重连中' };
  } else if (ex && ex.running) {
    exe = { gate: GATE_STATUS.PASS, code: 'exec_running', label: '运行中', reason: ex.lastTaskId ? `最近 ${ex.lastTaskId}` : '轮询待命中' };
  } else {
    exe = { gate: GATE_STATUS.UNMEASURED, code: 'exec_stopped', label: '未启动', reason: '本地执行器尚未启动' };
  }

  return evaluate3DStatus({ config: cfg, connection: con, execution: exe });
}

module.exports = {
  STATUS_DIM,
  STATUS_KIND,
  REASON_CODE,
  DIM_ORDER,
  DIM_LABEL,
  evaluate3DStatus,
  evaluateMember3DStatus,
  evaluateProvider3DStatus,
  evaluateCloud3DStatus
};

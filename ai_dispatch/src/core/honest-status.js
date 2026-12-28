'use strict';

/**
 * 诚实门禁状态（Honest Gate Status）。
 * 统一规范“测不到 / 未探测 / 缺密钥 / 未查询 / 降级”等状态为 UNMEASURED（黄标），
 * 严禁静默合并为 PASS。聚合优先级严格为：FAIL > UNMEASURED > PASS。
 */

const GATE_STATUS = Object.freeze({
  FAIL: 'FAIL',
  UNMEASURED: 'UNMEASURED',
  PASS: 'PASS'
});

const GATE_PRIORITY = Object.freeze({
  FAIL: 3,
  UNMEASURED: 2,
  PASS: 1
});

const GATE_LABEL = Object.freeze({
  FAIL: '失败',
  UNMEASURED: '未实测',
  PASS: '通过'
});

/**
 * 归一化状态；未知/空值一律回退 UNMEASURED，避免静默通过。
 */
function normalizeGateStatus(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (s === GATE_STATUS.FAIL || s === GATE_STATUS.UNMEASURED || s === GATE_STATUS.PASS) {
    return s;
  }
  return GATE_STATUS.UNMEASURED;
}

/**
 * 聚合多个检查项的状态：
 * - 空列表 → UNMEASURED（没有测量就不是通过）
 * - 任意 FAIL → FAIL
 * - 否则任意 UNMEASURED → UNMEASURED
 * - 全部 PASS → PASS
 */
function aggregateGateStatus(checks) {
  const list = Array.isArray(checks) ? checks : [];
  if (list.length === 0) return GATE_STATUS.UNMEASURED;
  let worst = GATE_STATUS.PASS;
  let worstRank = GATE_PRIORITY.PASS;
  for (const item of list) {
    const raw = (item && typeof item === 'object') ? item.status : item;
    const norm = normalizeGateStatus(raw);
    const rank = GATE_PRIORITY[norm];
    if (rank > worstRank) {
      worst = norm;
      worstRank = rank;
    }
    if (worst === GATE_STATUS.FAIL) break;
  }
  return worst;
}

/**
 * 汇总检查项并附带统计计数。
 */
function summarizeGates(checks) {
  const list = Array.isArray(checks) ? checks.map((c, idx) => {
    if (c && typeof c === 'object') {
      const status = normalizeGateStatus(c.status);
      return {
        id: c.id || ('check_' + (idx + 1)),
        label: c.label || c.id || ('检查项 ' + (idx + 1)),
        status,
        reason: c.reason ? String(c.reason) : ''
      };
    }
    return {
      id: 'check_' + (idx + 1),
      label: '检查项 ' + (idx + 1),
      status: normalizeGateStatus(c),
      reason: ''
    };
  }) : [];

  const counts = { FAIL: 0, UNMEASURED: 0, PASS: 0 };
  for (const item of list) counts[item.status] += 1;

  const status = aggregateGateStatus(list);
  return {
    status,
    label: GATE_LABEL[status],
    counts,
    checks: list
  };
}

/**
 * 模型服务商探针结果 → 诚实门禁状态。
 */
function classifyModelProbe(probe) {
  if (!probe || typeof probe !== 'object') {
    return { status: GATE_STATUS.UNMEASURED, reason: '未探测' };
  }
  const s = String(probe.status || '').trim();
  if (!s || s === '未探测' || s === '未配置密钥' || s === '未测试') {
    return { status: GATE_STATUS.UNMEASURED, reason: s || '未探测' };
  }
  if (s === '可用' || s === 'PASS' || s === 'ok') {
    return { status: GATE_STATUS.PASS, reason: '可用' };
  }
  if (s === '限流') {
    return { status: GATE_STATUS.UNMEASURED, reason: '触发限流，本次未完成验证' };
  }
  return { status: GATE_STATUS.FAIL, reason: s };
}

/**
 * 成员运行态探测结果 → 诚实门禁状态。
 */
function classifyMemberProbe(member) {
  if (!member || typeof member !== 'object') {
    return { status: GATE_STATUS.UNMEASURED, reason: '无成员信息' };
  }
  if (member.enabled === false) {
    return { status: GATE_STATUS.UNMEASURED, reason: '已停用' };
  }
  const rt = member.runtime || member;
  const s = String((rt && (rt.probeStatus || rt.status)) || '').trim();
  if (!s || s === '未探测' || s === '未验证' || s === '未配置密钥' || s === '未接入' || s === 'unknown') {
    return { status: GATE_STATUS.UNMEASURED, reason: s || '未探测' };
  }
  if (s === '可用' || s === '在线' || s === 'ready' || s === 'online' || s === 'PASS') {
    return { status: GATE_STATUS.PASS, reason: s };
  }
  return { status: GATE_STATUS.FAIL, reason: s };
}

/**
 * Watchdog 守卫故障自测结果 → 诚实门禁状态。
 */
function classifyWatchdogSelfTest(selftest) {
  if (!selftest || typeof selftest !== 'object') {
    return { status: GATE_STATUS.UNMEASURED, reason: '尚未执行自测' };
  }
  const norm = String(selftest.status || '').trim().toUpperCase();
  if (norm === GATE_STATUS.PASS && selftest.enabled === true) {
    return { status: GATE_STATUS.PASS, reason: '自测通过，守卫已启用' };
  }
  if (norm === GATE_STATUS.FAIL) {
    return { status: GATE_STATUS.FAIL, reason: selftest.error || '自测失败，守卫保持禁用' };
  }
  return { status: GATE_STATUS.UNMEASURED, reason: selftest.error || '尚未完成自测，守卫未启用' };
}

/**
 * 画面监测状态 → 诚实门禁状态。
 */
function classifyScreenMonitor(info) {
  if (!info || typeof info !== 'object') {
    return { status: GATE_STATUS.UNMEASURED, reason: '未查询' };
  }
  if (info.error) {
    return { status: GATE_STATUS.FAIL, reason: String(info.error) };
  }
  if (info.enabled === false) {
    return { status: GATE_STATUS.UNMEASURED, reason: '画面监测未启用' };
  }
  if (info.degraded === true || info.ocrAvailable === false) {
    return { status: GATE_STATUS.UNMEASURED, reason: info.degradedReason || 'OCR 未就绪，仅做哈希检测' };
  }
  if (info.count === 0 && !info.latest) {
    return { status: GATE_STATUS.UNMEASURED, reason: '暂无截图样本' };
  }
  return { status: GATE_STATUS.PASS, reason: '已采集' };
}

/**
 * 额度/费用估算 → 诚实门禁状态。
 */
function classifyQuotaEstimate(quota) {
  if (!quota || typeof quota !== 'object') {
    return { status: GATE_STATUS.UNMEASURED, reason: '无额度信息' };
  }
  if (quota.exceeded === true) {
    return { status: GATE_STATUS.FAIL, reason: quota.reason || '预计超出月度额度上限' };
  }
  if (quota.hasLimit !== true || quota.estimatedTokens == null || quota.priceKnown === false) {
    return { status: GATE_STATUS.UNMEASURED, reason: quota.reason || '缺少价格或额度基线，无法精确估算' };
  }
  return { status: GATE_STATUS.PASS, reason: '在额度范围内' };
}

/**
 * 云端健康状态 → 诚实门禁状态。
 */
function classifyCloudHealth(health) {
  if (!health || typeof health !== 'object') {
    return { status: GATE_STATUS.UNMEASURED, reason: '未查询' };
  }
  if (health.ok === false || health.error) {
    return { status: GATE_STATUS.FAIL, reason: health.error || '健康检查失败' };
  }
  if (health.ok !== true) {
    return { status: GATE_STATUS.UNMEASURED, reason: '状态未知' };
  }
  if (health.watchdog) {
    const wd = classifyWatchdogSelfTest(health.watchdog);
    if (wd.status !== GATE_STATUS.PASS) return wd;
  }
  return { status: GATE_STATUS.PASS, reason: '连接正常' };
}

module.exports = {
  GATE_STATUS,
  GATE_PRIORITY,
  GATE_LABEL,
  normalizeGateStatus,
  aggregateGateStatus,
  summarizeGates,
  classifyModelProbe,
  classifyMemberProbe,
  classifyWatchdogSelfTest,
  classifyScreenMonitor,
  classifyQuotaEstimate,
  classifyCloudHealth
};

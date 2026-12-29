'use strict';

/**
 * 桌面端派工 dry-run 预览构建器。
 * 展示任务 / 执行者 / 预计额度 / 风险提示，未确认前不写入台账或发起真实派发。
 */

const crypto = require('crypto');
const { classifyQuotaEstimate, GATE_STATUS } = require('./honest-status');

function buildDispatchPreview(input) {
  const d = input || {};
  const task = d.task || {};
  const member = d.member || {};
  const channel = String(d.channel || 'handoff').trim(); // 'handoff' | 'api' | 'cloud'
  const route = d.route || {};
  const provider = d.provider || null;
  const usage = d.usage || {};

  const promptText = String(d.promptText || task.desc || task.title || '');
  // 粗略估算输入 token（中文约 1 字符≈1.2 token，ASCII 约 4 字符≈1 token；保守按 chars / 2）
  const hasPrompt = promptText.length > 0;
  const estimatedInputTokens = hasPrompt ? Math.max(64, Math.ceil(promptText.length / 2)) : null;

  const limit = member.costLimit && Number.isFinite(Number(member.costLimit.monthlyTokens))
    ? Number(member.costLimit.monthlyTokens)
    : 0;
  const used = Number.isFinite(Number(usage.monthlyTokens)) ? Number(usage.monthlyTokens) : 0;
  const priceKnown = !!(provider && (
    Number.isFinite(Number(provider.inputPricePer1k)) ||
    Number.isFinite(Number(provider.pricePer1k))
  ));

  const exceeded = limit > 0 && estimatedInputTokens !== null && (used + estimatedInputTokens) > limit;
  const quotaObj = {
    hasLimit: limit > 0,
    monthlyLimitTokens: limit || null,
    monthlyUsedTokens: used,
    estimatedTokens: estimatedInputTokens,
    tier: route.tier || task.modelTier || 'cheap',
    priceKnown,
    exceeded,
    reason: exceeded
      ? `预计消耗（${estimatedInputTokens}）加上本月已用（${used}）将超过月度上限（${limit}）`
      : (!priceKnown
        ? '未配置模型单价，仅提供字符级粗略 Token 估算（费用未实测）'
        : (limit > 0 ? '在月度 Token 额度范围内' : '未配置月度 Token 上限'))
  };
  const quotaGate = classifyQuotaEstimate(quotaObj);

  const warnings = [];
  if (quotaGate.status === GATE_STATUS.FAIL) {
    warnings.push(quotaGate.reason);
  } else if (quotaGate.status === GATE_STATUS.UNMEASURED) {
    warnings.push(quotaGate.reason);
  }
  if (member.enabled === false) {
    warnings.push(`成员「${member.name || member.id || ''}」当前处于停用状态`);
  }
  if (channel === 'handoff') {
    warnings.push('手动交接模式：仅生成本地交接文件并记录台账，不会自动向外部平台发送');
  }

  const noncePayload = JSON.stringify({
    taskId: task.id || '',
    memberId: member.id || '',
    channel,
    tier: quotaObj.tier
  });
  const confirmToken = crypto.createHash('sha256').update(noncePayload).digest('hex').slice(0, 16);

  return {
    dryRun: true,
    dispatched: false,
    requiresConfirm: true,
    channel,
    confirmToken,
    task: {
      id: task.id || '',
      title: task.title || '',
      workspace: task.workspace || 'shared',
      projectId: task.projectId || '',
      tier: quotaObj.tier
    },
    executor: {
      id: member.id || '',
      name: member.name || member.id || '(未指定)',
      role: member.role || '',
      enabled: member.enabled !== false,
      channel,
      model: (provider && provider.defaultModel) || (d.tierRouting && d.tierRouting.model) || member.apiModel || '',
      modelDisplayName: (d.tierRouting && d.tierRouting.modelDisplayName) || '',
      modelPurpose: (d.tierRouting && d.tierRouting.modelPurpose) || '',
      modelSelectionMode: (d.tierRouting && d.tierRouting.modelSelectionMode) || '',
      modelSelectionReason: (d.tierRouting && d.tierRouting.modelSelectionReason) || '',
      thinkingEffort: (d.tierRouting && d.tierRouting.thinkingEffort) || ''
    },
    quota: Object.assign({}, quotaObj, { gateStatus: quotaGate.status }),
    tierRouting: d.tierRouting || null,
    warnings
  };
}

module.exports = {
  buildDispatchPreview
};

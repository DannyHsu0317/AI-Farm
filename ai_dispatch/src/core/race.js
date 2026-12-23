// 重要任务双模型赛马并排对比
//
// 原则：
//   - 并行调用两个候选模型（Promise.allSettled），任一失败不影响另一路结果返回
//   - 记录双方输出、耗时与估算成本
//   - 生成并排对比对象与 Markdown 对比表，不替人工静默选胜
'use strict';

const modelsMod = require('./models');
const { estimateCostUsd } = require('./router');

function escapeCell(s) {
  return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function buildComparisonMarkdown(entries) {
  const a = entries[0] || {};
  const b = entries[1] || {};
  const lines = [
    '| 指标 | 候选 A | 候选 B |',
    '| --- | --- | --- |',
    `| 模型 | ${escapeCell(a.providerId)} / ${escapeCell(a.model)} | ${escapeCell(b.providerId)} / ${escapeCell(b.model)} |`,
    `| 状态 | ${a.ok ? '成功' : '失败'} | ${b.ok ? '成功' : '失败'} |`,
    `| 耗时 (ms) | ${a.latencyMs ?? '—'} | ${b.latencyMs ?? '—'} |`,
    `| Token | ${(a.usage && a.usage.totalTokens) ?? '—'} | ${(b.usage && b.usage.totalTokens) ?? '—'} |`,
    `| 估算成本 (USD) | ${a.estimatedCostUsd ?? 0} | ${b.estimatedCostUsd ?? 0} |`,
    `| 输出预览 | ${escapeCell(String(a.content || a.error || '').slice(0, 120))} | ${escapeCell(String(b.content || b.error || '').slice(0, 120))} |`
  ];
  return lines.join('\n');
}

/**
 * 并行运行双模型赛马并返回并排对比结果。
 * @param {object} params
 * @param {object} params.registry 模型注册表
 * @param {string} [params.userDataDir] 用户数据目录
 * @param {object} params.task 任务对象
 * @param {Array} params.messages 消息数组
 * @param {Array<{providerId:string, model?:string}>} params.candidates 恰好取前两个候选
 * @param {Function} [params.callFn] 可注入测试桩
 */
async function runDualModelRace(params) {
  const p = params || {};
  const registry = p.registry || { providers: [] };
  const userDataDir = p.userDataDir || '';
  const task = p.task || {};
  const candidates = Array.isArray(p.candidates) ? p.candidates.slice(0, 2) : [];
  if (candidates.length < 2) {
    return { ok: false, error: '双模型赛马至少需要 2 个候选模型' };
  }
  const callFn = typeof p.callFn === 'function' ? p.callFn : modelsMod.callModel;

  const jobs = candidates.map(async cand => {
    const provider = modelsMod.findProvider(registry, cand.providerId);
    const model = cand.model || (provider && provider.defaultModel) || '';
    const t0 = Date.now();
    const res = await callFn(registry, userDataDir, {
      providerId: cand.providerId,
      modelOverride: model || undefined,
      messages: p.messages || [],
      member: task.owner || '',
      taskId: task.id || '',
      tier: cand.tier || 'review',
      temperature: p.temperature,
      maxTokens: p.maxTokens
    });
    const latencyMs = (res && Number.isFinite(res.latencyMs)) ? res.latencyMs : (Date.now() - t0);
    const usage = (res && res.usage) || { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    const estimatedCostUsd = (res && Number.isFinite(res.estimatedCostUsd))
      ? res.estimatedCostUsd
      : estimateCostUsd(provider, usage);
    return {
      providerId: cand.providerId,
      model: (res && res.model) || model,
      ok: !!(res && res.ok),
      content: (res && res.content) || '',
      error: (res && res.error) || '',
      latencyMs,
      usage,
      estimatedCostUsd
    };
  });

  const settled = await Promise.allSettled(jobs);
  const results = settled.map((s, idx) => {
    if (s.status === 'fulfilled') return s.value;
    const cand = candidates[idx] || {};
    return {
      providerId: cand.providerId || '',
      model: cand.model || '',
      ok: false,
      content: '',
      error: String((s.reason && s.reason.message) || s.reason || '调用异常'),
      latencyMs: 0,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      estimatedCostUsd: 0
    };
  });

  return {
    ok: results.some(r => r.ok),
    taskId: task.id || '',
    selectedIndex: null, // 必须由人工选择，不自动拍板
    results,
    comparisonMarkdown: buildComparisonMarkdown(results)
  };
}

module.exports = {
  runDualModelRace,
  buildComparisonMarkdown
};

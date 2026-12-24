// 模型三档路由（预算优先）
//
// 档位定义：
//   cheap  —— 翻译、整理、初稿、格式转换（缺省档位）
//   main   —— 日常主力
//   review —— 终审与疑难（仅在任务标记 important，或 cheap 与 main 都失败时使用）
//
// 升级策略：
//   - 任务未指定档位时缺省 cheap
//   - cheap 失败自动升级 main
//   - cheap 和 main 都失败时才允许升级 review
//   - main 非 important 失败不自动升级 review
//   - 未标记 important 的任务不能直接跳过 cheap/main 使用 review
'use strict';

const modelsMod = require('./models');

const MODEL_TIERS = Object.freeze({
  CHEAP: 'cheap',
  MAIN: 'main',
  REVIEW: 'review'
});

const TIER_ORDER = Object.freeze([MODEL_TIERS.CHEAP, MODEL_TIERS.MAIN, MODEL_TIERS.REVIEW]);

const TIER_LABELS = Object.freeze({
  cheap: '便宜档（翻译 / 整理 / 初稿 / 格式转换）',
  main: '主力档（日常主力）',
  review: '终审档（终审 / 疑难）'
});

function normalizeTier(tier) {
  const t = String(tier || MODEL_TIERS.CHEAP).trim().toLowerCase();
  return TIER_ORDER.includes(t) ? t : MODEL_TIERS.CHEAP;
}

/**
 * 计算任务的档位尝试链。
 * 严格遵守：review 仅在 task.important === true 或 cheap 与 main 都失败时使用。
 */
function planTierChain(task, opts) {
  const t = task || {};
  const tier = normalizeTier(t.modelTier || t.tier);
  const important = t.important === true;
  const role = String((opts && opts.accessRole) || t.createdByRole || '').trim().toLowerCase();
  const isMember = role === 'member';

  // member 身份封顶 main 档，无论 important 或失败升级均不得进入 review
  if (isMember) {
    if (tier === MODEL_TIERS.MAIN) return [MODEL_TIERS.MAIN];
    return [MODEL_TIERS.CHEAP, MODEL_TIERS.MAIN];
  }

  if (tier === MODEL_TIERS.CHEAP) {
    return [MODEL_TIERS.CHEAP, MODEL_TIERS.MAIN, MODEL_TIERS.REVIEW];
  }
  if (tier === MODEL_TIERS.MAIN) {
    return important ? [MODEL_TIERS.MAIN, MODEL_TIERS.REVIEW] : [MODEL_TIERS.MAIN];
  }
  // tier === 'review'
  return important
    ? [MODEL_TIERS.REVIEW]
    : [MODEL_TIERS.CHEAP, MODEL_TIERS.MAIN, MODEL_TIERS.REVIEW];
}

/** 解析某档位对应的候选 provider / model（按 registry.tiers 优先，其次按 provider.tier 匹配） */
function candidatesForTier(registry, tier) {
  const reg = registry || {};
  const providers = Array.isArray(reg.providers) ? reg.providers : [];
  const normTier = normalizeTier(tier);
  const mapped = (reg.tiers && Array.isArray(reg.tiers[normTier])) ? reg.tiers[normTier] : [];
  const out = [];
  const seen = new Set();

  for (const item of mapped) {
    const providerId = typeof item === 'string' ? item : (item && item.providerId);
    const modelOverride = (item && typeof item === 'object' && item.model) ? String(item.model) : '';
    const provider = modelsMod.findProvider(reg, providerId);
    if (!provider) continue;
    const model = modelOverride || provider.defaultModel || '';
    const key = `${provider.id}::${model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ tier: normTier, providerId: provider.id, model, provider });
  }

  for (const provider of providers) {
    if (String(provider.tier || '').toLowerCase() !== normTier) continue;
    const model = provider.defaultModel || '';
    const key = `${provider.id}::${model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ tier: normTier, providerId: provider.id, model, provider });
  }

  return out;
}

/** 估算一次调用的美元消耗（若未配置单价则返回 0，不伪造价格） */
function estimateCostUsd(provider, usage) {
  const pricing = (provider && provider.pricing) || {};
  const u = usage || {};
  const promptTokens = Number(u.promptTokens) || 0;
  const completionTokens = Number(u.completionTokens) || 0;
  const inputRate = Number(pricing.inputPer1M) || 0;
  const outputRate = Number(pricing.outputPer1M) || 0;
  if (inputRate <= 0 && outputRate <= 0) return 0;
  const cost = (promptTokens / 1e6) * inputRate + (completionTokens / 1e6) * outputRate;
  return Math.round(cost * 1e6) / 1e6;
}

/**
 * 按三档路由策略执行调用，记录尝试轨迹、实际使用的模型和估算消耗。
 * @param {object} params
 * @param {object} params.registry 模型注册表
 * @param {string} params.userDataDir 用户数据目录（写入 model-usage.json）
 * @param {object} params.task 任务对象（读取 modelTier/tier/important/id/owner）
 * @param {Array} params.messages OpenAI 兼容消息数组
 * @param {Function} [params.callFn] 可注入测试桩 (registry, userDataDir, callParams) => result
 * @returns {Promise<object>}
 */
async function routeAndCall(params) {
  const p = params || {};
  const registry = p.registry || { providers: [], tiers: {} };
  const userDataDir = p.userDataDir || '';
  const task = p.task || {};
  const callFn = typeof p.callFn === 'function' ? p.callFn : modelsMod.callModel;
  const chain = planTierChain(task);
  const attempts = [];
  let lastResult = null;

  for (const tier of chain) {
    const candidates = candidatesForTier(registry, tier);
    if (!candidates.length) {
      attempts.push({ tier, providerId: '', model: '', ok: false, error: `档位 ${tier} 未配置可用通道` });
      continue;
    }

    for (const cand of candidates) {
      if (p.signal && p.signal.aborted) {
        return {
          ok: false,
          aborted: true,
          error: '任务已中止',
          status: '已中止',
          tier,
          attempts,
          escalated: attempts.some(a => a.tier !== normalizeTier(task.modelTier || task.tier))
        };
      }
      const res = await callFn(registry, userDataDir, {
        providerId: cand.providerId,
        modelOverride: cand.model || undefined,
        messages: p.messages || [],
        member: task.owner || p.member || '',
        taskId: task.id || '',
        tier,
        temperature: p.temperature,
        maxTokens: p.maxTokens,
        tools: p.tools,
        signal: p.signal
      });
      const usage = (res && res.usage) || { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
      const estimatedCostUsd = (res && Number.isFinite(res.estimatedCostUsd))
        ? res.estimatedCostUsd
        : estimateCostUsd(cand.provider, usage);
      const attempt = {
        tier,
        providerId: cand.providerId,
        model: (res && res.model) || cand.model,
        ok: !!(res && res.ok),
        error: (res && res.error) || '',
        usage,
        estimatedCostUsd
      };
      attempts.push(attempt);
      lastResult = res;

      // 若使用外部桩且提供了 userDataDir，也保证用量落盘带 tier/taskId/estimatedCostUsd
      if (typeof p.callFn === 'function' && userDataDir) {
        modelsMod.appendUsage(userDataDir, {
          ts: Date.now(),
          providerId: cand.providerId,
          model: attempt.model,
          tier,
          taskId: task.id || '',
          member: task.owner || p.member || '',
          ok: attempt.ok,
          promptTokens: Number(usage.promptTokens) || 0,
          completionTokens: Number(usage.completionTokens) || 0,
          totalTokens: Number(usage.totalTokens) || ((Number(usage.promptTokens) || 0) + (Number(usage.completionTokens) || 0)),
          estimatedCostUsd,
          error: attempt.ok ? '' : (attempt.error || '调用失败')
        });
      }

      if (res && res.ok) {
        if (task && typeof task === 'object') {
          task.actualModel = attempt.model;
          task.actualProvider = cand.providerId;
          task.actualTier = tier;
          task.estimatedCostUsd = estimatedCostUsd;
          task.tokenUsage = {
            promptTokens: Number(usage.promptTokens) || 0,
            completionTokens: Number(usage.completionTokens) || 0,
            totalTokens: Number(usage.totalTokens) || ((Number(usage.promptTokens) || 0) + (Number(usage.completionTokens) || 0))
          };
        }
        return Object.assign({}, res, {
          tier,
          providerId: cand.providerId,
          model: attempt.model,
          estimatedCostUsd,
          attempts,
          escalated: tier !== normalizeTier(task.modelTier || task.tier)
        });
      }
    }
  }

  return {
    ok: false,
    error: (lastResult && lastResult.error) || '全部候选通道均不可用',
    status: (lastResult && lastResult.status) || '调用失败',
    tier: chain[chain.length - 1] || MODEL_TIERS.CHEAP,
    attempts,
    escalated: attempts.some(a => a.tier !== normalizeTier(task.modelTier || task.tier))
  };
}

module.exports = {
  MODEL_TIERS,
  TIER_ORDER,
  TIER_LABELS,
  normalizeTier,
  planTierChain,
  candidatesForTier,
  estimateCostUsd,
  routeAndCall
};

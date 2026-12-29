// AI Farm Windows 执行器 · 可插拔任务处理器
//
// 接口约定：async (task, ctx) => { result, modelUsage? }
//   - ctx: { workerId, signal, logger, dataDir }
//
// 默认处理器策略（如实反映能力，绝不伪造成功）：
//   1. 支持 payload.messages 数组，或由云端派发的 { title, payload.prompt/desc/expect/basis }
//      结构化任务字段安全合成为用户消息（受控工作区依然强制校验模板/admin 角色与护栏）。
//   2. 依据三路分工路由（轻活→豆包/火山方舟20模型自动选、设计审查→Gemini、重活→Antigravity）
//      调用真实已配置密钥的通道并记录 model-usage.json；若无可用通道或超预算，诚实抛出错误。
//
// 开发/联调可显式选择 echo 处理器（AI_FARM_HANDLER=echo）进行端到端队列冒烟测试。
'use strict';

const fs = require('fs');
const path = require('path');
const modelsMod = require('../core/models');
const routerMod = require('../core/router');
const templatesMod = require('../core/templates');
const executorGeminiMod = require('../core/executor-gemini');
const executorArkMod = require('../core/executor-ark');
const tierRoutingMod = require('../core/task-tier-routing');
const agyDirectMod = require('../core/agy-direct');

function createEchoHandler() {
  return async function echoHandler(task, ctx) {
    if (ctx && ctx.signal && ctx.signal.aborted) {
      throw new Error('executor_shutdown');
    }
    return {
      result: {
        mode: 'echo',
        taskId: task.id,
        title: task.title,
        workspace: task.workspace || 'shared',
        handledBy: (ctx && ctx.workerId) || 'echo',
        at: Date.now()
      },
      modelUsage: null
    };
  };
}

function readProviderPanelMeta(dataDir) {
  if (!dataDir) return { cards: [] };
  const cfgPath = path.join(String(dataDir), 'provider-panel.json');
  let rawCards = {};
  try {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (parsed && parsed.cards && typeof parsed.cards === 'object') rawCards = parsed.cards;
    }
  } catch (e) { rawCards = {}; }

  const doubaoRaw = rawCards.doubao || {};
  const doubaoCatalog = executorArkMod.normalizeArkModelCatalog(doubaoRaw.customModels);
  const geminiRaw = rawCards.gemini || {};
  const agyRaw = rawCards.antigravity || {};
  return {
    cards: [
      {
        id: 'doubao',
        name: '豆包（火山方舟）',
        model: doubaoRaw.model || executorArkMod.DAILY_DEFAULT_ARK_MODEL,
        selectionMode: doubaoRaw.selectionMode === 'manual' ? 'manual' : 'auto',
        models: doubaoCatalog,
        thinkingEffort: doubaoRaw.thinkingEffort || 'low',
        quotaGateStatus: 'UNMEASURED'
      },
      {
        id: 'gemini',
        name: 'Gemini API',
        model: geminiRaw.model || 'gemini-flash-latest',
        thinkingEffort: geminiRaw.thinkingEffort || 'medium',
        quotaGateStatus: 'UNMEASURED'
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        model: agyRaw.model || '',
        thinkingEffort: agyRaw.thinkingEffort || 'high',
        quotaGateStatus: 'UNMEASURED'
      }
    ]
  };
}

function buildTaskMessages(task) {
  const t = (task && typeof task === 'object') ? task : {};
  const payload = (t.payload && typeof t.payload === 'object') ? t.payload : {};
  if (Array.isArray(payload.messages) && payload.messages.length > 0) {
    return { messages: payload.messages, synthesized: false };
  }
  const bodyParts = [];
  const promptText = String(payload.prompt || payload.instructions || payload.desc || t.desc || '').trim();
  const titleText = String(t.title || payload.title || '').trim();
  const expectText = String(payload.expect || t.expect || '').trim();
  const basisText = String(payload.basis || t.basis || '').trim();
  if (!promptText && !titleText) {
    return { messages: null, synthesized: false };
  }
  if (t.id) bodyParts.push(`任务编号：${t.id}`);
  if (titleText) bodyParts.push(`任务标题：${titleText}`);
  if (t.workspace) bodyParts.push(`工作区：${t.workspace}`);
  if (promptText) bodyParts.push(`任务说明：\n${promptText}`);
  if (expectText) bodyParts.push(`预期交付物：${expectText}`);
  if (basisText) bodyParts.push(`依据：${basisText}`);
  bodyParts.push('请输出清晰、可核验的执行结果；若信息不足或无法完成，请如实说明缺口，不得编造数据。');
  return {
    messages: [{ role: 'user', content: bodyParts.join('\n\n') }],
    synthesized: true
  };
}

function ensureArkProvider(registry, modelId) {
  const reg = registry || { schemaVersion: 1, tiers: { cheap: [], main: [], review: [] }, providers: [] };
  let p = modelsMod.findProvider(reg, 'doubao');
  if (p) {
    return {
      registry: reg,
      provider: Object.assign({}, p, {
        baseUrl: p.baseUrl || executorArkMod.DEFAULT_ARK_ENDPOINT,
        apiKeyEnv: p.apiKeyEnv || 'ARK_API_KEY',
        defaultModel: modelId || p.defaultModel || executorArkMod.DAILY_DEFAULT_ARK_MODEL,
        enabled: true
      })
    };
  }
  const arkProvider = {
    id: 'doubao',
    name: '豆包（火山方舟）',
    baseUrl: executorArkMod.DEFAULT_ARK_ENDPOINT,
    apiKeyEnv: 'ARK_API_KEY',
    defaultModel: modelId || executorArkMod.DAILY_DEFAULT_ARK_MODEL,
    models: executorArkMod.ARK_DEFAULT_MODELS.map(m => m.id),
    capabilities: ['chat', 'function-calling', 'json-output', 'long-context'],
    timeoutMs: 60000,
    retry: { maxAttempts: 2, backoffMs: 1000 },
    usageTracking: true,
    enabled: true,
    tier: 'cheap'
  };
  return {
    registry: Object.assign({}, reg, { providers: reg.providers.concat([arkProvider]) }),
    provider: arkProvider
  };
}

function ensureGeminiProvider(registry, modelId) {
  const reg = registry || { schemaVersion: 1, tiers: { cheap: [], main: [], review: [] }, providers: [] };
  let p = modelsMod.findProvider(reg, 'gemini');
  if (p) {
    return {
      registry: reg,
      provider: Object.assign({}, p, {
        baseUrl: p.baseUrl || executorGeminiMod.DEFAULT_ENDPOINT,
        apiKeyEnv: p.apiKeyEnv || 'GEMINI_API_KEY',
        defaultModel: modelId || p.defaultModel || 'gemini-flash-latest',
        enabled: true
      })
    };
  }
  const gemProvider = {
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: executorGeminiMod.DEFAULT_ENDPOINT,
    apiKeyEnv: 'GEMINI_API_KEY',
    defaultModel: modelId || 'gemini-flash-latest',
    models: [],
    capabilities: ['chat', 'function-calling', 'json-output', 'vision', 'long-context'],
    timeoutMs: 60000,
    retry: { maxAttempts: 2, backoffMs: 1000 },
    usageTracking: true,
    enabled: true,
    tier: 'main',
    pricing: Object.assign({}, executorGeminiMod.DEFAULT_PRICING)
  };
  return {
    registry: Object.assign({}, reg, { providers: reg.providers.concat([gemProvider]) }),
    provider: gemProvider
  };
}

function enforceGuardrailMessages(task, rawMessages) {
  const tpl = task && task.templateId ? templatesMod.getTemplate(task.templateId) : null;
  const isControlledWs = String((task && task.workspace) || '').toLowerCase() === 'accounting';
  if (!tpl && !isControlledWs) return rawMessages;

  // 剥离客户端可能伪造的 system / developer 消息（先 trim 再转小写），统一前置权威护栏消息
  const filtered = (Array.isArray(rawMessages) ? rawMessages : []).filter(m => {
    const role = String((m && m.role) || '').trim().toLowerCase();
    return role !== 'system' && role !== 'developer';
  });
  const sysParts = [];
  if (tpl) {
    // 不把不可信的 task.title 拼入权威 system 护栏消息
    sysParts.push(templatesMod.buildTemplatePrompt(tpl.id, { title: '' }));
  } else {
    sysParts.push('【通用护栏规则（不可违反）】\n' + templatesMod.GUARDRAIL_RULES.map((r, i) => `${i + 1}. ${r}`).join('\n'));
  }
  return [{ role: 'system', content: sysParts.join('\n\n') }].concat(filtered);
}

function createDefaultHandler(options) {
  const o = options || {};
  const dataDir = o.dataDir || '';
  const appDir = o.appDir || '';
  const callFn = typeof o.callFn === 'function' ? o.callFn : undefined;
  const modelCallFn = typeof o.modelCallFn === 'function' ? o.modelCallFn : modelsMod.callModel;
  const agyRunFn = typeof o.agyRunFn === 'function' ? o.agyRunFn : agyDirectMod.runAgyDirect;
  const guiHandler = typeof o.guiHandler === 'function' ? o.guiHandler : null;

  return async function defaultHandler(task, ctx) {
    if (ctx && ctx.signal && ctx.signal.aborted) {
      throw new Error('executor_shutdown');
    }
    const payload = (task && task.payload) || {};
    if (payload.guiAction && typeof payload.guiAction === 'object') {
      if (guiHandler) return guiHandler(task, ctx);
      throw new Error('agent-desktop GUI 执行后端为可选模块且当前未启用（需设置 AI_FARM_HANDLER=gui、完成本机安装与系统授权，且交互动作须人工审批）');
    }

    const built = buildTaskMessages(task);
    if (!built.messages || !dataDir) {
      throw new Error('当前执行器未接线本地桌面客户端执行通道（如 WorkBuddy GUI），请投递含 payload.messages 或 title/prompt 的任务，或使用 AI_FARM_HANDLER=echo 联调');
    }

    // 受控工作区护栏：必须携带合法工作区受控模板 ID 或由 admin 创建，才允许执行任务消息
    if (String(task.workspace || '').toLowerCase() === 'accounting') {
      const tpl = task.templateId ? templatesMod.getTemplate(task.templateId) : null;
      const isControlledTemplate = !!(tpl && tpl.workspace === 'accounting');
      const isAdminTask = task.createdByRole === 'admin';
      if (!isControlledTemplate && !isAdminTask) {
        throw new Error('受控工作区任务必须绑定合法工作区受控模板或由 admin 创建，拒绝直接执行 payload.messages');
      }
    }

    const messages = enforceGuardrailMessages(task, built.messages);
    const loaded = modelsMod.loadModels(dataDir, appDir);
    const registry = loaded.registry;
    const gemCap = o.geminiMonthlyCapHkd !== undefined ? o.geminiMonthlyCapHkd : process.env.AI_FARM_GEMINI_MONTHLY_CAP_HKD;
    const gemBudget = executorGeminiMod.checkMonthlyBudget(dataDir, gemCap);
    const hasArkKey = Boolean(executorArkMod.getEnvArkKey());
    const hasGemKey = Boolean(String(process.env.GEMINI_API_KEY || '').trim()) && !gemBudget.capReached;

    // 1) 若测试或调用方显式注入了 callFn，沿用原有 routerMod.routeAndCall 协议
    if (callFn) {
      if (gemBudget.capReached) {
        registry.providers = registry.providers.filter(p => p.id !== 'gemini');
      }
      const res = await routerMod.routeAndCall({
        registry,
        userDataDir: dataDir,
        task,
        messages,
        signal: ctx && ctx.signal,
        callFn
      });
      if (!res.ok) throw new Error(res.error || '模型路由调用失败');
      return {
        result: {
          mode: 'model-router',
          content: res.content,
          providerId: res.providerId,
          model: res.model,
          tier: res.tier,
          synthesizedPrompt: built.synthesized
        },
        modelUsage: {
          providerId: res.providerId,
          model: res.model,
          tier: res.tier,
          usage: res.usage || null,
          estimatedCostUsd: res.estimatedCostUsd || 0
        }
      };
    }

    // 2) 真实执行：按三路分工路由（轻活→豆包方舟20模型、设计审查→Gemini、重活→Antigravity）
    const tierRules = tierRoutingMod.loadTierRules(dataDir);
    const panelMeta = readProviderPanelMeta(dataDir);
    const tierInfo = tierRoutingMod.classifyTaskTier(
      Object.assign({}, task, { desc: task.desc || payload.desc || payload.prompt || '' }),
      tierRules,
      payload.tierOverride,
      { providerPanel: panelMeta, manualModel: payload.model }
    );

    const preferAgy = tierInfo.providerId === 'antigravity' &&
      (payload.allowAgyDirect === true || process.env.AI_FARM_ALLOW_AGY_DIRECT === '1');
    if (preferAgy) {
      const promptText = messages.map(m => `[${m.role}] ${m.content}`).join('\n\n');
      const agyRes = await agyRunFn({
        userDataDir: dataDir,
        prompt: promptText,
        model: payload.model || tierInfo.model || undefined,
        effort: tierInfo.thinkingEffort || 'high',
        readonly: true
      });
      if (agyRes && agyRes.ok) {
        return {
          result: {
            mode: 'agy-direct',
            gateStatus: agyRes.gateStatus || 'UNMEASURED',
            tier: tierInfo.tier,
            providerId: 'antigravity',
            model: agyRes.model || tierInfo.model || 'agy',
            content: agyRes.response || '',
            synthesizedPrompt: built.synthesized
          },
          modelUsage: {
            providerId: 'antigravity',
            model: agyRes.model || tierInfo.model || 'agy',
            tier: tierInfo.tier,
            usage: agyRes.usage || null,
            estimatedCostUsd: 0
          }
        };
      }
      // agy 直派失败且无 API 回退密钥时诚实报错
      if (!hasArkKey && !hasGemKey) {
        throw new Error((agyRes && agyRes.error) || 'Antigravity 直派不可用且未配置备用 API Key');
      }
    }

    const doubaoCard = panelMeta.cards.find(c => c.id === 'doubao') || {};
    const tryArk = async fallbackFrom => {
      const picked = executorArkMod.selectArkModelForTask(
        Object.assign({}, task, { desc: task.desc || payload.desc || payload.prompt || '' }),
        doubaoCard,
        { manualModel: payload.model && tierInfo.providerId === 'doubao' ? payload.model : '' }
      );
      const arkEnv = ensureArkProvider(registry, picked.model);
      const callRes = await modelCallFn(arkEnv.registry, dataDir, {
        providerId: 'doubao',
        modelOverride: picked.model,
        messages,
        member: '豆包',
        taskId: task.id || '',
        tier: tierInfo.tier || 'light',
        signal: ctx && ctx.signal
      });
      if (!callRes || !callRes.ok) {
        throw new Error((callRes && callRes.error) || '火山方舟调用失败');
      }
      return {
        result: {
          mode: 'ark-executor',
          gateStatus: 'PASS',
          tier: tierInfo.tier,
          providerId: 'doubao',
          model: callRes.model || picked.model,
          displayName: picked.displayName,
          purpose: picked.purpose,
          selectionReason: picked.reason,
          fallbackFrom: fallbackFrom || '',
          synthesizedPrompt: built.synthesized,
          content: callRes.content
        },
        modelUsage: {
          providerId: 'doubao',
          model: callRes.model || picked.model,
          tier: tierInfo.tier,
          usage: callRes.usage || null,
          estimatedCostUsd: callRes.estimatedCostUsd || 0
        }
      };
    };

    const tryGemini = async fallbackFrom => {
      if (gemBudget.capReached) {
        throw new Error(`已达到本月 Gemini 费用上限（HK$${gemBudget.monthlyCapHkd}），拒绝执行 Gemini API 调用`);
      }
      const gemCard = panelMeta.cards.find(c => c.id === 'gemini') || {};
      const modelId = (payload.model && tierInfo.providerId === 'gemini' ? payload.model : '') || gemCard.model || 'gemini-flash-latest';
      const gemEnv = ensureGeminiProvider(registry, modelId);
      const callRes = await modelCallFn(gemEnv.registry, dataDir, {
        providerId: 'gemini',
        modelOverride: modelId,
        messages,
        member: 'Gemini',
        taskId: task.id || '',
        tier: tierInfo.tier || 'review',
        signal: ctx && ctx.signal
      });
      if (!callRes || !callRes.ok) {
        throw new Error((callRes && callRes.error) || 'Gemini API 调用失败');
      }
      return {
        result: {
          mode: 'gemini-executor',
          gateStatus: 'PASS',
          tier: tierInfo.tier,
          providerId: 'gemini',
          model: callRes.model || modelId,
          fallbackFrom: fallbackFrom || '',
          synthesizedPrompt: built.synthesized,
          content: callRes.content
        },
        modelUsage: {
          providerId: 'gemini',
          model: callRes.model || modelId,
          tier: tierInfo.tier,
          usage: callRes.usage || null,
          estimatedCostUsd: callRes.estimatedCostUsd || 0
        }
      };
    };

    // 根据三路分工首选执行，缺密钥时透明回退至已配置密钥通道
    if (tierInfo.providerId === 'doubao' && hasArkKey) {
      return await tryArk('');
    }
    if (tierInfo.providerId === 'gemini' && hasGemKey) {
      return await tryGemini('');
    }
    if (hasArkKey && tierInfo.providerId !== 'doubao') {
      return await tryArk(tierInfo.providerId || 'default');
    }
    if (hasGemKey && tierInfo.providerId !== 'gemini') {
      return await tryGemini(tierInfo.providerId || 'default');
    }

    // 检查用户 models.json 是否配置了其它可用服务商密钥
    if (gemBudget.capReached) {
      registry.providers = registry.providers.filter(p => p.id !== 'gemini');
    }
    const hasOtherProvider = registry.providers.some(p => p.enabled && modelsMod.apiKeyOf(p).present);
    if (hasOtherProvider) {
      const res = await routerMod.routeAndCall({
        registry,
        userDataDir: dataDir,
        task,
        messages,
        signal: ctx && ctx.signal
      });
      if (!res.ok) throw new Error(res.error || '模型路由调用失败');
      return {
        result: {
          mode: 'model-router',
          content: res.content,
          providerId: res.providerId,
          model: res.model,
          tier: res.tier,
          synthesizedPrompt: built.synthesized
        },
        modelUsage: {
          providerId: res.providerId,
          model: res.model,
          tier: res.tier,
          usage: res.usage || null,
          estimatedCostUsd: res.estimatedCostUsd || 0
        }
      };
    }

    if (gemBudget.capReached && String(process.env.GEMINI_API_KEY || '').trim()) {
      throw new Error(`已达到本月 Gemini 费用上限（HK$${gemBudget.monthlyCapHkd}），且无其他可用密钥通道`);
    }
    throw new Error('未配置已启用且含有效密钥的模型服务商（ARK_API_KEY / GEMINI_API_KEY），无法自动执行云端任务');
  };
}

module.exports = { createEchoHandler, createDefaultHandler, buildTaskMessages, enforceGuardrailMessages };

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
const crypto = require('crypto');
const modelsMod = require('../core/models');
const routerMod = require('../core/router');
const templatesMod = require('../core/templates');
const executorGeminiMod = require('../core/executor-gemini');
const executorArkMod = require('../core/executor-ark');
const tierRoutingMod = require('../core/task-tier-routing');
const agyDirectMod = require('../core/agy-direct');
const { scrubSecrets } = require('../core/cloud');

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

function hasUsableMessages(msgs) {
  if (!Array.isArray(msgs) || msgs.length === 0) return false;
  return msgs.some(m => m && typeof m === 'object' && typeof m.content === 'string' && m.content.trim().length > 0);
}

const CONTROL_PAYLOAD_KEYS = new Set([
  'prompt', 'instructions', 'description', 'desc', 'title', 'expect', 'basis',
  'messages', 'guiAction', 'idempotent', 'actionable', 'kind',
  'targetExecutor', 'tierOverride', 'allowAgyDirect', 'provider', 'model', 'syntheticAcceptance'
]);
const MAX_EXTRA_PAYLOAD_JSON_CHARS = 8000;

function extractUnifiedPromptParts(task) {
  const t = (task && typeof task === 'object') ? task : {};
  const payload = (t.payload && typeof t.payload === 'object' && !Array.isArray(t.payload)) ? t.payload : {};
  const parts = [];
  const seen = new Set();
  for (const src of [payload, t]) {
    for (const k of ['prompt', 'instructions', 'description', 'desc']) {
      if (typeof src[k] === 'string') {
        const trimmed = src[k].trim();
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed);
          parts.push(trimmed);
        }
      }
    }
  }
  return parts;
}

function buildTaskMessages(task) {
  const t = (task && typeof task === 'object') ? task : {};
  const payload = (t.payload && typeof t.payload === 'object' && !Array.isArray(t.payload)) ? t.payload : {};
  if (hasUsableMessages(payload.messages)) {
    const msgChars = payload.messages
      .filter(m => m && typeof m === 'object' && typeof m.content === 'string')
      .reduce((sum, m) => sum + m.content.trim().length, 0);
    return {
      messages: payload.messages,
      synthesized: false,
      promptReceived: msgChars > 0,
      promptChars: msgChars
    };
  }
  const bodyParts = [];
  const promptParts = extractUnifiedPromptParts(t);
  const promptText = promptParts.join('\n\n');
  const titleText = String(t.title || payload.title || '').trim();
  const expectText = String(payload.expect || t.expect || '').trim();
  const basisText = String(payload.basis || t.basis || '').trim();

  const extraObj = {};
  for (const [k, v] of Object.entries(payload)) {
    if (CONTROL_PAYLOAD_KEYS.has(k) || v === undefined || v === null || v === '') continue;
    extraObj[k] = v;
  }
  let extraPayloadJson = '';
  if (Object.keys(extraObj).length > 0) {
    try {
      const rawJson = JSON.stringify(extraObj, null, 2);
      extraPayloadJson = rawJson.length > MAX_EXTRA_PAYLOAD_JSON_CHARS
        ? rawJson.slice(0, MAX_EXTRA_PAYLOAD_JSON_CHARS) + '\n...(truncated)'
        : rawJson;
    } catch (e) { extraPayloadJson = ''; }
  }

  if (!promptText && !extraPayloadJson && !titleText) {
    return { messages: null, synthesized: false, promptReceived: false, promptChars: 0 };
  }
  if (t.id) bodyParts.push(`任务编号：${t.id}`);
  if (titleText) bodyParts.push(`任务标题：${titleText}`);
  if (t.workspace) bodyParts.push(`工作区：${t.workspace}`);
  if (promptText) bodyParts.push(`任务说明：\n${promptText}`);
  if (extraPayloadJson) bodyParts.push(`附加任务参数（JSON）：\n${extraPayloadJson}`);
  if (expectText) bodyParts.push(`预期交付物：${expectText}`);
  if (basisText) bodyParts.push(`依据：${basisText}`);
  bodyParts.push('请输出清晰、可核验的执行结果；若信息不足或无法完成，请如实说明缺口，不得编造数据。');

  const promptChars = promptText.length + extraPayloadJson.length;
  return {
    messages: [{ role: 'user', content: bodyParts.join('\n\n') }],
    synthesized: true,
    promptReceived: promptChars > 0,
    promptChars
  };
}

function resolveArkApiKeyEnv() {
  for (const name of executorArkMod.ARK_ENV_KEYS) {
    if (String(process.env[name] || '').trim()) return name;
  }
  return 'ARK_API_KEY';
}

function ensureArkProvider(registry, modelId) {
  const reg = registry || { schemaVersion: 1, tiers: { cheap: [], main: [], review: [] }, providers: [] };
  const apiKeyEnv = resolveArkApiKeyEnv();
  let p = modelsMod.findProvider(reg, 'doubao');
  if (p) {
    return {
      registry: reg,
      provider: Object.assign({}, p, {
        baseUrl: p.baseUrl || executorArkMod.DEFAULT_ARK_ENDPOINT,
        apiKeyEnv: apiKeyEnv || p.apiKeyEnv || 'ARK_API_KEY',
        defaultModel: modelId || p.defaultModel || executorArkMod.DAILY_DEFAULT_ARK_MODEL,
        enabled: true
      })
    };
  }
  const arkProvider = {
    id: 'doubao',
    name: '豆包（火山方舟）',
    baseUrl: executorArkMod.DEFAULT_ARK_ENDPOINT,
    apiKeyEnv,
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

function activeSecretValues() {
  return [
    executorArkMod.getEnvArkKey(),
    process.env.GEMINI_API_KEY,
    process.env.AI_FARM_EXECUTOR_TOKEN
  ].filter(Boolean);
}

function resolveAllowAgySetting(payloadAllow, optAllow, envAllow) {
  if (typeof payloadAllow === 'boolean') return payloadAllow;
  if (optAllow === true) return true;
  if (optAllow === false) return false;
  if (optAllow === 'auto') return 'auto';
  const rawEnv = String(envAllow == null ? '' : envAllow).trim().toLowerCase();
  if (/^(0|false|no|off)$/i.test(rawEnv)) return false;
  if (/^(1|true|yes|on)$/i.test(rawEnv)) return true;
  return 'auto';
}

function normalizePinnedProvider(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'agy' || s === 'antigravity') return 'antigravity';
  if (s === 'doubao' || s === 'ark' || s === 'volcengine') return 'doubao';
  if (s === 'gemini') return 'gemini';
  return '';
}

function writeFileAtomic(filePath, content) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
    throw err;
  }
}

function writeExecutionArtifacts(ctx, task, meta, cleanContent) {
  const outDir = ctx && ctx.workdir && ctx.workdir.output ? String(ctx.workdir.output) : '';
  if (!outDir) return { artifactRelPath: '', evidenceRecordRelPath: '' };
  let wroteResult = false;
  const resultFile = path.join(outDir, 'result.md');
  const recordFile = path.join(outDir, 'execution-record.json');
  try {
    if (!fs.existsSync(outDir) || !fs.statSync(outDir).isDirectory()) {
      throw new Error('输出目录不存在或非目录');
    }
    writeFileAtomic(resultFile, cleanContent);
    wroteResult = true;
    const record = {
      schemaVersion: 1,
      taskId: (task && task.id) || '',
      mode: meta.mode,
      providerId: meta.providerId,
      model: meta.model,
      tier: meta.tier || '',
      gateStatus: meta.gateStatus || '',
      executedAt: meta.executedAt,
      latencyMs: meta.latencyMs,
      agyConversationId: meta.agyConversationId || '',
      agyStatus: meta.agyStatus || '',
      contentSha256: meta.contentSha256,
      contentChars: meta.contentChars,
      usage: meta.usage || null,
      fallbackFrom: meta.fallbackFrom || '',
      fallbackReason: meta.fallbackReason || ''
    };
    writeFileAtomic(recordFile, JSON.stringify(record, null, 2));
    return {
      artifactRelPath: 'output/result.md',
      evidenceRecordRelPath: 'output/execution-record.json'
    };
  } catch (e) {
    if (wroteResult) {
      try { if (fs.existsSync(resultFile)) fs.unlinkSync(resultFile); } catch (rmErr) { /* ignore */ }
    }
    const cleanErr = scrubSecrets(String((e && e.message) || e), activeSecretValues()).slice(0, 200);
    if (ctx && ctx.logger && typeof ctx.logger.warn === 'function') {
      ctx.logger.warn(`执行产物落盘失败（task=${(task && task.id) || '—'}）：${cleanErr}`);
    }
    throw new Error(`执行产物落盘失败（拒绝静默忽略）：${cleanErr}`);
  }
}

function finalizeRealResult(opts) {
  const o = opts || {};
  const rawContent = typeof o.content === 'string' ? o.content : '';
  if (!rawContent.trim()) {
    if (Array.isArray(o.toolCalls) && o.toolCalls.length > 0) {
      throw new Error('模型仅返回了未执行的 tool_calls 且无有效文本产出，拒绝假完成');
    }
    throw new Error('执行通道返回空内容，拒绝假完成（done_unverified 需包含可核验产出）');
  }
  const cleanContent = scrubSecrets(rawContent, activeSecretValues());
  const contentSha256 = crypto.createHash('sha256').update(cleanContent, 'utf8').digest('hex');
  const contentChars = cleanContent.length;
  const executedAt = Date.now();
  const extra = (o.extra && typeof o.extra === 'object') ? o.extra : {};
  const meta = Object.assign({
    mode: o.mode,
    gateStatus: o.gateStatus || 'PASS',
    executed: true,
    executedAt,
    latencyMs: Number.isFinite(Number(o.latencyMs)) ? Number(o.latencyMs) : null,
    tier: o.tier || '',
    providerId: o.providerId || '',
    model: o.model || '',
    synthesizedPrompt: Boolean(o.synthesizedPrompt),
    promptReceived: Boolean(o.promptReceived),
    promptChars: Number.isFinite(Number(o.promptChars)) ? Number(o.promptChars) : 0,
    contentSha256,
    contentChars
  }, extra);
  const art = writeExecutionArtifacts(o.ctx, o.task, Object.assign({}, meta, { usage: o.usage || null }), cleanContent);
  if (art.artifactRelPath) meta.artifactRelPath = art.artifactRelPath;
  if (art.evidenceRecordRelPath) meta.evidenceRecordRelPath = art.evidenceRecordRelPath;
  meta.content = cleanContent;
  return {
    result: meta,
    modelUsage: {
      providerId: o.providerId || '',
      model: o.model || '',
      tier: o.tier || '',
      usage: o.usage || null,
      estimatedCostUsd: Number(o.estimatedCostUsd) || 0
    }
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
  const agyRunFn = typeof o.agyRunFn === 'function' ? o.agyRunFn : agyDirectMod.runAgyDirectTask;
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
      return finalizeRealResult({
        mode: 'model-router',
        gateStatus: 'PASS',
        content: res.content,
        toolCalls: res.toolCalls,
        providerId: res.providerId,
        model: res.model,
        tier: res.tier,
        latencyMs: res.latencyMs,
        usage: res.usage || null,
        estimatedCostUsd: res.estimatedCostUsd || 0,
        synthesizedPrompt: built.synthesized,
        promptReceived: built.promptReceived,
        promptChars: built.promptChars,
        ctx,
        task
      });
    }

    // 2) 真实执行：按三路分工路由（轻活→豆包方舟20模型、设计审查→Gemini、重活→Antigravity agy CLI）
    const descForRouting = extractUnifiedPromptParts(task).join('\n\n');
    const routingTask = Object.assign({}, task, { desc: descForRouting });
    const tierRules = tierRoutingMod.loadTierRules(dataDir);
    const panelMeta = readProviderPanelMeta(dataDir);
    const tierInfo = tierRoutingMod.classifyTaskTier(
      routingTask,
      tierRules,
      payload.tierOverride,
      { providerPanel: panelMeta, manualModel: payload.model }
    );
    const pinnedProvider = normalizePinnedProvider(payload.provider);
    const preferredProvider = pinnedProvider || tierInfo.providerId;
    const allowAgySetting = resolveAllowAgySetting(
      payload.allowAgyDirect,
      o.allowAgyDirect,
      process.env.AI_FARM_ALLOW_AGY_DIRECT
    );

    const tryAgy = async (fallbackFrom, fallbackReason) => {
      if (ctx && ctx.signal && ctx.signal.aborted) {
        throw new Error('executor_shutdown');
      }
      const promptText = messages.map(m => `[${m.role}] ${m.content}`).join('\n\n');
      const agyModel = payload.model || (tierInfo.providerId === 'antigravity' ? tierInfo.model : '') || '';
      const t0 = Date.now();
      const agyRes = await agyRunFn({
        prompt: promptText,
        model: agyModel || undefined,
        effort: tierInfo.thinkingEffort || 'high',
        readonly: true,
        timeoutSec: o.agyTimeoutSec || 90,
        measureUsage: o.measureAgyUsage !== false,
        agyBin: o.agyBin || undefined,
        cwd: (ctx && ctx.workdir && ctx.workdir.root) || undefined,
        signal: ctx && ctx.signal
      });
      if (ctx && ctx.signal && ctx.signal.aborted) {
        throw new Error('executor_shutdown');
      }
      const agyStatus = String((agyRes && agyRes.status) || '').trim().toUpperCase();
      const agyStatusValid = agyStatus === 'SUCCESS' || agyStatus === 'OK';
      if (!agyRes || agyRes.ok !== true || !agyStatusValid || String(agyRes.gateStatus || '').toUpperCase() === 'FAIL') {
        const msg = (agyRes && agyRes.error) ||
          (agyStatus === 'TEXT_FALLBACK' ? 'agy 未返回合法 JSON 结构化结果（TEXT_FALLBACK），拒绝假完成' :
            (!agyStatusValid ? `agy 返回无效状态（${agyStatus || 'EMPTY'}），拒绝假完成` : 'Antigravity (agy) 直派执行失败'));
        const err = new Error(msg);
        err.agyResult = agyRes || null;
        throw err;
      }
      return finalizeRealResult({
        mode: 'agy-direct',
        gateStatus: agyRes.gateStatus || 'UNMEASURED',
        tier: tierInfo.tier,
        providerId: 'antigravity',
        model: agyRes.model || agyModel || 'agy',
        content: agyRes.response || '',
        latencyMs: Number.isFinite(Number(agyRes.latencyMs)) ? Number(agyRes.latencyMs) : (Date.now() - t0),
        usage: agyRes.usage || null,
        estimatedCostUsd: 0,
        synthesizedPrompt: built.synthesized,
        promptReceived: built.promptReceived,
        promptChars: built.promptChars,
        ctx,
        task,
        extra: {
          readonly: true,
          agyStatus,
          agyConversationId: agyRes.conversationId || '',
          numTurns: agyRes.numTurns != null ? agyRes.numTurns : null,
          durationSeconds: agyRes.durationSeconds != null ? agyRes.durationSeconds : null,
          quotaDelta: agyRes.quotaDelta || { gateStatus: 'UNMEASURED', buckets: [] },
          fallbackFrom: fallbackFrom || '',
          fallbackReason: fallbackReason || ''
        }
      });
    };

    let agyFallbackReason = '';
    if (preferredProvider === 'antigravity' && allowAgySetting !== false) {
      try {
        return await tryAgy('', '');
      } catch (agyErr) {
        if (ctx && ctx.signal && ctx.signal.aborted) throw agyErr;
        if (pinnedProvider === 'antigravity' || (!hasArkKey && !hasGemKey)) {
          throw new Error(`Antigravity (agy) 执行失败：${agyErr.message || agyErr}`);
        }
        agyFallbackReason = scrubSecrets(String(agyErr.message || agyErr), activeSecretValues()).slice(0, 200);
      }
    }

    const doubaoCard = panelMeta.cards.find(c => c.id === 'doubao') || {};
    const tryArk = async (fallbackFrom, fallbackReason) => {
      const picked = executorArkMod.selectArkModelForTask(
        routingTask,
        doubaoCard,
        { manualModel: payload.model && preferredProvider === 'doubao' ? payload.model : '' }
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
      return finalizeRealResult({
        mode: 'ark-executor',
        gateStatus: 'PASS',
        tier: tierInfo.tier,
        providerId: 'doubao',
        model: callRes.model || picked.model,
        content: callRes.content,
        toolCalls: callRes.toolCalls,
        latencyMs: callRes.latencyMs,
        usage: callRes.usage || null,
        estimatedCostUsd: callRes.estimatedCostUsd || 0,
        synthesizedPrompt: built.synthesized,
        promptReceived: built.promptReceived,
        promptChars: built.promptChars,
        ctx,
        task,
        extra: {
          displayName: picked.displayName,
          purpose: picked.purpose,
          selectionReason: picked.reason,
          fallbackFrom: fallbackFrom || '',
          fallbackReason: fallbackReason || ''
        }
      });
    };

    const tryGemini = async (fallbackFrom, fallbackReason) => {
      if (gemBudget.capReached) {
        throw new Error(`已达到本月 Gemini 费用上限（HK$${gemBudget.monthlyCapHkd}），拒绝执行 Gemini API 调用`);
      }
      const gemCard = panelMeta.cards.find(c => c.id === 'gemini') || {};
      const modelId = (payload.model && preferredProvider === 'gemini' ? payload.model : '') || gemCard.model || 'gemini-flash-latest';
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
      return finalizeRealResult({
        mode: 'gemini-executor',
        gateStatus: 'PASS',
        tier: tierInfo.tier,
        providerId: 'gemini',
        model: callRes.model || modelId,
        content: callRes.content,
        toolCalls: callRes.toolCalls,
        latencyMs: callRes.latencyMs,
        usage: callRes.usage || null,
        estimatedCostUsd: callRes.estimatedCostUsd || 0,
        synthesizedPrompt: built.synthesized,
        promptReceived: built.promptReceived,
        promptChars: built.promptChars,
        ctx,
        task,
        extra: {
          fallbackFrom: fallbackFrom || '',
          fallbackReason: fallbackReason || ''
        }
      });
    };

    // 根据三路分工首选执行，缺密钥时透明回退至已配置密钥通道
    if (preferredProvider === 'doubao' && hasArkKey) {
      return await tryArk('', '');
    }
    if (preferredProvider === 'gemini' && hasGemKey) {
      return await tryGemini('', '');
    }
    if (pinnedProvider === 'doubao' && !hasArkKey) {
      throw new Error('任务指定使用豆包（火山方舟），但未配置 ARK_API_KEY');
    }
    if (pinnedProvider === 'gemini' && !hasGemKey) {
      throw new Error(gemBudget.capReached
        ? `已达到本月 Gemini 费用上限（HK$${gemBudget.monthlyCapHkd}），拒绝执行 Gemini API 调用`
        : '任务指定使用 Gemini，但未配置 GEMINI_API_KEY');
    }
    if (hasArkKey && preferredProvider !== 'doubao') {
      return await tryArk(preferredProvider || 'default', agyFallbackReason);
    }
    if (hasGemKey && preferredProvider !== 'gemini') {
      return await tryGemini(preferredProvider || 'default', agyFallbackReason);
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
      return finalizeRealResult({
        mode: 'model-router',
        gateStatus: 'PASS',
        content: res.content,
        toolCalls: res.toolCalls,
        providerId: res.providerId,
        model: res.model,
        tier: res.tier,
        latencyMs: res.latencyMs,
        usage: res.usage || null,
        estimatedCostUsd: res.estimatedCostUsd || 0,
        synthesizedPrompt: built.synthesized,
        promptReceived: built.promptReceived,
        promptChars: built.promptChars,
        ctx,
        task
      });
    }

    if (gemBudget.capReached && String(process.env.GEMINI_API_KEY || '').trim()) {
      throw new Error(`已达到本月 Gemini 费用上限（HK$${gemBudget.monthlyCapHkd}），且无其他可用密钥通道`);
    }

    if (allowAgySetting === true && preferredProvider !== 'antigravity') {
      return await tryAgy(preferredProvider || 'default', '未配置 API Key，按显式策略使用 agy CLI 执行');
    }

    throw new Error('未配置已启用且含有效密钥的模型服务商（ARK_API_KEY / GEMINI_API_KEY），无法自动执行云端任务');
  };
}

module.exports = { createEchoHandler, createDefaultHandler, buildTaskMessages, enforceGuardrailMessages };

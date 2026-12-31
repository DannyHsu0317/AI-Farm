'use strict';

/**
 * 免费 / 赠金模型服务商适配器（Adaption Labs / AMD Token Lab / Groq）。
 *
 * 安全边界：
 *   1. API Key 仅经 Electron safeStorage 加密存放在 provider-panel-secrets.json（或运行时环境变量）；
 *   2. 绝不将 API Key 写入 URL、models.json、缓存或日志；错误文案一律 scrubSecrets 脱敏；
 *   3. 强制走 netGuard.validateApiUrl + validateProviderHost（仅允许官方 HTTPS 域名）；
 *   4. 官方剩余 credits / 每日免费配额无公开查询 API，额度状态始终标 UNMEASURED，禁止猜额度。
 */

const modelsMod = require('./models');
const executorGeminiMod = require('./executor-gemini');
const netGuard = require('./net-guard');
const { scrubSecrets } = require('./cloud');

const MINIMAL_TEST_TIMEOUT_MS = 15000;
const MODELS_REFRESH_TIMEOUT_MS = 15000;
const MAX_CATALOG_MODELS = 50;

const FREE_PROVIDER_SPECS = Object.freeze({
  adaption: Object.freeze({
    id: 'adaption',
    name: 'Adaption Labs',
    modeLabel: 'Responses API',
    apiFormat: 'responses',
    endpoint: 'https://api.prod.adaptionlabs.ai/api/v1/responses',
    modelsUrl: '',
    supportsLiveRefresh: false,
    apiKeyEnv: 'ADAPTION_API_KEY',
    envKeys: Object.freeze(['ADAPTION_API_KEY']),
    defaultModel: 'qwen4-35b-a3b',
    codeModel: 'glm-5.2',
    heavyModel: 'qwen3.5-397b',
    defaultThinkingEffort: 'medium',
    assetSummary: '1000 credits 永不过期（无公开余额 API，标 UNMEASURED）',
    notePlaceholder: 'Responses API（Bearer ADAPTION_API_KEY），qwen4-35b-a3b 日常 / glm-5.2 代码 / qwen3.5-397b 难活',
    defaultModels: Object.freeze([
      Object.freeze({
        id: 'qwen4-35b-a3b',
        displayName: 'Qwen4-35B-A3B',
        family: 'Qwen',
        purpose: '日常首选（轻任务）：通用问答、摘要整理、分类与日常协作',
        taskTags: Object.freeze(['daily', 'light', 'general', 'summary', 'draft']),
        tier: 'cheap',
        priority: 100,
        isDailyDefault: true,
        enabled: true
      }),
      Object.freeze({
        id: 'glm-5.2',
        displayName: 'GLM-5.2',
        family: 'GLM',
        purpose: '代码首选：代码编写、重构、调试、脚本生成与单元测试',
        taskTags: Object.freeze(['code', 'debug', 'refactor', 'script', 'test']),
        tier: 'main',
        priority: 98,
        isDailyDefault: false,
        enabled: true
      }),
      Object.freeze({
        id: 'qwen3.5-397b',
        displayName: 'Qwen3.5-397B',
        family: 'Qwen',
        purpose: '难活与深度推理：复杂方案推导、架构审查与跨模块分析',
        taskTags: Object.freeze(['heavy', 'reasoning', 'architecture', 'review', 'security']),
        tier: 'review',
        priority: 96,
        isDailyDefault: false,
        enabled: true
      }),
      Object.freeze({
        id: 'glm-5.3-flash',
        displayName: 'GLM-5.3-Flash',
        family: 'GLM',
        purpose: '极速轻任务备选：格式转换、标签提取与短文本处理',
        taskTags: Object.freeze(['fast', 'light', 'format', 'extract']),
        tier: 'cheap',
        priority: 82,
        isDailyDefault: false,
        enabled: true
      })
    ])
  }),
  amd: Object.freeze({
    id: 'amd',
    name: 'AMD Token Lab',
    modeLabel: 'OpenAI 兼容 API',
    apiFormat: 'chat-completions',
    endpoint: 'https://api.tokenlab.amd.com/v1/chat/completions',
    modelsUrl: 'https://api.tokenlab.amd.com/v1/models',
    supportsLiveRefresh: true,
    apiKeyEnv: 'AMD_API_KEY',
    envKeys: Object.freeze(['AMD_API_KEY', 'AMD_TOKENLAB_API_KEY']),
    defaultModel: 'DeepSeek-V4-Flash',
    codeModel: 'Qwen4-35B-A3B',
    heavyModel: 'Qwen4-35B-A3B',
    defaultThinkingEffort: 'low',
    assetSummary: 'AMD 每日免费 14 模型池（无公开额度 API，标 UNMEASURED，可点刷新拉 /v1/models）',
    notePlaceholder: 'OpenAI 兼容接口（api.tokenlab.amd.com/v1），每日免费模型以 /v1/models 实时清单为准',
    defaultModels: Object.freeze([
      Object.freeze({
        id: 'DeepSeek-V4-Flash',
        displayName: 'DeepSeek-V4-Flash',
        family: 'DeepSeek',
        purpose: 'AMD 免费高速通用模型：日常问答、整理与轻量代码辅助',
        taskTags: Object.freeze(['daily', 'light', 'fast', 'general', 'code']),
        tier: 'cheap',
        priority: 95,
        isDailyDefault: true,
        enabled: true
      }),
      Object.freeze({
        id: 'Qwen4-35B-A3B',
        displayName: 'Qwen4-35B-A3B',
        family: 'Qwen',
        purpose: 'AMD 免费均衡主力：综合分析、文档整理与代码编写',
        taskTags: Object.freeze(['general', 'code', 'summary', 'analysis']),
        tier: 'main',
        priority: 92,
        isDailyDefault: false,
        enabled: true
      }),
      Object.freeze({
        id: 'Qwen3.8-27B',
        displayName: 'Qwen3.8-27B',
        family: 'Qwen',
        purpose: 'AMD 免费中文与结构化输出模型：摘要、润色与 JSON 整理',
        taskTags: Object.freeze(['light', 'writing', 'json', 'format']),
        tier: 'cheap',
        priority: 86,
        isDailyDefault: false,
        enabled: true
      }),
      Object.freeze({
        id: 'Gemma-4-31B-IT',
        displayName: 'Gemma-4-31B-IT',
        family: 'Gemma',
        purpose: 'AMD 免费多语言指令模型：翻译、改写与核对',
        taskTags: Object.freeze(['translate', 'copyedit', 'light', 'general']),
        tier: 'cheap',
        priority: 82,
        isDailyDefault: false,
        enabled: true
      }),
      Object.freeze({
        id: 'MiniCPM5-2B',
        displayName: 'MiniCPM5-2B',
        family: 'MiniCPM',
        purpose: 'AMD 免费超轻量极速模型：分类、清洗与简单格式转换',
        taskTags: Object.freeze(['fast', 'light', 'classify', 'cleanup']),
        tier: 'cheap',
        priority: 72,
        isDailyDefault: false,
        enabled: true
      })
    ])
  }),
  groq: Object.freeze({
    id: 'groq',
    name: 'Groq Free',
    modeLabel: 'LPU OpenAI 兼容',
    apiFormat: 'chat-completions',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    modelsUrl: 'https://api.groq.com/openai/v1/models',
    supportsLiveRefresh: true,
    apiKeyEnv: 'GROQ_API_KEY',
    envKeys: Object.freeze(['GROQ_API_KEY']),
    defaultModel: 'openai/gpt-oss-120b',
    codeModel: 'openai/gpt-oss-120b',
    heavyModel: 'openai/gpt-oss-120b',
    defaultThinkingEffort: 'low',
    assetSummary: 'Groq 免费层 LPU 低延迟（RPM/TPM 上限见 Groq 控制台，标 UNMEASURED）',
    notePlaceholder: 'OpenAI 兼容接口（api.groq.com/openai/v1），可点刷新同步最新在架模型',
    defaultModels: Object.freeze([
      Object.freeze({
        id: 'openai/gpt-oss-120b',
        displayName: 'GPT-OSS-120B (Groq)',
        family: 'OSS',
        purpose: 'Groq 免费强主力：通用推理、代码辅助与复杂总结（低延迟 LPU）',
        taskTags: Object.freeze(['daily', 'general', 'code', 'reasoning', 'summary']),
        tier: 'main',
        priority: 96,
        isDailyDefault: true,
        enabled: true
      }),
      Object.freeze({
        id: 'openai/gpt-oss-20b',
        displayName: 'GPT-OSS-20B (Groq)',
        family: 'OSS',
        purpose: 'Groq 免费极速轻量：短文本分类、提取与格式化',
        taskTags: Object.freeze(['fast', 'light', 'format', 'extract', 'classify']),
        tier: 'cheap',
        priority: 90,
        isDailyDefault: false,
        enabled: true
      }),
      Object.freeze({
        id: 'qwen/qwen3.8-27b',
        displayName: 'Qwen3.8-27B (Groq)',
        family: 'Qwen',
        purpose: 'Groq 免费中文强项：中文问答、润色、翻译与整理',
        taskTags: Object.freeze(['chinese', 'translate', 'writing', 'summary']),
        tier: 'cheap',
        priority: 88,
        isDailyDefault: false,
        enabled: true
      }),
      Object.freeze({
        id: 'llama-3.3-70b-versatile',
        displayName: 'Llama-3.3-70B-Versatile',
        family: 'Llama',
        purpose: 'Groq 备选通用模型（以 /v1/models 实时在架状态为准）',
        taskTags: Object.freeze(['general', 'writing', 'code']),
        tier: 'main',
        priority: 74,
        isDailyDefault: false,
        enabled: true
      }),
      Object.freeze({
        id: 'llama-3.1-8b-instant',
        displayName: 'Llama-3.1-8B-Instant',
        family: 'Llama',
        purpose: 'Groq 备选极速小模型（以 /v1/models 实时在架状态为准）',
        taskTags: Object.freeze(['fast', 'light', 'format']),
        tier: 'cheap',
        priority: 68,
        isDailyDefault: false,
        enabled: true
      })
    ])
  })
});

const FREE_PROVIDER_IDS = Object.freeze(Object.keys(FREE_PROVIDER_SPECS));

function getSpec(providerId) {
  const id = String(providerId || '').trim().toLowerCase();
  return FREE_PROVIDER_SPECS[id] || null;
}

function normalizeModelId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return /^[a-z0-9][a-z0-9._:/-]{1,120}$/i.test(s) ? s : '';
}

function getEnvKey(providerId) {
  const spec = getSpec(providerId);
  if (!spec) return '';
  for (const name of spec.envKeys) {
    const val = String(process.env[name] || '').trim();
    if (val) return val;
  }
  return '';
}

function resolveEnvKeyName(providerId) {
  const spec = getSpec(providerId);
  if (!spec) return '';
  for (const name of spec.envKeys) {
    if (String(process.env[name] || '').trim()) return name;
  }
  return spec.apiKeyEnv;
}

function inferFamily(modelId, explicitFamily) {
  const f = String(explicitFamily || '').trim();
  if (f) return f.slice(0, 32);
  const low = String(modelId || '').toLowerCase();
  if (low.includes('qwen')) return 'Qwen';
  if (low.includes('glm')) return 'GLM';
  if (low.includes('deepseek')) return 'DeepSeek';
  if (low.includes('gemma')) return 'Gemma';
  if (low.includes('llama')) return 'Llama';
  if (low.includes('minicpm')) return 'MiniCPM';
  if (low.includes('gpt-oss') || low.includes('openai/')) return 'OSS';
  return 'Model';
}

function normalizeCatalogEntry(raw, fallback) {
  const b = fallback || {};
  const r = (raw && typeof raw === 'object') ? raw : {};
  const id = normalizeModelId(r.id || b.id);
  if (!id) return null;
  const rawTags = Array.isArray(r.taskTags) ? r.taskTags : (Array.isArray(b.taskTags) ? b.taskTags : []);
  const priorityRaw = Number(r.priority !== undefined ? r.priority : b.priority);
  const tierRaw = String(r.tier || b.tier || 'main').trim().toLowerCase();
  return {
    id,
    displayName: String(r.displayName || b.displayName || id).trim().slice(0, 80),
    family: inferFamily(id, r.family || b.family),
    purpose: String(r.purpose !== undefined ? r.purpose : (b.purpose || '实时拉取/自定义模型')).trim().slice(0, 200),
    taskTags: rawTags.map(t => String(t || '').trim().toLowerCase()).filter(Boolean).slice(0, 12),
    tier: ['cheap', 'main', 'review'].includes(tierRaw) ? tierRaw : 'main',
    priority: Number.isFinite(priorityRaw) ? Math.max(0, Math.min(200, Math.round(priorityRaw))) : 50,
    isDailyDefault: Boolean(r.isDailyDefault !== undefined ? r.isDailyDefault : b.isDailyDefault),
    enabled: r.enabled !== undefined ? r.enabled !== false : (b.enabled !== false),
    deprecated: Boolean(r.deprecated),
    status: r.deprecated ? 'deprecated' : 'active'
  };
}

function normalizeCatalog(providerId, savedList, liveList) {
  const spec = getSpec(providerId);
  if (!spec) return [];
  const byId = new Map();
  for (const def of spec.defaultModels) {
    byId.set(def.id, normalizeCatalogEntry(def, def));
  }
  const mergeOne = item => {
    if (!item || typeof item !== 'object') return;
    const id = normalizeModelId(item.id);
    if (!id) return;
    if (byId.has(id)) {
      byId.set(id, normalizeCatalogEntry(item, byId.get(id)));
    } else if (byId.size < MAX_CATALOG_MODELS) {
      byId.set(id, normalizeCatalogEntry(item, null));
    }
  };
  for (const item of (Array.isArray(liveList) ? liveList : [])) mergeOne(item);
  for (const item of (Array.isArray(savedList) ? savedList : [])) mergeOne(item);
  return Array.from(byId.values());
}

function selectModelForProvider(providerId, task, cardConfig, options) {
  const spec = getSpec(providerId);
  if (!spec) {
    return { model: '', catalogId: '', displayName: '', family: '', purpose: '', mode: 'manual', overridden: false, reason: '未知免费服务商', candidates: [] };
  }
  const t = (task && typeof task === 'object') ? task : {};
  const cfg = (cardConfig && typeof cardConfig === 'object') ? cardConfig : {};
  const opts = (options && typeof options === 'object') ? options : {};
  const catalog = Array.isArray(cfg.models) && cfg.models.length
    ? cfg.models.map(m => normalizeCatalogEntry(m, null)).filter(Boolean)
    : normalizeCatalog(providerId, cfg.customModels);
  const pool = catalog.filter(m => m.enabled !== false && !m.deprecated);
  const activePool = pool.length ? pool : catalog;
  const pick = id => activePool.find(m => m.id === id) || catalog.find(m => m.id === id) || null;
  const make = (entry, mode, overridden, reason, fallbackId) => {
    const id = entry ? entry.id : normalizeModelId(fallbackId || spec.defaultModel);
    return {
      model: id,
      catalogId: id,
      displayName: entry ? entry.displayName : id,
      family: entry ? entry.family : inferFamily(id),
      purpose: entry ? entry.purpose : '自定义/手动指定模型',
      mode,
      overridden: Boolean(overridden),
      reason,
      candidates: activePool.map(m => ({ id: m.id, displayName: m.displayName, family: m.family, purpose: m.purpose }))
    };
  };

  // 1) 单次手动覆盖
  const manualOv = normalizeModelId(opts.manualModel);
  if (manualOv) {
    const hit = pick(manualOv);
    return make(hit, 'manual', true, `人工手动指定模型：${hit ? hit.displayName : manualOv}`, manualOv);
  }
  // 2) 卡片级手动锁定
  const selMode = String(cfg.selectionMode || 'auto').trim().toLowerCase();
  if (selMode === 'manual' && normalizeModelId(cfg.model)) {
    const req = normalizeModelId(cfg.model);
    const hit = pick(req);
    return make(hit, 'manual', false, `卡片已锁定手动模型：${hit ? hit.displayName : req}`, req);
  }
  // 3) 自动按任务选择
  const text = [t.title || '', t.desc || '', t.expect || '', t.basis || '', t.taskType || ''].join(' ').toLowerCase();
  if (/(代码|编程|脚本|重构|调试|修复|单元测试|开发|bug|code|debug|refactor|script|test)/.test(text)) {
    const m = pick(spec.codeModel) || pick(spec.defaultModel);
    if (m) return make(m, 'auto', false, `识别为代码任务，自动匹配 ${m.displayName}`);
  }
  if (t.important === true || /(架构|审查|复核|安全|漏洞|算法|深度推理|难活|疑难|排错|review|architecture|security|reasoning|heavy)/.test(text)) {
    const m = pick(spec.heavyModel) || pick(spec.defaultModel);
    if (m) return make(m, 'auto', false, `识别为难活/推理任务，自动匹配 ${m.displayName}`);
  }
  const daily = pick(spec.defaultModel) || activePool[0] || catalog[0] || null;
  return make(daily, 'auto', false, `日常/轻任务默认优先 ${daily ? daily.displayName : spec.defaultModel}`);
}

function defaultHttpRequest(opts) {
  return executorGeminiMod.httpsRequestWithProxy(opts);
}

/** 实时拉取 OpenAI 兼容 /v1/models 清单（AMD Token Lab / Groq） */
async function fetchOpenAiCompatibleModels(options) {
  const o = options || {};
  const spec = getSpec(o.providerId);
  if (!spec || !spec.modelsUrl) {
    return { ok: false, status: '不支持', gateStatus: 'UNMEASURED', models: [], error: '该服务商未提供实时模型清单接口' };
  }
  const apiKey = String(o.apiKey || '').trim() || getEnvKey(spec.id);
  if (!apiKey) {
    return { ok: false, status: '未配置密钥', gateStatus: 'UNMEASURED', models: [], error: `尚未配置 ${spec.name} API Key` };
  }
  const uv = netGuard.validateApiUrl(spec.modelsUrl, { allowLocalHttp: false, requireLocalOptIn: true });
  if (!uv.ok) return { ok: false, status: '配置不安全', gateStatus: 'FAIL', models: [], error: uv.error };
  const hv = netGuard.validateProviderHost(spec.modelsUrl, spec.id, spec.apiKeyEnv, { allowCustomHost: false });
  if (!hv.ok) return { ok: false, status: '配置不安全', gateStatus: 'FAIL', models: [], error: hv.error };

  const requestFn = typeof o.requestFn === 'function' ? o.requestFn : defaultHttpRequest;
  const t0 = Date.now();
  try {
    const resp = await requestFn({
      url: spec.modelsUrl,
      method: 'GET',
      headers: { Authorization: 'Bearer ' + apiKey },
      timeoutMs: o.timeoutMs || MODELS_REFRESH_TIMEOUT_MS
    });
    const latencyMs = Date.now() - t0;
    const statusCode = Number(resp && resp.status) || 0;
    if (statusCode < 200 || statusCode >= 300) {
      const label = modelsMod.statusFromHttp(statusCode);
      const rawMsg = (resp && resp.json && resp.json.error && resp.json.error.message) || (resp && resp.text) || label;
      return {
        ok: false,
        status: label,
        gateStatus: statusCode === 429 ? 'UNMEASURED' : 'FAIL',
        latencyMs,
        models: [],
        error: scrubSecrets(String(rawMsg), [apiKey]).slice(0, 240)
      };
    }
    const rawArr = (resp && resp.json && Array.isArray(resp.json.data)) ? resp.json.data : [];
    const liveModels = [];
    const seen = new Set();
    for (const row of rawArr) {
      const id = normalizeModelId(row && row.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      liveModels.push({
        id,
        displayName: String((row && (row.display_name || row.name || id)) || id).trim().slice(0, 80),
        family: inferFamily(id, row && row.owned_by),
        purpose: String((row && row.description) || `${spec.name} 实时在架模型`).trim().slice(0, 200),
        deprecated: false,
        status: 'active'
      });
    }
    return {
      ok: true,
      status: '已刷新',
      gateStatus: liveModels.length ? 'PASS' : 'UNMEASURED',
      latencyMs,
      models: liveModels,
      error: ''
    };
  } catch (err) {
    return {
      ok: false,
      status: '连接失败',
      gateStatus: 'FAIL',
      latencyMs: Date.now() - t0,
      models: [],
      error: scrubSecrets(String((err && err.message) || err), [apiKey]).slice(0, 240)
    };
  }
}

/** 同步到用户 models.json（只存环境变量名，绝不存密钥值） */
function syncModelsRegistry(userDataDir, appDir, providerId, nextRaw) {
  const spec = getSpec(providerId);
  if (!userDataDir || !spec) return;
  try {
    const loaded = modelsMod.loadModels(userDataDir, appDir);
    const reg = loaded.registry || { schemaVersion: 1, tiers: { cheap: [], main: [], review: [] }, providers: [] };
    const modelId = normalizeModelId((nextRaw && nextRaw.model) || spec.defaultModel);
    const catalogIds = Array.isArray(nextRaw && nextRaw.catalogIds)
      ? nextRaw.catalogIds.map(normalizeModelId).filter(Boolean)
      : spec.defaultModels.map(m => m.id);
    const mergedSet = new Set(catalogIds);
    if (modelId) mergedSet.add(modelId);
    const enabled = Boolean((nextRaw && nextRaw.enabled !== false) && modelId);
    const idx = reg.providers.findIndex(p => p.id === spec.id);
    const nextEntry = {
      id: spec.id,
      name: spec.name,
      baseUrl: spec.endpoint,
      apiFormat: spec.apiFormat,
      apiKeyEnv: spec.apiKeyEnv,
      defaultModel: modelId,
      models: Array.from(mergedSet),
      capabilities: spec.apiFormat === 'responses' ? ['chat', 'json-output'] : ['chat', 'function-calling', 'json-output'],
      timeoutMs: 60000,
      retry: { maxAttempts: 2, backoffMs: 1000 },
      usageTracking: true,
      enabled,
      note: spec.assetSummary
    };
    if (idx >= 0) {
      reg.providers[idx] = Object.assign({}, reg.providers[idx], nextEntry);
    } else {
      reg.providers.push(nextEntry);
    }
    modelsMod.saveModels(userDataDir, reg);
  } catch (e) { /* ignore registry sync failure */ }
}

/** 最小连通测试（支持 Responses API 与 Chat Completions） */
async function runMinimalTest(options) {
  const o = options || {};
  const spec = getSpec(o.providerId);
  if (!spec) return { ok: false, status: '未知服务商', gateStatus: 'FAIL', error: '未知服务商' };
  const userDataDir = o.userDataDir || '';
  const apiKey = String(o.apiKey || '').trim() || getEnvKey(spec.id);
  const model = normalizeModelId(o.modelOverride || o.savedModel || spec.defaultModel);
  const endpoint = String(o.endpoint || spec.endpoint).trim();

  if (!apiKey) {
    return {
      ok: false,
      status: '未配置密钥',
      gateStatus: 'UNMEASURED',
      endpoint,
      model,
      error: `尚未配置 ${spec.name} API Key，请先在设置页粘贴并保存`
    };
  }
  const uv = netGuard.validateApiUrl(endpoint, { allowLocalHttp: false, requireLocalOptIn: true });
  if (!uv.ok) return { ok: false, status: '配置不安全', gateStatus: 'FAIL', endpoint, model, error: uv.error };
  const hv = netGuard.validateProviderHost(endpoint, spec.id, spec.apiKeyEnv, { allowCustomHost: false });
  if (!hv.ok) return { ok: false, status: '配置不安全', gateStatus: 'FAIL', endpoint, model, error: hv.error };

  const body = spec.apiFormat === 'responses'
    ? modelsMod.buildResponsesBody([{ role: 'user', content: 'ping' }], model, { maxTokens: 16 })
    : { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8, temperature: 0, stream: false };

  const requestFn = typeof o.requestFn === 'function'
    ? o.requestFn
    : (url, key, payload, timeoutMs) => defaultHttpRequest({
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: payload,
      timeoutMs
    });

  const t0 = Date.now();
  try {
    const resp = await requestFn(endpoint, apiKey, body, o.timeoutMs || MINIMAL_TEST_TIMEOUT_MS);
    const latencyMs = Date.now() - t0;
    const statusCode = Number(resp && resp.status) || 0;
    if (statusCode >= 200 && statusCode < 300) {
      const ext = spec.apiFormat === 'responses'
        ? modelsMod.extractResponsesCompletion(resp.json)
        : modelsMod.extractCompletion(resp.json);
      const usage = modelsMod.extractUsage(resp.json);
      const actualModel = (resp && resp.json && resp.json.model) ? String(resp.json.model) : model;
      if (userDataDir) {
        modelsMod.appendUsage(userDataDir, {
          ts: o.nowOverride || Date.now(),
          providerId: spec.id,
          model,
          tier: 'light',
          ok: true,
          latencyMs,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          totalTokens: usage.totalTokens,
          estimatedCostUsd: 0,
          error: ''
        });
      }
      return {
        ok: true,
        status: '可用',
        gateStatus: 'PASS',
        latencyMs,
        model,
        actualModel,
        endpoint,
        preview: scrubSecrets(ext.content || '', [apiKey]).slice(0, 60),
        usage
      };
    }

    const statusLabel = modelsMod.statusFromHttp(statusCode);
    const rawMsg = (resp && resp.json && resp.json.error && resp.json.error.message) || (resp && resp.text) || statusLabel;
    const cleanErr = scrubSecrets(String(rawMsg), [apiKey]).slice(0, 240);
    if (userDataDir) {
      modelsMod.appendUsage(userDataDir, {
        ts: o.nowOverride || Date.now(),
        providerId: spec.id,
        model: model + '（最小测试）',
        tier: 'light',
        ok: false,
        latencyMs,
        estimatedCostUsd: 0,
        error: statusLabel
      });
    }
    return {
      ok: false,
      status: statusLabel,
      gateStatus: statusCode === 429 ? 'UNMEASURED' : 'FAIL',
      latencyMs,
      model,
      endpoint,
      error: cleanErr
    };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    const cleanErr = scrubSecrets(String((err && err.message) || err), [apiKey]).slice(0, 240);
    if (userDataDir) {
      modelsMod.appendUsage(userDataDir, {
        ts: o.nowOverride || Date.now(),
        providerId: spec.id,
        model: model + '（最小测试）',
        tier: 'light',
        ok: false,
        latencyMs,
        estimatedCostUsd: 0,
        error: '连接失败'
      });
    }
    return {
      ok: false,
      status: '连接失败',
      gateStatus: 'FAIL',
      latencyMs,
      model,
      endpoint,
      error: cleanErr
    };
  }
}

module.exports = {
  FREE_PROVIDER_SPECS,
  FREE_PROVIDER_IDS,
  getSpec,
  normalizeModelId,
  getEnvKey,
  resolveEnvKeyName,
  normalizeCatalog,
  selectModelForProvider,
  fetchOpenAiCompatibleModels,
  syncModelsRegistry,
  runMinimalTest
};

'use strict';

/**
 * 火山方舟（Volcengine Ark / 豆包）OpenAI 兼容接口适配器与 20 语言模型目录。
 *
 * 安全边界：
 *   1. API Key 仅经 Electron safeStorage 加密存放在 provider-panel-secrets.json（或运行时环境变量）；
 *   2. 绝不将 API Key 写入 URL、models.json、缓存或日志；错误文案一律 scrubSecrets 脱敏；
 *   3. 强制走 netGuard.validateApiUrl + validateProviderHost（仅允许官方方舟 HTTPS 域名）；
 *   4. 官方剩余免费额度无公开 API，额度状态始终标 UNMEASURED，禁止猜额度。
 */

const modelsMod = require('./models');
const executorGeminiMod = require('./executor-gemini');
const netGuard = require('./net-guard');
const { scrubSecrets } = require('./cloud');

const DEFAULT_ARK_ENDPOINT = 'https://ark.cn-beijing.volces.com/api/v3/chat/completions';
const ARK_ENV_KEYS = Object.freeze(['ARK_API_KEY', 'VOLCENGINE_ARK_API_KEY', 'DOUBAO_API_KEY']);
const DAILY_DEFAULT_ARK_MODEL = 'doubao-seed-evolving';
const MINIMAL_TEST_TIMEOUT_MS = 15000;
const MAX_CATALOG_MODELS = 50;

/**
 * 火山方舟 20 个主流语言模型默认目录（官方标称各 50 万免费 tokens；具体以方舟控制台实际余额为准）。
 * 日常默认优先 Doubao-Seed-Evolving（doubao-seed-evolving）。
 */
const ARK_DEFAULT_MODELS = Object.freeze([
  Object.freeze({
    id: 'doubao-seed-evolving',
    displayName: 'Doubao-Seed-Evolving',
    family: 'Doubao',
    purpose: '日常首选（公开协作奖励返还模型）：综合问答、任务拆解、协作草稿与通用主力',
    taskTags: Object.freeze(['daily', 'general', 'summary', 'plan', 'draft']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 100,
    isDailyDefault: true,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'doubao-seed-1-6-250615',
    displayName: 'Doubao-Seed-1.6',
    family: 'Doubao',
    purpose: '多功能均衡主力，适合常规写作、总结与结构化输出',
    taskTags: Object.freeze(['general', 'writing', 'summary', 'structured']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 90,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'doubao-seed-1-6-thinking-250615',
    displayName: 'Doubao-Seed-1.6-Thinking',
    family: 'Doubao',
    purpose: '深度思考与复杂方案推导、多步规划与风险复核',
    taskTags: Object.freeze(['reasoning', 'architecture', 'review', 'plan']),
    tier: 'review',
    freeQuotaTokens: 500000,
    priority: 88,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'doubao-seed-1-6-flash-250615',
    displayName: 'Doubao-Seed-1.6-Flash',
    family: 'Doubao',
    purpose: '极速低延迟轻活：分类、标签提取、格式化与短文本处理',
    taskTags: Object.freeze(['fast', 'light', 'format', 'extract', 'classify']),
    tier: 'cheap',
    freeQuotaTokens: 500000,
    priority: 86,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'doubao-seed-code',
    displayName: 'Doubao-Seed-Code',
    family: 'Doubao',
    purpose: '垂直代码模型：代码编写、单元测试、脚本生成与补全',
    taskTags: Object.freeze(['code', 'debug', 'refactor', 'script', 'test']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 94,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'doubao-seed-translation',
    displayName: 'Doubao-Seed-Translation',
    family: 'Doubao',
    purpose: '专业多语种翻译与双语术语校对',
    taskTags: Object.freeze(['translate', 'bilingual', 'copyedit']),
    tier: 'cheap',
    freeQuotaTokens: 500000,
    priority: 96,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'doubao-1-5-pro-32k-250115',
    displayName: 'Doubao-1.5-Pro-32k',
    family: 'Doubao',
    purpose: '稳定中文创作、文案润色、公文与周报整理',
    taskTags: Object.freeze(['writing', 'copyedit', 'summary']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 74,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'doubao-1-5-pro-256k-250115',
    displayName: 'Doubao-1.5-Pro-256k',
    family: 'Doubao',
    purpose: '超长文本（256K）整本资料审阅、会议纪要汇总与信息抽取',
    taskTags: Object.freeze(['long-context', 'document', 'extract', 'summary']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 92,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'doubao-1-5-lite-32k-250115',
    displayName: 'Doubao-1.5-Lite-32k',
    family: 'Doubao',
    purpose: '轻量批量整理、简单问答与低耗文本清洗',
    taskTags: Object.freeze(['light', 'fast', 'format', 'cleanup']),
    tier: 'cheap',
    freeQuotaTokens: 500000,
    priority: 72,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'doubao-1-5-thinking-pro-250415',
    displayName: 'Doubao-1.5-Thinking-Pro',
    family: 'Doubao',
    purpose: '逻辑推理、规范核查与复杂问题分步验证',
    taskTags: Object.freeze(['reasoning', 'verify', 'review']),
    tier: 'review',
    freeQuotaTokens: 500000,
    priority: 80,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'deepseek-v3-250324',
    displayName: 'DeepSeek-V3',
    family: 'DeepSeek',
    purpose: '强通用编程与技术方案撰写，兼顾中文表达与代码质量',
    taskTags: Object.freeze(['code', 'architecture', 'technical', 'writing']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 89,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'deepseek-v3-1-250821',
    displayName: 'DeepSeek-V3.1',
    family: 'DeepSeek',
    purpose: '混合思考与 Agent 工具编排，适合工程分析与多步任务',
    taskTags: Object.freeze(['agent', 'code', 'reasoning', 'analysis']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 85,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'deepseek-r1-250528',
    displayName: 'DeepSeek-R1',
    family: 'DeepSeek',
    purpose: '满血深度推理：疑难排错、架构审查、安全核验与算法推导',
    taskTags: Object.freeze(['reasoning', 'architecture', 'security', 'review', 'debug']),
    tier: 'review',
    freeQuotaTokens: 500000,
    priority: 95,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'deepseek-r1-distill-qwen-32b-250120',
    displayName: 'DeepSeek-R1-Distill-32B',
    family: 'DeepSeek',
    purpose: '轻量推理模型：中等复杂度逻辑核对与快速分析',
    taskTags: Object.freeze(['reasoning', 'light', 'verify']),
    tier: 'cheap',
    freeQuotaTokens: 500000,
    priority: 70,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'deepseek-r1-distill-qwen-7b-250120',
    displayName: 'DeepSeek-R1-Distill-7B',
    family: 'DeepSeek',
    purpose: '极速小推理模型：简单规则校验与轻量草拟',
    taskTags: Object.freeze(['fast', 'light', 'check']),
    tier: 'cheap',
    freeQuotaTokens: 500000,
    priority: 65,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'glm-4-5-air',
    displayName: 'GLM-4.5-Air',
    family: 'GLM',
    purpose: '智谱轻量 Agent 模型：函数调用、结构化 JSON 与工具交互',
    taskTags: Object.freeze(['fast', 'light', 'agent', 'json', 'format']),
    tier: 'cheap',
    freeQuotaTokens: 500000,
    priority: 82,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'glm-4-5',
    displayName: 'GLM-4.5',
    family: 'GLM',
    purpose: '智谱综合主力：中文长文理解、工程问答与多轮协作',
    taskTags: Object.freeze(['general', 'long-context', 'writing', 'agent']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 78,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'glm-4-plus',
    displayName: 'GLM-4-Plus',
    family: 'GLM',
    purpose: '智谱中文精细润色、方案策划与高质量总结',
    taskTags: Object.freeze(['writing', 'copyedit', 'plan', 'summary']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 76,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'kimi-k2-250711',
    displayName: 'Kimi-K2',
    family: 'Kimi',
    purpose: '月之暗面 Agent 与长文本强项：代码审查、资料综合分析与复杂指令遵循',
    taskTags: Object.freeze(['long-context', 'agent', 'code', 'review', 'document']),
    tier: 'main',
    freeQuotaTokens: 500000,
    priority: 87,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  }),
  Object.freeze({
    id: 'kimi-k2-thinking',
    displayName: 'Kimi-K2-Thinking',
    family: 'Kimi',
    purpose: '长文档深度推演、跨文件对比分析与高难复核',
    taskTags: Object.freeze(['reasoning', 'long-context', 'review', 'document']),
    tier: 'review',
    freeQuotaTokens: 500000,
    priority: 84,
    isDailyDefault: false,
    enabled: true,
    endpointId: ''
  })
]);

/** 归一化火山方舟推理接入点 ID（如 ep-...）或模型 ID */
function normalizeArkModelId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return /^[a-z0-9][a-z0-9._:-]{1,120}$/i.test(s) ? s : '';
}

function getEnvArkKey() {
  for (const name of ARK_ENV_KEYS) {
    const val = String(process.env[name] || '').trim();
    if (val) return val;
  }
  return '';
}

function inferFamily(modelId, explicitFamily) {
  const f = String(explicitFamily || '').trim();
  if (f) return f.slice(0, 32);
  const low = String(modelId || '').toLowerCase();
  if (low.includes('deepseek')) return 'DeepSeek';
  if (low.includes('glm')) return 'GLM';
  if (low.includes('kimi') || low.includes('moonshot')) return 'Kimi';
  if (low.includes('doubao') || low.startsWith('ep-')) return 'Doubao';
  return 'Custom';
}

function normalizeModelCatalogEntry(raw, fallback) {
  const b = fallback || {};
  const r = (raw && typeof raw === 'object') ? raw : {};
  const id = normalizeArkModelId(r.id || b.id);
  if (!id) return null;
  const endpointId = r.endpointId !== undefined ? normalizeArkModelId(r.endpointId) : normalizeArkModelId(b.endpointId);
  const freeQuotaRaw = Number(r.freeQuotaTokens !== undefined ? r.freeQuotaTokens : b.freeQuotaTokens);
  const freeQuotaTokens = Number.isFinite(freeQuotaRaw) && freeQuotaRaw >= 0 ? Math.round(freeQuotaRaw) : 500000;
  const priorityRaw = Number(r.priority !== undefined ? r.priority : b.priority);
  const priority = Number.isFinite(priorityRaw) ? Math.max(0, Math.min(200, Math.round(priorityRaw))) : 50;
  const rawTags = Array.isArray(r.taskTags) ? r.taskTags : (Array.isArray(b.taskTags) ? b.taskTags : []);
  const taskTags = rawTags.map(t => String(t || '').trim().toLowerCase()).filter(Boolean).slice(0, 12);
  const tierRaw = String(r.tier || b.tier || 'main').trim().toLowerCase();
  const tier = ['cheap', 'main', 'review'].includes(tierRaw) ? tierRaw : 'main';
  return {
    id,
    displayName: String(r.displayName || b.displayName || id).trim().slice(0, 80),
    family: inferFamily(id, r.family || b.family),
    purpose: String(r.purpose !== undefined ? r.purpose : (b.purpose || '自定义火山方舟模型')).trim().slice(0, 200),
    taskTags,
    tier,
    freeQuotaTokens,
    priority,
    isDailyDefault: Boolean(r.isDailyDefault !== undefined ? r.isDailyDefault : b.isDailyDefault),
    enabled: r.enabled !== undefined ? r.enabled !== false : (b.enabled !== false),
    endpointId,
    deprecated: false,
    status: 'active'
  };
}

/** 将默认 20 语言模型与用户自定义/绑定接入点配置合并为标准化目录 */
function normalizeArkModelCatalog(savedList) {
  const byId = new Map();
  for (const def of ARK_DEFAULT_MODELS) {
    byId.set(def.id, normalizeModelCatalogEntry(def, def));
  }
  const list = Array.isArray(savedList) ? savedList : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = normalizeArkModelId(item.id);
    if (!id) continue;
    if (byId.has(id)) {
      byId.set(id, normalizeModelCatalogEntry(item, byId.get(id)));
    } else if (byId.size < MAX_CATALOG_MODELS) {
      byId.set(id, normalizeModelCatalogEntry(item, null));
    }
  }
  return Array.from(byId.values());
}

/** 解析实际用于 API 调用的模型或绑定推理接入点 ID */
function resolveEffectiveArkModel(catalog, requestedModelId) {
  const list = Array.isArray(catalog) ? catalog : normalizeArkModelCatalog([]);
  const reqId = normalizeArkModelId(requestedModelId);
  if (!reqId) {
    const def = list.find(m => m.id === DAILY_DEFAULT_ARK_MODEL) || list[0] || null;
    return {
      entry: def,
      catalogId: def ? def.id : '',
      effectiveModel: def ? (def.endpointId || def.id) : DAILY_DEFAULT_ARK_MODEL
    };
  }
  const found = list.find(m => m && (m.id === reqId || (m.endpointId && m.endpointId === reqId)));
  if (found) {
    return {
      entry: found,
      catalogId: found.id,
      effectiveModel: found.endpointId || found.id
    };
  }
  return {
    entry: null,
    catalogId: reqId,
    effectiveModel: reqId
  };
}

/**
 * 根据任务内容自动选择最合适的火山方舟语言模型；同时完整支持人工手动锁定或单次覆盖。
 * 默认策略：日常通用任务严格优先 Doubao-Seed-Evolving。
 */
function selectArkModelForTask(task, cardConfig, options) {
  const t = (task && typeof task === 'object') ? task : {};
  const cfg = (cardConfig && typeof cardConfig === 'object') ? cardConfig : {};
  const opts = (options && typeof options === 'object') ? options : {};
  const catalog = Array.isArray(cfg.models) && cfg.models.length
    ? cfg.models.map(m => normalizeModelCatalogEntry(m, null)).filter(Boolean)
    : normalizeArkModelCatalog(cfg.customModels);
  const enabledList = catalog.filter(m => m.enabled !== false);
  const pool = enabledList.length ? enabledList : catalog;
  const pickById = id => pool.find(m => m.id === id) || catalog.find(m => m.id === id) || null;
  const makeResult = (entry, mode, overridden, reason, fallbackModelId) => {
    const id = entry ? entry.id : normalizeArkModelId(fallbackModelId || DAILY_DEFAULT_ARK_MODEL);
    const ep = entry ? (entry.endpointId || '') : (String(fallbackModelId || '').startsWith('ep-') ? fallbackModelId : '');
    return {
      model: ep || id,
      catalogId: id,
      displayName: entry ? entry.displayName : id,
      family: entry ? entry.family : inferFamily(id),
      purpose: entry ? entry.purpose : '自定义模型/推理接入点',
      endpointId: ep,
      freeQuotaTokens: entry ? entry.freeQuotaTokens : 0,
      mode,
      overridden: Boolean(overridden),
      reason,
      candidates: pool.map(m => ({
        id: m.id,
        displayName: m.displayName,
        family: m.family,
        purpose: m.purpose,
        endpointId: m.endpointId || ''
      }))
    };
  };

  // 1) 单次任务人工手动覆盖（最高优先级）
  const manualOv = normalizeArkModelId(opts.manualModel);
  if (manualOv) {
    const found = pool.find(m => m.id === manualOv || m.endpointId === manualOv) ||
      catalog.find(m => m.id === manualOv || m.endpointId === manualOv) || null;
    return makeResult(found, 'manual', true, `人工手动指定模型：${found ? found.displayName : manualOv}`, manualOv);
  }

  // 2) 卡片级手动锁定模式
  const selMode = String(cfg.selectionMode || 'auto').trim().toLowerCase();
  if (selMode === 'manual' && normalizeArkModelId(cfg.model)) {
    const req = normalizeArkModelId(cfg.model);
    const found = pool.find(m => m.id === req || m.endpointId === req) ||
      catalog.find(m => m.id === req || m.endpointId === req) || null;
    return makeResult(found, 'manual', false, `卡片已锁定手动模型：${found ? found.displayName : req}`, req);
  }

  // 3) 自动按任务路由（日常通用优先 Doubao-Seed-Evolving）
  const text = [t.title || '', t.desc || '', t.expect || '', t.basis || '', t.taskType || ''].join(' ').toLowerCase();
  const descLen = String(t.desc || '').length + String(t.expect || '').length;

  if (/(翻译|双语|英文|日文|韩文|translate|bilingual)/.test(text)) {
    const m = pickById('doubao-seed-translation');
    if (m) return makeResult(m, 'auto', false, '识别为翻译/双语任务，自动匹配专业翻译模型');
  }
  if (t.important === true || /(架构|审查|复核|安全|漏洞|算法|深度推理|疑难|排错|review|architecture|security|reasoning)/.test(text)) {
    const m = pickById('deepseek-r1-250528') || pickById('doubao-seed-1-6-thinking-250615') || pickById('kimi-k2-thinking');
    if (m) return makeResult(m, 'auto', false, '识别为深度推理/审查/高重要度任务，自动匹配推理主力模型');
  }
  if (/(代码|编程|脚本|重构|调试|修复|单元测试|开发|bug|code|debug|refactor|script|test)/.test(text)) {
    const m = pickById('doubao-seed-code') || pickById('deepseek-v3-250324') || pickById('kimi-k2-250711');
    if (m) return makeResult(m, 'auto', false, '识别为代码/脚本/调试任务，自动匹配垂直代码模型');
  }
  if (/(长文|整本|合同|资料汇总|会议纪要|跨文件|256k|long-context|document)/.test(text) || descLen >= 400) {
    const m = pickById('doubao-1-5-pro-256k-250115') || pickById('kimi-k2-250711') || pickById('glm-4-5');
    if (m) return makeResult(m, 'auto', false, '识别为长文本/资料汇总任务，自动匹配超长上下文模型');
  }
  if (/(分类|标签|格式|提取|清洗|ocr|format|extract|classify|json)/.test(text)) {
    const m = pickById('doubao-seed-1-6-flash-250615') || pickById('glm-4-5-air') || pickById('doubao-1-5-lite-32k-250115');
    if (m) return makeResult(m, 'auto', false, '识别为轻量快速处理任务，自动匹配极速低延迟模型');
  }

  // 日常默认优先 Doubao-Seed-Evolving
  const daily = pickById(DAILY_DEFAULT_ARK_MODEL) || pool[0] || catalog[0] || null;
  return makeResult(daily, 'auto', false, `日常任务默认优先 ${daily ? daily.displayName : DAILY_DEFAULT_ARK_MODEL}`);
}

/** 将豆包（火山方舟）配置与多模型列表同步到用户 models.json（只存环境变量名 ARK_API_KEY，绝不存密钥值） */
function syncModelsRegistry(userDataDir, appDir, nextRaw) {
  if (!userDataDir) return;
  try {
    const loaded = modelsMod.loadModels(userDataDir, appDir);
    const reg = loaded.registry || { schemaVersion: 1, tiers: { cheap: [], main: [], review: [] }, providers: [] };
    const modelId = normalizeArkModelId((nextRaw && nextRaw.model) || DAILY_DEFAULT_ARK_MODEL);
    const catalogIds = Array.isArray(nextRaw && nextRaw.catalogIds)
      ? nextRaw.catalogIds.map(normalizeArkModelId).filter(Boolean)
      : ARK_DEFAULT_MODELS.map(m => m.id);
    const enabled = Boolean((nextRaw && nextRaw.enabled !== false) && modelId);
    const idx = reg.providers.findIndex(p => p.id === 'doubao');
    const mergedSet = new Set(catalogIds);
    if (modelId) mergedSet.add(modelId);
    if (idx >= 0) {
      const cur = reg.providers[idx];
      if (Array.isArray(cur.models)) {
        for (const m of cur.models) {
          const nm = normalizeArkModelId(m);
          if (nm) mergedSet.add(nm);
        }
      }
      reg.providers[idx] = Object.assign({}, cur, {
        name: cur.name || '豆包（火山方舟）',
        baseUrl: DEFAULT_ARK_ENDPOINT,
        apiKeyEnv: 'ARK_API_KEY',
        defaultModel: modelId,
        models: Array.from(mergedSet),
        capabilities: Array.isArray(cur.capabilities) && cur.capabilities.length
          ? cur.capabilities
          : ['chat', 'function-calling', 'json-output', 'long-context'],
        enabled
      });
    } else {
      reg.providers.push({
        id: 'doubao',
        name: '豆包（火山方舟）',
        baseUrl: DEFAULT_ARK_ENDPOINT,
        apiKeyEnv: 'ARK_API_KEY',
        defaultModel: modelId,
        models: Array.from(mergedSet),
        capabilities: ['chat', 'function-calling', 'json-output', 'long-context'],
        timeoutMs: 60000,
        retry: { maxAttempts: 2, backoffMs: 1000 },
        usageTracking: true,
        enabled
      });
    }
    modelsMod.saveModels(userDataDir, reg);
  } catch (e) { /* ignore registry sync failure */ }
}

function defaultArkPost(url, apiKey, bodyObj, timeoutMs) {
  return executorGeminiMod.httpsRequestWithProxy({
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + apiKey
    },
    body: bodyObj,
    timeoutMs: timeoutMs || MINIMAL_TEST_TIMEOUT_MS
  });
}

/** 火山方舟最小连通测试（OpenAI 兼容 /api/v3/chat/completions） */
async function runMinimalTest(options) {
  const o = options || {};
  const userDataDir = o.userDataDir || '';
  const apiKey = String(o.apiKey || '').trim() || getEnvArkKey();
  const model = normalizeArkModelId(o.modelOverride || o.savedModel);
  const endpoint = String(o.endpoint || DEFAULT_ARK_ENDPOINT).trim();
  const requestFn = typeof o.requestFn === 'function' ? o.requestFn : defaultArkPost;

  if (!apiKey) {
    return {
      ok: false,
      status: '未配置密钥',
      gateStatus: 'UNMEASURED',
      endpoint,
      error: '尚未配置火山方舟 API Key，请先在豆包卡粘贴并保存'
    };
  }
  if (!model) {
    return {
      ok: false,
      status: '未填写模型',
      gateStatus: 'UNMEASURED',
      endpoint,
      error: '请先填写火山方舟推理接入点 ID（如 ep-...）或模型 ID'
    };
  }

  const uv = netGuard.validateApiUrl(endpoint, { allowLocalHttp: false, requireLocalOptIn: true });
  if (!uv.ok) {
    return { ok: false, status: '配置不安全', gateStatus: 'FAIL', endpoint, model, error: uv.error };
  }
  const hv = netGuard.validateProviderHost(endpoint, 'doubao', 'ARK_API_KEY', { allowCustomHost: false });
  if (!hv.ok) {
    return { ok: false, status: '配置不安全', gateStatus: 'FAIL', endpoint, model, error: hv.error };
  }

  const t0 = Date.now();
  try {
    const resp = await requestFn(endpoint, apiKey, {
      model,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 8,
      temperature: 0,
      stream: false
    }, o.timeoutMs || MINIMAL_TEST_TIMEOUT_MS);
    const latencyMs = Date.now() - t0;
    const statusCode = Number(resp && resp.status) || 0;

    if (statusCode >= 200 && statusCode < 300) {
      const usage = modelsMod.extractUsage(resp.json);
      const ext = modelsMod.extractCompletion(resp.json);
      const actualModel = (resp && resp.json && resp.json.model) ? String(resp.json.model) : model;
      if (userDataDir) {
        modelsMod.appendUsage(userDataDir, {
          ts: o.nowOverride || Date.now(),
          providerId: 'doubao',
          model,
          tier: 'main',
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
        providerId: 'doubao',
        model: model + '（最小测试）',
        tier: 'main',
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
        providerId: 'doubao',
        model: model + '（最小测试）',
        tier: 'main',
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
  DEFAULT_ARK_ENDPOINT,
  ARK_ENV_KEYS,
  DAILY_DEFAULT_ARK_MODEL,
  ARK_DEFAULT_MODELS,
  normalizeArkModelId,
  normalizeArkModelCatalog,
  resolveEffectiveArkModel,
  selectArkModelForTask,
  getEnvArkKey,
  syncModelsRegistry,
  runMinimalTest
};

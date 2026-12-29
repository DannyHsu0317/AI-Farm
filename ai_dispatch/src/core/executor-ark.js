'use strict';

/**
 * 火山方舟（Volcengine Ark / 豆包）OpenAI 兼容接口适配器。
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
const MINIMAL_TEST_TIMEOUT_MS = 15000;

/** 归一化火山方舟推理接入点 ID（如 ep-...）或模型 ID（如 deepseek-v3-... / glm-4-... / doubao-...） */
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

/** 将豆包（火山方舟）配置同步到用户 models.json（只存环境变量名 ARK_API_KEY，绝不存密钥值） */
function syncModelsRegistry(userDataDir, appDir, nextRaw) {
  if (!userDataDir) return;
  try {
    const loaded = modelsMod.loadModels(userDataDir, appDir);
    const reg = loaded.registry || { schemaVersion: 1, tiers: { cheap: [], main: [], review: [] }, providers: [] };
    const modelId = normalizeArkModelId(nextRaw && nextRaw.model);
    const enabled = Boolean((nextRaw && nextRaw.enabled !== false) && modelId);
    const idx = reg.providers.findIndex(p => p.id === 'doubao');
    if (idx >= 0) {
      const cur = reg.providers[idx];
      const existingModels = Array.isArray(cur.models) ? cur.models.map(String).filter(Boolean) : [];
      const mergedModels = modelId && !existingModels.includes(modelId)
        ? existingModels.concat([modelId])
        : (modelId ? existingModels : existingModels);
      reg.providers[idx] = Object.assign({}, cur, {
        name: cur.name || '豆包（火山方舟）',
        baseUrl: DEFAULT_ARK_ENDPOINT,
        apiKeyEnv: 'ARK_API_KEY',
        defaultModel: modelId,
        models: mergedModels,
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
        models: modelId ? [modelId] : [],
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
  normalizeArkModelId,
  getEnvArkKey,
  syncModelsRegistry,
  runMinimalTest
};

'use strict';

/**
 * 执行器 Gemini API 配置、实时模型拉取与月度费用硬上限管理（默认 HK$78 / 月 ≈ US$10.00）。
 *
 * 安全边界：
 *   1. API Key 仅经 Electron safeStorage 加密写入 userData/executor-gemini.json（mode 0600）；
 *   2. safeStorage 不可用时拒绝保存 Key，绝不明文落盘；
 *   3. 对渲染进程只返回配置状态（keyConfigured / budget / model / monthlyCapHkd），绝不返回 Key 或密文；
 *   4. models.json 只保存环境变量名（GEMINI_API_KEY），绝不写入 Key 值；
 *   5. 模型列表实时从 GET /v1beta/models 拉取并只保留支持 generateContent 的条目，禁止写死旧模型名；
 *   6. Key 仅经请求头（x-goog-api-key / Authorization）传递，绝不放进 URL；
 *   7. 最小连通测试与执行器默认处理器在调用前强制校验本月 HK$ 上限，超额拒绝发起网络请求。
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const tls = require('tls');
const crypto = require('crypto');
const modelsMod = require('./models');
const netGuard = require('./net-guard');
const { scrubSecrets } = require('./cloud');

const CONFIG_FILE = 'executor-gemini.json';
const DEFAULT_MONTHLY_CAP_HKD = 78;
const MIN_MONTHLY_CAP_HKD = 1;
const MAX_MONTHLY_CAP_HKD = 5000;
const HKD_PER_USD = 7.8;
const DEFAULT_MODEL = 'gemini-flash-latest';
const DEFAULT_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const GEMINI_MODELS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_PRICING = Object.freeze({ inputPer1M: 0.15, outputPer1M: 0.60 });
const MINIMAL_TEST_TIMEOUT_MS = 15000;
const MODELS_TIMEOUT_MS = 15000;
const DEPRECATED_RE = /\b(deprecated|discontinued|legacy|shut\s*down|sunset)\b/i;

function configPathOf(userDataDir) {
  return path.join(String(userDataDir || ''), CONFIG_FILE);
}

function isEncryptionAvailable(safeStorage) {
  try {
    return !!(safeStorage &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable() === true &&
      typeof safeStorage.encryptString === 'function' &&
      typeof safeStorage.decryptString === 'function');
  } catch (e) {
    return false;
  }
}

function clampCapHkd(val) {
  if (val === undefined || val === null || String(val).trim() === '') return DEFAULT_MONTHLY_CAP_HKD;
  const n = Number(val);
  if (!Number.isFinite(n)) return DEFAULT_MONTHLY_CAP_HKD;
  const clamped = Math.max(MIN_MONTHLY_CAP_HKD, Math.min(MAX_MONTHLY_CAP_HKD, n));
  return Math.round(clamped * 100) / 100;
}

/** 归一化 Gemini 模型 ID（允许空串表示待实时拉取；剥离可选 models/ 前缀） */
function normalizeModelId(raw) {
  const s = String(raw || '').trim().replace(/^models\//i, '');
  if (!s) return '';
  return /^[a-z0-9][a-z0-9._-]{1,80}$/i.test(s) ? s : '';
}

/**
 * 从实时模型列表中选择当前推荐的 Flash 模型（不写死版本号）。
 * 优先级：
 *   1. 稳定版 ^gemini-(\d+(?:\.\d+)?)-flash$ 按版本号降序
 *   2. ^gemini-[\d.]+-flash-latest$ 或非 lite/image/tts/audio/exp/preview 的 flash
 *   3. 任意其他在架 flash 模型
 *   4. 首个在架支持 generateContent 的模型
 */
function pickDefaultFlashModel(models) {
  const list = (Array.isArray(models) ? models : []).filter(m => {
    if (!m || typeof m !== 'object') return false;
    if (m.deprecated === true || m.status === 'deprecated') return false;
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : ['generateContent'];
    return methods.includes('generateContent');
  });
  if (!list.length) return '';

  const stableFlash = [];
  const otherCleanFlash = [];
  const anyFlash = [];
  for (const m of list) {
    const id = normalizeModelId(m.id || m.name);
    if (!id) continue;
    const lower = id.toLowerCase();
    if (lower === DEFAULT_MODEL) {
      return id;
    }
    const match = lower.match(/^gemini-(\d+(?:\.\d+)?)-flash$/);
    if (match) {
      stableFlash.push({ id, ver: parseFloat(match[1]) || 0 });
      continue;
    }
    if (lower.includes('flash')) {
      const noisy = /(lite|image|tts|audio|live|exp|preview|thinking|embedding|robotics|computer)/i.test(lower);
      if (!noisy) {
        otherCleanFlash.push(id);
      } else {
        anyFlash.push(id);
      }
    }
  }
  if (stableFlash.length) {
    stableFlash.sort((a, b) => b.ver - a.ver || a.id.localeCompare(b.id));
    return stableFlash[0].id;
  }
  if (otherCleanFlash.length) {
    otherCleanFlash.sort((a, b) => b.localeCompare(a));
    return otherCleanFlash[0];
  }
  if (anyFlash.length) {
    anyFlash.sort((a, b) => b.localeCompare(a));
    return anyFlash[0];
  }
  return normalizeModelId(list[0].id || list[0].name);
}

function defaultRawConfig() {
  return {
    schemaVersion: 2,
    enabled: true,
    model: DEFAULT_MODEL,
    monthlyCapHkd: DEFAULT_MONTHLY_CAP_HKD,
    apiKeyEnc: ''
  };
}

function readRawConfig(userDataDir) {
  if (!userDataDir) return defaultRawConfig();
  const file = configPathOf(userDataDir);
  if (!fs.existsSync(file)) return defaultRawConfig();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultRawConfig();
    return {
      schemaVersion: 2,
      enabled: raw.enabled !== false,
      model: normalizeModelId(raw.model) || DEFAULT_MODEL,
      monthlyCapHkd: clampCapHkd(raw.monthlyCapHkd),
      apiKeyEnc: typeof raw.apiKeyEnc === 'string' ? raw.apiKeyEnc : ''
    };
  } catch (e) {
    return defaultRawConfig();
  }
}

function writeRawConfigAtomic(userDataDir, data) {
  const file = configPathOf(userDataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
    throw err;
  }
}

function estimateCostUsd(pricing, usage) {
  const pr = pricing || DEFAULT_PRICING;
  const u = usage || {};
  const pt = Number(u.promptTokens) || 0;
  const ct = Number(u.completionTokens) || 0;
  const inRate = Number(pr.inputPer1M) || 0;
  const outRate = Number(pr.outputPer1M) || 0;
  if (inRate <= 0 && outRate <= 0) return 0;
  return Math.round(((pt / 1e6) * inRate + (ct / 1e6) * outRate) * 1e6) / 1e6;
}

/** 计算本月 Gemini 费用与 HK$ 上限状态 */
function checkMonthlyBudget(userDataDir, capHkd, nowOverride) {
  const monthlyCapHkd = clampCapHkd(capHkd);
  const monthlyCapUsd = Math.round((monthlyCapHkd / HKD_PER_USD) * 10000) / 10000;
  const summary = userDataDir ? modelsMod.usageSummary(userDataDir, nowOverride) : { month: '', monthlyByProvider: {} };
  const row = (summary.monthlyByProvider && summary.monthlyByProvider.gemini) || {};
  const monthlySpentUsd = Math.round((Number(row.estimatedCostUsd) || 0) * 1e6) / 1e6;
  const monthlySpentHkd = Math.round(monthlySpentUsd * HKD_PER_USD * 10000) / 10000;
  const capReached = monthlySpentHkd >= monthlyCapHkd;
  const remainingHkd = Math.max(0, Math.round((monthlyCapHkd - monthlySpentHkd) * 10000) / 10000);
  return {
    ok: !capReached,
    month: summary.month || '',
    monthlyCalls: Number(row.calls) || 0,
    monthlyTokens: Number(row.tokens) || 0,
    monthlySpentUsd,
    monthlySpentHkd,
    monthlyCapHkd,
    monthlyCapUsd,
    remainingHkd,
    capReached
  };
}

/** 对渲染层安全暴露的配置视图（绝不含 Key 或密文） */
function getPublicConfig(userDataDir, safeStorage, nowOverride) {
  const raw = readRawConfig(userDataDir);
  const budget = checkMonthlyBudget(userDataDir, raw.monthlyCapHkd, nowOverride);
  return {
    enabled: raw.enabled !== false,
    model: raw.model,
    monthlyCapHkd: raw.monthlyCapHkd,
    monthlyCapUsd: budget.monthlyCapUsd,
    hkdPerUsd: HKD_PER_USD,
    keyConfigured: Boolean(raw.apiKeyEnc),
    envKeyPresent: Boolean(process.env.GEMINI_API_KEY && String(process.env.GEMINI_API_KEY).trim()),
    endpoint: DEFAULT_ENDPOINT,
    modelsEndpoint: GEMINI_MODELS_ENDPOINT,
    encryptionAvailable: isEncryptionAvailable(safeStorage),
    budget
  };
}

/** 仅限主进程内部调用：解密 Gemini API Key */
function getDecryptedKey(userDataDir, safeStorage) {
  const raw = readRawConfig(userDataDir);
  let apiKey = '';
  let decryptError = '';
  if (raw.apiKeyEnc) {
    if (!isEncryptionAvailable(safeStorage)) {
      decryptError = '系统安全加密（safeStorage）当前不可用，无法解密 Gemini API Key';
    } else {
      try {
        apiKey = String(safeStorage.decryptString(Buffer.from(raw.apiKeyEnc, 'base64')) || '').trim();
      } catch (e) {
        decryptError = 'Gemini API Key 解密失败，请重新填入保存';
      }
    }
  }
  return {
    enabled: raw.enabled !== false,
    model: raw.model,
    monthlyCapHkd: raw.monthlyCapHkd,
    apiKey,
    decryptError
  };
}

function syncModelsRegistry(userDataDir, appDir, nextRaw, discoveredModels) {
  if (!userDataDir) return;
  try {
    const loaded = modelsMod.loadModels(userDataDir, appDir);
    const reg = loaded.registry || { schemaVersion: 1, tiers: { cheap: [], main: [], review: [] }, providers: [] };
    const activeIds = Array.isArray(discoveredModels)
      ? discoveredModels.filter(m => m && m.deprecated !== true && m.id).map(m => m.id)
      : null;
    const idx = reg.providers.findIndex(p => p.id === 'gemini');
    if (idx >= 0) {
      const cur = reg.providers[idx];
      reg.providers[idx] = Object.assign({}, cur, {
        apiKeyEnv: 'GEMINI_API_KEY',
        defaultModel: nextRaw.model !== undefined ? nextRaw.model : cur.defaultModel,
        models: activeIds !== null ? activeIds : (Array.isArray(cur.models) ? cur.models : []),
        enabled: nextRaw.enabled !== false,
        pricing: (cur.pricing && (cur.pricing.inputPer1M > 0 || cur.pricing.outputPer1M > 0))
          ? cur.pricing
          : Object.assign({}, DEFAULT_PRICING)
      });
    } else {
      reg.providers.push({
        id: 'gemini',
        name: 'Google Gemini',
        baseUrl: DEFAULT_ENDPOINT,
        apiKeyEnv: 'GEMINI_API_KEY',
        defaultModel: nextRaw.model || '',
        models: activeIds !== null ? activeIds : [],
        capabilities: ['chat', 'function-calling', 'json-output', 'vision', 'long-context'],
        timeoutMs: 60000,
        retry: { maxAttempts: 2, backoffMs: 1000 },
        usageTracking: true,
        enabled: nextRaw.enabled !== false,
        pricing: Object.assign({}, DEFAULT_PRICING)
      });
    }
    modelsMod.saveModels(userDataDir, reg);
  } catch (e) { /* ignore registry sync failure */ }
}

function saveConfig(userDataDir, patch, safeStorage, appDir) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  const cur = readRawConfig(userDataDir);
  const next = Object.assign({}, cur, { schemaVersion: 2 });

  if (p.enabled !== undefined) next.enabled = p.enabled !== false;
  if (p.model !== undefined) next.model = normalizeModelId(p.model);
  if (p.monthlyCapHkd !== undefined) next.monthlyCapHkd = clampCapHkd(p.monthlyCapHkd);

  if (p.clearKey === true) {
    next.apiKeyEnc = '';
  } else if (typeof p.apiKey === 'string' && p.apiKey.trim()) {
    if (!isEncryptionAvailable(safeStorage)) {
      return { ok: false, error: '当前环境 safeStorage 不可用，拒绝明文保存 API Key' };
    }
    next.apiKeyEnc = safeStorage.encryptString(p.apiKey.trim()).toString('base64');
  }

  writeRawConfigAtomic(userDataDir, next);
  syncModelsRegistry(userDataDir, appDir, next);
  return { ok: true, config: getPublicConfig(userDataDir, safeStorage) };
}

function getProxyUrl() {
  const raw = String(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u;
    return null;
  } catch (e) {
    return null;
  }
}

/**
 * 纯 Node HTTPS 请求，若环境变量设置 HTTPS_PROXY / HTTP_PROXY 则经 HTTP CONNECT 隧道转发。
 * 仅在调用方完成 netGuard 域名/URL 校验后使用。
 */
function httpsRequestWithProxy(opts) {
  const o = opts || {};
  const urlObj = new URL(o.url);
  const method = o.method || 'GET';
  const headers = Object.assign({}, o.headers || {});
  const bodyBuf = o.body !== undefined ? Buffer.from(typeof o.body === 'string' ? o.body : JSON.stringify(o.body), 'utf8') : null;
  if (bodyBuf && headers['Content-Length'] === undefined) {
    headers['Content-Length'] = bodyBuf.length;
  }
  const timeoutMs = o.timeoutMs || MINIMAL_TEST_TIMEOUT_MS;
  const maxBytes = o.maxBytes || (2 * 1024 * 1024);
  const proxyUrl = o.proxyUrl !== undefined ? o.proxyUrl : getProxyUrl();

  function sendOnReqOptions(reqOpts, tunnelSocket) {
    return new Promise((resolve, reject) => {
      const req = https.request(reqOpts, res => {
        const chunks = [];
        let total = 0;
        res.on('data', ch => {
          total += ch.length;
          if (total <= maxBytes) chunks.push(ch);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* non-JSON */ }
          resolve({ status: res.statusCode || 0, json, text });
        });
      });
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error('请求超时'));
      });
      req.on('error', err => {
        if (tunnelSocket) { try { tunnelSocket.destroy(); } catch (e) { /* ignore */ } }
        reject(err);
      });
      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });
  }

  if (!proxyUrl) {
    return sendOnReqOptions({
      hostname: urlObj.hostname,
      port: urlObj.port || 443,
      path: urlObj.pathname + urlObj.search,
      method,
      headers
    });
  }

  return new Promise((resolve, reject) => {
    const targetPort = Number(urlObj.port) || 443;
    const proxyClient = proxyUrl.protocol === 'https:' ? https : http;
    const proxyReq = proxyClient.request({
      host: proxyUrl.hostname,
      port: Number(proxyUrl.port) || (proxyUrl.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: `${urlObj.hostname}:${targetPort}`,
      headers: { Host: `${urlObj.hostname}:${targetPort}` }
    });
    let settled = false;
    const failOnce = err => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    proxyReq.setTimeout(timeoutMs, () => {
      proxyReq.destroy(new Error('代理连接超时'));
    });
    proxyReq.on('error', failOnce);
    proxyReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        failOnce(new Error(`代理 CONNECT 失败：HTTP ${res.statusCode}`));
        return;
      }
      const tlsSocket = tls.connect({
        socket,
        servername: urlObj.hostname
      });
      tlsSocket.once('error', failOnce);
      const agent = new https.Agent({ keepAlive: false });
      agent.createConnection = () => tlsSocket;
      sendOnReqOptions({
        hostname: urlObj.hostname,
        port: targetPort,
        path: urlObj.pathname + urlObj.search,
        method,
        headers,
        agent
      }, tlsSocket).then(r => {
        if (!settled) { settled = true; resolve(r); }
      }, failOnce);
    });
    proxyReq.end();
  });
}

function defaultHttpsPost(url, apiKey, bodyObj, timeoutMs) {
  return httpsRequestWithProxy({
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

function parseGeminiModelsResponse(json) {
  const list = (json && Array.isArray(json.models)) ? json.models : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const methods = Array.isArray(item.supportedGenerationMethods)
      ? item.supportedGenerationMethods.map(x => String(x || '').trim()).filter(Boolean)
      : [];
    if (!methods.includes('generateContent')) continue;
    const id = normalizeModelId(item.name || item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const description = String(item.description || '').trim();
    const displayName = String(item.displayName || id).trim();
    const deprecated = item.deprecated === true ||
      DEPRECATED_RE.test(description) ||
      DEPRECATED_RE.test(displayName);
    out.push({
      id,
      name: String(item.name || ('models/' + id)),
      displayName,
      description: description.slice(0, 240),
      inputTokenLimit: Number.isFinite(Number(item.inputTokenLimit)) ? Number(item.inputTokenLimit) : null,
      outputTokenLimit: Number.isFinite(Number(item.outputTokenLimit)) ? Number(item.outputTokenLimit) : null,
      supportedGenerationMethods: methods,
      deprecated,
      status: deprecated ? 'deprecated' : 'active'
    });
  }
  return out;
}

/**
 * 实时拉取 Gemini /v1beta/models 并过滤出支持 generateContent 的模型。
 * API Key 通过 x-goog-api-key 请求头发送，绝不写入 URL。
 */
async function fetchGeminiModels(options) {
  const o = options || {};
  const apiKey = String(o.apiKey || '').trim();
  if (!apiKey) {
    return {
      ok: false,
      status: '未配置密钥',
      gateStatus: 'UNMEASURED',
      models: [],
      error: '尚未配置 Gemini API Key，无法实时拉取模型列表'
    };
  }
  const endpoint = GEMINI_MODELS_ENDPOINT + '?pageSize=200';
  const uv = netGuard.validateApiUrl(endpoint, { allowLocalHttp: false, requireLocalOptIn: true });
  if (!uv.ok) return { ok: false, status: '配置不安全', gateStatus: 'FAIL', models: [], error: uv.error };
  const hv = netGuard.validateProviderHost(endpoint, 'gemini', 'GEMINI_API_KEY', { allowCustomHost: false });
  if (!hv.ok) return { ok: false, status: '配置不安全', gateStatus: 'FAIL', models: [], error: hv.error };

  const fetchFn = typeof o.fetchFn === 'function'
    ? o.fetchFn
    : (url, headers, timeoutMs) => httpsRequestWithProxy({ url, method: 'GET', headers, timeoutMs });

  try {
    const resp = await fetchFn(endpoint, { 'x-goog-api-key': apiKey }, o.timeoutMs || MODELS_TIMEOUT_MS);
    const statusCode = Number(resp && resp.status) || 0;
    if (statusCode >= 200 && statusCode < 300) {
      const models = parseGeminiModelsResponse(resp.json);
      return {
        ok: true,
        status: models.length ? '可用' : '空列表',
        gateStatus: models.length ? 'PASS' : 'UNMEASURED',
        models,
        defaultFlash: pickDefaultFlashModel(models),
        fetchedAt: Date.now()
      };
    }
    const statusLabel = modelsMod.statusFromHttp(statusCode);
    const rawMsg = (resp && resp.json && resp.json.error && resp.json.error.message) || (resp && resp.text) || statusLabel;
    return {
      ok: false,
      status: statusLabel,
      gateStatus: statusCode === 429 ? 'UNMEASURED' : 'FAIL',
      models: [],
      error: scrubSecrets(String(rawMsg), [apiKey]).slice(0, 240)
    };
  } catch (err) {
    return {
      ok: false,
      status: '连接失败',
      gateStatus: 'FAIL',
      models: [],
      error: scrubSecrets(String((err && err.message) || err), [apiKey]).slice(0, 240)
    };
  }
}

/** 最小连通测试（1 token ping），先检查月上限再发起请求；模型未指定时动态选择当前 Flash */
async function runMinimalTest(options) {
  const o = options || {};
  const userDataDir = o.userDataDir || '';
  const safeStorage = o.safeStorage || null;
  const requestFn = typeof o.requestFn === 'function' ? o.requestFn : defaultHttpsPost;
  const dec = getDecryptedKey(userDataDir, safeStorage);
  const apiKey = dec.apiKey || String(process.env.GEMINI_API_KEY || '').trim();
  const budgetBefore = checkMonthlyBudget(userDataDir, dec.monthlyCapHkd, o.nowOverride);

  if (!apiKey) {
    return {
      ok: false,
      status: '未配置密钥',
      gateStatus: 'UNMEASURED',
      error: dec.decryptError || '尚未配置 Gemini API Key，请先填入并保存',
      budget: budgetBefore
    };
  }
  if (budgetBefore.capReached) {
    return {
      ok: false,
      capReached: true,
      status: '已达月上限',
      gateStatus: 'FAIL',
      error: `已达到本月 Gemini 费用上限（HK$${budgetBefore.monthlyCapHkd}），已阻止调用`,
      budget: budgetBefore
    };
  }

  let model = normalizeModelId(o.modelOverride || dec.model);
  if ((!model || (!o.modelOverride && model === DEFAULT_MODEL)) && Array.isArray(o.cachedModels) && o.cachedModels.length) {
    model = pickDefaultFlashModel(o.cachedModels) || model;
  }
  if (!model || (!o.modelOverride && model === DEFAULT_MODEL && typeof o.fetchModelsFn === 'function')) {
    const discovered = await fetchGeminiModels({
      apiKey,
      fetchFn: o.fetchModelsFn,
      timeoutMs: MODELS_TIMEOUT_MS
    });
    if (discovered.ok && discovered.defaultFlash) {
      model = discovered.defaultFlash;
    } else if (!model) {
      model = DEFAULT_MODEL;
    }
  }

  const uv = netGuard.validateApiUrl(DEFAULT_ENDPOINT, { allowLocalHttp: false, requireLocalOptIn: true });
  if (!uv.ok) return { ok: false, status: '配置不安全', gateStatus: 'FAIL', error: uv.error, budget: budgetBefore };
  const hv = netGuard.validateProviderHost(DEFAULT_ENDPOINT, 'gemini', 'GEMINI_API_KEY', { allowCustomHost: false });
  if (!hv.ok) return { ok: false, status: '配置不安全', gateStatus: 'FAIL', error: hv.error, budget: budgetBefore };

  const t0 = Date.now();
  try {
    const resp = await requestFn(DEFAULT_ENDPOINT, apiKey, {
      model,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 1,
      temperature: 0,
      stream: false
    }, MINIMAL_TEST_TIMEOUT_MS);
    const latencyMs = Date.now() - t0;
    const statusCode = Number(resp && resp.status) || 0;
    if (statusCode >= 200 && statusCode < 300) {
      const usage = modelsMod.extractUsage(resp.json);
      const ext = modelsMod.extractCompletion(resp.json);
      const estimatedCostUsd = estimateCostUsd(DEFAULT_PRICING, usage);
      modelsMod.appendUsage(userDataDir, {
        ts: Date.now(),
        providerId: 'gemini',
        model,
        tier: 'cheap',
        ok: true,
        latencyMs,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        totalTokens: usage.totalTokens,
        estimatedCostUsd,
        error: ''
      });
      return {
        ok: true,
        status: '可用',
        gateStatus: 'PASS',
        latencyMs,
        model,
        preview: scrubSecrets(ext.content || '', [apiKey]).slice(0, 60),
        usage,
        estimatedCostUsd,
        budget: checkMonthlyBudget(userDataDir, dec.monthlyCapHkd, o.nowOverride)
      };
    }
    const statusLabel = modelsMod.statusFromHttp(statusCode);
    const rawMsg = (resp && resp.json && resp.json.error && resp.json.error.message) || (resp && resp.text) || statusLabel;
    const cleanErr = scrubSecrets(String(rawMsg), [apiKey]).slice(0, 240);
    modelsMod.appendUsage(userDataDir, {
      ts: Date.now(),
      providerId: 'gemini',
      model: model + '（最小测试）',
      tier: 'cheap',
      ok: false,
      latencyMs,
      estimatedCostUsd: 0,
      error: statusLabel
    });
    return {
      ok: false,
      status: statusLabel,
      gateStatus: statusCode === 429 ? 'UNMEASURED' : 'FAIL',
      latencyMs,
      model,
      error: cleanErr,
      budget: checkMonthlyBudget(userDataDir, dec.monthlyCapHkd, o.nowOverride)
    };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    const cleanErr = scrubSecrets(String((err && err.message) || err), [apiKey]).slice(0, 240);
    modelsMod.appendUsage(userDataDir, {
      ts: Date.now(),
      providerId: 'gemini',
      model: model + '（最小测试）',
      tier: 'cheap',
      ok: false,
      latencyMs,
      estimatedCostUsd: 0,
      error: '连接失败'
    });
    return {
      ok: false,
      status: '连接失败',
      gateStatus: 'FAIL',
      latencyMs,
      model,
      error: cleanErr,
      budget: checkMonthlyBudget(userDataDir, dec.monthlyCapHkd, o.nowOverride)
    };
  }
}

module.exports = {
  CONFIG_FILE,
  DEFAULT_MONTHLY_CAP_HKD,
  DEFAULT_MODEL,
  HKD_PER_USD,
  DEFAULT_ENDPOINT,
  GEMINI_MODELS_ENDPOINT,
  DEFAULT_PRICING,
  clampCapHkd,
  normalizeModelId,
  pickDefaultFlashModel,
  httpsRequestWithProxy,
  parseGeminiModelsResponse,
  fetchGeminiModels,
  syncModelsRegistry,
  checkMonthlyBudget,
  getPublicConfig,
  getDecryptedKey,
  saveConfig,
  runMinimalTest
};

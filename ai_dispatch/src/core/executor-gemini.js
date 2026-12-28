'use strict';

/**
 * 执行器 Gemini API 配置与月度费用硬上限管理（默认 HK$78 / 月 ≈ US$10.00）。
 *
 * 安全边界：
 *   1. API Key 仅经 Electron safeStorage 加密写入 userData/executor-gemini.json（mode 0600）；
 *   2. safeStorage 不可用时拒绝保存 Key，绝不明文落盘；
 *   3. 对渲染进程只返回配置状态（keyConfigured / budget / model / monthlyCapHkd），绝不返回 Key 或密文；
 *   4. models.json 只保存环境变量名（GEMINI_API_KEY），绝不写入 Key 值；
 *   5. 最小连通测试与执行器默认处理器在调用前强制校验本月 HK$ 上限，超额拒绝发起网络请求。
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const modelsMod = require('./models');
const netGuard = require('./net-guard');
const { scrubSecrets } = require('./cloud');

const CONFIG_FILE = 'executor-gemini.json';
const DEFAULT_MONTHLY_CAP_HKD = 78;
const MIN_MONTHLY_CAP_HKD = 1;
const MAX_MONTHLY_CAP_HKD = 5000;
const HKD_PER_USD = 7.8;
const DEFAULT_MODEL = 'gemini-2.0-flash';
const ALLOWED_MODELS = Object.freeze(['gemini-2.0-flash', 'gemini-2.5-flash']);
const DEFAULT_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const DEFAULT_PRICING = Object.freeze({ inputPer1M: 0.15, outputPer1M: 0.60 });
const MINIMAL_TEST_TIMEOUT_MS = 15000;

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

function normalizeModel(model) {
  const m = String(model || '').trim();
  return ALLOWED_MODELS.includes(m) ? m : DEFAULT_MODEL;
}

function defaultRawConfig() {
  return {
    schemaVersion: 1,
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
      schemaVersion: 1,
      enabled: raw.enabled !== false,
      model: normalizeModel(raw.model),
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
    allowedModels: ALLOWED_MODELS.slice(),
    monthlyCapHkd: raw.monthlyCapHkd,
    monthlyCapUsd: budget.monthlyCapUsd,
    hkdPerUsd: HKD_PER_USD,
    keyConfigured: Boolean(raw.apiKeyEnc),
    envKeyPresent: Boolean(process.env.GEMINI_API_KEY && String(process.env.GEMINI_API_KEY).trim()),
    endpoint: DEFAULT_ENDPOINT,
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

function syncModelsRegistry(userDataDir, appDir, nextRaw) {
  if (!userDataDir) return;
  try {
    const loaded = modelsMod.loadModels(userDataDir, appDir);
    const reg = loaded.registry || { schemaVersion: 1, tiers: { cheap: [], main: [], review: [] }, providers: [] };
    const idx = reg.providers.findIndex(p => p.id === 'gemini');
    if (idx >= 0) {
      const cur = reg.providers[idx];
      reg.providers[idx] = Object.assign({}, cur, {
        apiKeyEnv: 'GEMINI_API_KEY',
        defaultModel: nextRaw.model,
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
        defaultModel: nextRaw.model,
        models: ALLOWED_MODELS.slice(),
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
  const next = Object.assign({}, cur, { schemaVersion: 1 });

  if (p.enabled !== undefined) next.enabled = p.enabled !== false;
  if (p.model !== undefined) next.model = normalizeModel(p.model);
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

function defaultHttpsPost(url, apiKey, bodyObj, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const req = https.request({
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': data.length,
        Authorization: 'Bearer ' + apiKey
      }
    }, res => {
      const chunks = [];
      let total = 0;
      res.on('data', ch => {
        total += ch.length;
        if (total <= 1024 * 1024) chunks.push(ch);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* non-JSON */ }
        resolve({ status: res.statusCode || 0, json, text });
      });
    });
    req.setTimeout(timeoutMs || MINIMAL_TEST_TIMEOUT_MS, () => {
      req.destroy(new Error('请求超时'));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

/** 最小连通测试（1 token ping），先检查月上限再发起请求 */
async function runMinimalTest(options) {
  const o = options || {};
  const userDataDir = o.userDataDir || '';
  const safeStorage = o.safeStorage || null;
  const requestFn = typeof o.requestFn === 'function' ? o.requestFn : defaultHttpsPost;
  const dec = getDecryptedKey(userDataDir, safeStorage);
  const apiKey = dec.apiKey || String(process.env.GEMINI_API_KEY || '').trim();
  const model = normalizeModel(o.modelOverride || dec.model);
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
  HKD_PER_USD,
  DEFAULT_MODEL,
  ALLOWED_MODELS,
  DEFAULT_ENDPOINT,
  DEFAULT_PRICING,
  clampCapHkd,
  checkMonthlyBudget,
  getPublicConfig,
  getDecryptedKey,
  saveConfig,
  runMinimalTest
};

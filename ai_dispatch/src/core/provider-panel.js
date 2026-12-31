'use strict';

/**
 * 模型供应商实时管理面板核心模块。
 *
 * 原则（严格按实测事实）：
 *   1. Gemini API：实时 GET /v1beta/models 拉可用模型（含 inputTokenLimit/outputTokenLimit/supportedGenerationMethods），
 *      启动及每 6 小时刷新缓存；仅保留 generateContent；下线模型自动标灰；默认从列表选当前 Flash，不写死旧型号。
 *      额度无公开 API：本地记账，月上限默认 HK$78，超额硬阻止。
 *   2. Antigravity：调用 agy models / agy usage --json（回退 TSV）拉模型与额度剩余/重置时间；
 *      解析失败或 CLI 不可用一律标 UNMEASURED，绝不猜测。
 *   3. 豆包 / WorkBuddy / GPT / Meta Muse：无公开额度 API，额度状态恒标 UNMEASURED（未测），
 *      允许手动维护模型名 / 上下文长度 / 思考强度 / 备注 / 加密 Key，禁止猜额度禁止逆向。
 *   4. 所有 Key 仅经 Electron safeStorage 加密落盘（mode 0600），绝不明文落盘、绝不返回渲染层、绝不进日志。
 *   5. 诚实门禁聚合优先级严格遵循 FAIL > UNMEASURED > PASS。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const executorGeminiMod = require('./executor-gemini');
const executorArkMod = require('./executor-ark');
const freeProvidersMod = require('./executor-free-providers');
const modelsMod = require('./models');
const { GATE_STATUS, summarizeGates } = require('./honest-status');
const statusDict = require('./status-dict');
const { scrubSecrets } = require('./cloud');

const CONFIG_FILE = 'provider-panel.json';
const SECRETS_FILE = 'provider-panel-secrets.json';
const CACHE_FILE = 'provider-panel-cache.json';
const REFRESH_TTL_MS = 6 * 60 * 60 * 1000; // 6 小时
const CLI_TIMEOUT_MS = 15000;

const THINKING_EFFORTS = Object.freeze(['auto', 'none', 'low', 'medium', 'high', 'xhigh', 'max']);

const PROVIDER_DEFS = Object.freeze([
  Object.freeze({
    id: 'gemini',
    name: 'Gemini API',
    kind: 'gemini-api',
    modeLabel: '实时 API',
    quotaMode: 'local-accounting',
    defaultThinkingEffort: 'low',
    defaultMonthlyCapHkd: executorGeminiMod.DEFAULT_MONTHLY_CAP_HKD,
    supportsLiveRefresh: true,
    notePlaceholder: '无公开额度 API，本地记账，月上限默认 HK$78'
  }),
  Object.freeze({
    id: 'antigravity',
    name: 'Antigravity',
    kind: 'agy-cli',
    modeLabel: 'agy CLI',
    quotaMode: 'cli-live',
    defaultThinkingEffort: 'high',
    defaultMonthlyCapHkd: null,
    supportsLiveRefresh: true,
    notePlaceholder: '通过 agy models / agy usage 实时读取'
  }),
  Object.freeze({
    id: 'doubao',
    name: '豆包（火山方舟）',
    kind: 'ark-api',
    modeLabel: '火山方舟 API',
    quotaMode: 'unmeasured',
    defaultThinkingEffort: 'medium',
    defaultMonthlyCapHkd: null,
    supportsLiveRefresh: false,
    endpoint: executorArkMod.DEFAULT_ARK_ENDPOINT,
    notePlaceholder: '火山方舟 OpenAI 兼容接口（填 ep-... 接入点或模型 ID），免费额度在方舟控制台查看'
  }),
  Object.freeze({
    id: 'adaption',
    name: 'Adaption Labs',
    kind: 'responses-api',
    modeLabel: 'Responses API',
    quotaMode: 'unmeasured',
    defaultThinkingEffort: 'medium',
    defaultMonthlyCapHkd: null,
    supportsLiveRefresh: false,
    endpoint: freeProvidersMod.FREE_PROVIDER_SPECS.adaption.endpoint,
    notePlaceholder: freeProvidersMod.FREE_PROVIDER_SPECS.adaption.notePlaceholder
  }),
  Object.freeze({
    id: 'amd',
    name: 'AMD Token Lab',
    kind: 'openai-compat-api',
    modeLabel: 'OpenAI 兼容 API',
    quotaMode: 'unmeasured',
    defaultThinkingEffort: 'low',
    defaultMonthlyCapHkd: null,
    supportsLiveRefresh: true,
    endpoint: freeProvidersMod.FREE_PROVIDER_SPECS.amd.endpoint,
    notePlaceholder: freeProvidersMod.FREE_PROVIDER_SPECS.amd.notePlaceholder
  }),
  Object.freeze({
    id: 'groq',
    name: 'Groq Free',
    kind: 'openai-compat-api',
    modeLabel: 'LPU OpenAI 兼容',
    quotaMode: 'unmeasured',
    defaultThinkingEffort: 'low',
    defaultMonthlyCapHkd: null,
    supportsLiveRefresh: true,
    endpoint: freeProvidersMod.FREE_PROVIDER_SPECS.groq.endpoint,
    notePlaceholder: freeProvidersMod.FREE_PROVIDER_SPECS.groq.notePlaceholder
  })
]);

/** 已从模型供应商面板剥离、归还成员域管理的非直连 API 主体 */
const MIGRATED_MEMBER_IDS = Object.freeze(['workbuddy', 'gpt', 'metamuse']);
const MIGRATED_MEMBER_SET = new Set(MIGRATED_MEMBER_IDS);

/** 只读读取历史 provider-panel.json 中归属成员域的备注与模型名（避免旧数据丢失） */
function readLegacyMemberCardNotes(userDataDir) {
  const cfg = readConfig(userDataDir);
  const out = {};
  for (const id of MIGRATED_MEMBER_IDS) {
    const raw = cfg.cards && cfg.cards[id];
    if (raw && typeof raw === 'object') {
      out[id] = {
        model: String(raw.model || '').trim(),
        note: String(raw.note || '').trim(),
        contextLength: raw.contextLength || null
      };
    }
  }
  return out;
}

const PROVIDER_MAP = Object.freeze(Object.fromEntries(PROVIDER_DEFS.map(d => [d.id, d])));

function fileOf(userDataDir, name) {
  return path.join(String(userDataDir || ''), name);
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

function readJsonSafe(file, fallback) {
  if (!file || !fs.existsSync(file)) return fallback;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
    return raw;
  } catch (e) {
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  if (!file) return;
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

function normalizeThinkingEffort(raw, fallback) {
  const s = String(raw || '').trim().toLowerCase();
  if (THINKING_EFFORTS.includes(s)) return s;
  return THINKING_EFFORTS.includes(fallback) ? fallback : 'auto';
}

function normalizeContextLength(val) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(20000000, Math.round(n));
}

function normalizeOptionalCapHkd(val) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(50000, Math.round(n * 100) / 100);
}

function readConfig(userDataDir) {
  const raw = readJsonSafe(fileOf(userDataDir, CONFIG_FILE), { schemaVersion: 1, cards: {} });
  return {
    schemaVersion: 1,
    cards: (raw.cards && typeof raw.cards === 'object' && !Array.isArray(raw.cards)) ? raw.cards : {}
  };
}

function readSecrets(userDataDir) {
  const raw = readJsonSafe(fileOf(userDataDir, SECRETS_FILE), { schemaVersion: 1, keysEnc: {} });
  return {
    schemaVersion: 1,
    keysEnc: (raw.keysEnc && typeof raw.keysEnc === 'object' && !Array.isArray(raw.keysEnc)) ? raw.keysEnc : {}
  };
}

function readCache(userDataDir) {
  const raw = readJsonSafe(fileOf(userDataDir, CACHE_FILE), { schemaVersion: 1, lastRefreshedAt: 0, cards: {} });
  return {
    schemaVersion: 1,
    lastRefreshedAt: Number(raw.lastRefreshedAt) || 0,
    cards: (raw.cards && typeof raw.cards === 'object' && !Array.isArray(raw.cards)) ? raw.cards : {}
  };
}

function shouldRefresh(cache, now) {
  const ts = (cache && Number(cache.lastRefreshedAt)) || 0;
  if (!ts) return true;
  return ((now || Date.now()) - ts) >= REFRESH_TTL_MS;
}

/** 仅限主进程内部：读取非 Gemini 卡片的解密密钥 */
function getCardDecryptedKey(userDataDir, providerId, safeStorage) {
  if (providerId === 'gemini') {
    return executorGeminiMod.getDecryptedKey(userDataDir, safeStorage).apiKey;
  }
  const sec = readSecrets(userDataDir);
  const enc = sec.keysEnc[providerId];
  if (!enc || typeof enc !== 'string') return '';
  if (!isEncryptionAvailable(safeStorage)) return '';
  try {
    return String(safeStorage.decryptString(Buffer.from(enc, 'base64')) || '').trim();
  } catch (e) {
    return '';
  }
}

/** 解析 `agy models` 文本输出（TSV: id \t displayName） */
function parseAgyModels(stdout) {
  const text = String(stdout || '');
  const models = [];
  const seen = new Set();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^fetching\b/i.test(line)) continue;
    const parts = line.split('\t');
    const id = String(parts[0] || '').trim();
    if (!id || /\s/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const displayName = String(parts[1] || id).trim();
    const effortMatch = displayName.match(/\((none|low|medium|high|xhigh|max)\)/i);
    models.push({
      id,
      displayName,
      effortHint: effortMatch ? effortMatch[1].toLowerCase() : '',
      inputTokenLimit: null,
      outputTokenLimit: null,
      supportedGenerationMethods: [],
      deprecated: false,
      status: 'active'
    });
  }
  if (!models.length) {
    return {
      ok: false,
      models: [],
      gateStatus: GATE_STATUS.UNMEASURED,
      error: '未解析到有效的 agy models 条目'
    };
  }
  return {
    ok: true,
    models,
    gateStatus: GATE_STATUS.PASS,
    error: ''
  };
}

/**
 * 解析 `agy usage --json`（优先）或 TSV 文本输出。
 * 解析失败或无有效额度桶时一律返回 UNMEASURED，绝不猜测。
 */
function parseAgyUsage(stdout) {
  const text = String(stdout || '').trim();
  if (!text) {
    return {
      ok: false,
      groups: [],
      buckets: [],
      gateStatus: GATE_STATUS.UNMEASURED,
      error: 'agy usage 输出为空'
    };
  }

  // 1) JSON 解析（agy usage --json）
  try {
    const parsed = JSON.parse(text);
    const dataGroups = (parsed && parsed.command && parsed.command.data && Array.isArray(parsed.command.data.groups))
      ? parsed.command.data.groups
      : (parsed && Array.isArray(parsed.groups) ? parsed.groups : null);
    if (dataGroups) {
      const groups = [];
      const buckets = [];
      for (const g of dataGroups) {
        if (!g || typeof g !== 'object') continue;
        const gName = String(g.name || 'Default').trim();
        const gBuckets = [];
        for (const b of (Array.isArray(g.buckets) ? g.buckets : [])) {
          if (!b || typeof b !== 'object') continue;
          const frac = Number(b.remaining_fraction);
          const hasFrac = Number.isFinite(frac);
          const row = {
            id: String(b.id || `${gName}-${b.window || b.name || gBuckets.length}`).trim(),
            group: gName,
            name: String(b.name || b.window || 'Limit').trim(),
            window: String(b.window || '').trim(),
            remainingFraction: hasFrac ? Math.max(0, Math.min(1, frac)) : null,
            remainingPct: hasFrac ? Math.round(Math.max(0, Math.min(1, frac)) * 100) : null,
            resetTime: String(b.reset_time || '').trim(),
            description: String(b.description || '').trim()
          };
          gBuckets.push(row);
          buckets.push(row);
        }
        if (gBuckets.length) groups.push({ name: gName, buckets: gBuckets });
      }
      if (buckets.length) {
        return { ok: true, groups, buckets, gateStatus: GATE_STATUS.PASS, error: '' };
      }
    }
  } catch (e) { /* 回退 TSV 解析 */ }

  // 2) TSV 回退解析：Group \t Label \t 73% \t 2026-12-28T10:15:38Z
  const groupMap = new Map();
  const buckets = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes('\t')) continue;
    const cols = rawLine.split('\t').map(s => String(s || '').trim());
    if (cols.length < 3) continue;
    const pctMatch = cols[2].match(/^(\d+(?:\.\d+)?)\s*%$/);
    if (!pctMatch) continue;
    const pct = Math.max(0, Math.min(100, Math.round(Number(pctMatch[1]))));
    const row = {
      id: `${cols[0]}-${cols[1]}`.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
      group: cols[0],
      name: cols[1],
      window: /five|5h/i.test(cols[1]) ? '5h' : (/week/i.test(cols[1]) ? 'weekly' : ''),
      remainingFraction: Math.round((pct / 100) * 10000) / 10000,
      remainingPct: pct,
      resetTime: cols[3] || '',
      description: ''
    };
    buckets.push(row);
    if (!groupMap.has(row.group)) groupMap.set(row.group, []);
    groupMap.get(row.group).push(row);
  }
  if (!buckets.length) {
    return {
      ok: false,
      groups: [],
      buckets: [],
      gateStatus: GATE_STATUS.UNMEASURED,
      error: '无法解析 agy usage 输出，标记为 UNMEASURED'
    };
  }
  const groups = Array.from(groupMap.entries()).map(([name, bs]) => ({ name, buckets: bs }));
  return { ok: true, groups, buckets, gateStatus: GATE_STATUS.PASS, error: '' };
}

function resolveAgyBin(explicitBin) {
  if (explicitBin && String(explicitBin).trim()) return String(explicitBin).trim();
  if (process.env.AGY_BIN && String(process.env.AGY_BIN).trim()) return String(process.env.AGY_BIN).trim();
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const candidate = path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
    try { if (fs.existsSync(candidate)) return candidate; } catch (e) { /* ignore */ }
  }
  return process.platform === 'win32' ? 'agy.exe' : 'agy';
}

function defaultExecFile(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, {
      timeout: timeoutMs || CLI_TIMEOUT_MS,
      windowsHide: true,
      shell: false,
      maxBuffer: 2 * 1024 * 1024
    }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || err).trim();
        reject(new Error(msg || 'agy 执行失败'));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function mergeGeminiModelsWithDeprecated(freshActiveModels, previousModels, currentSelected) {
  const activeMap = new Map();
  for (const m of (Array.isArray(freshActiveModels) ? freshActiveModels : [])) {
    if (m && m.id) activeMap.set(m.id, m);
  }
  const out = Array.from(activeMap.values());
  const seen = new Set(activeMap.keys());

  const prevList = Array.isArray(previousModels) ? previousModels : [];
  for (const prev of prevList) {
    const pid = executorGeminiMod.normalizeModelId(prev && (prev.id || prev.name));
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    out.push(Object.assign({}, prev, {
      id: pid,
      deprecated: true,
      status: 'deprecated'
    }));
  }

  const selId = executorGeminiMod.normalizeModelId(currentSelected);
  if (selId && !seen.has(selId)) {
    out.push({
      id: selId,
      name: 'models/' + selId,
      displayName: selId + '（已下线）',
      description: '当前所选模型未出现在最新 /v1beta/models 在架列表中',
      inputTokenLimit: null,
      outputTokenLimit: null,
      supportedGenerationMethods: [],
      deprecated: true,
      status: 'deprecated'
    });
  }

  return out;
}

/** 聚合单张卡片的诚实门禁状态（FAIL > UNMEASURED > PASS） */
function computeCardGate(def, info) {
  const checks = [];
  if (def.id === 'gemini') {
    checks.push({
      id: 'models',
      label: '实时模型列表',
      status: info.modelsGateStatus || GATE_STATUS.UNMEASURED,
      reason: info.modelsGateReason || ''
    });
    // 官方额度无公开 API：始终 UNMEASURED
    checks.push({
      id: 'quota',
      label: '官方额度',
      status: GATE_STATUS.UNMEASURED,
      reason: 'Gemini API 无公开额度 API（当前为本地记账）'
    });
    checks.push({
      id: 'budget',
      label: '月上限检查',
      status: (info.budget && info.budget.capReached) ? GATE_STATUS.FAIL : GATE_STATUS.PASS,
      reason: (info.budget && info.budget.capReached)
        ? `已达月上限 HK$${info.budget.monthlyCapHkd}`
        : `未超月上限 HK$${(info.budget && info.budget.monthlyCapHkd) || executorGeminiMod.DEFAULT_MONTHLY_CAP_HKD}`
    });
    checks.push({
      id: 'ping',
      label: '连通测试',
      status: (info.lastPing && info.lastPing.gateStatus) || GATE_STATUS.UNMEASURED,
      reason: (info.lastPing && (info.lastPing.error || info.lastPing.status)) || '尚未执行 ping'
    });
  } else if (def.id === 'antigravity') {
    checks.push({
      id: 'models',
      label: 'agy models',
      status: info.modelsGateStatus || GATE_STATUS.UNMEASURED,
      reason: info.modelsGateReason || ''
    });
    checks.push({
      id: 'quota',
      label: 'agy usage',
      status: info.quotaGateStatus || GATE_STATUS.UNMEASURED,
      reason: info.quotaGateReason || ''
    });
    if (info.lastPing && info.lastPing.gateStatus) {
      checks.push({
        id: 'ping',
        label: 'CLI 探针',
        status: info.lastPing.gateStatus,
        reason: info.lastPing.error || info.lastPing.status || ''
      });
    }
  } else if (def.id === 'doubao') {
    checks.push({
      id: 'quota',
      label: '额度探测',
      status: GATE_STATUS.UNMEASURED,
      reason: '火山方舟无公开剩余额度 API（UNMEASURED，请在方舟控制台查看）'
    });
    checks.push({
      id: 'ping',
      label: '连通测试',
      status: (info.lastPing && info.lastPing.gateStatus) || GATE_STATUS.UNMEASURED,
      reason: (info.lastPing && (info.lastPing.error || info.lastPing.status)) || '尚未执行 ping'
    });
  } else if (freeProvidersMod.getSpec(def.id)) {
    const spec = freeProvidersMod.getSpec(def.id);
    if (spec.supportsLiveRefresh) {
      checks.push({
        id: 'models',
        label: '实时模型列表',
        status: info.modelsGateStatus || GATE_STATUS.UNMEASURED,
        reason: info.modelsGateReason || ''
      });
    }
    checks.push({
      id: 'quota',
      label: '额度探测',
      status: GATE_STATUS.UNMEASURED,
      reason: spec.assetSummary
    });
    checks.push({
      id: 'ping',
      label: '连通测试',
      status: (info.lastPing && info.lastPing.gateStatus) || GATE_STATUS.UNMEASURED,
      reason: (info.lastPing && (info.lastPing.error || info.lastPing.status)) || '尚未执行 ping'
    });
  } else {
    // WorkBuddy / GPT / Meta Muse：无公开额度 API，恒标 UNMEASURED
    checks.push({
      id: 'quota',
      label: '额度探测',
      status: GATE_STATUS.UNMEASURED,
      reason: '无公开额度 API（UNMEASURED，禁止猜额度）'
    });
  }
  return summarizeGates(checks);
}

function buildCardView(def, cfg, sec, cache, gemCfg, safeStorage, userDataDir, nowOverride) {
  const saved = (cfg.cards && cfg.cards[def.id]) || {};
  const cached = (cache.cards && cache.cards[def.id]) || {};
  let models = Array.isArray(cached.models) ? cached.models : [];
  const lastPing = cached.lastPing || null;

  let selectionMode = saved.selectionMode === 'manual' ? 'manual' : 'auto';
  let dailyDefaultModel = '';
  let freeQuotaSummary = '';
  let model = String(saved.model || '').trim();
  if (def.id === 'gemini') {
    model = executorGeminiMod.normalizeModelId(saved.model || gemCfg.model);
    if (!model) model = executorGeminiMod.pickDefaultFlashModel(models) || executorGeminiMod.DEFAULT_MODEL;
    selectionMode = 'manual';
  } else if (def.id === 'antigravity') {
    if (!model && models.length) model = models[0].id;
    selectionMode = 'manual';
  } else if (def.id === 'doubao') {
    models = executorArkMod.normalizeArkModelCatalog(saved.customModels);
    dailyDefaultModel = executorArkMod.DAILY_DEFAULT_ARK_MODEL;
    if (saved.selectionMode === 'manual' || saved.selectionMode === 'auto') {
      selectionMode = saved.selectionMode;
    } else {
      selectionMode = 'auto';
    }
    if (!model) model = dailyDefaultModel;
    freeQuotaSummary = `${models.length} 个语言模型 · 官方标称各 50 万免费 tokens（剩余额度请看方舟控制台）`;
  } else if (freeProvidersMod.getSpec(def.id)) {
    const spec = freeProvidersMod.getSpec(def.id);
    models = freeProvidersMod.normalizeCatalog(def.id, saved.customModels, cached.models);
    dailyDefaultModel = spec.defaultModel;
    if (saved.selectionMode === 'manual' || saved.selectionMode === 'auto') {
      selectionMode = saved.selectionMode;
    } else {
      selectionMode = 'auto';
    }
    if (!model) model = dailyDefaultModel;
    freeQuotaSummary = spec.assetSummary;
  } else {
    selectionMode = 'manual';
  }

  const activeModelObj = models.find(m => m && m.id === model) || null;
  const contextLength = activeModelObj && activeModelObj.inputTokenLimit
    ? activeModelObj.inputTokenLimit
    : normalizeContextLength(saved.contextLength);
  const outputTokenLimit = activeModelObj && activeModelObj.outputTokenLimit
    ? activeModelObj.outputTokenLimit
    : null;
  const thinkingEffort = normalizeThinkingEffort(saved.thinkingEffort, def.defaultThinkingEffort);
  const monthlyCapHkd = def.id === 'gemini'
    ? executorGeminiMod.clampCapHkd(gemCfg.monthlyCapHkd)
    : normalizeOptionalCapHkd(saved.monthlyCapHkd);

  const keyConfigured = def.id === 'gemini'
    ? Boolean(gemCfg.keyConfigured)
    : Boolean(sec.keysEnc && sec.keysEnc[def.id]);
  const envKeyPresent = def.id === 'gemini'
    ? Boolean(gemCfg.envKeyPresent)
    : (def.id === 'doubao'
      ? Boolean(executorArkMod.getEnvArkKey())
      : (freeProvidersMod.getSpec(def.id) ? Boolean(freeProvidersMod.getEnvKey(def.id)) : false));

  let localUsage = null;
  if ((def.id === 'doubao' || freeProvidersMod.getSpec(def.id)) && userDataDir) {
    try {
      const sum = modelsMod.usageSummary(userDataDir, nowOverride);
      const row = (sum && sum.monthlyByProvider && sum.monthlyByProvider[def.id]) || null;
      if (row) {
        localUsage = {
          month: sum.month || '',
          monthlyCalls: Number(row.calls) || 0,
          monthlyTokens: Number(row.tokens) || 0
        };
      }
    } catch (e) { /* ignore local usage read errors */ }
  }

  const hasActiveModels = models.some(m => m && m.deprecated !== true);
  const modelsGateStatus = def.kind === 'manual'
    ? GATE_STATUS.UNMEASURED
    : (cached.modelsGateStatus || (hasActiveModels ? GATE_STATUS.PASS : GATE_STATUS.UNMEASURED));
  const modelsGateReason = cached.modelsGateReason || (hasActiveModels ? `已缓存 ${models.length} 个模型` : '尚未拉取');

  const quota = cached.quota || null;
  const quotaGateStatus = def.id === 'antigravity'
    ? ((quota && Array.isArray(quota.buckets) && quota.buckets.length) ? GATE_STATUS.PASS : GATE_STATUS.UNMEASURED)
    : GATE_STATUS.UNMEASURED;
  const quotaGateReason = def.id === 'antigravity'
    ? (cached.quotaGateReason || (quotaGateStatus === GATE_STATUS.PASS ? '已通过 agy usage 实测' : '未获取或解析失败'))
    : '无公开额度 API（UNMEASURED）';

  const budget = def.id === 'gemini' ? gemCfg.budget : null;
  const gate = computeCardGate(def, {
    modelsGateStatus,
    modelsGateReason,
    quotaGateStatus,
    quotaGateReason,
    budget,
    lastPing
  });

  const cardObj = {
    id: def.id,
    name: def.name,
    kind: def.kind,
    modeLabel: def.modeLabel,
    quotaMode: def.quotaMode,
    supportsLiveRefresh: def.supportsLiveRefresh,
    endpoint: def.endpoint || (def.id === 'gemini' ? executorGeminiMod.DEFAULT_ENDPOINT : ''),
    notePlaceholder: def.notePlaceholder,
    model,
    models,
    selectionMode,
    dailyDefaultModel,
    freeQuotaSummary,
    contextLength,
    outputTokenLimit,
    thinkingEffort,
    quota,
    quotaGateStatus,
    quotaGateReason,
    budget,
    localUsage,
    monthlyCapHkd,
    creditsUsed: def.id === 'gemini' && budget ? budget.monthlySpentHkd : null,
    keyConfigured,
    envKeyPresent,
    encryptionAvailable: isEncryptionAvailable(safeStorage),
    note: String(saved.note || '').slice(0, 300),
    lastRefreshedAt: Number(cached.lastRefreshedAt) || 0,
    lastError: String(cached.lastError || ''),
    lastPing,
    gate,
    modelsGateStatus,
    modelsGateReason
  };
  cardObj.statusDimensions = statusDict.evaluateProvider3DStatus(cardObj);
  return cardObj;
}

/** 公开快照（绝不包含任何 API Key 或密文） */
function getPublicSnapshot(userDataDir, safeStorage, appDir, nowOverride) {
  const cfg = readConfig(userDataDir);
  const sec = readSecrets(userDataDir);
  const cache = readCache(userDataDir);
  const gemCfg = executorGeminiMod.getPublicConfig(userDataDir, safeStorage, nowOverride);
  const cards = PROVIDER_DEFS.map(def => buildCardView(def, cfg, sec, cache, gemCfg, safeStorage, userDataDir, nowOverride));
  return {
    schemaVersion: 1,
    refreshTtlMs: REFRESH_TTL_MS,
    lastRefreshedAt: cache.lastRefreshedAt || 0,
    thinkingEfforts: THINKING_EFFORTS.slice(),
    encryptionAvailable: isEncryptionAvailable(safeStorage),
    cards
  };
}

/** 保存单张卡片配置（Key 经 safeStorage 加密落盘，拒绝明文） */
function saveProviderCard(userDataDir, patch, safeStorage, appDir) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  const providerId = String(p.id || '').trim().toLowerCase();
  if (MIGRATED_MEMBER_SET.has(providerId)) {
    return { ok: false, migratedToMembers: true, error: `「${providerId}」已归属成员域，请在「成员管理」中维护` };
  }
  const def = PROVIDER_MAP[providerId];
  if (!def) return { ok: false, error: '未知的模型供应商：' + providerId };

  const cfg = readConfig(userDataDir);
  const cur = cfg.cards[providerId] || {};
  const next = Object.assign({}, cur);

  if (p.model !== undefined) {
    if (providerId === 'gemini') {
      next.model = executorGeminiMod.normalizeModelId(p.model);
    } else if (providerId === 'doubao') {
      const rawModel = String(p.model || '').trim();
      if (!rawModel) {
        next.model = '';
      } else {
        const norm = executorArkMod.normalizeArkModelId(rawModel);
        if (!norm) {
          return { ok: false, error: '模型/接入点 ID 仅允许字母、数字、点、冒号、下划线或连字符' };
        }
        next.model = norm;
      }
    } else if (freeProvidersMod.getSpec(providerId)) {
      const rawModel = String(p.model || '').trim();
      if (!rawModel) {
        next.model = '';
      } else {
        const norm = freeProvidersMod.normalizeModelId(rawModel);
        if (!norm) {
          return { ok: false, error: '模型 ID 仅允许字母、数字、斜杠、点、冒号、下划线或连字符' };
        }
        next.model = norm;
      }
    } else {
      next.model = String(p.model || '').trim().slice(0, 120);
    }
  }
  if (p.contextLength !== undefined) next.contextLength = normalizeContextLength(p.contextLength);
  if (p.thinkingEffort !== undefined) next.thinkingEffort = normalizeThinkingEffort(p.thinkingEffort, def.defaultThinkingEffort);
  if (p.monthlyCapHkd !== undefined) {
    next.monthlyCapHkd = providerId === 'gemini'
      ? executorGeminiMod.clampCapHkd(p.monthlyCapHkd)
      : normalizeOptionalCapHkd(p.monthlyCapHkd);
  }
  if (p.note !== undefined) next.note = String(p.note || '').trim().slice(0, 300);

  if (providerId === 'doubao') {
    if (p.selectionMode === 'auto' || p.selectionMode === 'manual') {
      next.selectionMode = p.selectionMode;
    }
    let catalog = executorArkMod.normalizeArkModelCatalog(
      Array.isArray(p.customModels) ? p.customModels : cur.customModels
    );
    if (p.endpointId !== undefined && next.model) {
      const epNorm = String(p.endpointId || '').trim() ? executorArkMod.normalizeArkModelId(p.endpointId) : '';
      if (String(p.endpointId || '').trim() && !epNorm) {
        return { ok: false, error: '推理接入点 ID 仅允许字母、数字、点、冒号、下划线或连字符' };
      }
      catalog = catalog.map(m => m.id === next.model ? Object.assign({}, m, { endpointId: epNorm }) : m);
    }
    if (Array.isArray(p.customModels) || p.endpointId !== undefined) {
      next.customModels = catalog;
    }
  } else if (freeProvidersMod.getSpec(providerId)) {
    if (p.selectionMode === 'auto' || p.selectionMode === 'manual') {
      next.selectionMode = p.selectionMode;
    }
    if (Array.isArray(p.customModels)) {
      next.customModels = freeProvidersMod.normalizeCatalog(providerId, p.customModels);
    }
  }

  if (providerId === 'gemini') {
    const gemPatch = {};
    if (p.model !== undefined) gemPatch.model = next.model;
    if (p.monthlyCapHkd !== undefined) gemPatch.monthlyCapHkd = next.monthlyCapHkd;
    if (p.clearKey === true) gemPatch.clearKey = true;
    else if (typeof p.apiKey === 'string' && p.apiKey.trim()) gemPatch.apiKey = p.apiKey.trim();
    if (p.enabled !== undefined) gemPatch.enabled = p.enabled !== false;
    const gr = executorGeminiMod.saveConfig(userDataDir, gemPatch, safeStorage, appDir);
    if (!gr.ok) return gr;
  } else {
    const sec = readSecrets(userDataDir);
    let secChanged = false;
    if (p.clearKey === true) {
      delete sec.keysEnc[providerId];
      secChanged = true;
    } else if (typeof p.apiKey === 'string' && p.apiKey.trim()) {
      if (!isEncryptionAvailable(safeStorage)) {
        return { ok: false, error: '当前环境 safeStorage 不可用，拒绝明文保存 API Key' };
      }
      sec.keysEnc[providerId] = safeStorage.encryptString(p.apiKey.trim()).toString('base64');
      secChanged = true;
    }
    if (secChanged) writeJsonAtomic(fileOf(userDataDir, SECRETS_FILE), sec);
  }

  cfg.cards[providerId] = next;
  writeJsonAtomic(fileOf(userDataDir, CONFIG_FILE), cfg);
  if (providerId === 'doubao') {
    const catalog = executorArkMod.normalizeArkModelCatalog(next.customModels);
    executorArkMod.syncModelsRegistry(userDataDir, appDir, {
      model: next.model || executorArkMod.DAILY_DEFAULT_ARK_MODEL,
      catalogIds: catalog.map(m => m.id),
      enabled: true
    });
  } else if (freeProvidersMod.getSpec(providerId)) {
    const spec = freeProvidersMod.getSpec(providerId);
    const catalog = freeProvidersMod.normalizeCatalog(providerId, next.customModels);
    freeProvidersMod.syncModelsRegistry(userDataDir, appDir, providerId, {
      model: next.model || spec.defaultModel,
      catalogIds: catalog.map(m => m.id),
      enabled: true
    });
  }
  const snapshot = getPublicSnapshot(userDataDir, safeStorage, appDir);
  return {
    ok: true,
    card: snapshot.cards.find(c => c.id === providerId),
    snapshot
  };
}

async function refreshGemini(options) {
  const o = options || {};
  const userDataDir = o.userDataDir || '';
  const safeStorage = o.safeStorage || null;
  const appDir = o.appDir || '';
  const now = o.nowOverride || Date.now();
  const cfg = readConfig(userDataDir);
  const cache = readCache(userDataDir);
  const prevEntry = cache.cards.gemini || {};
  const dec = executorGeminiMod.getDecryptedKey(userDataDir, safeStorage);
  const apiKey = dec.apiKey || String(process.env.GEMINI_API_KEY || '').trim();
  const selectedModel = executorGeminiMod.normalizeModelId((cfg.cards.gemini && cfg.cards.gemini.model) || dec.model);

  if (!apiKey) {
    cache.cards.gemini = Object.assign({}, prevEntry, {
      modelsGateStatus: Array.isArray(prevEntry.models) && prevEntry.models.some(m => !m.deprecated)
        ? GATE_STATUS.PASS : GATE_STATUS.UNMEASURED,
      modelsGateReason: '尚未配置 Gemini API Key，未发起实时刷新',
      lastCheckedAt: now,
      lastError: dec.decryptError || '尚未配置 Gemini API Key'
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), cache);
    return { ok: false, status: '未配置密钥', gateStatus: GATE_STATUS.UNMEASURED, error: cache.cards.gemini.lastError };
  }

  const res = await executorGeminiMod.fetchGeminiModels({
    apiKey,
    fetchFn: o.fetchGeminiModelsFn,
    timeoutMs: o.timeoutMs
  });

  if (res.ok) {
    const merged = mergeGeminiModelsWithDeprecated(res.models, prevEntry.models, selectedModel);
    const chosenModel = (selectedModel && res.models.some(m => m.id === selectedModel && !m.deprecated))
      ? selectedModel
      : (res.defaultFlash || executorGeminiMod.pickDefaultFlashModel(res.models) || selectedModel || executorGeminiMod.DEFAULT_MODEL);

    cache.cards.gemini = Object.assign({}, prevEntry, {
      models: merged,
      modelsGateStatus: res.models.length ? GATE_STATUS.PASS : GATE_STATUS.UNMEASURED,
      modelsGateReason: `实时拉取 ${res.models.length} 个 generateContent 模型` +
        (merged.length > res.models.length ? `（${merged.length - res.models.length} 个已下线标灰）` : ''),
      lastRefreshedAt: now,
      lastCheckedAt: now,
      lastError: ''
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), cache);

    if ((!selectedModel || (selectedModel === executorGeminiMod.DEFAULT_MODEL && !res.models.some(m => m.id === selectedModel && !m.deprecated))) && chosenModel) {
      cfg.cards.gemini = Object.assign({}, cfg.cards.gemini || {}, { model: chosenModel });
      writeJsonAtomic(fileOf(userDataDir, CONFIG_FILE), cfg);
    }
    executorGeminiMod.syncModelsRegistry(userDataDir, appDir, {
      enabled: dec.enabled !== false,
      model: chosenModel || ''
    }, merged);

    return { ok: true, status: '已刷新', gateStatus: cache.cards.gemini.modelsGateStatus, count: res.models.length, defaultFlash: chosenModel };
  }

  cache.cards.gemini = Object.assign({}, prevEntry, {
    modelsGateStatus: res.gateStatus || GATE_STATUS.FAIL,
    modelsGateReason: res.error || res.status || '刷新失败',
    lastCheckedAt: now,
    lastError: scrubSecrets(res.error || res.status || '刷新失败', [apiKey])
  });
  writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), cache);
  return { ok: false, status: res.status || '刷新失败', gateStatus: res.gateStatus || GATE_STATUS.FAIL, error: cache.cards.gemini.lastError };
}

async function refreshAntigravity(options) {
  const o = options || {};
  const userDataDir = o.userDataDir || '';
  const now = o.nowOverride || Date.now();
  const execFn = typeof o.execFileFn === 'function' ? o.execFileFn : defaultExecFile;
  const bin = resolveAgyBin(o.agyBin);
  const cache = readCache(userDataDir);
  const prevEntry = cache.cards.antigravity || {};
  const nextEntry = Object.assign({}, prevEntry, { lastCheckedAt: now });
  const errors = [];

  try {
    const mr = await execFn(bin, ['models'], o.timeoutMs || CLI_TIMEOUT_MS);
    const parsedModels = parseAgyModels(mr.stdout);
    if (parsedModels.ok) {
      nextEntry.models = parsedModels.models;
      nextEntry.modelsGateStatus = GATE_STATUS.PASS;
      nextEntry.modelsGateReason = `已解析 ${parsedModels.models.length} 个模型`;
      nextEntry.lastRefreshedAt = now;
    } else {
      nextEntry.modelsGateStatus = GATE_STATUS.UNMEASURED;
      nextEntry.modelsGateReason = parsedModels.error;
      errors.push(parsedModels.error);
    }
  } catch (err) {
    const msg = String((err && err.message) || err).slice(0, 200);
    nextEntry.modelsGateStatus = GATE_STATUS.UNMEASURED;
    nextEntry.modelsGateReason = 'agy models 执行失败：' + msg;
    errors.push('agy models: ' + msg);
  }

  try {
    let ur = null;
    try {
      ur = await execFn(bin, ['usage', '--json'], o.timeoutMs || CLI_TIMEOUT_MS);
    } catch (eJson) {
      ur = await execFn(bin, ['usage'], o.timeoutMs || CLI_TIMEOUT_MS);
    }
    const parsedUsage = parseAgyUsage(ur.stdout);
    if (parsedUsage.ok) {
      nextEntry.quota = { groups: parsedUsage.groups, buckets: parsedUsage.buckets, fetchedAt: now };
      nextEntry.quotaGateStatus = GATE_STATUS.PASS;
      nextEntry.quotaGateReason = `已解析 ${parsedUsage.buckets.length} 项额度`;
      nextEntry.lastRefreshedAt = now;
    } else {
      nextEntry.quota = null;
      nextEntry.quotaGateStatus = GATE_STATUS.UNMEASURED;
      nextEntry.quotaGateReason = parsedUsage.error;
      errors.push(parsedUsage.error);
    }
  } catch (err) {
    const msg = String((err && err.message) || err).slice(0, 200);
    nextEntry.quota = null;
    nextEntry.quotaGateStatus = GATE_STATUS.UNMEASURED;
    nextEntry.quotaGateReason = 'agy usage 执行失败：' + msg;
    errors.push('agy usage: ' + msg);
  }

  nextEntry.lastError = errors.join('；').slice(0, 280);
  cache.cards.antigravity = nextEntry;
  writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), cache);

  const ok = nextEntry.modelsGateStatus === GATE_STATUS.PASS || nextEntry.quotaGateStatus === GATE_STATUS.PASS;
  return {
    ok,
    status: ok ? (errors.length ? '部分刷新' : '已刷新') : '未测（UNMEASURED）',
    gateStatus: (nextEntry.modelsGateStatus === GATE_STATUS.PASS && nextEntry.quotaGateStatus === GATE_STATUS.PASS)
      ? GATE_STATUS.PASS : GATE_STATUS.UNMEASURED,
    error: nextEntry.lastError
  };
}

async function refreshFreeProvider(options, providerId) {
  const o = options || {};
  const spec = freeProvidersMod.getSpec(providerId);
  if (!spec || !spec.supportsLiveRefresh) {
    return {
      ok: false,
      status: '未测（UNMEASURED）',
      gateStatus: GATE_STATUS.UNMEASURED,
      error: '该服务商无公开实时模型列表 API，仅支持手动维护'
    };
  }
  const userDataDir = o.userDataDir || '';
  const safeStorage = o.safeStorage || null;
  const appDir = o.appDir || '';
  const now = o.nowOverride || Date.now();
  const cache = readCache(userDataDir);
  const prevEntry = cache.cards[providerId] || {};
  const apiKey = getCardDecryptedKey(userDataDir, providerId, safeStorage) || freeProvidersMod.getEnvKey(providerId);
  if (!apiKey) {
    cache.cards[providerId] = Object.assign({}, prevEntry, {
      modelsGateStatus: GATE_STATUS.UNMEASURED,
      modelsGateReason: `尚未配置 ${spec.name} API Key，未发起实时刷新`,
      lastCheckedAt: now,
      lastError: `尚未配置 ${spec.name} API Key`
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), cache);
    return { ok: false, status: '未配置密钥', gateStatus: GATE_STATUS.UNMEASURED, error: cache.cards[providerId].lastError };
  }
  const res = await freeProvidersMod.fetchOpenAiCompatibleModels({
    providerId,
    apiKey,
    requestFn: o.requestFn || o.fetchFreeModelsFn,
    timeoutMs: o.timeoutMs
  });
  if (res.ok) {
    cache.cards[providerId] = Object.assign({}, prevEntry, {
      models: res.models,
      modelsGateStatus: res.gateStatus,
      modelsGateReason: `实时拉取 ${res.models.length} 个模型`,
      lastRefreshedAt: now,
      lastCheckedAt: now,
      lastError: ''
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), cache);
    const cfg = readConfig(userDataDir);
    const curModel = (cfg.cards[providerId] && cfg.cards[providerId].model) || spec.defaultModel;
    freeProvidersMod.syncModelsRegistry(userDataDir, appDir, providerId, {
      model: curModel,
      catalogIds: res.models.map(m => m.id),
      enabled: true
    });
    return { ok: true, status: '已刷新', gateStatus: res.gateStatus, count: res.models.length };
  }
  cache.cards[providerId] = Object.assign({}, prevEntry, {
    modelsGateStatus: res.gateStatus || GATE_STATUS.FAIL,
    modelsGateReason: res.error || res.status || '刷新失败',
    lastCheckedAt: now,
    lastError: scrubSecrets(res.error || res.status || '刷新失败', [apiKey])
  });
  writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), cache);
  return { ok: false, status: res.status || '刷新失败', gateStatus: res.gateStatus || GATE_STATUS.FAIL, error: cache.cards[providerId].lastError };
}

async function refreshAll(options) {
  const o = options || {};
  const userDataDir = o.userDataDir || '';
  const safeStorage = o.safeStorage || null;
  const appDir = o.appDir || '';
  const targetId = o.providerId ? String(o.providerId).trim().toLowerCase() : '';
  const now = o.nowOverride || Date.now();
  const results = {};

  if (!targetId || targetId === 'gemini') {
    results.gemini = await refreshGemini(o);
  }
  if (!targetId || targetId === 'antigravity') {
    results.antigravity = await refreshAntigravity(o);
  }
  if (!targetId || targetId === 'amd') {
    if (targetId === 'amd' || getCardDecryptedKey(userDataDir, 'amd', safeStorage) || freeProvidersMod.getEnvKey('amd')) {
      results.amd = await refreshFreeProvider(o, 'amd');
    }
  }
  if (!targetId || targetId === 'groq') {
    if (targetId === 'groq' || getCardDecryptedKey(userDataDir, 'groq', safeStorage) || freeProvidersMod.getEnvKey('groq')) {
      results.groq = await refreshFreeProvider(o, 'groq');
    }
  }
  if (targetId && !results[targetId]) {
    results[targetId] = {
      ok: false,
      status: '未测（UNMEASURED）',
      gateStatus: GATE_STATUS.UNMEASURED,
      error: '该程序无公开额度或模型列表 API，仅支持手动维护'
    };
  }

  const cache = readCache(userDataDir);
  if (!targetId) {
    cache.lastRefreshedAt = now;
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), cache);
  }

  return {
    ok: true,
    results,
    snapshot: getPublicSnapshot(userDataDir, safeStorage, appDir, now)
  };
}

async function pingProvider(options) {
  const o = options || {};
  const userDataDir = o.userDataDir || '';
  const safeStorage = o.safeStorage || null;
  const appDir = o.appDir || '';
  const providerId = String(o.providerId || '').trim().toLowerCase();
  if (MIGRATED_MEMBER_SET.has(providerId)) {
    return {
      ok: false,
      migratedToMembers: true,
      gateStatus: GATE_STATUS.UNMEASURED,
      error: `「${providerId}」已归属成员域，无模型供应商直连探针`
    };
  }
  const def = PROVIDER_MAP[providerId];
  if (!def) return { ok: false, error: '未知的模型供应商：' + providerId };

  if (providerId === 'gemini') {
    const cache = readCache(userDataDir);
    const cachedModels = (cache.cards.gemini && Array.isArray(cache.cards.gemini.models))
      ? cache.cards.gemini.models : [];
    const r = await executorGeminiMod.runMinimalTest({
      userDataDir,
      safeStorage,
      appDir,
      modelOverride: o.modelOverride,
      cachedModels,
      fetchModelsFn: o.fetchGeminiModelsFn,
      requestFn: o.requestFn,
      nowOverride: o.nowOverride
    });
    const nextCache = readCache(userDataDir);
    nextCache.cards.gemini = Object.assign({}, nextCache.cards.gemini || {}, {
      lastPing: {
        ok: Boolean(r.ok),
        status: r.status || (r.ok ? '可用' : '失败'),
        gateStatus: r.gateStatus || (r.ok ? GATE_STATUS.PASS : GATE_STATUS.FAIL),
        latencyMs: Number(r.latencyMs) || 0,
        model: r.model || '',
        error: r.error || '',
        at: o.nowOverride || Date.now()
      }
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), nextCache);
    if (freeProvidersMod.getSpec(providerId)) {
    const spec = freeProvidersMod.getSpec(providerId);
    const cfg = readConfig(userDataDir);
    const savedCard = cfg.cards[providerId] || {};
    const apiKey = getCardDecryptedKey(userDataDir, providerId, safeStorage);
    const r = await freeProvidersMod.runMinimalTest({
      providerId,
      userDataDir,
      safeStorage,
      appDir,
      apiKey,
      modelOverride: o.modelOverride !== undefined ? String(o.modelOverride || '').trim() : (savedCard.model || spec.defaultModel),
      savedModel: savedCard.model || spec.defaultModel,
      requestFn: o.requestFn,
      nowOverride: o.nowOverride
    });
    const nextCache = readCache(userDataDir);
    nextCache.cards[providerId] = Object.assign({}, nextCache.cards[providerId] || {}, {
      lastPing: {
        ok: Boolean(r.ok),
        status: r.status || (r.ok ? '可用' : '未通过'),
        gateStatus: r.gateStatus || (r.ok ? GATE_STATUS.PASS : GATE_STATUS.FAIL),
        latencyMs: Number(r.latencyMs) || 0,
        model: r.model || '',
        error: r.error || '',
        at: o.nowOverride || Date.now()
      }
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), nextCache);
    const snapshot = getPublicSnapshot(userDataDir, safeStorage, appDir, o.nowOverride);
    return Object.assign({}, r, { snapshot, card: snapshot.cards.find(c => c.id === providerId) });
  }

  const snapshot = getPublicSnapshot(userDataDir, safeStorage, appDir, o.nowOverride);
    return Object.assign({}, r, { snapshot, card: snapshot.cards.find(c => c.id === 'gemini') });
  }

  if (providerId === 'antigravity') {
    const t0 = Date.now();
    const r = await refreshAntigravity(o);
    const latencyMs = Date.now() - t0;
    const nextCache = readCache(userDataDir);
    nextCache.cards.antigravity = Object.assign({}, nextCache.cards.antigravity || {}, {
      lastPing: {
        ok: Boolean(r.ok),
        status: r.status,
        gateStatus: r.gateStatus,
        latencyMs,
        error: r.error || '',
        at: o.nowOverride || Date.now()
      }
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), nextCache);
    if (freeProvidersMod.getSpec(providerId)) {
    const spec = freeProvidersMod.getSpec(providerId);
    const cfg = readConfig(userDataDir);
    const savedCard = cfg.cards[providerId] || {};
    const apiKey = getCardDecryptedKey(userDataDir, providerId, safeStorage);
    const r = await freeProvidersMod.runMinimalTest({
      providerId,
      userDataDir,
      safeStorage,
      appDir,
      apiKey,
      modelOverride: o.modelOverride !== undefined ? String(o.modelOverride || '').trim() : (savedCard.model || spec.defaultModel),
      savedModel: savedCard.model || spec.defaultModel,
      requestFn: o.requestFn,
      nowOverride: o.nowOverride
    });
    const nextCache = readCache(userDataDir);
    nextCache.cards[providerId] = Object.assign({}, nextCache.cards[providerId] || {}, {
      lastPing: {
        ok: Boolean(r.ok),
        status: r.status || (r.ok ? '可用' : '未通过'),
        gateStatus: r.gateStatus || (r.ok ? GATE_STATUS.PASS : GATE_STATUS.FAIL),
        latencyMs: Number(r.latencyMs) || 0,
        model: r.model || '',
        error: r.error || '',
        at: o.nowOverride || Date.now()
      }
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), nextCache);
    const snapshot = getPublicSnapshot(userDataDir, safeStorage, appDir, o.nowOverride);
    return Object.assign({}, r, { snapshot, card: snapshot.cards.find(c => c.id === providerId) });
  }

  const snapshot = getPublicSnapshot(userDataDir, safeStorage, appDir, o.nowOverride);
    return {
      ok: Boolean(r.ok),
      status: r.status,
      gateStatus: r.gateStatus,
      latencyMs,
      error: r.error || '',
      snapshot,
      card: snapshot.cards.find(c => c.id === 'antigravity')
    };
  }

  if (providerId === 'doubao') {
    const cfg = readConfig(userDataDir);
    const savedCard = cfg.cards.doubao || {};
    const savedModel = savedCard.model || '';
    const catalog = executorArkMod.normalizeArkModelCatalog(savedCard.customModels);
    const rawTarget = o.modelOverride !== undefined ? String(o.modelOverride || '').trim() : savedModel;
    const resolved = rawTarget
      ? executorArkMod.resolveEffectiveArkModel(catalog, rawTarget)
      : { effectiveModel: '' };
    const apiKey = getCardDecryptedKey(userDataDir, 'doubao', safeStorage);
    const r = await executorArkMod.runMinimalTest({
      userDataDir,
      safeStorage,
      appDir,
      apiKey,
      modelOverride: resolved.effectiveModel,
      savedModel: '',
      requestFn: o.requestFn,
      nowOverride: o.nowOverride
    });
    const nextCache = readCache(userDataDir);
    nextCache.cards.doubao = Object.assign({}, nextCache.cards.doubao || {}, {
      lastPing: {
        ok: Boolean(r.ok),
        status: r.status || (r.ok ? '可用' : '未通过'),
        gateStatus: r.gateStatus || (r.ok ? GATE_STATUS.PASS : GATE_STATUS.FAIL),
        latencyMs: Number(r.latencyMs) || 0,
        model: r.model || '',
        error: r.error || '',
        at: o.nowOverride || Date.now()
      }
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), nextCache);
    if (freeProvidersMod.getSpec(providerId)) {
    const spec = freeProvidersMod.getSpec(providerId);
    const cfg = readConfig(userDataDir);
    const savedCard = cfg.cards[providerId] || {};
    const apiKey = getCardDecryptedKey(userDataDir, providerId, safeStorage);
    const r = await freeProvidersMod.runMinimalTest({
      providerId,
      userDataDir,
      safeStorage,
      appDir,
      apiKey,
      modelOverride: o.modelOverride !== undefined ? String(o.modelOverride || '').trim() : (savedCard.model || spec.defaultModel),
      savedModel: savedCard.model || spec.defaultModel,
      requestFn: o.requestFn,
      nowOverride: o.nowOverride
    });
    const nextCache = readCache(userDataDir);
    nextCache.cards[providerId] = Object.assign({}, nextCache.cards[providerId] || {}, {
      lastPing: {
        ok: Boolean(r.ok),
        status: r.status || (r.ok ? '可用' : '未通过'),
        gateStatus: r.gateStatus || (r.ok ? GATE_STATUS.PASS : GATE_STATUS.FAIL),
        latencyMs: Number(r.latencyMs) || 0,
        model: r.model || '',
        error: r.error || '',
        at: o.nowOverride || Date.now()
      }
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), nextCache);
    const snapshot = getPublicSnapshot(userDataDir, safeStorage, appDir, o.nowOverride);
    return Object.assign({}, r, { snapshot, card: snapshot.cards.find(c => c.id === providerId) });
  }

  const snapshot = getPublicSnapshot(userDataDir, safeStorage, appDir, o.nowOverride);
    return Object.assign({}, r, { snapshot, card: snapshot.cards.find(c => c.id === 'doubao') });
  }

  if (freeProvidersMod.getSpec(providerId)) {
    const spec = freeProvidersMod.getSpec(providerId);
    const cfg = readConfig(userDataDir);
    const savedCard = cfg.cards[providerId] || {};
    const apiKey = getCardDecryptedKey(userDataDir, providerId, safeStorage);
    const r = await freeProvidersMod.runMinimalTest({
      providerId,
      userDataDir,
      safeStorage,
      appDir,
      apiKey,
      modelOverride: o.modelOverride !== undefined ? String(o.modelOverride || '').trim() : (savedCard.model || spec.defaultModel),
      savedModel: savedCard.model || spec.defaultModel,
      requestFn: o.requestFn,
      nowOverride: o.nowOverride
    });
    const nextCache = readCache(userDataDir);
    nextCache.cards[providerId] = Object.assign({}, nextCache.cards[providerId] || {}, {
      lastPing: {
        ok: Boolean(r.ok),
        status: r.status || (r.ok ? '可用' : '未通过'),
        gateStatus: r.gateStatus || (r.ok ? GATE_STATUS.PASS : GATE_STATUS.FAIL),
        latencyMs: Number(r.latencyMs) || 0,
        model: r.model || '',
        error: r.error || '',
        at: o.nowOverride || Date.now()
      }
    });
    writeJsonAtomic(fileOf(userDataDir, CACHE_FILE), nextCache);
    const snapshot = getPublicSnapshot(userDataDir, safeStorage, appDir, o.nowOverride);
    return Object.assign({}, r, { snapshot, card: snapshot.cards.find(c => c.id === providerId) });
  }

  const snapshot = getPublicSnapshot(userDataDir, safeStorage, appDir, o.nowOverride);
  return {
    ok: false,
    status: '未测（UNMEASURED）',
    gateStatus: GATE_STATUS.UNMEASURED,
    error: '该程序无公开额度或探针 API，禁止猜额度；仅支持手动填写模型名与思考强度',
    snapshot,
    card: snapshot.cards.find(c => c.id === providerId)
  };
}

/** 启动与每 6 小时自动刷新缓存（不阻塞主界面，timer.unref() 不阻碍退出） */
function startPeriodicRefresh(options) {
  const o = options || {};
  const userDataDir = o.userDataDir || '';
  const intervalMs = Number(o.intervalMs) > 0 ? Number(o.intervalMs) : REFRESH_TTL_MS;
  let stopped = false;

  const runTick = force => {
    if (stopped) return;
    const cache = readCache(userDataDir);
    if (!force && !shouldRefresh(cache)) return;
    refreshAll(o).then(res => {
      if (typeof o.onRefreshed === 'function') o.onRefreshed(res);
    }).catch(() => { /* 刷新异常已在卡片 lastError 中记录 */ });
  };

  if (o.runImmediately !== false) {
    setTimeout(() => runTick(false), Number(o.initialDelayMs) || 800).unref();
  }
  const timer = setInterval(() => runTick(true), intervalMs);
  if (timer && typeof timer.unref === 'function') timer.unref();

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    }
  };
}

function selectModelForTask(task, card, options) {
  const c = (card && typeof card === 'object') ? card : {};
  if (c.id === 'doubao') {
    return executorArkMod.selectArkModelForTask(task, c, options);
  }
  if (freeProvidersMod.getSpec(c.id)) {
    return freeProvidersMod.selectModelForProvider(c.id, task, c, options);
  }
  const ov = options && options.manualModel ? String(options.manualModel).trim() : '';
  const model = ov || String(c.model || '').trim();
  return {
    model,
    catalogId: model,
    displayName: model,
    family: c.name || c.id || '',
    purpose: '',
    endpointId: '',
    freeQuotaTokens: 0,
    mode: ov ? 'manual' : 'manual',
    overridden: Boolean(ov),
    reason: ov ? `人工手动指定模型：${ov}` : `使用卡片配置模型：${model || '未指定'}`,
    candidates: Array.isArray(c.models) ? c.models.map(m => ({ id: m.id, displayName: m.displayName || m.id, family: c.name || '', purpose: m.description || '' })) : []
  };
}

module.exports = {
  CONFIG_FILE,
  SECRETS_FILE,
  CACHE_FILE,
  REFRESH_TTL_MS,
  THINKING_EFFORTS,
  PROVIDER_DEFS,
  MIGRATED_MEMBER_IDS,
  readLegacyMemberCardNotes,
  shouldRefresh,
  parseAgyModels,
  parseAgyUsage,
  getCardDecryptedKey,
  getPublicSnapshot,
  saveProviderCard,
  selectModelForTask,
  refreshGemini,
  refreshAntigravity,
  refreshAll,
  pingProvider,
  startPeriodicRefresh
};

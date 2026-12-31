// Model Provider 适配层（AI Farm 2.0 阶段 6）
//
// 职责：
//   1. 统一管理模型服务商注册表（provider / model_id / base_url / api_key_ref / 超时 / 重试 / 用量）。
//   2. 业务逻辑只传 providerId，不得写死模型名；模型从配置 defaultModel 或调用参数读取。
//   3. 密钥只存环境变量名（apiKeyEnv），本模块在运行时读取 process.env，绝不落盘、绝不进日志。
//   4. 探针（probe）与调用（call）产生真实状态：未配置密钥 / 密钥无效 / 连接失败 / 限流 / 可用。
//   5. Token 用量与调用日志写入 data/model-usage.json（JSON Lines），供成本统计。
//   6. Function Calling：模型返回的 tool_calls 原样上报给调度中心，由调度中心做权限检查后
//      决定是否执行——本层不自动执行任何工具。
//
// 兼容协议：所有 provider 使用 OpenAI Chat Completions 兼容请求体
// （GLM / DeepSeek / OpenAI / Gemini OpenAI 兼容端点均适用）。
'use strict';

const https = require('https');
const http = require('http');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const { readJSON, writeJSON } = require('./config');
const { validateApiUrl, validateApiKeyEnv, validateProviderHost, isLoopbackHost } = require('./net-guard');
const { classifyModelProbe } = require('./honest-status');

function isLocalNoAuthAllowed(p) {
  if (!p || p.allowLocalHttp !== true) return false;
  if (String(p.apiKeyEnv || '').trim()) return false;
  try {
    return isLoopbackHost(new URL(String(p.baseUrl || '')).hostname);
  } catch (e) {
    return false;
  }
}

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB

const DEFAULT_FILE = path.join(__dirname, '..', '..', 'config', 'models.default.json');

// ---------- 注册表 ----------

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeProvider(raw) {
  const p = raw || {};
  return {
    id: String(p.id || '').trim(),
    name: p.name || '',
    baseUrl: String(p.baseUrl || '').trim(),
    apiFormat: String(p.apiFormat || '').trim().toLowerCase() === 'responses' ? 'responses'
      : (/\/responses\/?$/i.test(String(p.baseUrl || '').trim()) ? 'responses' : 'chat-completions'),
    apiKeyEnv: String(p.apiKeyEnv || '').trim(),   // 环境变量名（不是密钥本身）
    allowLocalHttp: p.allowLocalHttp === true,
    allowCustomHost: p.allowCustomHost === true,
    defaultModel: String(p.defaultModel || '').trim(),
    models: Array.isArray(p.models) ? p.models.map(String) : [],
    capabilities: Array.isArray(p.capabilities) ? p.capabilities.map(String) : [],
    timeoutMs: clampNum(p.timeoutMs, 1000, 300000, 60000),
    retry: {
      maxAttempts: p.retry ? clampNum(p.retry.maxAttempts, 1, 5, 1) : 1,
      backoffMs: p.retry ? clampNum(p.retry.backoffMs, 0, 30000, 500) : 500
    },
    usageTracking: p.usageTracking !== false,
    enabled: p.enabled === true,
    tier: ['cheap', 'main', 'review'].includes(String(p.tier || '').toLowerCase())
      ? String(p.tier).toLowerCase() : '',
    pricing: {
      inputPer1M: p.pricing && Number.isFinite(Number(p.pricing.inputPer1M)) ? Math.max(0, Number(p.pricing.inputPer1M)) : 0,
      outputPer1M: p.pricing && Number.isFinite(Number(p.pricing.outputPer1M)) ? Math.max(0, Number(p.pricing.outputPer1M)) : 0
    },
    note: p.note || ''
  };
}

function normalizeRegistry(raw) {
  const r = raw || {};
  const list = Array.isArray(r.providers) ? r.providers : [];
  const tiers = (r.tiers && typeof r.tiers === 'object') ? {
    cheap: Array.isArray(r.tiers.cheap) ? r.tiers.cheap : [],
    main: Array.isArray(r.tiers.main) ? r.tiers.main : [],
    review: Array.isArray(r.tiers.review) ? r.tiers.review : []
  } : { cheap: [], main: [], review: [] };
  return { schemaVersion: r.schemaVersion || 1, tiers, providers: list.map(normalizeProvider) };
}

/** 载入注册表：用户数据目录 models.json 优先，否则用默认配置 */
function loadModels(userDataDir, appDir) {
  const userFile = path.join(userDataDir, 'models.json');
  const user = readJSON(userFile, null);
  // 注意：providers 为空数组也是有效的用户配置（用户主动删除了全部服务商），
  // 不能因为为空就回退到默认配置，否则删除操作在重启后会失效。
  if (user && Array.isArray(user.providers)) {
    return { registry: normalizeRegistry(user), file: userFile, source: 'user' };
  }
  const defPath = appDir ? path.join(appDir, 'config', 'models.default.json') : DEFAULT_FILE;
  const def = readJSON(defPath, null);
  return { registry: normalizeRegistry(def || { providers: [] }), file: defPath, source: 'default' };
}

/** 校验自定义模型服务商配置；返回 { ok, errors[] }（不发起网络请求） */
function validateProvider(raw) {
  const p = normalizeProvider(raw);
  const errors = [];
  if (!p.id) errors.push('服务商 ID 不能为空');
  else if (!/^[a-z][a-z0-9_-]{1,31}$/.test(p.id)) errors.push('服务商 ID 需以小写字母开头，仅含小写字母、数字、下划线或连字符（2-32 位）');
  if (!p.name) errors.push('服务商名称不能为空');
  if (!p.baseUrl) errors.push('接口地址不能为空');
  else {
    const uv = validateApiUrl(p.baseUrl, { allowLocalHttp: p.allowLocalHttp === true, requireLocalOptIn: true });
    if (!uv.ok) errors.push(uv.error);
  }
  if (!p.defaultModel) errors.push('默认模型不能为空');
  if (p.apiKeyEnv) {
    const ev = validateApiKeyEnv(p.apiKeyEnv, p.id);
    if (!ev.ok) errors.push(ev.error);
  }
  if (p.baseUrl) {
    const hv = validateProviderHost(p.baseUrl, p.id, p.apiKeyEnv, { allowCustomHost: p.allowCustomHost === true });
    if (!hv.ok) errors.push(hv.error);
  }
  if (!Number.isFinite(p.timeoutMs) || p.timeoutMs < 1000 || p.timeoutMs > 300000) errors.push('超时时间需在 1000–300000 ms 之间');
  return { ok: errors.length === 0, errors };
}

function saveModels(userDataDir, registry) {
  const userFile = path.join(userDataDir, 'models.json');
  writeJSON(userFile, normalizeRegistry(registry));
  return userFile;
}

function findProvider(registry, id) {
  const list = (registry && registry.providers) || [];
  return list.find(p => p.id === id) || null;
}

// ---------- 密钥 ----------

/** 读取环境变量中的密钥；返回 { present, value }，value 绝不写入任何日志或返回给渲染层 */
function apiKeyOf(provider) {
  const name = (provider && provider.apiKeyEnv) || '';
  if (!name) return { present: false, value: '', env: '' };
  const v = String(process.env[name] || '').trim();
  return { present: !!v, value: v, env: name };
}

/** 对外展示用的密钥状态（不含密钥本身） */
function keyStatusOf(provider) {
  const k = apiKeyOf(provider);
  return { env: k.env, present: k.present };
}

// ---------- 用量记录 ----------

function usageFile(userDataDir) {
  return path.join(userDataDir, 'model-usage.json');
}

function appendUsage(userDataDir, entry) {
  try {
    const f = usageFile(userDataDir);
    const dir = path.dirname(f);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(f, JSON.stringify(entry) + '\n', 'utf8');
  } catch (e) { /* 记录失败不影响主流程 */ }
}

function readUsage(userDataDir, limit) {
  try {
    const f = usageFile(userDataDir);
    if (!fs.existsSync(f)) return [];
    const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    const out = [];
    for (const line of lines) {
      try { out.push(JSON.parse(line)); } catch (e) { /* 跳过损坏行 */ }
    }
    return typeof limit === 'number' ? out.slice(-limit) : out;
  } catch (e) {
    return [];
  }
}

function usageSummary(userDataDir, nowOverride) {
  const all = readUsage(userDataDir);
  const byProvider = {};
  const byMember = {};
  const monthlyTokensByMember = {};
  const monthlyByProvider = {};
  const monthlyByTier = {};
  const now = nowOverride ? new Date(nowOverride) : new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  let totalTokens = 0, calls = 0, failures = 0;
  let monthlyCalls = 0, monthlyTotalTokens = 0, monthlyEstimatedCostUsd = 0;
  for (const e of all) {
    calls++;
    const tokens = Number.isFinite(e.totalTokens)
      ? e.totalTokens
      : ((e.promptTokens || 0) + (e.completionTokens || 0));
    const cost = Number.isFinite(Number(e.estimatedCostUsd)) ? Number(e.estimatedCostUsd) : 0;
    const tier = e.tier || '';
    totalTokens += tokens;
    if (!e.ok) failures++;
    const k = e.providerId || '(unknown)';
    byProvider[k] = byProvider[k] || { calls: 0, tokens: 0, failures: 0, estimatedCostUsd: 0, lastAt: null };
    byProvider[k].calls++;
    byProvider[k].tokens += tokens;
    byProvider[k].estimatedCostUsd = Math.round((byProvider[k].estimatedCostUsd + cost) * 1e6) / 1e6;
    if (!e.ok) byProvider[k].failures++;
    byProvider[k].lastAt = e.ts;
    if ((e.ts || 0) >= monthStart) {
      monthlyCalls++;
      monthlyTotalTokens += tokens;
      monthlyEstimatedCostUsd = Math.round((monthlyEstimatedCostUsd + cost) * 1e6) / 1e6;
      const mp = monthlyByProvider[k] = monthlyByProvider[k] || { calls: 0, tokens: 0, failures: 0, estimatedCostUsd: 0, lastAt: null };
      mp.calls++;
      mp.tokens += tokens;
      mp.estimatedCostUsd = Math.round((mp.estimatedCostUsd + cost) * 1e6) / 1e6;
      if (!e.ok) mp.failures++;
      mp.lastAt = e.ts;
      if (tier) {
        const mt = monthlyByTier[tier] = monthlyByTier[tier] || { calls: 0, tokens: 0, failures: 0, estimatedCostUsd: 0 };
        mt.calls++;
        mt.tokens += tokens;
        mt.estimatedCostUsd = Math.round((mt.estimatedCostUsd + cost) * 1e6) / 1e6;
        if (!e.ok) mt.failures++;
      }
    }
    if (e.member) {
      const bm = byMember[e.member] = byMember[e.member] || { calls: 0, tokens: 0, failures: 0, lastAt: null };
      bm.calls++;
      bm.tokens += tokens;
      if (!e.ok) bm.failures++;
      bm.lastAt = e.ts;
      if (e.ok && (e.ts || 0) >= monthStart) {
        monthlyTokensByMember[e.member] = (monthlyTokensByMember[e.member] || 0) + tokens;
      }
    }
  }
  return {
    calls, totalTokens, failures,
    byProvider, byMember, monthlyTokensByMember,
    month, monthlyCalls, monthlyTotalTokens, monthlyEstimatedCostUsd,
    monthlyByProvider, monthlyByTier,
    since: all.length ? all[0].ts : null
  };
}

// ---------- HTTP（Node 内置，无第三方依赖） ----------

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

function scrubKeyText(text, secretVal) {
  let out = String(text == null ? '' : text);
  const s = String(secretVal || '').trim();
  if (s.length >= 4 && out.includes(s)) out = out.split(s).join('[REDACTED]');
  return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
}

function postJson(url, headers, body, timeoutMs, signal, allowLocalHttp) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      return reject(new Error('请求已中止'));
    }
    const uv = validateApiUrl(url, { allowLocalHttp: allowLocalHttp === true, requireLocalOptIn: true });
    if (!uv.ok) return reject(new Error(uv.error));
    let u = null;
    try { u = new URL(uv.url); } catch (e) { return reject(new Error('baseUrl 无效')); }
    const data = Buffer.from(JSON.stringify(body), 'utf8');
    const effTimeout = clampNum(timeoutMs, 1000, 300000, 60000);
    const proxyUrl = (u.protocol === 'https:' && !isLoopbackHost(u.hostname)) ? getProxyUrl() : null;

    function sendDirectOrTunneled(reqOpts, tunnelSocket, onSettled) {
      let onAbort = null;
      const lib = u.protocol === 'http:' ? http : https;
      const req = lib.request(reqOpts, res => {
        const chunks = [];
        let total = 0;
        let tooBig = false;
        res.on('data', c => {
          if (tooBig) return;
          total += c.length;
          if (total > MAX_RESPONSE_BYTES) {
            tooBig = true;
            req.destroy(new Error('响应体超过大小上限'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
          if (tooBig) return;
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* 保留原始文本 */ }
          onSettled(null, { status: res.statusCode, json: json, text: text });
        });
      });
      if (signal) {
        onAbort = () => {
          req.destroy(new Error('请求已中止'));
          if (tunnelSocket) { try { tunnelSocket.destroy(); } catch (e) { /* ignore */ } }
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      req.on('timeout', () => { req.destroy(new Error('请求超时')); });
      req.on('error', err => {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        if (tunnelSocket) { try { tunnelSocket.destroy(); } catch (e) { /* ignore */ } }
        onSettled(err);
      });
      req.write(data);
      req.end();
    }

    if (!proxyUrl) {
      sendDirectOrTunneled({
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        method: 'POST',
        headers: Object.assign({
          'Content-Type': 'application/json',
          'Content-Length': data.length
        }, headers),
        timeout: effTimeout
      }, null, (err, res) => (err ? reject(err) : resolve(res)));
      return;
    }

    const targetPort = Number(u.port) || 443;
    const proxyClient = proxyUrl.protocol === 'https:' ? https : http;
    let settled = false;
    let onProxyAbort = null;
    const finishOnce = (err, res) => {
      if (settled) return;
      settled = true;
      if (signal && onProxyAbort) signal.removeEventListener('abort', onProxyAbort);
      if (err) reject(err);
      else resolve(res);
    };
    const proxyReq = proxyClient.request({
      host: proxyUrl.hostname,
      port: Number(proxyUrl.port) || (proxyUrl.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: `${u.hostname}:${targetPort}`,
      headers: { Host: `${u.hostname}:${targetPort}` }
    });
    if (signal) {
      onProxyAbort = () => { proxyReq.destroy(new Error('请求已中止')); };
      signal.addEventListener('abort', onProxyAbort, { once: true });
    }
    proxyReq.setTimeout(effTimeout, () => {
      proxyReq.destroy(new Error('代理连接超时'));
    });
    proxyReq.on('error', err => finishOnce(err));
    proxyReq.on('connect', (res, socket) => {
      if (signal && signal.aborted) {
        socket.destroy();
        finishOnce(new Error('请求已中止'));
        return;
      }
      if (res.statusCode !== 200) {
        socket.destroy();
        finishOnce(new Error(`代理 CONNECT 失败：HTTP ${res.statusCode}`));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: u.hostname });
      tlsSocket.once('error', err => finishOnce(err));
      const agent = new https.Agent({ keepAlive: false });
      agent.createConnection = () => tlsSocket;
      sendDirectOrTunneled({
        hostname: u.hostname,
        port: targetPort,
        path: u.pathname + u.search,
        method: 'POST',
        headers: Object.assign({
          'Content-Type': 'application/json',
          'Content-Length': data.length
        }, headers),
        timeout: effTimeout,
        agent
      }, tlsSocket, finishOnce);
    });
    proxyReq.end();
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** 从 OpenAI 兼容响应提取文本与工具调用 */
function extractCompletion(json) {
  const choice = json && json.choices && json.choices[0];
  if (!choice) return { content: '', toolCalls: [], finishReason: '' };
  const msg = choice.message || {};
  const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls.map(t => ({
    id: t.id || '',
    type: t.type || 'function',
    name: t.function && t.function.name || '',
    arguments: t.function && t.function.arguments || ''
  })) : [];
  return {
    content: typeof msg.content === 'string' ? msg.content : (Array.isArray(msg.content) ? msg.content.map(c => c.text || '').join('') : ''),
    toolCalls,
    finishReason: choice.finish_reason || ''
  };
}

function isResponsesProvider(p) {
  if (!p) return false;
  return p.apiFormat === 'responses' || /\/responses\/?$/i.test(String(p.baseUrl || '').trim());
}

/** 构造 OpenAI Responses API 请求体（Adaption Labs 等使用） */
function buildResponsesBody(messages, model, opts) {
  const o = opts || {};
  const list = Array.isArray(messages) ? messages : [];
  const instrParts = [];
  const input = [];
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const role = String(m.role || 'user').trim().toLowerCase();
    const content = typeof m.content === 'string' ? m.content
      : (Array.isArray(m.content) ? m.content.map(c => (c && c.text) || '').join('') : '');
    if (!content) continue;
    if (role === 'system' || role === 'developer') {
      instrParts.push(content);
    } else {
      input.push({ role: role === 'assistant' ? 'assistant' : 'user', content });
    }
  }
  const body = {
    model,
    input: input.length ? input : [{ role: 'user', content: '' }]
  };
  if (instrParts.length) body.instructions = instrParts.join('\n\n');
  if (Number.isFinite(o.temperature)) body.temperature = o.temperature;
  if (Number.isFinite(o.maxTokens)) body.max_output_tokens = o.maxTokens;
  if (o.tools && Array.isArray(o.tools) && o.tools.length) body.tools = o.tools;
  return body;
}

/** 从 OpenAI Responses API 响应提取文本与 function_call（不自动执行任何工具） */
function extractResponsesCompletion(json) {
  if (!json || typeof json !== 'object') return { content: '', toolCalls: [], finishReason: '' };
  const textParts = [];
  if (typeof json.output_text === 'string' && json.output_text) {
    textParts.push(json.output_text);
  }
  const toolCalls = [];
  const output = Array.isArray(json.output) ? json.output : [];
  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'function_call') {
      toolCalls.push({
        id: item.call_id || item.id || '',
        type: 'function',
        name: item.name || '',
        arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {})
      });
    } else if (!textParts.length && item.type === 'message' && Array.isArray(item.content)) {
      for (const c of item.content) {
        if (c && (c.type === 'output_text' || c.type === 'text') && typeof c.text === 'string') {
          textParts.push(c.text);
        }
      }
    }
  }
  return {
    content: textParts.join(''),
    toolCalls,
    finishReason: String(json.status || json.stop_reason || '')
  };
}

function extractUsage(json) {
  const u = (json && json.usage) || {};
  const promptTokens = Number.isFinite(u.prompt_tokens) ? u.prompt_tokens
    : (Number.isFinite(u.input_tokens) ? u.input_tokens : null);
  const completionTokens = Number.isFinite(u.completion_tokens) ? u.completion_tokens
    : (Number.isFinite(u.output_tokens) ? u.output_tokens : null);
  const totalTokens = Number.isFinite(u.total_tokens) ? u.total_tokens
    : ((promptTokens !== null && completionTokens !== null) ? (promptTokens + completionTokens) : null);
  return { promptTokens, completionTokens, totalTokens };
}

/** HTTP 状态 → 中文状态（探针 / 调用共用） */
function statusFromHttp(code) {
  if (code === 401 || code === 403) return '密钥无效';
  if (code === 429) return '限流';
  if (code >= 500) return '服务端错误（' + code + '）';
  return 'HTTP ' + code;
}

// ---------- 探针 ----------

/**
 * 真实探测模型服务可用性。
 * 发送最小 chat 请求（max_tokens=1）验证：密钥存在性 → 网络 → 鉴权 → 服务可用。
 * 返回 { status, detail, at, latencyMs }；状态必为以下之一：
 *   未配置密钥 / 密钥无效 / 连接失败 / 限流 / 服务端错误（xxx）/ 可用 / HTTP xxx
 */
async function probeProvider(provider, userDataDir) {
  const p = provider;
  const at = Date.now();
  const ev = validateApiKeyEnv(p.apiKeyEnv, p.id);
  if (!ev.ok) {
    return { status: '配置不安全', gateStatus: 'FAIL', detail: ev.error, at, latencyMs: 0 };
  }
  const uv = validateApiUrl(p.baseUrl, { allowLocalHttp: p.allowLocalHttp === true, requireLocalOptIn: true });
  if (!uv.ok) {
    return { status: '配置不安全', gateStatus: 'FAIL', detail: uv.error, at, latencyMs: 0 };
  }
  const hv = validateProviderHost(p.baseUrl, p.id, p.apiKeyEnv, { allowCustomHost: p.allowCustomHost === true });
  if (!hv.ok) {
    return { status: '配置不安全', gateStatus: 'FAIL', detail: hv.error, at, latencyMs: 0 };
  }
  const key = apiKeyOf(p);
  const noAuthLocal = !key.present && isLocalNoAuthAllowed(p);
  if (!key.present && !noAuthLocal) {
    // 无密钥也留下审计记录（不发起网络请求）
    appendUsage(userDataDir, { ts: at, providerId: p.id, model: (p.defaultModel || '') + '（探针）', ok: false, latencyMs: 0, error: '未配置密钥' });
    return { status: '未配置密钥', gateStatus: 'UNMEASURED', detail: key.env ? ('请设置环境变量 ' + key.env) : '缺少 apiKeyEnv 配置', at, latencyMs: 0 };
  }
  const headers = noAuthLocal ? {} : { Authorization: 'Bearer ' + key.value };
  const t0 = Date.now();
  try {
    const probeBody = isResponsesProvider(p)
      ? buildResponsesBody([{ role: 'user', content: 'ping' }], p.defaultModel, { maxTokens: 16 })
      : { model: p.defaultModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false };
    const r = await postJson(p.baseUrl, headers, probeBody, p.timeoutMs, null, p.allowLocalHttp === true);
    const latencyMs = Date.now() - t0;
    const ok = r.status >= 200 && r.status < 300;
    const status = ok ? '可用' : statusFromHttp(r.status);
    const gateStatus = ok ? 'PASS' : (r.status === 429 ? 'UNMEASURED' : 'FAIL');
    appendUsage(userDataDir, { ts: at, providerId: p.id, model: p.defaultModel + '（探针）', ok: ok, latencyMs: latencyMs, error: ok ? '' : status });
    return { status: status, gateStatus: gateStatus, detail: ok ? '' : scrubKeyText((r.json && r.json.error && r.json.error.message) || r.text || '', key.value).slice(0, 200), at: at, latencyMs: latencyMs };
  } catch (e) {
    appendUsage(userDataDir, { ts: at, providerId: p.id, model: p.defaultModel + '（探针）', ok: false, latencyMs: Date.now() - t0, error: '连接失败' });
    return { status: '连接失败', gateStatus: 'FAIL', detail: scrubKeyText(e.message || e, key.value).slice(0, 200), at: at, latencyMs: Date.now() - t0 };
  }
}

// ---------- 调用 ----------

/**
 * 统一模型调用。
 * 参数：{ providerId, messages, tools?, temperature?, maxTokens?, modelOverride?, responseFormat? }
 * 返回：{ ok, content, toolCalls, finishReason, usage, providerId, model, latencyMs, error, status }
 * 说明：
 *   - tools 原样透传（OpenAI 格式）；返回的 toolCalls 仅上报，不自动执行。
 *   - 重试按 provider.retry 执行；网络错误与 5xx 重试，401/403/429 不重试。
 */
async function callModel(registry, userDataDir, params) {
  const p = findProvider(registry, params.providerId);
  if (!p) return { ok: false, error: '未登记的模型服务商：' + params.providerId, status: '未登记' };
  if (!p.enabled) {
    appendUsage(userDataDir, { ts: Date.now(), providerId: p.id, model: p.defaultModel || '', ok: false, latencyMs: 0, error: '未启用' });
    return { ok: false, error: '该模型服务商未启用（enabled=false）', status: '未启用', providerId: p.id };
  }
  const ev = validateApiKeyEnv(p.apiKeyEnv, p.id);
  if (!ev.ok) {
    return { ok: false, error: ev.error, status: '配置不安全', providerId: p.id };
  }
  const uv = validateApiUrl(p.baseUrl, { allowLocalHttp: p.allowLocalHttp === true, requireLocalOptIn: true });
  if (!uv.ok) {
    return { ok: false, error: uv.error, status: '配置不安全', providerId: p.id };
  }
  const hv = validateProviderHost(p.baseUrl, p.id, p.apiKeyEnv, { allowCustomHost: p.allowCustomHost === true });
  if (!hv.ok) {
    return { ok: false, error: hv.error, status: '配置不安全', providerId: p.id };
  }
  const key = apiKeyOf(p);
  const noAuthLocal = !key.present && isLocalNoAuthAllowed(p);
  if (!key.present && !noAuthLocal) {
    appendUsage(userDataDir, { ts: Date.now(), providerId: p.id, model: p.defaultModel || '', ok: false, latencyMs: 0, error: '未配置密钥' });
    return { ok: false, error: key.env ? ('未配置密钥：请设置环境变量 ' + key.env) : '未配置密钥', status: '未配置密钥', providerId: p.id };
  }
  const authHeaders = noAuthLocal ? {} : { Authorization: 'Bearer ' + key.value };
  const model = params.modelOverride || p.defaultModel;
  if (!model) return { ok: false, error: '未指定模型（defaultModel 为空）', status: '未配置', providerId: p.id };

  const useResponses = isResponsesProvider(p);
  const body = useResponses
    ? buildResponsesBody(params.messages, model, {
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      tools: (params.tools && Array.isArray(p.capabilities) && p.capabilities.includes('function-calling')) ? params.tools : undefined
    })
    : {
      model: model,
      messages: Array.isArray(params.messages) ? params.messages : [],
      stream: false
    };
  if (!useResponses) {
    if (Number.isFinite(params.temperature)) body.temperature = params.temperature;
    if (Number.isFinite(params.maxTokens)) body.max_tokens = params.maxTokens;
    // Function Calling 仅在服务商声明支持时透传；返回的 tool_calls 由调度中心做权限检查后决定是否执行
    if (params.tools && Array.isArray(p.capabilities) && p.capabilities.includes('function-calling')) body.tools = params.tools;
    if (params.responseFormat) body.response_format = params.responseFormat;
  }

  const maxAttempts = clampNum(p.retry && p.retry.maxAttempts, 1, 5, 1);
  const backoffMs = clampNum(p.retry && p.retry.backoffMs, 0, 30000, 500);
  const timeoutMs = clampNum(p.timeoutMs, 1000, 300000, 60000);
  let lastError = '';
  let lastStatus = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (params.signal && params.signal.aborted) {
      return { ok: false, aborted: true, providerId: p.id, model: model, error: '请求已中止', status: '已中止' };
    }
    const t0 = Date.now();
    try {
      const r = await postJson(p.baseUrl, authHeaders, body, timeoutMs, params.signal, p.allowLocalHttp === true);
      const latencyMs = Date.now() - t0;
      if (r.status >= 200 && r.status < 300) {
        const ext = useResponses ? extractResponsesCompletion(r.json) : extractCompletion(r.json);
        const usage = extractUsage(r.json);
        const pr = p.pricing || {};
        const inRate = Number(pr.inputPer1M) || 0;
        const outRate = Number(pr.outputPer1M) || 0;
        const estimatedCostUsd = (inRate > 0 || outRate > 0)
          ? Math.round(((usage.promptTokens / 1e6) * inRate + (usage.completionTokens / 1e6) * outRate) * 1e6) / 1e6
          : 0;
        appendUsage(userDataDir, { ts: Date.now(), providerId: p.id, model: model, ok: true, latencyMs: latencyMs,
          member: params.member || '',
          taskId: params.taskId || '',
          tier: params.tier || p.tier || '',
          promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
          estimatedCostUsd: estimatedCostUsd,
          toolCalls: ext.toolCalls.length, error: ''
        });
        return Object.assign({
          ok: true, providerId: p.id, providerName: p.name, model: model, latencyMs: latencyMs, status: '可用',
          content: ext.content, toolCalls: ext.toolCalls, finishReason: ext.finishReason, usage: usage,
          estimatedCostUsd: estimatedCostUsd
        });
      }
      lastStatus = statusFromHttp(r.status);
      lastError = scrubKeyText((r.json && r.json.error && r.json.error.message) || r.text || lastStatus, key.value).slice(0, 300);
      appendUsage(userDataDir, { ts: Date.now(), providerId: p.id, model: model, ok: false, latencyMs: latencyMs, member: params.member || '', error: lastStatus });
      // 401/403/429/4xx 不重试
      if (r.status < 500) break;
    } catch (e) {
      lastStatus = '连接失败';
      lastError = scrubKeyText(e.message || e, key.value).slice(0, 300);
      appendUsage(userDataDir, { ts: Date.now(), providerId: p.id, model: model, ok: false, latencyMs: Date.now() - t0, member: params.member || '', error: lastStatus });
    }
    if (attempt < maxAttempts && backoffMs > 0) await sleep(backoffMs * attempt);
  }
  return { ok: false, providerId: p.id, model: model, error: lastError || lastStatus, status: lastStatus || '连接失败' };
}

/** Provider 对外视图（不含任何密钥信息） */
function providerView(p, probe) {
  const key = keyStatusOf(p);
  return {
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    apiFormat: isResponsesProvider(p) ? 'responses' : 'chat-completions',
    apiKeyEnv: key.env,
    apiKeyPresent: key.present,
    allowLocalHttp: p.allowLocalHttp === true,
    allowCustomHost: p.allowCustomHost === true,
    defaultModel: p.defaultModel,
    models: p.models,
    capabilities: p.capabilities,
    timeoutMs: p.timeoutMs,
    retry: p.retry,
    usageTracking: p.usageTracking,
    enabled: p.enabled,
    modelStatus: probe ? probe.status : ((key.present || isLocalNoAuthAllowed(p)) ? '未探测' : '未配置密钥'),
    gateStatus: probe ? (probe.gateStatus || classifyModelProbe(probe).status) : 'UNMEASURED',
    probeAt: probe ? probe.at : null,
    probeDetail: probe ? probe.detail : '',
    note: p.note
  };
}

module.exports = {
  loadModels, saveModels, findProvider, normalizeRegistry, normalizeProvider, validateProvider,
  apiKeyOf, keyStatusOf,
  appendUsage, readUsage, usageSummary, usageFile,
  probeProvider, callModel, providerView,
  buildResponsesBody, extractResponsesCompletion, isResponsesProvider,
  extractCompletion, extractUsage, statusFromHttp
};

// 云端队列面板核心模块：safeStorage 加密配置存取、日志脱敏与只读状态查询
//
// 安全边界：
//   1. 管理员令牌与执行器令牌分开保存，均经 Electron safeStorage 加密后写入 userData/cloud-panel.json（mode 0600）；
//   2. safeStorage 不可用时拒绝写入令牌，绝不降级明文落盘；
//   3. 对渲染进程只返回配置状态（已配置/未配置）与服务器 URL，绝不返回令牌或密文；
//   4. 只读状态查询仅发 GET 请求（/healthz、/api/tasks、/api/usage），出错如实回报，不伪造数据。
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const netGuard = require('./net-guard');

const CONFIG_FILE = 'cloud-panel.json';
const DEFAULT_SERVER_URL = 'https://farm.dannyhsu.top';
const LOCAL_SCREEN_STATE_FILE = 'executor-screen-state.json';
const MAX_SCREENSHOT_BYTES = 512000;
const SAFE_SCREEN_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MIN_REFRESH_SEC = 15;
const MAX_REFRESH_SEC = 300;
const DEFAULT_REFRESH_SEC = 30;
const VALID_HANDLERS = new Set(['default', 'echo']);

function configPathOf(userDataDir) {
  return path.join(String(userDataDir || ''), CONFIG_FILE);
}

function isEncryptionAvailable(safeStorage) {
  try {
    return !!(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable() === true &&
      typeof safeStorage.encryptString === 'function' &&
      typeof safeStorage.decryptString === 'function');
  } catch (e) {
    return false;
  }
}

function readRawConfig(userDataDir) {
  const file = configPathOf(userDataDir);
  if (!fs.existsSync(file)) {
    return {
      version: 1,
      serverUrl: '',
      adminTokenEnc: '',
      executorTokenEnc: '',
      handlerMode: 'default',
      autoClaim: false,
      autoRefresh: false,
      refreshIntervalSec: DEFAULT_REFRESH_SEC
    };
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      version: 1,
      serverUrl: '',
      adminTokenEnc: '',
      executorTokenEnc: '',
      handlerMode: 'default',
      autoClaim: false,
      autoRefresh: false,
      refreshIntervalSec: DEFAULT_REFRESH_SEC
    };
  }
  return {
    version: 1,
    serverUrl: String(raw.serverUrl || '').trim(),
    adminTokenEnc: typeof raw.adminTokenEnc === 'string' ? raw.adminTokenEnc : '',
    executorTokenEnc: typeof raw.executorTokenEnc === 'string' ? raw.executorTokenEnc : '',
    handlerMode: VALID_HANDLERS.has(raw.handlerMode) ? raw.handlerMode : 'default',
    autoClaim: raw.autoClaim === true,
    autoRefresh: raw.autoRefresh === true,
    refreshIntervalSec: clampRefreshSec(raw.refreshIntervalSec)
  };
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

function clampRefreshSec(val) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return DEFAULT_REFRESH_SEC;
  return Math.max(MIN_REFRESH_SEC, Math.min(MAX_REFRESH_SEC, n));
}

function isLoopbackUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return netGuard.isLoopbackHost(u.hostname);
  } catch (e) {
    return false;
  }
}

function resolveEffectiveHandlerMode(serverUrl, rawHandlerMode) {
  const mode = VALID_HANDLERS.has(rawHandlerMode) ? rawHandlerMode : 'default';
  if (mode === 'echo' && serverUrl && !isLoopbackUrl(serverUrl)) {
    return { handlerMode: 'default', coercedFromEcho: true };
  }
  return { handlerMode: mode, coercedFromEcho: false };
}

function validateServerUrl(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/\/+$/, '');
  if (!s) return { ok: true, url: '' };
  const v = netGuard.validateApiUrl(s, { allowLocalHttp: true, requireLocalOptIn: false });
  if (!v.ok) return { ok: false, error: '服务器 URL 无效：' + v.error };
  return { ok: true, url: String(v.url || s).replace(/\/+$/, '') };
}

/** 清洗日志或错误信息中的令牌与 Bearer 凭据 */
function scrubSecrets(text, secrets) {
  let out = String(text == null ? '' : text);
  if (Array.isArray(secrets)) {
    for (const sec of secrets) {
      const s = String(sec || '').trim();
      if (s.length >= 4 && out.includes(s)) {
        out = out.split(s).join('[REDACTED]');
      }
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  return out;
}

/** 对渲染进程安全暴露的配置视图（不含任何令牌或密文） */
function getPublicConfig(userDataDir, safeStorage) {
  let raw;
  try {
    raw = readRawConfig(userDataDir);
  } catch (e) {
    raw = {
      serverUrl: '',
      adminTokenEnc: '',
      executorTokenEnc: '',
      handlerMode: 'default',
      autoClaim: false,
      autoRefresh: false,
      refreshIntervalSec: DEFAULT_REFRESH_SEC
    };
  }
  const eff = resolveEffectiveHandlerMode(raw.serverUrl || '', raw.handlerMode);
  return {
    serverUrl: raw.serverUrl || '',
    adminTokenConfigured: Boolean(raw.adminTokenEnc),
    executorTokenConfigured: Boolean(raw.executorTokenEnc),
    handlerMode: eff.handlerMode,
    coercedFromEcho: eff.coercedFromEcho,
    autoClaim: raw.autoClaim === true,
    autoRefresh: raw.autoRefresh === true,
    refreshIntervalSec: clampRefreshSec(raw.refreshIntervalSec),
    encryptionAvailable: isEncryptionAvailable(safeStorage)
  };
}

/** 仅限主进程内部调用：解密管理员与执行器令牌 */
function getDecryptedSecrets(userDataDir, safeStorage) {
  const raw = readRawConfig(userDataDir);
  const encOk = isEncryptionAvailable(safeStorage);
  let adminToken = '';
  let executorToken = '';
  let decryptError = '';

  if (encOk) {
    if (raw.adminTokenEnc) {
      try { adminToken = safeStorage.decryptString(Buffer.from(raw.adminTokenEnc, 'base64')); }
      catch (e) { decryptError = '管理员令牌解密失败，请重新配置'; }
    }
    if (raw.executorTokenEnc) {
      try { executorToken = safeStorage.decryptString(Buffer.from(raw.executorTokenEnc, 'base64')); }
      catch (e) { decryptError = decryptError || '执行器令牌解密失败，请重新配置'; }
    }
  } else if (raw.adminTokenEnc || raw.executorTokenEnc) {
    decryptError = '系统安全加密（safeStorage）当前不可用，无法解密已保存的令牌';
  }

  const eff = resolveEffectiveHandlerMode(raw.serverUrl || '', raw.handlerMode);
  return {
    serverUrl: raw.serverUrl || '',
    handlerMode: eff.handlerMode,
    coercedFromEcho: eff.coercedFromEcho,
    autoClaim: raw.autoClaim === true,
    adminToken: String(adminToken || '').trim(),
    executorToken: String(executorToken || '').trim(),
    decryptError
  };
}

/** 保存云端配置：新令牌必须经 safeStorage 加密落盘，绝不写明文 */
function saveConfig(userDataDir, patch, safeStorage) {
  const p = patch || {};
  let current;
  try {
    current = readRawConfig(userDataDir);
  } catch (e) {
    current = {
      version: 1, serverUrl: '', adminTokenEnc: '', executorTokenEnc: '',
      handlerMode: 'default', autoClaim: false, autoRefresh: false, refreshIntervalSec: DEFAULT_REFRESH_SEC
    };
  }

  const next = Object.assign({}, current, { version: 1 });
  if (p.serverUrl !== undefined) {
    const uv = validateServerUrl(p.serverUrl);
    if (!uv.ok) return { ok: false, error: uv.error };
    next.serverUrl = uv.url;
  }
  if (p.handlerMode !== undefined) {
    const mode = String(p.handlerMode || '').trim();
    if (!VALID_HANDLERS.has(mode)) {
      return { ok: false, error: '执行器 handler 模式仅允许 default 或 echo' };
    }
    next.handlerMode = mode;
  }
  if (next.handlerMode === 'echo' && next.serverUrl && !isLoopbackUrl(next.serverUrl)) {
    if (p.handlerMode === 'echo') {
      return { ok: false, error: '禁止对远端云端队列保存 echo 模式（防假完成），请使用 default 真执行通道' };
    }
    next.handlerMode = 'default';
  }
  if (p.autoClaim !== undefined) {
    next.autoClaim = p.autoClaim === true;
  }
  if (p.autoRefresh !== undefined) {
    next.autoRefresh = p.autoRefresh === true;
  }
  if (p.refreshIntervalSec !== undefined) {
    next.refreshIntervalSec = clampRefreshSec(p.refreshIntervalSec);
  }

  if (p.clearAdminToken === true) {
    next.adminTokenEnc = '';
  } else if (p.adminToken !== undefined && String(p.adminToken).trim() !== '') {
    if (!isEncryptionAvailable(safeStorage)) {
      return { ok: false, error: '系统安全加密（safeStorage）不可用，已拒绝保存令牌（禁止明文落盘）' };
    }
    const tok = String(p.adminToken).trim();
    if (tok.length < 8) {
      return { ok: false, error: '管理员令牌长度过短' };
    }
    next.adminTokenEnc = safeStorage.encryptString(tok).toString('base64');
  }

  if (p.clearExecutorToken === true) {
    next.executorTokenEnc = '';
  } else if (p.executorToken !== undefined && String(p.executorToken).trim() !== '') {
    if (!isEncryptionAvailable(safeStorage)) {
      return { ok: false, error: '系统安全加密（safeStorage）不可用，已拒绝保存令牌（禁止明文落盘）' };
    }
    const tok = String(p.executorToken).trim();
    if (tok.length < 8) {
      return { ok: false, error: '执行器令牌长度过短' };
    }
    next.executorTokenEnc = safeStorage.encryptString(tok).toString('base64');
  }

  try {
    writeRawConfigAtomic(userDataDir, next);
  } catch (err) {
    return { ok: false, error: '保存云端配置失败：' + scrubSecrets((err && err.message) || err, [p.adminToken, p.executorToken]) };
  }

  return { ok: true, config: getPublicConfig(userDataDir, safeStorage) };
}

function httpJsonRequest(method, baseUrl, apiPath, token, bodyObj, timeoutMs) {
  return new Promise(resolve => {
    let u;
    try {
      u = new URL(baseUrl + apiPath);
    } catch (e) {
      return resolve({ ok: false, statusCode: 0, error: 'URL 解析失败' });
    }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
    const headers = {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json'
    };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: String(method || 'GET').toUpperCase(),
      headers,
      timeout: timeoutMs || DEFAULT_TIMEOUT_MS
    }, res => {
      const chunks = [];
      let total = 0;
      let overflow = false;
      res.on('data', chunk => {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          overflow = true;
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (overflow) return resolve({ ok: false, statusCode: res.statusCode || 0, error: '响应体超出大小上限' });
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          if (!json || typeof json !== 'object') {
            return resolve({ ok: false, statusCode: res.statusCode, error: '响应格式不是有效 JSON' });
          }
          resolve({ ok: true, statusCode: res.statusCode, data: json });
        } else {
          const msg = (json && json.error) ? String(json.error) : `HTTP ${res.statusCode}`;
          resolve({ ok: false, statusCode: res.statusCode || 0, error: scrubSecrets(msg, [token]) });
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, statusCode: 0, error: '请求超时' });
    });
    req.on('error', err => {
      resolve({ ok: false, statusCode: 0, error: scrubSecrets((err && err.message) || '网络错误', [token]) });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function httpGetJson(baseUrl, apiPath, token, timeoutMs) {
  return httpJsonRequest('GET', baseUrl, apiPath, token, undefined, timeoutMs);
}

function httpGetBinary(baseUrl, apiPath, token, timeoutMs, maxBytes) {
  const cap = Number.isFinite(Number(maxBytes)) ? Math.max(1024, Number(maxBytes)) : MAX_SCREENSHOT_BYTES;
  return new Promise(resolve => {
    let u;
    try {
      u = new URL(baseUrl + apiPath);
    } catch (e) {
      return resolve({ ok: false, statusCode: 0, error: 'URL 解析失败' });
    }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'image/jpeg',
        'Cache-Control': 'no-store'
      },
      timeout: timeoutMs || DEFAULT_TIMEOUT_MS
    }, res => {
      const chunks = [];
      let total = 0;
      let overflow = false;
      res.on('data', chunk => {
        total += chunk.length;
        if (total > cap) {
          overflow = true;
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (overflow) return resolve({ ok: false, statusCode: res.statusCode || 0, error: '截图超出 500KB 大小上限' });
        const buf = Buffer.concat(chunks);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          const ct = String((res.headers && res.headers['content-type']) || '').toLowerCase();
          if (ct && !ct.startsWith('image/jpeg') && !ct.startsWith('image/jpg')) {
            return resolve({ ok: false, statusCode: res.statusCode, error: '响应类型不是 image/jpeg' });
          }
          if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8 || buf[2] !== 0xFF) {
            return resolve({ ok: false, statusCode: res.statusCode, error: '返回内容不是有效的 JPEG 图片' });
          }
          return resolve({
            ok: true,
            statusCode: res.statusCode,
            buffer: buf,
            meta: {
              id: String((res.headers && res.headers['x-screenshot-id']) || ''),
              sha256: String((res.headers && res.headers['x-screenshot-sha256']) || ''),
              uploadedAt: Number((res.headers && res.headers['x-screenshot-uploaded-at']) || 0) || null,
              executorId: String((res.headers && res.headers['x-executor-id']) || ''),
              workspace: String((res.headers && res.headers['x-workspace']) || '')
            }
          });
        }
        let msg = `HTTP ${res.statusCode}`;
        try {
          const j = JSON.parse(buf.toString('utf8'));
          if (j && j.error) msg = String(j.error);
        } catch (e) { /* ignore */ }
        resolve({ ok: false, statusCode: res.statusCode || 0, error: scrubSecrets(msg, [token]) });
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, statusCode: 0, error: '请求超时' });
    });
    req.on('error', err => {
      resolve({ ok: false, statusCode: 0, error: scrubSecrets((err && err.message) || '网络错误', [token]) });
    });
    req.end();
  });
}

function readLocalScreenState(userDataDir) {
  const file = path.join(String(userDataDir || ''), LOCAL_SCREEN_STATE_FILE);
  if (!userDataDir || !fs.existsSync(file)) {
    return { ok: true, available: false, state: null };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: true, available: false, state: null };
    }
    return {
      ok: true,
      available: true,
      state: {
        enabled: raw.enabled === true,
        executorId: String(raw.executorId || ''),
        mode: String(raw.mode || 'window'),
        windowTitle: String(raw.windowTitle || ''),
        intervalMs: Number(raw.intervalMs) || 60000,
        lastCapturedAt: raw.lastCapturedAt || null,
        lastUploadedAt: raw.lastUploadedAt || null,
        lastHash: String(raw.lastHash || ''),
        consecutiveSameHash: Number(raw.consecutiveSameHash) || 0,
        lastSizeBytes: Number(raw.lastSizeBytes) || 0,
        captureTarget: String(raw.captureTarget || ''),
        lastStatus: String(raw.lastStatus || 'idle'),
        lastError: scrubSecrets(String(raw.lastError || '')).slice(0, 160),
        uploadCount: Number(raw.uploadCount) || 0,
        skipCount: Number(raw.skipCount) || 0,
        failCount: Number(raw.failCount) || 0,
        updatedAt: raw.updatedAt || null
      }
    };
  } catch (e) {
    return { ok: true, available: false, state: null };
  }
}

function normalizeScreenshotsPayload(res, scrub) {
  if (!res || !res.ok) {
    return {
      ok: false,
      statusCode: (res && res.statusCode) || 0,
      ocrMode: '',
      ocrAvailable: false,
      executors: [],
      error: res ? scrub(res.error) : '画面监测查询失败'
    };
  }
  const d = res.data || {};
  const list = Array.isArray(d.executors) ? d.executors : [];
  return {
    ok: true,
    statusCode: res.statusCode,
    ocrMode: String(d.ocrMode || ''),
    ocrAvailable: d.ocrAvailable === true,
    maxPerExecutor: Number(d.maxPerExecutor) || 20,
    executors: list.map(ex => ({
      executorId: String((ex && ex.executorId) || ''),
      workspace: String((ex && ex.workspace) || 'shared'),
      consecutiveSameHash: Number(ex && ex.consecutiveSameHash) || 0,
      count: Number(ex && ex.count) || 0,
      latest: ex && ex.latest ? ex.latest : null,
      history: Array.isArray(ex && ex.history) ? ex.history.slice(0, 20) : []
    })),
    error: ''
  };
}

async function fetchCloudScreenshots(userDataDir, safeStorage, params, opts) {
  const localState = readLocalScreenState(userDataDir);
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) {
    return { ok: false, ocrMode: '', ocrAvailable: false, executors: [], localState, fetchedAt: Date.now(), error: auth.error };
  }
  const p = params || {};
  const execFilter = p.executorId ? String(p.executorId).trim() : '';
  if (execFilter && (!SAFE_SCREEN_ID_RE.test(execFilter) || execFilter.includes('..'))) {
    return { ok: false, ocrMode: '', ocrAvailable: false, executors: [], localState, fetchedAt: Date.now(), error: 'executorId 无效' };
  }
  const qs = execFilter ? `?executorId=${encodeURIComponent(execFilter)}` : '';
  const res = await httpGetJson(auth.secrets.serverUrl, '/api/screenshots' + qs, auth.secrets.adminToken, (opts && opts.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const scrub = s => scrubSecrets(s, [auth.secrets.adminToken, auth.secrets.executorToken]);
  return Object.assign(normalizeScreenshotsPayload(res, scrub), { localState, fetchedAt: Date.now() });
}

async function fetchCloudScreenshotImage(userDataDir, safeStorage, params, opts) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const p = params || {};
  const executorId = String(p.executorId || '').trim();
  const imageId = String(p.imageId || 'latest').trim() || 'latest';
  if (!SAFE_SCREEN_ID_RE.test(executorId) || executorId.includes('..')) {
    return { ok: false, error: 'executorId 无效' };
  }
  if (imageId !== 'latest' && (!SAFE_SCREEN_ID_RE.test(imageId) || imageId.includes('..'))) {
    return { ok: false, error: 'imageId 无效' };
  }
  const apiPath = `/api/screenshots/${encodeURIComponent(executorId)}/${encodeURIComponent(imageId)}`;
  const res = await httpGetBinary(auth.secrets.serverUrl, apiPath, auth.secrets.adminToken, (opts && opts.timeoutMs) || DEFAULT_TIMEOUT_MS, MAX_SCREENSHOT_BYTES);
  const scrub = s => scrubSecrets(s, [auth.secrets.adminToken, auth.secrets.executorToken]);
  if (!res.ok) {
    return { ok: false, statusCode: res.statusCode, error: scrub(res.error) };
  }
  return {
    ok: true,
    executorId,
    imageId: (res.meta && res.meta.id) || imageId,
    dataUrl: 'data:image/jpeg;base64,' + res.buffer.toString('base64'),
    sizeBytes: res.buffer.length,
    meta: res.meta
  };
}

function resolveAdminAuth(userDataDir, safeStorage) {
  const secrets = getDecryptedSecrets(userDataDir, safeStorage);
  if (!secrets.serverUrl) return { ok: false, error: '尚未配置云端服务器 URL' };
  if (secrets.decryptError && !secrets.adminToken) return { ok: false, error: secrets.decryptError };
  if (!secrets.adminToken) return { ok: false, error: '尚未配置管理员令牌' };
  return { ok: true, secrets };
}

/** 只读拉取云端队列状态（/healthz + /api/tasks + /api/usage + /api/alerts + /api/dispatch-mode），出错如实回报，不伪造数据 */
async function fetchCloudStatus(userDataDir, safeStorage, opts) {
  const o = opts || {};
  const timeoutMs = Number(o.timeoutMs) || DEFAULT_TIMEOUT_MS;
  const fetchedAt = Date.now();
  const secrets = getDecryptedSecrets(userDataDir, safeStorage);
  const pub = getPublicConfig(userDataDir, safeStorage);

  if (!secrets.serverUrl) {
    return { ok: false, configured: false, fetchedAt, config: pub, canSwitchDispatchMode: false, error: '尚未配置云端服务器 URL' };
  }
  if (secrets.decryptError && !secrets.adminToken) {
    return { ok: false, configured: false, fetchedAt, config: pub, canSwitchDispatchMode: false, error: secrets.decryptError };
  }
  if (!secrets.adminToken) {
    return { ok: false, configured: false, fetchedAt, config: pub, canSwitchDispatchMode: false, error: '尚未配置管理员令牌' };
  }

  const [healthRes, tasksRes, usageRes, alertsRes, modeRes, screensRes] = await Promise.all([
    httpGetJson(secrets.serverUrl, '/healthz', secrets.adminToken, timeoutMs),
    httpGetJson(secrets.serverUrl, '/api/tasks?limit=100', secrets.adminToken, timeoutMs),
    httpGetJson(secrets.serverUrl, '/api/usage', secrets.adminToken, timeoutMs),
    httpGetJson(secrets.serverUrl, '/api/alerts?status=open', secrets.adminToken, timeoutMs),
    httpGetJson(secrets.serverUrl, '/api/dispatch-mode', secrets.adminToken, timeoutMs),
    httpGetJson(secrets.serverUrl, '/api/screenshots', secrets.adminToken, timeoutMs)
  ]);

  const scrub = s => scrubSecrets(s, [secrets.adminToken, secrets.executorToken]);
  const localScreenState = readLocalScreenState(userDataDir);
  const screenshots = screensRes && screensRes.statusCode === 404
    ? { ok: false, statusCode: 404, ocrMode: '', ocrAvailable: false, executors: [], error: '当前云端服务版本尚未支持画面监测接口' }
    : normalizeScreenshotsPayload(screensRes, scrub);

  const health = healthRes.ok ? {
    ok: true,
    statusCode: healthRes.statusCode,
    status: String(healthRes.data.status || 'ok'),
    uptimeSec: Number(healthRes.data.uptimeSec) || 0,
    memberId: String(healthRes.data.memberId || ''),
    accessRole: String(healthRes.data.accessRole || ''),
    workspace: String(healthRes.data.workspace || ''),
    dispatchMode: String(healthRes.data.dispatchMode || ''),
    openAlerts: Number(healthRes.data.openAlerts) || 0,
    watchdog: healthRes.data.watchdog || null,
    honestGate: healthRes.data.honestGate || null,
    queue: healthRes.data.queue || null,
    error: ''
  } : {
    ok: false,
    statusCode: healthRes.statusCode,
    status: 'offline',
    uptimeSec: 0,
    memberId: '',
    accessRole: '',
    workspace: '',
    dispatchMode: '',
    openAlerts: 0,
    watchdog: null,
    honestGate: null,
    queue: null,
    error: scrub(healthRes.error)
  };

  const rawItems = tasksRes.ok && Array.isArray(tasksRes.data.tasks) ? tasksRes.data.tasks : [];
  const tasks = tasksRes.ok ? {
    ok: true,
    statusCode: tasksRes.statusCode,
    total: Number.isFinite(Number(tasksRes.data.total)) ? Number(tasksRes.data.total) : rawItems.length,
    items: rawItems.map(t => {
      const rt = (t && t.routing && typeof t.routing === 'object') ? t.routing : null;
      return {
        id: String((t && t.id) || ''),
        title: String((t && t.title) || ''),
        workspace: String((t && t.workspace) || 'shared'),
        status: String((t && t.status) || ''),
        owner: String((t && t.owner) || ''),
        createdBy: String((t && t.createdBy) || ''),
        priority: Number((t && t.priority) || 5),
        modelTier: String((t && (t.modelTier || t.tier)) || ''),
        createdAt: (t && t.createdAt) || null,
        verifiedAt: (t && t.verifiedAt) || null,
        verifiedBy: String((t && t.verifiedBy) || ''),
        verificationNote: String((t && t.verificationNote) || ''),
        routing: rt ? {
          status: String(rt.status || ''),
          blockReason: String(rt.blockReason || ''),
          actionable: rt.actionable !== false,
          allowlisted: rt.allowlisted === true,
          targetExecutor: String(rt.targetExecutor || ''),
          priority: Number(rt.priority || 5)
        } : null
      };
    }),
    error: ''
  } : {
    ok: false,
    statusCode: tasksRes.statusCode,
    total: 0,
    items: [],
    error: scrub(tasksRes.error)
  };

  const usage = usageRes.ok ? {
    ok: true,
    statusCode: usageRes.statusCode,
    month: String(usageRes.data.month || ''),
    totalTokens: Number(usageRes.data.totalTokens) || 0,
    totalCalls: Number(usageRes.data.totalCalls != null ? usageRes.data.totalCalls : usageRes.data.calls) || 0,
    estimatedCostUsd: Number(usageRes.data.estimatedCostUsd) || 0,
    byProvider: usageRes.data.byProvider || {},
    byTier: usageRes.data.byTier || {},
    error: ''
  } : {
    ok: false,
    statusCode: usageRes.statusCode,
    month: '',
    totalTokens: 0,
    totalCalls: 0,
    estimatedCostUsd: 0,
    byProvider: {},
    byTier: {},
    error: scrub(usageRes.error)
  };

  const rawAlerts = alertsRes.ok && Array.isArray(alertsRes.data.alerts) ? alertsRes.data.alerts : [];
  const alerts = alertsRes.ok ? {
    ok: true,
    statusCode: alertsRes.statusCode,
    openCount: Number.isFinite(Number(alertsRes.data.openCount)) ? Number(alertsRes.data.openCount) : rawAlerts.length,
    items: rawAlerts.map(a => ({
      id: String((a && a.id) || ''),
      kind: String((a && a.kind) || ''),
      severity: String((a && a.severity) || 'high'),
      status: String((a && a.status) || 'open'),
      taskId: String((a && a.taskId) || ''),
      workspace: String((a && a.workspace) || 'shared'),
      workerId: String((a && a.workerId) || ''),
      autoRerunBlocked: Boolean(a && a.autoRerunBlocked),
      reason: String((a && a.reason) || ''),
      message: String((a && a.message) || ''),
      createdAt: (a && a.createdAt) || null
    })),
    error: ''
  } : {
    ok: false,
    statusCode: alertsRes.statusCode,
    openCount: 0,
    items: [],
    error: scrub(alertsRes.error)
  };

  const dispatchMode = modeRes.ok ? {
    ok: true,
    statusCode: modeRes.statusCode,
    mode: String(modeRes.data.mode || health.dispatchMode || ''),
    allowlisted: modeRes.data.allowlisted === true,
    allowlistCount: Number(modeRes.data.allowlistCount) || 0,
    error: ''
  } : {
    ok: false,
    statusCode: modeRes.statusCode,
    mode: health.dispatchMode || '',
    allowlisted: false,
    allowlistCount: 0,
    error: scrub(modeRes.error)
  };

  const canSwitchDispatchMode = Boolean(pub.adminTokenConfigured && health.ok && health.accessRole === 'admin');
  const anyOk = health.ok || tasks.ok || usage.ok || alerts.ok || dispatchMode.ok;
  return {
    ok: anyOk,
    configured: true,
    fetchedAt,
    serverUrl: secrets.serverUrl,
    config: pub,
    canSwitchDispatchMode,
    health,
    tasks,
    usage,
    alerts,
    dispatchMode,
    screenshots,
    localScreenState,
    error: anyOk ? '' : (health.error || tasks.error || usage.error || '无法连接云端队列服务')
  };
}

async function fetchCloudTaskDetail(userDataDir, safeStorage, params) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const taskId = String(params?.taskId || '').trim();
  if (!/^Q-\d+$/.test(taskId)) return { ok: false, error: '任务编号无效' };
  const { serverUrl, adminToken, executorToken } = auth.secrets;
  const scrub = value => scrubSecrets(value, [adminToken, executorToken]);
  const response = await httpGetJson(serverUrl, `/api/tasks/${encodeURIComponent(taskId)}`, adminToken);
  if (!response.ok) return { ok: false, statusCode: response.statusCode, error: scrub(response.error) };
  const task = response.data?.task;
  if (task?.id !== taskId) return { ok: false, error: '云端未返回对应任务' };
  const result = task.result == null || typeof task.result === 'string'
    ? task.result
    : JSON.stringify(task.result, null, 2);
  return {
    ok: true,
    task: {
      id: taskId,
      title: scrub(task.title),
      workspace: scrub(task.workspace),
      status: scrub(task.status),
      routingStatus: scrub(task.routing?.status),
      description: scrub(
        task.description || task.prompt || task.instructions ||
        task.payload?.prompt || task.payload?.instructions || task.payload?.description || task.payload?.desc
      ),
      result: scrub(result),
      error: scrub(task.error)
    }
  };
}

async function ackCloudAlert(userDataDir, safeStorage, params, opts) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const p = params || {};
  const alertId = String(p.alertId || '').trim();
  if (!alertId) return { ok: false, error: '缺少 alertId' };
  const note = String(p.note || '').trim().slice(0, 300);
  const res = await httpJsonRequest(
    'POST', auth.secrets.serverUrl, `/api/alerts/${encodeURIComponent(alertId)}/ack`,
    auth.secrets.adminToken, { note }, opts && opts.timeoutMs
  );
  if (!res.ok) return { ok: false, statusCode: res.statusCode, error: scrubSecrets(res.error, [auth.secrets.adminToken, auth.secrets.executorToken]) };
  return { ok: true, alert: res.data.alert || null };
}

async function approveCloudTask(userDataDir, safeStorage, params, opts) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const p = params || {};
  const taskId = String(p.taskId || '').trim();
  if (!taskId) return { ok: false, error: '缺少 taskId' };
  const body = p.forceActionable === true ? { forceActionable: true } : {};
  const res = await httpJsonRequest(
    'POST', auth.secrets.serverUrl, `/api/tasks/${encodeURIComponent(taskId)}/approve`,
    auth.secrets.adminToken, body, opts && opts.timeoutMs
  );
  if (!res.ok) return { ok: false, statusCode: res.statusCode, error: scrubSecrets(res.error, [auth.secrets.adminToken, auth.secrets.executorToken]) };
  const t = res.data.task || null;
  return { ok: true, task: t ? { id: t.id, status: t.status, routing: t.routing || null } : null };
}

async function rejectCloudTask(userDataDir, safeStorage, params, opts) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const p = params || {};
  const taskId = String(p.taskId || '').trim();
  if (!taskId) return { ok: false, error: '缺少 taskId' };
  const reason = String(p.reason || 'rejected_by_admin').trim().slice(0, 200) || 'rejected_by_admin';
  const res = await httpJsonRequest(
    'POST', auth.secrets.serverUrl, `/api/tasks/${encodeURIComponent(taskId)}/cancel`,
    auth.secrets.adminToken, { reason }, opts && opts.timeoutMs
  );
  if (!res.ok) return { ok: false, statusCode: res.statusCode, error: scrubSecrets(res.error, [auth.secrets.adminToken, auth.secrets.executorToken]) };
  const t = res.data.task || null;
  return { ok: true, task: t ? { id: t.id, status: t.status } : null };
}

async function setCloudDispatchMode(userDataDir, safeStorage, params, opts) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const p = params || {};
  const mode = String(p.mode || '').trim().toLowerCase();
  if (mode !== 'observe' && mode !== 'auto') {
    return { ok: false, error: '调度模式仅允许 observe 或 auto' };
  }
  const body = { mode, releaseObserved: p.releaseObserved === true };
  const res = await httpJsonRequest(
    'POST', auth.secrets.serverUrl, '/api/dispatch-mode',
    auth.secrets.adminToken, body, opts && opts.timeoutMs
  );
  if (!res.ok) return { ok: false, statusCode: res.statusCode, error: scrubSecrets(res.error, [auth.secrets.adminToken, auth.secrets.executorToken]) };
  return {
    ok: true,
    mode: String(res.data.mode || mode),
    releasedTaskIds: Array.isArray(res.data.releasedTaskIds) ? res.data.releasedTaskIds : []
  };
}

async function verifyCloudTask(userDataDir, safeStorage, params, opts) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const p = params || {};
  const taskId = String(p.taskId || '').trim();
  if (!taskId) return { ok: false, error: '缺少 taskId' };
  const verdict = String(p.verdict || 'approve').trim().toLowerCase();
  if (verdict !== 'approve' && verdict !== 'reject') {
    return { ok: false, error: 'verdict 仅允许 approve 或 reject' };
  }
  const note = String(p.note || '').trim().slice(0, 500);
  const res = await httpJsonRequest(
    'POST', auth.secrets.serverUrl, `/api/tasks/${encodeURIComponent(taskId)}/verify`,
    auth.secrets.adminToken, { verdict, note }, opts && opts.timeoutMs
  );
  if (!res.ok) return { ok: false, statusCode: res.statusCode, error: scrubSecrets(res.error, [auth.secrets.adminToken, auth.secrets.executorToken]) };
  const t = res.data.task || null;
  return { ok: true, task: t ? { id: t.id, status: t.status, verifiedAt: t.verifiedAt || null, verifiedBy: t.verifiedBy || '' } : null };
}

async function fetchWatchdogSelfTest(userDataDir, safeStorage, opts) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const res = await httpGetJson(
    auth.secrets.serverUrl, '/api/watchdog/selftest',
    auth.secrets.adminToken, (opts && opts.timeoutMs) || DEFAULT_TIMEOUT_MS
  );
  if (!res.ok) return { ok: false, statusCode: res.statusCode, error: scrubSecrets(res.error, [auth.secrets.adminToken, auth.secrets.executorToken]) };
  return { ok: true, selftest: res.data.selftest || null, logs: Array.isArray(res.data.logs) ? res.data.logs : [] };
}

async function runWatchdogSelfTest(userDataDir, safeStorage, params, opts) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const p = params || {};
  const body = p.simulateFault ? { simulateFault: String(p.simulateFault) } : {};
  const res = await httpJsonRequest(
    'POST', auth.secrets.serverUrl, '/api/watchdog/selftest',
    auth.secrets.adminToken, body, opts && opts.timeoutMs
  );
  if (!res.ok) return { ok: false, statusCode: res.statusCode, error: scrubSecrets(res.error, [auth.secrets.adminToken, auth.secrets.executorToken]) };
  return { ok: res.data.ok !== false, selftest: res.data.selftest || null };
}

async function dispatchCloudTask(userDataDir, safeStorage, params, opts) {
  const auth = resolveAdminAuth(userDataDir, safeStorage);
  if (!auth.ok) return { ok: false, error: auth.error };
  const p = params || {};
  const body = Object.assign({}, p, { confirm: p.confirm === true });
  const res = await httpJsonRequest(
    'POST', auth.secrets.serverUrl, '/api/dispatch',
    auth.secrets.adminToken, body, opts && opts.timeoutMs
  );
  if (!res.ok) return { ok: false, statusCode: res.statusCode, error: scrubSecrets(res.error, [auth.secrets.adminToken, auth.secrets.executorToken]) };
  return res.data;
}

/** 探活云端队列连接（优先使用执行器令牌，其次管理员令牌；出错如实返回 FAIL，未配置返回 UNMEASURED） */
async function probeCloudConnection(userDataDir, safeStorage, opts) {
  const o = opts || {};
  const timeoutMs = Number(o.timeoutMs) || DEFAULT_TIMEOUT_MS;
  const secrets = getDecryptedSecrets(userDataDir, safeStorage);
  let targetUrl = secrets.serverUrl;
  if (o.serverUrl !== undefined && String(o.serverUrl || '').trim()) {
    const uv = validateServerUrl(o.serverUrl);
    if (!uv.ok) {
      return { ok: false, gateStatus: 'FAIL', statusCode: 0, latencyMs: 0, error: uv.error, checkedAt: Date.now() };
    }
    targetUrl = uv.url;
  }
  if (!targetUrl) {
    return { ok: false, gateStatus: 'UNMEASURED', statusCode: 0, latencyMs: 0, error: '尚未配置云端服务器 URL', checkedAt: Date.now() };
  }
  const token = String(o.token || '').trim() || secrets.executorToken || secrets.adminToken;
  const tokenSource = String(o.token || '').trim() ? 'input' : (secrets.executorToken ? 'executor' : (secrets.adminToken ? 'admin' : ''));
  if (!token) {
    return {
      ok: false,
      gateStatus: 'UNMEASURED',
      statusCode: 0,
      latencyMs: 0,
      error: secrets.decryptError || '尚未配置执行器令牌或管理员令牌',
      checkedAt: Date.now()
    };
  }
  const t0 = Date.now();
  const res = await httpGetJson(targetUrl, '/healthz', token, timeoutMs);
  const latencyMs = Date.now() - t0;
  const checkedAt = Date.now();
  const scrub = s => scrubSecrets(s, [token, secrets.executorToken, secrets.adminToken]);
  if (!res.ok) {
    return {
      ok: false,
      gateStatus: 'FAIL',
      statusCode: res.statusCode || 0,
      latencyMs,
      serverUrl: targetUrl,
      tokenSource,
      error: scrub(res.error || '连接失败'),
      checkedAt
    };
  }
  const d = res.data || {};
  return {
    ok: true,
    gateStatus: 'PASS',
    statusCode: res.statusCode,
    latencyMs,
    serverUrl: targetUrl,
    tokenSource,
    role: String(d.accessRole || ''),
    dispatchMode: String(d.dispatchMode || ''),
    queue: d.queue || null,
    checkedAt
  };
}

module.exports = {
  CONFIG_FILE,
  DEFAULT_SERVER_URL,
  LOCAL_SCREEN_STATE_FILE,
  MAX_SCREENSHOT_BYTES,
  MIN_REFRESH_SEC,
  MAX_REFRESH_SEC,
  DEFAULT_REFRESH_SEC,
  configPathOf,
  isEncryptionAvailable,
  clampRefreshSec,
  isLoopbackUrl,
  resolveEffectiveHandlerMode,
  validateServerUrl,
  scrubSecrets,
  getPublicConfig,
  getDecryptedSecrets,
  saveConfig,
  probeCloudConnection,
  readLocalScreenState,
  fetchCloudScreenshots,
  fetchCloudScreenshotImage,
  fetchCloudStatus,
  fetchCloudTaskDetail,
  ackCloudAlert,
  approveCloudTask,
  rejectCloudTask,
  verifyCloudTask,
  fetchWatchdogSelfTest,
  runWatchdogSelfTest,
  dispatchCloudTask,
  setCloudDispatchMode
};

// AI Farm Windows 执行器 · 配置解析与校验
//
// 环境变量：
//   AI_FARM_SERVER_URL      必填，云端地址（必须 https；仅 localhost / 127.0.0.1 允许 http）
//   AI_FARM_EXECUTOR_TOKEN  必填，执行器专用 Bearer 令牌（不支持回退 AI_FARM_TOKEN）
//   AI_FARM_WORKER_ID       可选，默认留空（由服务端自动绑定令牌 memberId；若显式填写需与令牌一致）
//   AI_FARM_POLL_MS         可选，轮询间隔 ms（默认 3000）
//   AI_FARM_MAX_BACKOFF_MS  可选，网络错误最大退避 ms（默认 30000）
//   AI_FARM_LEASE_MS        可选，领取租约 ms（默认 300000）
//   AI_FARM_HEARTBEAT_MS    可选，心跳续租间隔 ms（默认 leaseMs / 3，下限 1000 或测试值）
//   AI_FARM_HANDLER         可选，处理器模式：default / echo / gui（默认 default）
//   AI_FARM_GUI_MODE        可选，GUI 安全模式：observe / approved_step（默认 observe，仅 snapshot）
//   AI_FARM_GUI_TRANSPORT   可选，GUI 通信通道：cli / mcp-stdio（默认 cli）
//   AI_FARM_AGENT_DESKTOP_BIN 可选，agent-desktop 可执行文件路径
//   AI_FARM_WORKDIR_BASE    可选，执行器隔离工作目录根路径
//   AI_FARM_SCREEN_MONITOR_ENABLED 可选，画面监测开关（默认关闭，设 1/true 开启）
//   AI_FARM_SCREEN_INTERVAL_MS     可选，截图间隔 ms（默认 60000）
//   AI_FARM_SCREEN_WINDOW_TITLE    可选，目标窗口标题关键词（默认 Antigravity）
//   AI_FARM_SCREEN_MODE            可选，截图模式：window / fullscreen（默认 window）
//   AI_FARM_SCREEN_FALLBACK_FULLSCREEN 可选，未找到窗口时是否回退全屏（默认关闭）
//   AI_FARM_SCREEN_JPEG_QUALITY    可选，JPEG 初始质量 20-95（默认 70）
//   AI_FARM_SCREEN_STATE_FILE      可选，本机画面监测状态文件路径
'use strict';

const os = require('os');
const netGuard = require('../core/net-guard');

function clampNum(val, min, max, fallback) {
  if (val === undefined || val === null || String(val).trim() === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function validateServerUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) throw new Error('缺少配置 AI_FARM_SERVER_URL（云端队列服务地址）');
  let u = null;
  try { u = new URL(s); } catch (e) { throw new Error('AI_FARM_SERVER_URL 不是有效的 URL'); }
  const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
    throw new Error('AI_FARM_SERVER_URL 必须使用 https（仅本机 localhost / 127.0.0.1 允许 http）');
  }
  return s;
}

function isLoopbackServerUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return netGuard.isLoopbackHost(u.hostname);
  } catch (e) {
    return false;
  }
}

function parseAllowAgyDirect(raw) {
  if (raw === true) return true;
  if (raw === false) return false;
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return 'auto';
  if (/^(1|true|yes|on)$/i.test(s)) return true;
  if (/^(0|false|no|off)$/i.test(s)) return false;
  return 'auto';
}

function loadExecutorConfig(envOrOpts) {
  const src = envOrOpts || process.env;
  const serverUrl = validateServerUrl(src.serverUrl !== undefined ? src.serverUrl : src.AI_FARM_SERVER_URL);
  const token = String(
    src.token !== undefined
      ? src.token
      : (src.AI_FARM_EXECUTOR_TOKEN || '')
  ).trim();
  if (!token) {
    throw new Error('缺少配置 AI_FARM_EXECUTOR_TOKEN（执行器必须使用专用令牌，不支持回退 AI_FARM_TOKEN）');
  }
  const workerId = String(
    src.workerId !== undefined
      ? src.workerId
      : (src.AI_FARM_WORKER_ID || '')
  ).trim();

  const pollMs = clampNum(src.pollMs !== undefined ? src.pollMs : src.AI_FARM_POLL_MS, 20, 600000, 3000);
  const maxBackoffMs = clampNum(
    src.maxBackoffMs !== undefined ? src.maxBackoffMs : src.AI_FARM_MAX_BACKOFF_MS,
    pollMs,
    600000,
    Math.max(pollMs, 30000)
  );
  const leaseMs = clampNum(src.leaseMs !== undefined ? src.leaseMs : src.AI_FARM_LEASE_MS, 100, 3600000, 300000);
  const defaultHb = Math.max(30, Math.floor(leaseMs / 3));
  const heartbeatMs = clampNum(
    src.heartbeatMs !== undefined ? src.heartbeatMs : src.AI_FARM_HEARTBEAT_MS,
    25,
    Math.max(25, Math.floor(leaseMs * 0.9)),
    defaultHb
  );
  const handlerMode = String(
    src.handlerMode !== undefined ? src.handlerMode : (src.AI_FARM_HANDLER || 'default')
  ).trim().toLowerCase();
  const normalizedHandler = handlerMode === 'echo'
    ? 'echo'
    : (handlerMode === 'gui' ? 'gui' : 'default');
  if (normalizedHandler === 'echo' && !isLoopbackServerUrl(serverUrl)) {
    throw new Error('禁止对远端云端队列使用 echo 回显处理器（防止假完成）；仅本机回环联调允许 echo，请使用 default 真执行通道');
  }
  const allowAgyDirect = parseAllowAgyDirect(
    src.allowAgyDirect !== undefined ? src.allowAgyDirect : src.AI_FARM_ALLOW_AGY_DIRECT
  );
  const agyBin = String(
    src.agyBin !== undefined ? src.agyBin : (src.AI_FARM_AGY_BIN || '')
  ).trim();
  const agyTimeoutSec = clampNum(
    src.agyTimeoutSec !== undefined ? src.agyTimeoutSec : src.AI_FARM_AGY_TIMEOUT_SEC,
    10,
    300,
    90
  );
  const rawGuiMode = String(
    src.guiMode !== undefined ? src.guiMode : (src.AI_FARM_GUI_MODE || 'observe')
  ).trim().toLowerCase();
  const guiMode = rawGuiMode === 'approved_step' ? 'approved_step' : 'observe';
  const rawGuiTransport = String(
    src.guiTransport !== undefined ? src.guiTransport : (src.AI_FARM_GUI_TRANSPORT || 'cli')
  ).trim().toLowerCase();
  const guiTransport = rawGuiTransport === 'mcp-stdio' ? 'mcp-stdio' : 'cli';
  const guiBin = String(
    src.guiBin !== undefined ? src.guiBin : (src.AI_FARM_AGENT_DESKTOP_BIN || '')
  ).trim();
  const workdirBase = String(
    src.workdirBase !== undefined ? src.workdirBase : (src.AI_FARM_WORKDIR_BASE || '')
  ).trim();
  const timeoutMs = clampNum(src.timeoutMs !== undefined ? src.timeoutMs : src.AI_FARM_REQUEST_TIMEOUT_MS, 500, 120000, 15000);
  const workspace = String(src.workspace !== undefined ? src.workspace : (src.AI_FARM_WORKSPACE || '')).trim().toLowerCase();

  const rawScreenEnabled = src.screenMonitorEnabled !== undefined
    ? src.screenMonitorEnabled
    : src.AI_FARM_SCREEN_MONITOR_ENABLED;
  const screenMonitorEnabled = rawScreenEnabled === true ||
    /^(1|true|yes|on)$/i.test(String(rawScreenEnabled == null ? '' : rawScreenEnabled).trim());
  const screenIntervalMs = clampNum(
    src.screenIntervalMs !== undefined ? src.screenIntervalMs : src.AI_FARM_SCREEN_INTERVAL_MS,
    5000,
    3600000,
    60000
  );
  const screenWindowTitle = String(
    src.screenWindowTitle !== undefined ? src.screenWindowTitle : (src.AI_FARM_SCREEN_WINDOW_TITLE || 'Antigravity')
  ).trim().slice(0, 120) || 'Antigravity';
  const rawScreenMode = String(
    src.screenMode !== undefined ? src.screenMode : (src.AI_FARM_SCREEN_MODE || 'window')
  ).trim().toLowerCase();
  const screenMode = rawScreenMode === 'fullscreen' ? 'fullscreen' : 'window';
  const rawFallbackFs = src.screenFallbackFullscreen !== undefined
    ? src.screenFallbackFullscreen
    : src.AI_FARM_SCREEN_FALLBACK_FULLSCREEN;
  const screenFallbackFullscreen = rawFallbackFs === true ||
    /^(1|true|yes|on)$/i.test(String(rawFallbackFs == null ? '' : rawFallbackFs).trim());
  const screenJpegQuality = clampNum(
    src.screenJpegQuality !== undefined ? src.screenJpegQuality : src.AI_FARM_SCREEN_JPEG_QUALITY,
    20,
    95,
    70
  );
  const screenStateFile = String(
    src.screenStateFile !== undefined ? src.screenStateFile : (src.AI_FARM_SCREEN_STATE_FILE || '')
  ).trim();
  const rawGemCap = Number(src.geminiMonthlyCapHkd !== undefined ? src.geminiMonthlyCapHkd : src.AI_FARM_GEMINI_MONTHLY_CAP_HKD);
  const geminiMonthlyCapHkd = Number.isFinite(rawGemCap) && rawGemCap >= 1 ? Math.min(5000, Math.round(rawGemCap * 100) / 100) : 78;

  return Object.freeze({
    serverUrl,
    token,
    workerId,
    pollMs,
    maxBackoffMs,
    leaseMs,
    heartbeatMs,
    handlerMode: normalizedHandler,
    allowAgyDirect,
    agyBin,
    agyTimeoutSec,
    guiMode,
    guiTransport,
    guiBin,
    workdirBase,
    timeoutMs,
    workspace,
    screenMonitorEnabled,
    screenIntervalMs,
    screenWindowTitle,
    screenMode,
    screenFallbackFullscreen,
    screenJpegQuality,
    screenStateFile,
    geminiMonthlyCapHkd
  });
}

module.exports = { loadExecutorConfig, validateServerUrl, isLoopbackServerUrl };

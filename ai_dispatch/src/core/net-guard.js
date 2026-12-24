// 统一 URL 与 API Key 环境变量名校验（ai.js / models.js / config.js 共用）
'use strict';

const net = require('net');
const { looksLikeSecret } = require('./config');

const PROVIDER_ENV_ALLOWLIST = Object.freeze({
  glm: ['ZHIPUAI_API_KEY', 'GLM_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY']
});

const BLOCKED_ENV_NAMES = new Set([
  'PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'TEMP', 'TMP', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'NODE_OPTIONS',
  'ELECTRON_RUN_AS_NODE', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES',
  'AI_FARM_TOKEN', 'AI_FARM_MEMBER_TOKENS', 'AI_FARM_EXECUTOR_TOKEN',
  'AIFARM_MONITOR_TOKEN', 'AI_FARM_DATA_DIR'
]);

const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata.internal',
  'instance-data'
]);

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function stripBrackets(hostname) {
  const h = String(hostname || '').trim().toLowerCase();
  return (h.startsWith('[') && h.endsWith(']')) ? h.slice(1, -1) : h;
}

function isLoopbackHost(hostname) {
  const h = stripBrackets(hostname);
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function isPrivateOrReservedIPv4(ip) {
  const parts = String(ip).split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0) return true;                          // 0.0.0.0/8
  if (a === 10) return true;                         // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true;                        // 127.0.0.0/8
  if (a === 169 && b === 254) return true;           // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12
  if (a === 192 && b === 168) return true;           // 192.168.0.0/16
  if (a >= 224) return true;                         // multicast / reserved
  return false;
}

function isPrivateOrReservedIPv6(ip) {
  const lower = String(ip || '').trim().toLowerCase();
  if (!lower) return false;
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // fc00::/7 ULA
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true; // fe80::/10
  if (lower.startsWith('ff')) return true; // multicast
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lower);
  if (mapped) return isPrivateOrReservedIPv4(mapped[1]);
  // Node URL 可能会将 ::ffff:127.0.0.1 归一化为 ::ffff:7f00:1
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(lower);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    return isPrivateOrReservedIPv4(v4);
  }
  return false;
}

/**
 * 统一校验模型/外部 API URL。
 * opts: { allowLocalHttp?: boolean, requireLocalOptIn?: boolean }
 * 返回 { ok, error, url }
 */
function validateApiUrl(rawUrl, opts) {
  const o = opts || {};
  const s = String(rawUrl || '').trim();
  if (!s) return { ok: false, error: '接口地址不能为空' };
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return { ok: false, error: '接口地址不能包含空白或控制字符' };

  let u = null;
  try { u = new URL(s); } catch (e) { return { ok: false, error: '接口地址不是有效的 URL' }; }

  if (u.username || u.password) return { ok: false, error: '接口地址不允许包含用户名或密码（userinfo）' };
  if (u.hash) return { ok: false, error: '接口地址不允许包含 fragment（#...）' };

  const host = stripBrackets(u.hostname);
  if (!host) return { ok: false, error: '接口地址缺少主机名' };

  if (u.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(u.hostname.toLowerCase()) && !isLoopbackHost(host)) {
      return { ok: false, error: '远程接口必须使用 https（http 仅限精确 localhost / 127.0.0.1 / ::1）' };
    }
    if (o.requireLocalOptIn && !o.allowLocalHttp) {
      return { ok: false, error: '本机 http 接口需要显式开启 allowLocalHttp' };
    }
    return { ok: true, error: '', url: u.toString() };
  }

  if (u.protocol !== 'https:') {
    return { ok: false, error: '接口地址协议仅支持 https 或本机回环 http' };
  }

  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return { ok: false, error: '接口地址不允许指向本机或内网保留主机名' };
  }
  if (isLoopbackHost(host) && !o.allowLocalHttp) {
    return { ok: false, error: 'https 接口不允许指向回环地址（如需本机模型请显式开启 allowLocalHttp）' };
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4 && isPrivateOrReservedIPv4(host)) {
    return { ok: false, error: '接口地址不允许指向私网、链路本地或保留 IPv4 地址' };
  }
  if (ipVer === 6 && isPrivateOrReservedIPv6(host)) {
    return { ok: false, error: '接口地址不允许指向私网、链路本地或保留 IPv6 地址' };
  }

  return { ok: true, error: '', url: u.toString() };
}

/**
 * 校验 apiKeyEnv / env 环境变量名，拒绝任意系统变量与疑似密钥值。
 */
function validateApiKeyEnv(envName, providerId) {
  const name = String(envName || '').trim();
  if (!name) return { ok: true, error: '' };
  if (looksLikeSecret(name)) {
    return { ok: false, error: '密钥字段只能填环境变量名，不能填密钥本身' };
  }
  if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(name)) {
    return { ok: false, error: '环境变量名需为大写字母/数字/下划线（例如 MY_LLM_API_KEY）' };
  }
  if (BLOCKED_ENV_NAMES.has(name) || name.startsWith('AI_FARM_') || name.startsWith('AIFARM_')) {
    return { ok: false, error: '不允许引用受保护的系统或服务环境变量' };
  }
  const pid = String(providerId || '').trim().toLowerCase();
  if (pid && Object.prototype.hasOwnProperty.call(PROVIDER_ENV_ALLOWLIST, pid)) {
    if (!PROVIDER_ENV_ALLOWLIST[pid].includes(name)) {
      return { ok: false, error: `服务商 ${pid} 的 apiKeyEnv 必须是 ${PROVIDER_ENV_ALLOWLIST[pid].join(' 或 ')}` };
    }
    return { ok: true, error: '' };
  }
  if (!/_(API_KEY|KEY|TOKEN)$/.test(name)) {
    return { ok: false, error: '环境变量名需以 _API_KEY、_KEY 或 _TOKEN 结尾' };
  }
  return { ok: true, error: '' };
}

/** 校验 https 外部网页 URL（web:open 与 setWindowOpenHandler 共用） */
function validateExternalHttpsUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return { ok: false, error: '网址不能为空' };
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return { ok: false, error: '网址不允许包含空白或控制字符' };
  let u = null;
  try { u = new URL(s); } catch (e) { return { ok: false, error: '网址格式无效' }; }
  if (u.protocol !== 'https:') return { ok: false, error: '仅支持打开 https 网页入口' };
  if (u.username || u.password) return { ok: false, error: '网址不允许包含账号密码' };
  return { ok: true, error: '', url: u.toString() };
}

/** 净化文件名组件为 [A-Za-z0-9_-] */
function sanitizeFileSegment(val, fallback) {
  const cleaned = String(val || '').replace(/[^A-Za-z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  return cleaned.slice(0, 64) || String(fallback || 'item');
}

module.exports = {
  PROVIDER_ENV_ALLOWLIST,
  validateApiUrl,
  validateApiKeyEnv,
  validateExternalHttpsUrl,
  sanitizeFileSegment,
  isPrivateOrReservedIPv4,
  isPrivateOrReservedIPv6
};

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
  'AIFARM_MONITOR_TOKEN', 'AI_FARM_DATA_DIR',
  'GITHUB_TOKEN', 'GH_TOKEN', 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_ACCESS_KEY_ID',
  'AWS_SESSION_TOKEN', 'PRIVATE_KEY', 'SSH_PRIVATE_KEY', 'DATABASE_URL'
]);

const BLOCKED_ENV_PREFIXES = [
  'AWS_', 'AZURE_', 'GCP_', 'GITHUB_', 'GITLAB_', 'NPM_', 'DOCKER_',
  'STRIPE_', 'TWILIO_', 'SLACK_', 'DISCORD_', 'TELEGRAM_', 'SENDGRID_',
  'CLOUDFLARE_', 'VERCEL_', 'SUPABASE_', 'FIREBASE_', 'DATADOG_', 'SENTRY_',
  'AI_FARM_', 'AIFARM_', 'SSH_', 'PG', 'MYSQL_', 'REDIS_', 'DATABASE_'
];

const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata.internal',
  'instance-data'
]);

function normalizeHostname(hostname) {
  let h = String(hostname || '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  // 去掉 FQDN 尾点（例如 localhost. / metadata.google.internal.）
  h = h.replace(/\.+$/, '');
  return h;
}

function isLoopbackHost(hostname) {
  const h = normalizeHostname(hostname);
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  if (h === '0:0:0:0:0:0:0:1') return true;
  if (net.isIP(h) === 4 && h.startsWith('127.')) return true;
  return false;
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

function expandEmbeddedV4Hex(hiHex, loHex) {
  const hi = parseInt(hiHex, 16);
  const lo = parseInt(loHex, 16);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return '';
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function isPrivateOrReservedIPv6(ip) {
  const lower = normalizeHostname(ip);
  if (!lower) return false;
  if (lower === '::' || lower === '::1') return true;
  if (/^(0+:){7}0*1$/.test(lower) || /^(0+:){7}0+$/.test(lower)) return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // fc00::/7 ULA
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true; // fe80::/10
  if (lower.startsWith('ff')) return true; // multicast
  if (lower.startsWith('100::')) return true; // discard-only
  if (lower.startsWith('2001:db8:')) return true; // documentation
  // NAT64: 64:ff9b::/96 and 64:ff9b:1::/48
  if (lower.startsWith('64:ff9b:') || lower.startsWith('0064:ff9b:')) {
    const v4Direct = /64:ff9b(?::[0-9a-f]{0,4})*::(\d+\.\d+\.\d+\.\d+)$/i.exec(lower);
    if (v4Direct) return isPrivateOrReservedIPv4(v4Direct[1]);
    const v4Hex = /64:ff9b(?::[0-9a-f]{0,4})*::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(lower);
    if (v4Hex) return isPrivateOrReservedIPv4(expandEmbeddedV4Hex(v4Hex[1], v4Hex[2]));
    return true;
  }
  // IPv4-mapped IPv6: ::ffff:a.b.c.d / ::ffff:xxxx:yyyy / ::ffff:0:...
  if (lower.startsWith('::ffff:')) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lower);
    if (mapped) return isPrivateOrReservedIPv4(mapped[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(lower);
    if (mappedHex) return isPrivateOrReservedIPv4(expandEmbeddedV4Hex(mappedHex[1], mappedHex[2]));
    return true;
  }
  return false;
}

function isBlockedHost(host) {
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return true;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4 && isPrivateOrReservedIPv4(host)) return true;
  if (ipVer === 6 && isPrivateOrReservedIPv6(host)) return true;
  return false;
}

/**
 * 统一校验模型/外部 API URL。
 * 说明：本校验基于 URL 字面量与主机名/IP，不防御运行时 DNS rebinding；
 * 若接入不受信任的自定义域名，需在操作系统/网络出口层做进一步限制。
 * opts: { allowLocalHttp?: boolean, requireLocalOptIn?: boolean }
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

  const host = normalizeHostname(u.hostname);
  if (!host) return { ok: false, error: '接口地址缺少主机名' };

  if (u.protocol === 'http:') {
    if (!isLoopbackHost(host)) {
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

  if (isLoopbackHost(host) && !o.allowLocalHttp) {
    return { ok: false, error: 'https 接口不允许指向回环地址（如需本机模型请显式开启 allowLocalHttp）' };
  }
  if (isBlockedHost(host) && !(isLoopbackHost(host) && o.allowLocalHttp)) {
    return { ok: false, error: '接口地址不允许指向本机、私网、链路本地、NAT64 或保留地址' };
  }

  return { ok: true, error: '', url: u.toString() };
}

/**
 * 校验 apiKeyEnv / env 环境变量名，拒绝任意系统/云/SCM 密钥变量与疑似密钥值。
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
  if (BLOCKED_ENV_NAMES.has(name) || BLOCKED_ENV_PREFIXES.some(pf => name.startsWith(pf))) {
    return { ok: false, error: '不允许引用受保护的系统、云平台或非 AI 服务环境变量' };
  }
  const pid = String(providerId || '').trim().toLowerCase();
  if (pid && Object.prototype.hasOwnProperty.call(PROVIDER_ENV_ALLOWLIST, pid)) {
    if (!PROVIDER_ENV_ALLOWLIST[pid].includes(name)) {
      return { ok: false, error: `服务商 ${pid} 的 apiKeyEnv 必须是 ${PROVIDER_ENV_ALLOWLIST[pid].join(' 或 ')}` };
    }
    return { ok: true, error: '' };
  }
  if (!/_API_KEY$/.test(name)) {
    return { ok: false, error: '自定义服务商环境变量名必须以 _API_KEY 结尾（禁止引用 _TOKEN 或通用 _KEY）' };
  }
  return { ok: true, error: '' };
}

/** 校验 https 外部网页 URL（web:open 与 setWindowOpenHandler 共用；拒绝私网/回环/元数据） */
function validateExternalHttpsUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return { ok: false, error: '网址不能为空' };
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return { ok: false, error: '网址不允许包含空白或控制字符' };
  let u = null;
  try { u = new URL(s); } catch (e) { return { ok: false, error: '网址格式无效' }; }
  if (u.protocol !== 'https:') return { ok: false, error: '仅支持打开 https 网页入口' };
  if (u.username || u.password) return { ok: false, error: '网址不允许包含账号密码' };
  const host = normalizeHostname(u.hostname);
  if (isLoopbackHost(host) || isBlockedHost(host)) {
    return { ok: false, error: '不允许打开本机、私网、元数据或保留地址' };
  }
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
  normalizeHostname,
  isPrivateOrReservedIPv4,
  isPrivateOrReservedIPv6
};

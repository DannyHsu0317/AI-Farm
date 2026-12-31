// 统一 URL 与 API Key 环境变量名校验（ai.js / models.js / config.js 共用）
'use strict';

const net = require('net');
const { looksLikeSecret } = require('./config');

const PROVIDER_ENV_ALLOWLIST = Object.freeze({
  glm: ['ZHIPUAI_API_KEY', 'GLM_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  doubao: ['ARK_API_KEY', 'VOLCENGINE_ARK_API_KEY', 'DOUBAO_API_KEY'],
  adaption: ['ADAPTION_API_KEY'],
  amd: ['AMD_API_KEY', 'AMD_TOKENLAB_API_KEY'],
  groq: ['GROQ_API_KEY']
});

const PROVIDER_HOST_ALLOWLIST = Object.freeze({
  glm: ['open.bigmodel.cn'],
  deepseek: ['api.deepseek.com'],
  openai: ['api.openai.com'],
  gemini: ['generativelanguage.googleapis.com'],
  doubao: [
    'ark.cn-beijing.volces.com',
    'ark.cn-shanghai.volces.com',
    'ark.cn-guangzhou.volces.com',
    'ark.ap-southeast.bytepluses.com'
  ],
  adaption: ['api.prod.adaptionlabs.ai'],
  amd: ['api.tokenlab.amd.com'],
  groq: ['api.groq.com']
});

const OFFICIAL_ENV_TO_PROVIDER = Object.freeze({
  ZHIPUAI_API_KEY: 'glm',
  GLM_API_KEY: 'glm',
  DEEPSEEK_API_KEY: 'deepseek',
  OPENAI_API_KEY: 'openai',
  GEMINI_API_KEY: 'gemini',
  GOOGLE_API_KEY: 'gemini',
  ARK_API_KEY: 'doubao',
  VOLCENGINE_ARK_API_KEY: 'doubao',
  DOUBAO_API_KEY: 'doubao',
  ADAPTION_API_KEY: 'adaption',
  AMD_API_KEY: 'amd',
  AMD_TOKENLAB_API_KEY: 'amd',
  GROQ_API_KEY: 'groq'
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

function expandIPv6Groups(raw) {
  let s = normalizeHostname(raw);
  if (!s) return null;
  const pctIdx = s.indexOf('%');
  if (pctIdx >= 0) s = s.slice(0, pctIdx);
  // 末尾带 dotted IPv4（例如 ::ffff:10.0.0.1 或 ::10.0.0.1）
  const v4Tail = /:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4Tail) {
    const parts = v4Tail[1].split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    s = s.slice(0, v4Tail.index + 1) + hi + ':' + lo;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const full = halves.length === 2
    ? left.concat(Array(missing).fill('0'), right)
    : left;
  if (full.length !== 8) return null;
  const nums = [];
  for (const g of full) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    nums.push(parseInt(g, 16));
  }
  return nums;
}

function groupsToIPv4(hi, lo) {
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function isPrivateOrReservedIPv6(ip) {
  const lower = normalizeHostname(ip);
  if (!lower) return false;
  const g = expandIPv6Groups(lower);
  if (!g) return true; // 无法解析的 IPv6 字面量按 fail-closed 拒绝
  const isAllZero = g.every(x => x === 0);
  if (isAllZero) return true; // ::
  if (g.slice(0, 7).every(x => x === 0) && g[7] === 1) return true; // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  // IPv4-mapped ::ffff:0:0/96
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return isPrivateOrReservedIPv4(groupsToIPv4(g[6], g[7]));
  }
  // IPv4-translated ::ffff:0:0:0/96
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return isPrivateOrReservedIPv4(groupsToIPv4(g[6], g[7]));
  }
  // IPv4-compatible ::/96 (deprecated, e.g. ::10.0.0.1 / ::127.0.0.1)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isPrivateOrReservedIPv4(groupsToIPv4(g[6], g[7]));
  }
  // NAT64: 64:ff9b::/96 and 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b) {
    if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return isPrivateOrReservedIPv4(groupsToIPv4(g[6], g[7]));
    }
    return true;
  }
  // 6to4: 2002::/16 (embedded IPv4 in groups 1 & 2)
  if (g[0] === 0x2002) {
    return isPrivateOrReservedIPv4(groupsToIPv4(g[1], g[2]));
  }
  // Teredo: 2001:0000::/32 (server IPv4 in groups 2 & 3, client IPv4 XOR 0xffff in groups 6 & 7)
  if (g[0] === 0x2001 && g[1] === 0x0000) {
    const serverV4 = groupsToIPv4(g[2], g[3]);
    const clientV4 = groupsToIPv4(g[6] ^ 0xffff, g[7] ^ 0xffff);
    return isPrivateOrReservedIPv4(clientV4) || isPrivateOrReservedIPv4(serverV4);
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

/**
 * 校验官方 providerId 或官方密钥环境变量是否绑定到了对应官方域名。
 * 如需使用自建网关/反向代理，须显式开启 allowCustomHost: true。
 */
function validateProviderHost(rawUrl, providerId, apiKeyEnv, opts) {
  const o = opts || {};
  if (o.allowCustomHost === true) return { ok: true, error: '' };
  const s = String(rawUrl || '').trim();
  if (!s) return { ok: true, error: '' };
  let host = '';
  try { host = normalizeHostname(new URL(s).hostname); } catch (e) { return { ok: false, error: '接口地址不是有效的 URL' }; }

  const pid = String(providerId || '').trim().toLowerCase();
  const envName = String(apiKeyEnv || '').trim();
  const boundPid = Object.prototype.hasOwnProperty.call(PROVIDER_HOST_ALLOWLIST, pid)
    ? pid
    : (Object.prototype.hasOwnProperty.call(OFFICIAL_ENV_TO_PROVIDER, envName) ? OFFICIAL_ENV_TO_PROVIDER[envName] : '');

  if (!boundPid) return { ok: true, error: '' };
  const allowedHosts = PROVIDER_HOST_ALLOWLIST[boundPid];
  if (!allowedHosts.includes(host)) {
    return {
      ok: false,
      error: `官方服务商/密钥（${boundPid}）仅允许访问官方域名（${allowedHosts.join('、')}）；若使用自建网关，请改用自定义服务商或显式开启 allowCustomHost`
    };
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
  PROVIDER_HOST_ALLOWLIST,
  OFFICIAL_ENV_TO_PROVIDER,
  validateApiUrl,
  validateApiKeyEnv,
  validateProviderHost,
  validateExternalHttpsUrl,
  sanitizeFileSegment,
  normalizeHostname,
  isLoopbackHost,
  isPrivateOrReservedIPv4,
  isPrivateOrReservedIPv6
};

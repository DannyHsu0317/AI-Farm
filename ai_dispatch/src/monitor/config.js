// AI Farm Monitor · 监控服务配置
//
// 职责：
//   1. 解析数据目录、配置文件位置（默认 %APPDATA%\AI 调度台\monitor\config.json）
//   2. 支持每成员独立令牌（tokens 数组：{ token, memberId, accessRole, workspace }）；
//      保留旧版单 token 兼容为 admin 并打印迁移警告
//   3. 计算监听地址（--insecure 强制仅绑定 127.0.0.1；0.0.0.0 或公网地址需显式确认）
//   4. 校验 TLS 证书：启用 TLS 但缺证书时明确报错，绝不降级为明文
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DEFAULT_PORT = 8443;
const MIN_TOKEN_LENGTH = 32;
const VALID_ROLES = new Set(['admin', 'member']);
const VALID_WORKSPACES = new Set(['engineering', 'accounting', 'shared']);

function tryChmod(file, mode) {
  try { fs.chmodSync(file, mode); } catch (e) { /* ignore on Windows */ }
}

/** 默认用户数据目录（与调度台一致：安装版 %APPDATA%\AI 调度台） */
function defaultUserDataDir() {
  if (process.env.AIFARM_USER_DATA) return process.env.AIFARM_USER_DATA;
  if (process.env.AI_FARM_DATA_DIR) return process.env.AI_FARM_DATA_DIR;
  if (process.platform === 'win32') {
    const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appdata, 'AI 调度台');
  }
  return path.join(os.homedir(), '.ai-dispatch');
}

/** 默认配置模板（首次运行写入磁盘，mode 0600） */
function defaultConfig() {
  return {
    _说明: 'AI Farm Monitor 只读监控服务配置。推荐使用 tokens 数组按成员签发独立令牌；修改后需重启服务。',
    port: DEFAULT_PORT,
    bind: 'auto',
    allowPublicBind: false,
    tokens: [
      {
        token: crypto.randomBytes(24).toString('hex'),
        memberId: 'admin',
        accessRole: 'admin',
        workspace: 'shared'
      }
    ],
    tls: {
      enabled: true,
      certFile: 'certs/server.crt',
      keyFile: 'certs/server.key'
    },
    allowInsecureHttp: false,
    pollMs: 1000,
    heartbeatIntervalMs: 15000,
    heartbeatTimeoutMs: 45000,
    staleDataSec: 120,
    agentStaleSec: 600,
    logPreviewBytes: 204800
  };
}

function isIPv4(ip) {
  return /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(ip) &&
    ip.split('.').every(x => Number(x) >= 0 && Number(x) <= 255);
}

/** 地址分类：loopback / tailscale / lan / other */
function classifyAddress(ip) {
  if (!isIPv4(ip)) return 'other';
  const p = ip.split('.').map(Number);
  if (p[0] === 127) return 'loopback';
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return 'tailscale';   // 100.64.0.0/10
  if (p[0] === 10) return 'lan';
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return 'lan';
  if (p[0] === 192 && p[1] === 168) return 'lan';
  return 'other';
}

/** 列出本机所有 IPv4 网卡地址（不含 internal） */
function listIPv4() {
  const out = [];
  const nics = os.networkInterfaces();
  for (const name of Object.keys(nics)) {
    for (const a of nics[name] || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ name: name, address: a.address, kind: classifyAddress(a.address) });
    }
  }
  return out;
}

/**
 * 解析监听地址：
 *   'auto'（默认）→ 127.0.0.1 + 所有 Tailscale 地址 + 所有局域网私有地址
 *   显式字符串 / 数组 → 按给定地址监听（0.0.0.0 或公网地址由调用方强制确认）
 */
function resolveBind(bind, nics) {
  const list = nics || listIPv4();
  if (!bind || bind === 'auto') {
    const ips = ['127.0.0.1'];
    for (const n of list) {
      if (n.kind === 'tailscale' || n.kind === 'lan') {
        if (!ips.includes(n.address)) ips.push(n.address);
      }
    }
    return ips;
  }
  const arr = Array.isArray(bind) ? bind : String(bind).split(',').map(s => s.trim()).filter(Boolean);
  const ips = [];
  for (const ip of arr) {
    if (ip === 'auto') return resolveBind('auto', list);
    if (!isIPv4(ip)) throw new Error('监听地址格式无效：' + ip);
    if (!ips.includes(ip)) ips.push(ip);
  }
  return ips.length ? ips : ['127.0.0.1'];
}

function validateBindSafety(bindList, opts) {
  const o = opts || {};
  const list = Array.isArray(bindList) ? bindList : [];
  if (o.insecure) {
    return ['127.0.0.1'];
  }
  const risky = list.filter(ip => ip === '0.0.0.0' || classifyAddress(ip) === 'other');
  if (risky.length > 0 && !o.allowPublicBind) {
    throw new Error(
      '拒绝绑定通配或公网地址（' + risky.join(', ') + '）；' +
      '建议仅绑定 127.0.0.1 / Tailscale / 局域网地址。' +
      '如确需监听，请显式传入 --allow-public-bind 或在配置中设置 allowPublicBind: true'
    );
  }
  return list;
}

/**
 * 解析 tokens 数组与兼容的旧版单 token，强制最小长度 32 字符。
 */
function resolveTokenEntries(cfg, configPath) {
  const entries = [];
  const warnings = [];
  const seen = new Set();
  const seenMemberIds = new Set();

  function addEntry(item, label, isLegacy, isEnvAdmin) {
    const tok = String((item && item.token) || '').trim();
    if (!tok) throw new Error(`令牌配置无效（${label}）：token 不能为空`);
    if (tok.length < MIN_TOKEN_LENGTH) {
      throw new Error(`访问令牌过短（${label}，至少 ${MIN_TOKEN_LENGTH} 个字符），请修改 ${configPath || 'config.json'}`);
    }
    const digestHex = crypto.createHash('sha256').update(tok, 'utf8').digest('hex');
    if (seen.has(digestHex)) {
      throw new Error(`令牌配置冲突（${label}）：存在重复的令牌`);
    }
    const memberId = String((item && item.memberId) || (isLegacy ? 'admin' : '')).trim();
    if (!memberId) throw new Error(`令牌配置无效（${label}）：缺少 memberId`);
    if (seenMemberIds.has(memberId)) {
      throw new Error(`令牌配置冲突（${label}）：存在重复的 memberId（${memberId}）`);
    }
    const rawRole = String((item && item.accessRole) || '').trim().toLowerCase();
    if (!rawRole || !VALID_ROLES.has(rawRole)) {
      throw new Error(`令牌配置无效（${label}）：accessRole 必须是 admin 或 member`);
    }
    const rawWs = String((item && item.workspace) || '').trim().toLowerCase();
    if (!rawWs || !VALID_WORKSPACES.has(rawWs)) {
      throw new Error(`令牌配置无效（${label}）：workspace 必须是 engineering、accounting 或 shared`);
    }
    seen.add(digestHex);
    seenMemberIds.add(memberId);
    entries.push({
      token: tok,
      digest: Buffer.from(digestHex, 'hex'),
      principal: Object.freeze({ memberId, accessRole: rawRole, workspace: rawWs, legacy: !!isLegacy, envAdmin: !!isEnvAdmin })
    });
  }

  if (Array.isArray(cfg.tokens) && cfg.tokens.length > 0) {
    for (let i = 0; i < cfg.tokens.length; i++) {
      addEntry(cfg.tokens[i], `tokens[${i}]`, false, false);
    }
  }

  if (cfg.token) {
    const legacyTok = String(cfg.token).trim();
    const legacyHex = crypto.createHash('sha256').update(legacyTok, 'utf8').digest('hex');
    if (!seen.has(legacyHex)) {
      const isEnvAdmin = !!cfg._envAdminToken;
      addEntry(
        { token: legacyTok, memberId: isEnvAdmin ? 'env-admin' : 'admin', accessRole: 'admin', workspace: 'shared' },
        isEnvAdmin ? 'AIFARM_MONITOR_TOKEN' : 'legacy token',
        true,
        isEnvAdmin
      );
      if (isEnvAdmin) {
        warnings.push('检测到环境变量 AIFARM_MONITOR_TOKEN（显式 admin 令牌），建议迁移至 tokens 数组按成员签发独立令牌。');
      } else {
        warnings.push('检测到旧版单 token 配置（映射为 admin，已弃用）。建议迁移至 tokens 数组按成员签发独立令牌后移除 token 字段。');
      }
    }
  }

  if (entries.length === 0) {
    throw new Error('监控服务缺少访问令牌配置（请在 tokens 数组中配置至少一个成员令牌）');
  }
  return { entries, warnings };
}

/**
 * 载入或创建配置。
 * opts: { configPath, userDataDir, port, bind, insecure, cert, key, allowPublicBind }
 */
function loadConfig(opts) {
  const o = opts || {};
  const userDataDir = path.resolve(o.userDataDir || defaultUserDataDir());
  const monitorDir = path.join(userDataDir, 'monitor');
  const configPath = path.resolve(o.configPath || path.join(monitorDir, 'config.json'));
  let created = false;
  let cfg = null;
  if (fs.existsSync(configPath)) {
    tryChmod(configPath, 0o600);
    try {
      cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (e) {
      throw new Error('配置文件解析失败：' + configPath + '（' + e.message + '）');
    }
  } else {
    cfg = defaultConfig();
    created = true;
    fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });
    tryChmod(configPath, 0o600);
  }

  // 补齐缺省字段（兼容旧配置，不覆盖已有 token / tokens）
  const def = defaultConfig();
  for (const k of Object.keys(def)) {
    if (k === 'tokens') continue;
    if (cfg[k] === undefined) cfg[k] = def[k];
  }
  if (!cfg.tls || typeof cfg.tls !== 'object') cfg.tls = def.tls;
  if (cfg.tls.enabled === undefined) cfg.tls.enabled = true;
  if (!cfg.token && (!Array.isArray(cfg.tokens) || cfg.tokens.length === 0)) {
    cfg.tokens = def.tokens;
  }
  if (process.env.AIFARM_MONITOR_TOKEN) {
    cfg.token = process.env.AIFARM_MONITOR_TOKEN;
    cfg._envAdminToken = true;
  }

  // 命令行覆盖
  if (o.port !== undefined && o.port !== null) cfg.port = Number(o.port);
  if (o.bind !== undefined && o.bind !== null) cfg.bind = o.bind;
  if (o.cert) { cfg.tls.certFile = o.cert; cfg.tls.enabled = true; }
  if (o.key) cfg.tls.keyFile = o.key;
  if (o.insecure) { cfg.tls.enabled = false; cfg.allowInsecureHttp = true; cfg.bind = '127.0.0.1'; }
  if (o.allowPublicBind === true) cfg.allowPublicBind = true;

  if (!Number.isInteger(cfg.port) || cfg.port < 0 || cfg.port > 65535) {
    throw new Error('端口配置无效：' + cfg.port);
  }

  const resolvedTokens = resolveTokenEntries(cfg, configPath);
  if (!cfg.token && resolvedTokens.entries[0]) {
    cfg.token = resolvedTokens.entries[0].token;
  }

  return {
    config: cfg,
    tokenEntries: resolvedTokens.entries,
    warnings: resolvedTokens.warnings,
    configPath: configPath,
    monitorDir: path.dirname(configPath),
    userDataDir: userDataDir,
    dataDir: path.join(userDataDir, 'data'),
    logsDir: path.join(userDataDir, 'logs'),
    created: created
  };
}

/** 把证书相对路径解析为绝对路径（相对 monitorDir） */
function resolveMonitorFile(monitorDir, file) {
  if (!file) return '';
  return path.isAbsolute(file) ? file : path.resolve(monitorDir, file);
}

/**
 * 读取 TLS 证书。
 * 启用 TLS 但证书缺失/损坏时抛错（code = NO_CERT / BAD_CERT），不静默降级。
 */
function loadTls(cfg, monitorDir) {
  const t = cfg.tls || {};
  if (!t.enabled) {
    if (!cfg.allowInsecureHttp) {
      const e = new Error('配置要求 TLS，但未启用证书；如确需明文调试，请显式设置 allowInsecureHttp=true（仅限本机调试）');
      e.code = 'NO_CERT';
      throw e;
    }
    return { enabled: false };
  }
  const certPath = resolveMonitorFile(monitorDir, t.certFile || 'certs/server.crt');
  const keyPath = resolveMonitorFile(monitorDir, t.keyFile || 'certs/server.key');
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    const e = new Error(
      '未找到 TLS 证书，服务拒绝以明文启动。\n' +
      '  证书路径：' + certPath + '\n' +
      '  私钥路径：' + keyPath + '\n' +
      '  解决方式（任选其一）：\n' +
      '    1) 生成本机自签名证书：node scripts/monitor-cert.js\n' +
      '    2) 使用 Tailscale 官方证书：tailscale cert <主机名>.<tailnet>.ts.net\n' +
      '    3) 仅本机调试：node src/monitor/server.js --insecure（强制仅绑 127.0.0.1）');
    e.code = 'NO_CERT';
    throw e;
  }
  const key = fs.readFileSync(keyPath, 'utf8');
  const cert = fs.readFileSync(certPath, 'utf8');
  let info = {};
  try {
    const x = new crypto.X509Certificate(cert);
    info = {
      subject: x.subject,
      issuer: x.issuer,
      validFrom: x.validFrom,
      validTo: x.validTo,
      fingerprint256: x.fingerprint256,
      san: x.subjectAltName || ''
    };
  } catch (e) {
    const err = new Error('TLS 证书解析失败：' + e.message);
    err.code = 'BAD_CERT';
    throw err;
  }
  return Object.assign({ enabled: true, cert: cert, key: key, certPath: certPath, keyPath: keyPath }, info);
}

module.exports = {
  DEFAULT_PORT, MIN_TOKEN_LENGTH, defaultUserDataDir, defaultConfig, isIPv4, classifyAddress,
  listIPv4, resolveBind, validateBindSafety, resolveTokenEntries, loadConfig, loadTls, resolveMonitorFile
};

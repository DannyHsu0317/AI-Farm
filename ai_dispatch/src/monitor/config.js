// AI Farm Monitor · 监控服务配置
//
// 职责：
//   1. 解析数据目录、配置文件位置（默认 %APPDATA%\AI 调度台\monitor\config.json）
//   2. 首次启动自动生成访问令牌（不写死任何密钥）
//   3. 计算监听地址（默认仅回环 + Tailscale + 局域网私有地址，不监听公网网卡）
//   4. 校验 TLS 证书：启用 TLS 但缺证书时明确报错，绝不降级为明文
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DEFAULT_PORT = 8443;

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

/** 默认配置模板（首次运行写入磁盘） */
function defaultConfig() {
  return {
    _说明: 'AI Farm Monitor 只读监控服务配置。token 为访问令牌，请勿外泄；修改后需重启服务。',
    port: DEFAULT_PORT,
    bind: 'auto',
    token: crypto.randomBytes(24).toString('hex'),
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
 *   显式字符串 / 数组 → 按给定地址监听（允许 0.0.0.0，但由调用方给出警告）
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

/**
 * 载入或创建配置。
 * opts: { configPath, userDataDir, port, bind, insecure, cert, key }
 */
function loadConfig(opts) {
  const o = opts || {};
  const userDataDir = path.resolve(o.userDataDir || defaultUserDataDir());
  const monitorDir = path.join(userDataDir, 'monitor');
  const configPath = path.resolve(o.configPath || path.join(monitorDir, 'config.json'));
  let created = false;
  let cfg = null;
  if (fs.existsSync(configPath)) {
    try {
      cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (e) {
      throw new Error('配置文件解析失败：' + configPath + '（' + e.message + '）');
    }
  } else {
    cfg = defaultConfig();
    created = true;
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf8');
  }

  // 补齐缺省字段（兼容旧配置）
  const def = defaultConfig();
  for (const k of Object.keys(def)) {
    if (cfg[k] === undefined) cfg[k] = def[k];
  }
  if (!cfg.tls || typeof cfg.tls !== 'object') cfg.tls = def.tls;
  if (cfg.tls.enabled === undefined) cfg.tls.enabled = true;
  if (!cfg.token) cfg.token = crypto.randomBytes(24).toString('hex');
  if (process.env.AIFARM_MONITOR_TOKEN) cfg.token = process.env.AIFARM_MONITOR_TOKEN;

  // 命令行覆盖
  if (o.port !== undefined && o.port !== null) cfg.port = Number(o.port);
  if (o.bind !== undefined && o.bind !== null) cfg.bind = o.bind;
  if (o.cert) { cfg.tls.certFile = o.cert; cfg.tls.enabled = true; }
  if (o.key) cfg.tls.keyFile = o.key;
  if (o.insecure) { cfg.tls.enabled = false; cfg.allowInsecureHttp = true; }

  if (!Number.isInteger(cfg.port) || cfg.port < 0 || cfg.port > 65535) {
    throw new Error('端口配置无效：' + cfg.port);
  }
  cfg.token = String(cfg.token);
  if (cfg.token.length < 16) {
    throw new Error('访问令牌过短（至少 16 个字符），请修改 ' + configPath + ' 中的 token');
  }

  return {
    config: cfg,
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
 * 返回 { enabled, key, cert, certPath, keyPath, fingerprint256, subject, validTo, san }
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
      '    1) 生成本机自签名证书（Tailscale IP + 局域网 IP 自动写入 SAN）：\n' +
      '         node scripts/monitor-cert.js\n' +
      '       然后把 certs/server.crt 安装到 iPhone 并在「证书信任设置」中开启完全信任；\n' +
      '    2) 使用 Tailscale 官方证书（需在 Tailscale 管理后台开启 HTTPS）：\n' +
      '         tailscale cert <主机名>.<tailnet>.ts.net\n' +
      '       把生成的 .crt / .key 路径填到 config.json 的 tls.certFile / tls.keyFile；\n' +
      '    3) 仅本机调试：node src/monitor/server.js --insecure（明文 HTTP，勿用于跨设备）');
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
  DEFAULT_PORT, defaultUserDataDir, defaultConfig, isIPv4, classifyAddress,
  listIPv4, resolveBind, loadConfig, loadTls, resolveMonitorFile
};

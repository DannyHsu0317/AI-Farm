// AI Farm Monitor · 生成本机自签名 TLS 证书（供 HTTPS / WSS 使用）
//
// 用法：
//   node scripts/monitor-cert.js [--user-data-dir <dir>] [--out-dir <dir>] [--days 825] [--force]
//
// 说明：
//   - 证书 SAN 自动包含：localhost、主机名、127.0.0.1、本机 Tailscale IP、局域网私有 IP
//   - 生成 server.crt / server.key / server.cer（与 crt 内容相同，便于 iOS 安装描述文件）
//   - 依赖 openssl 命令（Git for Windows 自带；仅生成证书时需要，监控服务运行时不依赖）
//   - iOS 需要在「设置 → 通用 → VPN 与设备管理」安装证书，再到
//     「设置 → 通用 → 关于本机 → 证书信任设置」开启完全信任
//   - 更推荐的方式：tailscale cert <主机名>.<tailnet>.ts.net（受系统信任，无需安装证书）
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const monConfig = require('../src/monitor/config');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') { out.force = true; continue; }
    if (a === '--help' || a === '-h') { out.help = true; continue; }
    if (a.startsWith('--')) {
      const key = a.slice(2).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
      out[key] = argv[i + 1];
      i++;
    }
  }
  return out;
}

function findOpenssl() {
  const probe = bin => {
    if (!bin) return null;
    try {
      const r = spawnSync(bin, ['version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15000,
        windowsHide: true
      });
      if (r.status === 0 && /OpenSSL/i.test(r.stdout || '')) return { bin, version: String(r.stdout).trim() };
    } catch (e) { /* try next */ }
    return null;
  };
  if (process.env.OPENSSL_BIN) {
    const hit = probe(process.env.OPENSSL_BIN);
    if (hit) return hit;
  }
  const cands = ['openssl'];
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'D:\\Program Files']) {
      if (!base) continue;
      cands.push(path.join(base, 'Git', 'usr', 'bin', 'openssl.exe'));
      cands.push(path.join(base, 'Git', 'mingw64', 'bin', 'openssl.exe'));
    }
    try {
      const w = spawnSync('where', ['openssl'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, windowsHide: true });
      if (w.status === 0 && w.stdout) {
        for (const line of w.stdout.split(/\r?\n/)) if (line.trim()) cands.push(line.trim());
      }
    } catch (e) { /* ignore */ }
  }
  const seen = new Set();
  for (const c of cands) {
    if (!c || seen.has(c)) continue;
    seen.add(c);
    const hit = probe(c);
    if (hit) return hit;
  }
  return null;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write('用法：node scripts/monitor-cert.js [--user-data-dir <dir>] [--out-dir <dir>] [--days 825] [--force]\n');
    return 0;
  }
  const userDataDir = path.resolve(args.userDataDir || monConfig.defaultUserDataDir());
  const outDir = path.resolve(args.outDir || path.join(userDataDir, 'monitor', 'certs'));
  const days = Math.max(1, Math.min(825, Number(args.days) || 825));
  const certFile = path.join(outDir, 'server.crt');
  const keyFile = path.join(outDir, 'server.key');

  if (fs.existsSync(certFile) && fs.existsSync(keyFile) && !args.force) {
    const x = new crypto.X509Certificate(fs.readFileSync(certFile, 'utf8'));
    process.stdout.write('证书已存在（未覆盖，如需重新生成请加 --force）：\n' +
      '  证书：' + certFile + '\n  私钥：' + keyFile + '\n' +
      '  有效期至：' + x.validTo + '\n  SHA-256：' + x.fingerprint256 + '\n');
    return 0;
  }

  const osl = findOpenssl();
  if (!osl) {
    process.stderr.write('未找到 openssl 命令。可选方案：\n' +
      '  1) 安装 Git for Windows（自带 openssl），或设置环境变量 OPENSSL_BIN 指向 openssl.exe；\n' +
      '  2) 使用 Tailscale 官方证书：在 Tailscale 管理后台开启 HTTPS，然后执行\n' +
      '       tailscale cert <主机名>.<tailnet>.ts.net\n' +
      '     把生成的 .crt / .key 填到 monitor/config.json 的 tls.certFile / tls.keyFile。\n');
    return 1;
  }

  const nics = monConfig.listIPv4();
  const dns = ['localhost', os.hostname()];
  const ips = ['127.0.0.1'];
  for (const n of nics) {
    if ((n.kind === 'tailscale' || n.kind === 'lan') && !ips.includes(n.address)) ips.push(n.address);
  }
  const san = dns.map(d => 'DNS:' + d).concat(ips.map(ip => 'IP:' + ip)).join(',');
  const cn = 'AI Farm Monitor (' + os.hostname() + ')';

  fs.mkdirSync(outDir, { recursive: true });
  const opensslCnf = path.join(outDir, 'openssl.cnf');
  const cnf = [
    '[req]',
    'default_bits = 2048',
    'prompt = no',
    'default_md = sha256',
    'distinguished_name = dn',
    'x509_extensions = v3_ext',
    '[dn]',
    'CN = ' + cn,
    'O = AI Farm Monitor',
    '[v3_ext]',
    'basicConstraints = critical,CA:TRUE',
    'keyUsage = critical,digitalSignature,keyEncipherment,keyCertSign',
    'extendedKeyUsage = serverAuth',
    'subjectAltName = ' + san,
    ''
  ].join('\n');
  fs.writeFileSync(opensslCnf, cnf, 'utf8');

  const r = spawnSync(osl.bin, [
    'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', String(days), '-nodes',
    '-keyout', keyFile, '-out', certFile, '-config', opensslCnf
  ], { encoding: 'utf8', timeout: 60000, windowsHide: true });

  if (r.status !== 0 || !fs.existsSync(certFile) || !fs.existsSync(keyFile)) {
    process.stderr.write('生成证书失败：\n' + String(r.stderr || r.stdout || r.error || '未知错误') + '\n');
    return 1;
  }
  try { fs.chmodSync(keyFile, 0o600); } catch (e) { /* Windows 上忽略 */ }
  // 便于 iOS 安装的副本（PEM 内容相同）
  fs.copyFileSync(certFile, path.join(outDir, 'server.cer'));

  const x = new crypto.X509Certificate(fs.readFileSync(certFile, 'utf8'));
  process.stdout.write([
    '已生成自签名 TLS 证书（' + osl.version + '）：',
    '  证书：' + certFile,
    '  副本：' + path.join(outDir, 'server.cer') + '（用于 iOS 安装）',
    '  私钥：' + keyFile,
    '  CN：' + cn,
    '  SAN：' + san,
    '  有效期至：' + x.validTo,
    '  SHA-256 指纹：' + x.fingerprint256,
    '',
    '下一步：',
    '  1) 启动监控服务：node src/monitor/server.js（或双击 start-monitor.bat）',
    '  2) iPhone 安装证书：把 server.cer 传到手机 → 设置 → 通用 → VPN 与设备管理 → 安装；',
    '     再到 设置 → 通用 → 关于本机 → 证书信任设置 → 对「AI Farm Monitor」开启完全信任',
    '  3) iOS App 里服务器地址填 https://' + (ips.find(ip => monConfig.classifyAddress(ip) === 'tailscale') || ips[1] || '127.0.0.1') + ':8443',
    ''
  ].join('\n'));
  return 0;
}

if (require.main === module) process.exit(main());
module.exports = { findOpenssl };

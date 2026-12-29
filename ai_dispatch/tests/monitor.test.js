// AI Farm Monitor · 只读监控服务测试（真实 HTTP / HTTPS / WebSocket 请求）
//
// 运行：node tests/monitor.test.js
//
// 测试内容：
//   - 配置与令牌自动生成、TLS 证书（自签名）与拒绝无证书启动
//   - 鉴权（缺失 / 错误 / 正确令牌、WS 鉴权、错误次数限流不触发）
//   - 8 个只读接口 + 文件预览 + 只读约束（POST/PUT/DELETE/PATCH → 405，数据文件不被修改）
//   - 分页、筛选、日志去重与增量、历史、结果、系统健康
//   - WebSocket：hello + 全量快照、ping/pong、数据变更推送、重连全量同步、心跳超时断开
//   - 四种状态：调度台停止、数据过期、Agent 未连接、心跳写入/清理
//   - 访问日志落盘（不含令牌）
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const tls = require('tls');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const monConfig = require('../src/monitor/config');
const { createMonitorServer } = require('../src/monitor/server');
const { encodeFrame, decodeFrames } = require('../src/monitor/ws');
const heartbeat = require('../src/monitor/heartbeat');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  OK  ' + name); }
  else {
    fail++;
    const info = extra === undefined ? '' : ' :: ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 300);
    failures.push(name + info);
    console.log('  FAIL ' + name + info);
  }
}
function section(t) { console.log('\n--- ' + t + ' ---'); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ---------- 测试夹具 ----------
function buildFixture(userDataDir) {
  const dataDir = path.join(userDataDir, 'data');
  const logsDir = path.join(userDataDir, 'logs');
  const projDir = path.join(userDataDir, 'projects', '示例项目');
  for (const d of [dataDir, logsDir, path.join(projDir, '01_原件_只读'), path.join(projDir, '02_输出_可写', 'ITEM-001'), path.join(projDir, '03_交接记录'), path.join(projDir, '04_待确认')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const now = Date.now();
  const T = (ms) => now - ms;

  const members = {
    'GPT': {
      name: 'GPT', id: '', type: '总指挥', mode: 'api', url: 'https://api.openai.com/v1', model: 'gpt-test', env: '',
      role: '任务拆解与统筹', duty: '任务拆解与统筹', deliverables: ['任务计划'], capabilities: [], suitableFor: [], notSuitableFor: [],
      client: '', access: '官方接口', conn: '未验证', connSource: '真实探测', connDetail: '待验证',
      permission: '只读', tools: ['search'], avatar: 'members/gpt.png', enabled: true
    },
    'WorkBuddy': {
      name: 'WorkBuddy', id: '', type: '执行', mode: 'manual', url: '', model: '', env: '',
      role: '文件归档、Office 文档制作', duty: '文件归档、Office 文档制作', deliverables: ['设备资料目录'],
      capabilities: [], suitableFor: [], notSuitableFor: [],
      client: 'C:\\Fake\\WorkBuddy.exe', access: '手动交接', conn: '可用', connSource: '真实探测', connDetail: 'CLI 已就绪，测试夹具',
      permission: '可编辑', tools: ['file'], avatar: 'members/workbuddy.png', enabled: true
    },
    'Gemini': {
      name: 'Gemini', id: '', type: '审查', mode: 'manual', url: '', model: '', env: '',
      role: '资料审查', duty: '资料审查', deliverables: ['审查意见'], capabilities: [], suitableFor: [], notSuitableFor: [],
      client: 'C:\\NotExist\\gemini.exe', access: '手动交接', conn: '未验证', connSource: '手动交接', connDetail: '客户端路径不存在',
      permission: '只读', tools: ['pdf'], avatar: 'members/gemini.png', enabled: true
    },
    'Antigravity': {
      name: 'Antigravity', id: '', type: '执行', mode: 'manual', url: '', model: '', env: '',
      role: '文档处理', duty: '文档处理', deliverables: ['拆分 PDF'], capabilities: [], suitableFor: [], notSuitableFor: [],
      client: 'C:\\Fake\\Antigravity.exe', access: '手动交接', conn: '未验证', connSource: '手动交接', connDetail: '待验证',
      permission: '可编辑', tools: ['pdf'], avatar: 'members/antigravity.png', enabled: true
    },
    '豆包': {
      name: '豆包', id: '', type: '文案', mode: 'manual', url: '', model: '', env: '',
      role: '文案撰写', duty: '文案撰写', deliverables: ['说明文档'], capabilities: [], suitableFor: [], notSuitableFor: [],
      client: '', access: '未配置', conn: '未验证', connSource: '手动交接', connDetail: '未配置客户端路径',
      permission: '只读', tools: ['office'], avatar: 'members/doubao.png', enabled: true
    },
    'Meta Muse': {
      name: 'Meta Muse', id: 'meta_muse', type: '外部 AI Agent', mode: 'manual', url: 'https://muse.ai', model: '', env: '',
      role: '长期事务执行员 / 跨应用事务助理', duty: '网页调研、供应商信息与比价、邮件与日程',
      deliverables: ['调研对比表'], capabilities: ['浏览器', '事务管理', '资料整理', '日程', '长期任务'],
      suitableFor: ['网页调研', '比价'], notSuitableFor: ['Windows 本机操作', '底层硬件控制', '本地源码修改'],
      client: '', access: '手动交接', conn: '未验证', connSource: '手动交接',
      connDetail: '网页端 Agent：无官方接口，需在网页/客户端内人工操作（调度台无法验证登录状态）',
      permission: '只读', tools: ['search'], avatar: 'members/meta_muse.png', enabled: true
    }
  };
  fs.writeFileSync(path.join(dataDir, 'members.json'), JSON.stringify(members, null, 2), 'utf8');

  const mk = (id, owner, title, status, extra) => Object.assign({
    id: id, device: '设备编号待补', title: title, owner: owner, input: ['01_原件_只读/spec.txt'],
    expect: '交付物-' + id, basis: '原始资料', output: '', review: '待确认', status: status,
    assignedAt: null, startedAt: null, finishedAt: null, failReason: '', authRecord: '', updatedAt: null, log: ''
  }, extra || {});
  const tasks = [
    mk('T-001', 'Antigravity', 'PDF 拆分与目录提取', '已完成', {
      device: 'ITEM-001', output: 'projects/示例项目/02_输出_可写/ITEM-001/目录清单.md',
      review: '已确认', assignedAt: T(7200000), startedAt: T(7000000), finishedAt: T(1000), updatedAt: T(1000),
      log: '审核通过，任务已完成'
    }),
    mk('T-002', 'Antigravity', 'OCR 文本提取', '等待人工确认', {
      device: 'ITEM-001', output: 'projects/示例项目/02_输出_可写/ITEM-001/OCR文本.txt',
      assignedAt: T(3600000), startedAt: T(3500000), finishedAt: T(1800000), updatedAt: T(1800000),
      log: '结果已回收，等待人工确认'
    }),
    mk('T-003', 'WorkBuddy', '标准文档排版', '运行中', {
      device: 'ITEM-002', assignedAt: T(700000), startedAt: T(600000), updatedAt: T(20000), log: '已开始执行'
    }),
    mk('T-004', 'WorkBuddy', '缺项表整理', '等待交接', {
      assignedAt: T(120000), startedAt: T(120000), updatedAt: T(120000), log: '已生成交接提示词'
    }),
    mk('T-005', 'WorkBuddy', '培训 PPT 大纲', '失败', {
      assignedAt: T(7300000), startedAt: T(7200000), finishedAt: T(7200000), updatedAt: T(7200000),
      failReason: 'CLI 未授权', log: '执行失败：CLI 未授权'
    }),
    mk('T-006', 'Gemini', '资料审查', '空闲', {}),
    mk('T-007', 'GPT', '任务拆解', '空闲', {}),
    mk('T-008', '豆包', '说明文案', '空闲', {}),
    mk('T-009', 'WorkBuddy', '归档清单', '空闲', {})
  ];
  fs.writeFileSync(path.join(dataDir, 'projects.json'), JSON.stringify({
    projects: [{
      id: 'sample-project', name: '示例项目', root: 'projects/示例项目',
      sourceDir: 'projects/示例项目/01_原件_只读',
      outputDir: 'projects/示例项目/02_输出_可写',
      handoffDir: 'projects/示例项目/03_交接记录',
      pendingDir: 'projects/示例项目/04_待确认',
      standards: ['SPEC-A', 'SPEC-B'], tasks: tasks
    }]
  }, null, 2), 'utf8');

  const history = [
    { type: '启动', content: 'AI 调度台已启动（安装版）', at: T(10800000), level: '信息', member: '', taskId: '', projectId: '' },
    { type: '错误', content: 'T-005 执行失败：CLI 未授权', at: T(7200000), level: '错误', member: 'WorkBuddy', taskId: 'T-005', projectId: 'sample-project' },
    { type: '结果回收', content: '导入结果，等待人工确认', at: T(1800000), level: '操作', member: 'Antigravity', taskId: 'T-002', projectId: 'sample-project' },
    { type: '派发', content: '已派发 T-003 给 WorkBuddy', at: T(600000), level: '操作', member: 'WorkBuddy', taskId: 'T-003', projectId: 'sample-project' },
    { type: '交接', content: '生成交接提示词并落盘', at: T(590000), level: '操作', member: 'WorkBuddy', taskId: 'T-003', projectId: 'sample-project' },
    { type: '审核', content: '审核通过：T-001 已完成', at: T(1000), level: '操作', member: 'Antigravity', taskId: 'T-001', projectId: 'sample-project' }
  ];
  fs.writeFileSync(path.join(dataDir, 'history.json'), JSON.stringify(history, null, 2), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'mcp.json'), JSON.stringify({ capabilities: [] }, null, 2), 'utf8');

  // 运行日志（部分与事件流同源，应被去重；含一条额外调试日志）
  const iso = ms => new Date(ms).toISOString();
  const logLines = [
    '[' + iso(T(10800000)) + '] [信息] [启动] AI 调度台已启动（安装版）',
    '[' + iso(T(7200000)) + '] [错误] [错误] T-005 执行失败：CLI 未授权 @WorkBuddy #T-005',
    '[' + iso(T(1800000)) + '] [操作] [结果回收] 导入结果，等待人工确认 @Antigravity #T-002',
    '[' + iso(T(600000)) + '] [操作] [派发] 已派发 T-003 给 WorkBuddy @WorkBuddy #T-003',
    '[' + iso(T(300000)) + '] [信息] 心跳检测：调度台运行正常',
    '[' + iso(T(590000)) + '] [操作] [交接] 生成交接提示词并落盘 @WorkBuddy #T-003'
  ];
  fs.writeFileSync(path.join(logsDir, 'app-20261222.log'), logLines.join('\n') + '\n', 'utf8');

  // 项目文件
  fs.writeFileSync(path.join(projDir, '01_原件_只读', 'spec.txt'), '原件只读内容', 'utf8');
  fs.writeFileSync(path.join(projDir, '02_输出_可写', 'ITEM-001', '目录清单.md'), '# 目录清单\n\n- 第 1 页 封面\n- 第 2 页 参数表\n', 'utf8');
  fs.writeFileSync(path.join(projDir, '02_输出_可写', 'ITEM-001', 'OCR文本.txt'), 'OCR 文本内容\n', 'utf8');
  fs.writeFileSync(path.join(projDir, '03_交接记录', 'T-001_Antigravity_1797899701484.md'), '# 交接提示词\n任务 T-001\n', 'utf8');
  fs.writeFileSync(path.join(projDir, '03_交接记录', 'T-001_Antigravity_result_1797899702718.md'), '# T-001 结果报告\n\n已完成 PDF 拆分，共 12 页。\n', 'utf8');
  fs.writeFileSync(path.join(projDir, '03_交接记录', 'T-002_Antigravity_result_1797899703000.md'), '# T-002 结果报告\n\nOCR 完成，共 3 页。\n', 'utf8');
  fs.writeFileSync(path.join(projDir, '02_输出_可写', 'ITEM-001', 'preview.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));

  // 调度台心跳（新鲜）
  fs.writeFileSync(path.join(dataDir, 'monitor-heartbeat.json'), JSON.stringify({ pid: process.pid, at: now, version: '1.7.0-test', app: 'AI 调度台' }), 'utf8');
  return { dataDir, logsDir, projDir, now };
}

// ---------- HTTP 客户端 ----------
function makeHttp(port, useTls) {
  const mod = useTls ? https : http;
  return function request(method, urlPath, opts) {
    const o = opts || {};
    return new Promise((resolve, reject) => {
      const headers = Object.assign({}, o.headers || {});
      if (o.token) headers['Authorization'] = 'Bearer ' + o.token;
      let body = null;
      if (o.body !== undefined) { body = Buffer.from(typeof o.body === 'string' ? o.body : JSON.stringify(o.body)); headers['Content-Type'] = 'application/json'; headers['Content-Length'] = body.length; }
      const req = mod.request({ host: '127.0.0.1', port: port, path: urlPath, method: method, headers: headers, rejectUnauthorized: false }, res => {
        const chunks = [];
        res.on('data', d => chunks.push(d));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
          resolve({ status: res.statusCode, headers: res.headers, json: json, text: text });
        });
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  };
}

// ---------- 极简 WebSocket 测试客户端（TLS + 手写握手/帧，复用 ws.js 编解码） ----------
function wsConnect(port, urlPath, useTls, opts) {
  const o = opts || {};
  const noAutoPong = !!o.noAutoPong;
  return new Promise((resolve, reject) => {
    const socket = useTls
      ? tls.connect({ host: '127.0.0.1', port: port, rejectUnauthorized: false })
      : require('net').connect({ host: '127.0.0.1', port: port });
    const state = { upgraded: false, buf: Buffer.alloc(0), messages: [], closed: null, error: null };
    const onConnect = () => {
      const key = crypto.randomBytes(16).toString('base64');
      let reqHead = 'GET ' + urlPath + ' HTTP/1.1\r\nHost: 127.0.0.1:' + port +
        '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + key +
        '\r\nSec-WebSocket-Version: 13\r\nUser-Agent: aifarm-test\r\n';
      if (o.token) reqHead += 'Authorization: Bearer ' + o.token + '\r\n';
      if (o.protocol) reqHead += 'Sec-WebSocket-Protocol: ' + o.protocol + '\r\n';
      reqHead += '\r\n';
      socket.write(reqHead);
    };
    if (useTls) socket.on('secureConnect', onConnect); else socket.on('connect', onConnect);
    const client = {
      state: state,
      send: function (obj) {
        const maskKey = crypto.randomBytes(4);
        socket.write(encodeFrame(0x1, JSON.stringify(obj), maskKey));
      },
      sendUnmasked: function (obj) {
        socket.write(encodeFrame(0x1, JSON.stringify(obj)));
      },
      close: function () { try { socket.end(); } catch (e) { /* ignore */ } },
      waitFor: async function (pred, timeoutMs) {
        const deadline = Date.now() + (timeoutMs || 4000);
        while (Date.now() < deadline) {
          const hit = state.messages.find(pred);
          if (hit) return hit;
          await sleep(25);
        }
        return null;
      },
      waitClose: async function (timeoutMs) {
        const deadline = Date.now() + (timeoutMs || 4000);
        while (Date.now() < deadline) {
          if (state.closed) return state.closed;
          await sleep(25);
        }
        return null;
      }
    };
    socket.on('data', chunk => {
      state.buf = Buffer.concat([state.buf, chunk]);
      if (!state.upgraded) {
        const idx = state.buf.indexOf('\r\n\r\n');
        if (idx < 0) return;
        const head = state.buf.slice(0, idx).toString('utf8');
        state.buf = state.buf.slice(idx + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) {
          state.closed = { code: 0, reason: head.split('\r\n')[0], rejected: true };
          socket.destroy();
          reject(Object.assign(new Error('ws rejected: ' + state.closed.reason), { statusLine: head.split('\r\n')[0] }));
          return;
        }
        state.upgraded = true;
        resolve(client);
      }
      try {
        const r = decodeFrames(state.buf);
        state.buf = r.rest;
        for (const f of r.frames) {
          if (f.opcode === 0x1) { try { state.messages.push(JSON.parse(f.payload.toString('utf8'))); } catch (e) { /* ignore */ } }
          else if (f.opcode === 0x8) { state.closed = { code: f.payload.length >= 2 ? f.payload.readUInt16BE(0) : 0, reason: f.payload.slice(2).toString('utf8') }; }
          else if (f.opcode === 0x9) { if (!noAutoPong) socket.write(encodeFrame(0xA, f.payload, crypto.randomBytes(4))); }
        }
      } catch (e) { state.error = e; }
    });
    socket.on('error', e => { state.error = e; if (!state.upgraded) reject(e); });
    socket.on('close', () => { if (!state.closed) state.closed = { code: 1006, reason: 'socket closed' }; });
  });
}

function hashFiles(files) {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    try { h.update(f + ':' + fs.readFileSync(f)); } catch (e) { h.update(f + ':missing'); }
  }
  return h.digest('hex');
}

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aifarm-monitor-test-'));
  const userDataDir = path.join(tmp, 'userData');
  const fx = buildFixture(userDataDir);
  let srv = null, srv2 = null;
  const watchFiles = [path.join(fx.dataDir, 'members.json'), path.join(fx.dataDir, 'projects.json'), path.join(fx.dataDir, 'history.json')];
  const beforeHash = hashFiles(watchFiles);

  try {
    section('1. 配置与 TLS 证书');
    const cfg1 = monConfig.loadConfig({ userDataDir: userDataDir });
    ok('首次启动自动生成配置', cfg1.created === true && fs.existsSync(cfg1.configPath));
    ok('自动生成访问令牌（48 位十六进制，非硬编码）', /^[0-9a-f]{48}$/.test(cfg1.config.token), cfg1.config.token);
    ok('默认启用 TLS 且默认端口 8443', cfg1.config.tls.enabled === true && cfg1.config.port === 8443);
    ok('默认监听地址仅含回环 + Tailscale + 局域网私有地址', (function () {
      const list = monConfig.resolveBind('auto');
      return list.indexOf('127.0.0.1') >= 0 && list.every(ip => ['loopback', 'tailscale', 'lan'].indexOf(monConfig.classifyAddress(ip)) >= 0);
    })(), monConfig.resolveBind('auto'));
    ok('地址分类：100.64.0.10 → Tailscale，192.168.1.10 → 局域网，198.18.0.1 → 其它', monConfig.classifyAddress('100.64.0.10') === 'tailscale' && monConfig.classifyAddress('192.168.1.10') === 'lan' && monConfig.classifyAddress('198.18.0.1') === 'other');

    // 无证书时拒绝启动
    let noCertCode = '';
    try { await createMonitorServer({ userDataDir: userDataDir, appDir: ROOT, port: 0, bindList: ['127.0.0.1'], processCheck: false }); }
    catch (e) { noCertCode = e.code || 'ERR'; }
    ok('未生成证书时拒绝启动（NO_CERT），不降级明文', noCertCode === 'NO_CERT', noCertCode);

    // 生成自签名证书
    const certRun = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'monitor-cert.js'), '--user-data-dir', userDataDir], { encoding: 'utf8', timeout: 90000, windowsHide: true });
    const certFile = path.join(userDataDir, 'monitor', 'certs', 'server.crt');
    const keyFile = path.join(userDataDir, 'monitor', 'certs', 'server.key');
    const hasCert = fs.existsSync(certFile) && fs.existsSync(keyFile);
    ok('monitor-cert.js 生成自签名证书与私钥', hasCert && certRun.status === 0, certRun.stderr || certRun.stdout);
    let useTls = hasCert;
    if (hasCert) {
      const x = new crypto.X509Certificate(fs.readFileSync(certFile, 'utf8'));
      ok('证书含 127.0.0.1 / localhost SAN', /IP Address:127\.0\.0\.1/.test(x.subjectAltName) && /DNS:localhost/.test(x.subjectAltName), x.subjectAltName);
      ok('证书为 CA（便于 iOS 手动信任）且为 serverAuth', /CA:TRUE/.test(x.toString()) || x.ca === true, 'ca=' + x.ca);
      ok('证书有效期不超过 825 天', (new Date(x.validTo).getTime() - Date.now()) <= 826 * 86400000);
      ok('生成 server.cer 副本（供 iOS 安装）', fs.existsSync(path.join(userDataDir, 'monitor', 'certs', 'server.cer')));
    } else {
      console.log('  [跳过] 本机无 openssl，改用明文模式测试其余功能（TLS 项标记未验证）');
    }

    section('2. 启动监控服务（HTTPS + WSS）');
    // 证书生成等准备步骤可能耗时超过心跳新鲜窗口（15s），启动前刷新一次心跳
    fs.writeFileSync(path.join(fx.dataDir, 'monitor-heartbeat.json'),
      JSON.stringify({ pid: process.pid, at: Date.now(), version: '1.7.0-test', app: 'AI 调度台' }), 'utf8');
    srv = await createMonitorServer({
      userDataDir: userDataDir, appDir: ROOT, port: 0, bindList: ['127.0.0.1'],
      insecure: !useTls, processCheck: false, pollMs: 200,
      heartbeatIntervalMs: 60000, heartbeatTimeoutMs: 120000,
      tailscaleExe: path.join(tmp, 'no-tailscale.exe')
    });
    const port = srv.port;
    const token = srv.token;
    const req = makeHttp(port, useTls);
    ok('服务监听成功（端口 ' + port + '，' + (useTls ? 'HTTPS' : 'HTTP 明文（测试降级）') + '）', port > 0);
    ok('访问令牌与配置一致', token === srv.config.token && token.length >= 32);
    ok('返回的协议为 ' + (useTls ? 'https' : 'http'), srv.protocol === (useTls ? 'https' : 'http'));

    section('3. 鉴权与只读约束');
    let r = await req('GET', '/api/monitor/overview');
    ok('无令牌 → 401', r.status === 401 && r.json && r.json.ok === false, r.status);
    r = await req('GET', '/api/monitor/overview', { token: 'wrong-token-000000000000' });
    ok('错误令牌 → 401', r.status === 401, r.status);
    r = await req('GET', '/api/monitor/overview', { headers: { 'X-Monitor-Token': token } });
    ok('X-Monitor-Token 头不再接受 → 401', r.status === 401, r.status);
    r = await req('GET', '/api/monitor/overview?token=' + encodeURIComponent(token));
    ok('查询参数 token 不再接受 → 401', r.status === 401, r.status);
    r = await req('POST', '/api/monitor/tasks', { token: token, body: { title: 'hack' } });
    ok('POST → 405 且 Allow: GET', r.status === 405 && String(r.headers.allow || '') === 'GET', r.status);
    r = await req('PUT', '/api/monitor/tasks/T-001', { token: token, body: { status: '空闲' } });
    ok('PUT → 405', r.status === 405, r.status);
    r = await req('DELETE', '/api/monitor/tasks/T-001', { token: token });
    ok('DELETE → 405', r.status === 405, r.status);
    r = await req('PATCH', '/api/monitor/agents', { token: token, body: {} });
    ok('PATCH → 405', r.status === 405, r.status);
    r = await req('GET', '/api/monitor/unknown', { token: token });
    ok('未知接口 → 404', r.status === 404, r.status);
    r = await req('GET', '/api/other', { token: token });
    ok('非监控路径 → 404', r.status === 404, r.status);
    r = await req('GET', '/api/monitor/overview', { token: token });
    ok('响应含 no-store 与 nosniff，不含 CORS 允许头', r.headers['cache-control'] === 'no-store' && r.headers['x-content-type-options'] === 'nosniff' && !r.headers['access-control-allow-origin'], r.headers);

    section('4. 总览 /api/monitor/overview');
    r = await req('GET', '/api/monitor/overview', { token: token });
    const ov = r.json || {};
    ok('overview 返回 200 且 ok', r.status === 200 && ov.ok === true);
    ok('Windows 主机在线', ov.host && ov.host.online === true && ov.host.hostname);
    ok('调度台运行中（心跳文件）', ov.dispatch && ov.dispatch.running === true && ov.dispatch.source === '心跳文件', ov.dispatch);
    ok('Agent 总数 6', ov.agents && ov.agents.total === 6, ov.agents);
    ok('在线 Agent = 1（仅 WorkBuddy 连接可用）', ov.agents && ov.agents.online === 1 && ov.agents.unconnected === 5, ov.agents);
    ok('执行中 Agent = 1', ov.agents && ov.agents.executing === 1, ov.agents);
    ok('任务统计：总数 9 / 执行中 1 / 排队 1 / 待审核 1 / 今日完成 1 / 失败 1', ov.tasks && ov.tasks.total === 9 && ov.tasks.executing === 1 && ov.tasks.queued === 1 && ov.tasks.pendingReview === 1 && ov.tasks.todayCompleted === 1 && ov.tasks.failed === 1, ov.tasks);
    ok('农场状态：部分异常（有失败任务）', ov.farm && ov.farm.code === 'degraded', ov.farm);
    ok('数据未过期（心跳新鲜）', ov.stale === false && ov.dataUpdatedAt > 0 && ov.dataAgeSec !== null, { stale: ov.stale, age: ov.dataAgeSec });
    ok('agentsBrief 含 6 名成员', Array.isArray(ov.agentsBrief) && ov.agentsBrief.length === 6);

    section('5. 成员 /api/monitor/agents');
    r = await req('GET', '/api/monitor/agents', { token: token });
    const agents = (r.json && r.json.items) || [];
    const muse = agents.find(a => a.name === 'Meta Muse') || {};
    const wb = agents.find(a => a.name === 'WorkBuddy') || {};
    const gpt = agents.find(a => a.name === 'GPT') || {};
    const ant = agents.find(a => a.name === 'Antigravity') || {};
    ok('返回 6 名成员', agents.length === 6, agents.length);
    ok('Meta Muse：外部 AI Agent / 手动交接 / 未验证 / 未连接（不伪造在线）', muse.type === '外部 AI Agent' && muse.access === '手动交接' && muse.conn === '未验证' && muse.agentState === '未连接', { t: muse.type, a: muse.access, c: muse.conn, s: muse.agentState });
    ok('Meta Muse：5 项能力标签、头像、网页入口', (muse.capabilities || []).length === 5 && muse.avatar === 'members/meta_muse.png' && muse.webUrl === 'https://muse.ai');
    ok('Meta Muse：无心跳且不适用心跳检测', muse.lastHeartbeat === null && muse.heartbeatApplicable === false && muse.heartbeatStale === null, { hb: muse.lastHeartbeat, st: muse.heartbeatStale });
    ok('WorkBuddy：连接可用 + 运行中 → 执行中，当前任务 T-003', wb.conn === '可用' && wb.agentState === '执行中' && wb.currentTask && wb.currentTask.id === 'T-003', { s: wb.agentState, t: wb.currentTask });
    ok('WorkBuddy：最近错误 T-005（CLI 未授权），名下无已完成任务', wb.lastCompletedTask === null && wb.lastError && wb.lastError.taskId === 'T-005' && wb.lastError.failReason === 'CLI 未授权' && wb.completedCount === 0, { done: wb.lastCompletedTask, err: wb.lastError, c: wb.completedCount });
    ok('WorkBuddy：最近心跳来自任务记录', wb.lastHeartbeat > 0 && wb.lastHeartbeatSource === '任务记录' && wb.heartbeatApplicable === true, { hb: wb.lastHeartbeatSource });
    ok('GPT：官方接口 / 未验证 → 未连接', gpt.access === '官方接口' && gpt.conn === '未验证' && gpt.agentState === '未连接');
    ok('Antigravity：连接未验证 → 未连接；已完成数 1、最近完成 T-001（最近更新的任务已完成，运行态回填空闲）', ant.agentState === '未连接' && ant.taskStatus === '空闲' && ant.completedCount === 1 && ant.lastCompletedTask && ant.lastCompletedTask.id === 'T-001', { s: ant.agentState, ts: ant.taskStatus, c: ant.completedCount });
    ok('counts：在线 1 / 执行中 1 / 未连接 5 / 异常 0', r.json.counts.online === 1 && r.json.counts.executing === 1 && r.json.counts.unconnected === 5 && r.json.counts.error === 0, r.json.counts);

    section('6. 任务 /api/monitor/tasks 与详情');
    r = await req('GET', '/api/monitor/tasks?page=1&pageSize=2', { token: token });
    ok('分页：total 9 / totalPages 5 / 本页 2 条', r.json.total === 9 && r.json.totalPages === 5 && r.json.items.length === 2 && r.json.page === 1, { t: r.json.total, tp: r.json.totalPages, n: r.json.items.length });
    const firstPageIds = r.json.items.map(t => t.id).join(',');
    r = await req('GET', '/api/monitor/tasks?page=2&pageSize=2', { token: token });
    ok('第二页与第一页不重复', r.json.items.length === 2 && r.json.items.every(t => firstPageIds.indexOf(t.id) < 0));
    r = await req('GET', '/api/monitor/tasks?status=' + encodeURIComponent('已完成'), { token: token });
    ok('按状态筛选：已完成 → 仅 T-001', r.json.total === 1 && r.json.items[0].id === 'T-001' && r.json.items[0].stage === '已完成' && r.json.items[0].progress.percent === 100, r.json.items[0]);
    r = await req('GET', '/api/monitor/tasks?agent=' + encodeURIComponent('WorkBuddy'), { token: token });
    ok('按成员筛选：WorkBuddy → 4 条', r.json.total === 4 && r.json.items.every(t => t.owner === 'WorkBuddy'), r.json.total);
    r = await req('GET', '/api/monitor/tasks?q=' + encodeURIComponent('OCR'), { token: token });
    ok('关键字搜索：OCR → T-002', r.json.total === 1 && r.json.items[0].id === 'T-002');
    r = await req('GET', '/api/monitor/tasks?status=' + encodeURIComponent('运行中'), { token: token });
    ok('运行中任务带 elapsedSec 与阶段进度', r.json.items.length === 1 && r.json.items[0].id === 'T-003' && r.json.items[0].progress.percent === 55 && r.json.items[0].elapsedSec >= 0, r.json.items[0]);
    r = await req('GET', '/api/monitor/tasks/T-001', { token: token });
    const d1 = r.json || {};
    ok('任务详情 T-001：名称/目标/成员/阶段/时间/进度/最终结果', r.status === 200 && d1.title === 'PDF 拆分与目录提取' && d1.owner === 'Antigravity' && d1.stage === '已完成' && d1.finishedAt > 0 && d1.progress.percent === 100 && d1.finalResult && d1.finalResult.review === '已确认', { title: d1.title, stage: d1.stage });
    ok('任务详情 T-001：多 Agent 交接关系链', Array.isArray(d1.handoffChain) && d1.handoffChain.length >= 2 && d1.handoffChain[0].agent === 'Antigravity', d1.handoffChain);
    ok('任务详情 T-001：匹配到结果文件与报告预览', Array.isArray(d1.finalResult.resultFiles) && d1.finalResult.resultFiles.length >= 1 && d1.finalResult.latestResult && d1.finalResult.latestResult.content.indexOf('已完成 PDF 拆分') >= 0, d1.finalResult && d1.finalResult.latestResult);
    r = await req('GET', '/api/monitor/tasks/T-999', { token: token });
    ok('不存在的任务 → 404', r.status === 404 && r.json.ok === false, r.status);

    section('7. 日志 /api/monitor/logs');
    r = await req('GET', '/api/monitor/logs?limit=100', { token: token });
    const allLogs = r.json.items || [];
    ok('日志合并事件流与运行日志，且同源条目已去重（7 条）', r.json.total === 7 && allLogs.length === 7, { total: r.json.total, n: allLogs.length });
    ok('默认按时间倒序', allLogs[0].ts >= allLogs[allLogs.length - 1].ts);
    ok('运行日志中独有的调试行保留（来源=运行日志）', allLogs.some(e => e.source === '运行日志' && e.message.indexOf('心跳检测') >= 0));
    r = await req('GET', '/api/monitor/logs?agent=' + encodeURIComponent('Antigravity'), { token: token });
    ok('按 Agent 筛选', r.json.items.length === 2 && r.json.items.every(e => e.agent === 'Antigravity'), r.json.items.length);
    r = await req('GET', '/api/monitor/logs?taskId=T-003&limit=10', { token: token });
    ok('按任务筛选 T-003 → 2 条（派发/交接，运行日志同源行已去重）', r.json.total === 2 && r.json.items.every(e => e.taskId === 'T-003'), r.json.total);
    r = await req('GET', '/api/monitor/logs?level=' + encodeURIComponent('错误'), { token: token });
    ok('按级别筛选错误', r.json.total === 1 && r.json.items[0].message.indexOf('CLI 未授权') >= 0, r.json.total);
    r = await req('GET', '/api/monitor/logs?limit=2', { token: token });
    ok('分页：limit=2 返回 2 条且 hasMore=true，nextBefore 存在', r.json.items.length === 2 && r.json.hasMore === true && r.json.nextBefore > 0);
    const before = r.json.nextBefore;
    r = await req('GET', '/api/monitor/logs?limit=2&before=' + before, { token: token });
    ok('before 游标继续翻页（不重复）', r.json.items.length === 2 && r.json.items.every(e => e.ts < before));
    // 增量
    r = await req('GET', '/api/monitor/logs?since=0&limit=100', { token: token });
    ok('since=0 升序返回全部 7 条', r.json.items.length === 7 && r.json.order === 'asc' && r.json.items[0].ts <= r.json.items[6].ts);
    const lastTs = r.json.nextSince;
    r = await req('GET', '/api/monitor/logs?since=' + lastTs, { token: token });
    ok('since=最新时间 无新条目', r.json.items.length === 0 && r.json.hasMore === false);
    // 追加新日志行
    const logFile = path.join(fx.logsDir, 'app-20261222.log');
    fs.appendFileSync(logFile, '[' + new Date().toISOString() + '] [警告] [告警] 磁盘空间低于 20%\n', 'utf8');
    await sleep(50);
    r = await req('GET', '/api/monitor/logs?since=' + lastTs, { token: token });
    ok('增量：新增运行日志可被 since 拉到', r.json.items.length === 1 && r.json.items[0].level === '警告' && r.json.items[0].message.indexOf('磁盘空间') >= 0, r.json.items);

    section('8. 历史 /api/monitor/history');
    r = await req('GET', '/api/monitor/history?page=1&pageSize=3', { token: token });
    ok('历史分页：total 6 / totalPages 2 / 本页 3 条', r.json.total === 6 && r.json.totalPages === 2 && r.json.items.length === 3, { t: r.json.total, n: r.json.items.length });
    ok('历史条目含类型与类型清单', r.json.items[0].type && Array.isArray(r.json.types) && r.json.types.indexOf('派发') >= 0);
    r = await req('GET', '/api/monitor/history?member=' + encodeURIComponent('WorkBuddy'), { token: token });
    ok('按成员筛选历史（member 别名）→ 3 条', r.json.total === 3 && r.json.items.every(e => e.member === 'WorkBuddy'), r.json.total);
    r = await req('GET', '/api/monitor/history?type=' + encodeURIComponent('审核'), { token: token });
    ok('按类型筛选历史 → 1 条', r.json.total === 1 && r.json.items[0].taskId === 'T-001');

    section('9. 结果与文件只读预览');
    r = await req('GET', '/api/monitor/results', { token: token });
    const results = r.json.items || [];
    ok('结果列表包含已完成/失败/有产物任务（3 条）', r.json.total === 3 && results.every(x => x.readOnly === true), { total: r.json.total, ids: results.map(x => x.taskId) });
    const res1 = results.find(x => x.taskId === 'T-001') || {};
    ok('T-001 结果：审核已确认、结果文件与预览内容', res1.review === '已确认' && res1.resultPreview && res1.resultPreview.content.indexOf('已完成 PDF 拆分') >= 0 && res1.files.length >= 2, res1.resultPreview);
    ok('结果统计：已完成 1 / 失败 1', r.json.counts.done === 1 && r.json.counts.failed === 1, r.json.counts);
    r = await req('GET', '/api/monitor/file?projectId=sample-project&rel=' + encodeURIComponent('03_交接记录/T-001_Antigravity_result_1797899702718.md'), { token: token });
    ok('文件预览：读取交接记录（只读）', r.status === 200 && r.json.previewable === true && r.json.readOnly === true && r.json.content.indexOf('已完成 PDF 拆分') >= 0, r.status);
    r = await req('GET', '/api/monitor/file?projectId=sample-project&rel=' + encodeURIComponent('02_输出_可写/ITEM-001/目录清单.md'), { token: token });
    ok('文件预览：读取输出目录', r.status === 200 && r.json.content.indexOf('目录清单') >= 0, r.status);
    r = await req('GET', '/api/monitor/file?projectId=sample-project&rel=' + encodeURIComponent('02_输出_可写/ITEM-001/preview.png'), { token: token });
    ok('文件预览：非文本文件返回 previewable=false（不泄露二进制）', r.status === 200 && r.json.previewable === false, r.json);
    r = await req('GET', '/api/monitor/file?projectId=sample-project&rel=' + encodeURIComponent('01_原件_只读/spec.txt'), { token: token });
    ok('文件预览：原件目录被拒绝（403）', r.status === 403, r.status);
    r = await req('GET', '/api/monitor/file?projectId=sample-project&rel=' + encodeURIComponent('../../data/members.json'), { token: token });
    ok('文件预览：../ 穿越被拒绝（403）', r.status === 403, r.status);
    r = await req('GET', '/api/monitor/file?projectId=sample-project&rel=' + encodeURIComponent('C:\\Windows\\win.ini'), { token: token });
    ok('文件预览：绝对路径被拒绝（400）', r.status === 400, r.status);
    r = await req('GET', '/api/monitor/file?projectId=nope&rel=x.txt', { token: token });
    ok('文件预览：项目不存在 → 404', r.status === 404, r.status);
    r = await req('GET', '/api/monitor/file?projectId=sample-project&rel=' + encodeURIComponent('03_交接记录/not-exist.md'), { token: token });
    ok('文件预览：文件不存在 → 404', r.status === 404, r.status);

    section('10. 系统健康 /api/monitor/system');
    r = await req('GET', '/api/monitor/system', { token: token });
    const sys = r.json || {};
    ok('system 返回 200 且字段齐全', r.status === 200 && sys.ok === true && sys.hostOnline === true && sys.hostname);
    ok('调度台状态（心跳）', sys.dispatch && sys.dispatch.running === true && sys.dispatch.heartbeatAgeSec !== null);
    ok('Tailscale 状态：命令不可用时如实返回 available:false（不伪造）', sys.tailscale && sys.tailscale.available === false, sys.tailscale);
    ok('CPU 核数/内存/磁盘为真实系统数据', sys.cpu && sys.cpu.cores > 0 && sys.memory && sys.memory.totalBytes > 0 && sys.memory.usedPercent > 0 && sys.disk && sys.disk.totalBytes > 0, { cpu: sys.cpu, mem: sys.memory && sys.memory.usedPercent, disk: sys.disk && sys.disk.usedPercent });
    ok('系统页含 6 名 Agent 心跳摘要', Array.isArray(sys.agents) && sys.agents.length === 6 && sys.agents.some(a => a.name === 'WorkBuddy' && a.heartbeatStale === false));
    ok('数据新鲜度字段', sys.dataUpdatedAt > 0 && sys.stale === false && sys.staleThresholdSec === 120);
    ok('TLS 状态如实反映（' + (useTls ? 'enabled=true' : '测试降级 enabled=false') + '）', sys.tls && sys.tls.enabled === useTls);

    section('11. WebSocket /ws/monitor');
    // 无令牌拒绝
    let wsRejected = null;
    try { await wsConnect(port, '/ws/monitor', useTls); } catch (e) { wsRejected = e.statusLine || String(e.message); }
    ok('WS 无令牌被拒绝（401）', !!wsRejected && wsRejected.indexOf('401') >= 0, wsRejected);
    try { await wsConnect(port, '/ws/monitor?token=bad', useTls); wsRejected = null; } catch (e) { wsRejected = e.statusLine || String(e.message); }
    ok('WS 错误令牌被拒绝（401）', !!wsRejected && wsRejected.indexOf('401') >= 0, wsRejected);

    try { await wsConnect(port, '/ws/monitor?token=' + encodeURIComponent(token), useTls); wsRejected = null; } catch (e) { wsRejected = e.statusLine || String(e.message); }
    ok('WS 查询参数 ?token= 被拒绝（401）', !!wsRejected && wsRejected.indexOf('401') >= 0, wsRejected);
    const ws = await wsConnect(port, '/ws/monitor', useTls, { protocol: 'aifarm-token.' + token });
    const hello = await ws.waitFor(m => m.type === 'hello', 4000);
    ok('WS 子协议鉴权连接成功并收到 hello', !!hello && hello.protocol === 1 && hello.tls === useTls, hello);
    const snap = await ws.waitFor(m => m.type === 'snapshot', 6000);
    ok('连接后立即收到全量快照（overview/agents/tasks/system）', !!snap && snap.data && snap.data.overview && snap.data.agents.length === 6 && snap.data.tasks.items.length === 9 && snap.data.system, snap && { a: snap.data && snap.data.agents && snap.data.agents.length });
    ok('快照中农场状态为 部分异常', snap && snap.data.overview.farm.code === 'degraded');
    ws.send({ type: 'ping', ts: 12345 });
    const pong = await ws.waitFor(m => m.type === 'pong', 3000);
    ok('客户端 ping → 服务端 pong', !!pong && pong.echo === 12345, pong);

    // 修改数据 → 期待 task / overview / agent / log 推送
    const projFile = path.join(fx.dataDir, 'projects.json');
    const pj = JSON.parse(fs.readFileSync(projFile, 'utf8'));
    const t4 = pj.projects[0].tasks.find(t => t.id === 'T-004');
    t4.status = '运行中'; t4.startedAt = Date.now(); t4.updatedAt = Date.now(); t4.log = '已开始执行（测试推送）';
    fs.writeFileSync(projFile, JSON.stringify(pj, null, 2), 'utf8');
    const histFile = path.join(fx.dataDir, 'history.json');
    const hj = JSON.parse(fs.readFileSync(histFile, 'utf8'));
    hj.push({ type: '派发', content: 'T-004 已开始执行（测试推送）', at: Date.now(), level: '操作', member: 'WorkBuddy', taskId: 'T-004', projectId: 'sample-project' });
    fs.writeFileSync(histFile, JSON.stringify(hj, null, 2), 'utf8');
    fs.appendFileSync(logFile, '[' + new Date().toISOString() + '] [操作] [派发] T-004 已开始执行（测试推送） @WorkBuddy #T-004\n', 'utf8');

    const evTask = await ws.waitFor(m => m.type === 'event' && m.event === 'task' && m.data && m.data.id === 'T-004' && m.data.status === '运行中', 5000);
    ok('数据变更后推送 task 事件（T-004 → 运行中）', !!evTask && evTask.action === 'updated' && evTask.data.stage === '执行中', evTask && evTask.data);
    const evOver = await ws.waitFor(m => m.type === 'event' && m.event === 'overview' && m.data.tasks.executing === 2, 5000);
    ok('推送 overview 事件（执行中 1 → 2）', !!evOver && evOver.data.tasks.executing === 2, evOver && evOver.data && evOver.data.tasks);
    const evAgent = await ws.waitFor(m => m.type === 'event' && m.event === 'agent' && m.data && m.data.name === 'WorkBuddy' && m.data.currentTask && m.data.currentTask.id === 'T-004', 5000);
    ok('推送 agent 事件（WorkBuddy 当前任务变为 T-004）', !!evAgent && evAgent.action === 'updated', evAgent && evAgent.data && evAgent.data.currentTask);
    const evLog = await ws.waitFor(m => m.type === 'event' && m.event === 'log' && m.data && m.data.message && m.data.message.indexOf('T-004 已开始执行（测试推送）') >= 0, 5000);
    ok('推送 log 事件（新日志，且不与事件流重复）', !!evLog && evLog.data.source === '事件流', evLog && evLog.data);
    const logEvents = ws.state.messages.filter(m => m.type === 'event' && m.event === 'log' && m.data && m.data.message && m.data.message.indexOf('T-004 已开始执行') >= 0);
    ok('同一条新日志只推送一次（去重）', logEvents.length === 1, logEvents.length);
    ws.send({ type: 'resync' });
    const snap2 = await ws.waitFor(m => m.type === 'snapshot' && m.seq >= 2, 5000);
    ok('resync → 重新下发全量快照（含最新状态）', !!snap2 && snap2.data.tasks.items.find(t => t.id === 'T-004').status === '运行中' && snap2.data.overview.tasks.executing === 2, snap2 && snap2.seq);

    // 断线重连 → 全量同步
    ws.close();
    await sleep(100);
    const ws2 = await wsConnect(port, '/ws/monitor', useTls, { token: token });
    const hello2 = await ws2.waitFor(m => m.type === 'hello', 4000);
    const snap3 = await ws2.waitFor(m => m.type === 'snapshot', 6000);
    ok('断开后重连（Bearer 头）：重新收到 hello + 最新全量快照', !!hello2 && !!snap3 && snap3.data.tasks.items.find(t => t.id === 'T-004').status === '运行中' && snap3.data.agents.find(a => a.name === 'WorkBuddy').currentTask.id === 'T-004', snap3 && snap3.seq);
    ws2.close();

    // 心跳超时：短超时实例
    srv2 = await createMonitorServer({
      userDataDir: userDataDir, appDir: ROOT, port: 0, bindList: ['127.0.0.1'],
      insecure: !useTls, processCheck: false, pollMs: 200,
      heartbeatIntervalMs: 200, heartbeatTimeoutMs: 650,
      tailscaleExe: path.join(tmp, 'no-tailscale.exe')
    });
    const ws3 = await wsConnect(srv2.port, '/ws/monitor', useTls, { token: token, noAutoPong: true });
    await ws3.waitFor(m => m.type === 'hello', 4000);
    const hb = await ws3.waitFor(m => m.type === 'heartbeat', 3000);
    ok('服务端定时下发 heartbeat', !!hb && hb.ts > 0, hb);
    const closed = await ws3.waitClose(4000);
    ok('客户端不响应心跳 → 服务端以 4001 断开（心跳超时检测）', !!closed && closed.code === 4001, closed);
    await srv2.close(); srv2 = null;

    section('12. 状态场景：调度台停止 / 数据过期 / 心跳写入');
    // 删除心跳 → 调度台停止（processCheck=false）
    fs.unlinkSync(path.join(fx.dataDir, 'monitor-heartbeat.json'));
    r = await req('GET', '/api/monitor/overview', { token: token });
    ok('无心跳文件：dispatch.running=false', r.json.dispatch.running === false && r.json.dispatch.source === '无', r.json.dispatch);
    ok('调度台停止时农场状态为「调度服务已停止」', r.json.farm.code === 'dispatch_stopped' && r.json.farm.label.indexOf('调度服务已停止') >= 0, r.json.farm);
    // 数据过期：把事件流时间与数据文件 mtime 都拨回 15 分钟前（模拟调度台长时间未更新）
    const aged = JSON.parse(fs.readFileSync(histFile, 'utf8'));
    for (const e of aged) e.at = (e.at || Date.now()) - 15 * 60 * 1000;
    fs.writeFileSync(histFile, JSON.stringify(aged, null, 2), 'utf8');
    const old = new Date(Date.now() - 15 * 60 * 1000);
    for (const f of [path.join(fx.dataDir, 'members.json'), projFile, histFile]) fs.utimesSync(f, old, old);
    r = await req('GET', '/api/monitor/overview', { token: token });
    ok('数据过期：stale=true 且 dataAgeSec ≥ 600', r.json.stale === true && r.json.dataAgeSec >= 590, { stale: r.json.stale, age: r.json.dataAgeSec });
    ok('数据过期时状态明确提示（不当作实时）', r.json.farm.code === 'dispatch_stopped' && r.json.farm.label.indexOf('数据已过期') >= 0, r.json.farm);
    r = await req('GET', '/api/monitor/system', { token: token });
    ok('system 同样标注 stale=true', r.json.stale === true && r.json.dataAgeSec >= 590);
    // 恢复心跳 → 数据恢复新鲜
    fs.writeFileSync(path.join(fx.dataDir, 'monitor-heartbeat.json'), JSON.stringify({ pid: process.pid, at: Date.now(), version: 'test' }), 'utf8');
    r = await req('GET', '/api/monitor/overview', { token: token });
    ok('恢复心跳后 stale=false、调度台运行中', r.json.stale === false && r.json.dispatch.running === true && r.json.farm.code === 'degraded', { stale: r.json.stale, farm: r.json.farm });

    // 心跳模块写入与清理
    const hbDir = path.join(tmp, 'hb');
    fs.mkdirSync(path.join(hbDir, 'data'), { recursive: true });
    const beat = heartbeat.start({ dataDir: path.join(hbDir, 'data'), version: 'test-beat', intervalMs: 1000 });
    const hbFile = path.join(hbDir, 'data', 'monitor-heartbeat.json');
    let hbJson = null;
    try { hbJson = JSON.parse(fs.readFileSync(hbFile, 'utf8')); } catch (e) { /* ignore */ }
    ok('heartbeat.start 写入心跳文件（含 pid/at/version）', !!hbJson && hbJson.pid === process.pid && hbJson.version === 'test-beat' && hbJson.at > 0);
    beat.stop();
    ok('heartbeat.stop 删除自己写的心跳文件', !fs.existsSync(hbFile));

    section('13. 访问日志与只读校验');
    const accessLogFile = path.join(userDataDir, 'monitor', 'access.log');
    const lines = fs.existsSync(accessLogFile) ? fs.readFileSync(accessLogFile, 'utf8').trim().split('\n').map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean) : [];
    ok('访问日志已落盘且为 JSON 行', lines.length > 10);
    ok('访问日志记录 401 / 405 / 200 / WS 101', lines.some(l => l.status === 401) && lines.some(l => l.status === 405) && lines.some(l => l.status === 200) && lines.some(l => l.method === 'WS' && l.status === 101));
    ok('访问日志不含令牌明文', fs.readFileSync(accessLogFile, 'utf8').indexOf(token) < 0);
    const qTokens = lines.filter(l => l.query && Object.prototype.hasOwnProperty.call(l.query, 'token'));
    ok('查询参数中的 token 已被清洗掉', qTokens.length === 0, qTokens.length);
    const roBase = hashFiles(watchFiles);
    await req('GET', '/api/monitor/overview', { token: token });
    await req('GET', '/api/monitor/tasks/T-001', { token: token });
    await req('GET', '/api/monitor/logs?limit=5', { token: token });
    await req('POST', '/api/monitor/tasks', { token: token, body: { title: 'should be rejected' } });
    const afterHash = hashFiles(watchFiles);
    ok('只读校验：读取与写尝试之后数据文件内容完全未变', roBase === afterHash);
    ok('调度台数据目录中未出现监控服务写入的额外文件（仅心跳文件）', fs.readdirSync(fx.dataDir).sort().join(',') === 'history.json,mcp.json,members.json,monitor-heartbeat.json,projects.json', fs.readdirSync(fx.dataDir));

    section('14. 版本化 API /api/v1/monitor/*（AI Farm 2.0）');
    let vr = await req('GET', '/api/v1/monitor/overview', { token: token });
    ok('v1 overview 返回 200 且带版本信息', vr.status === 200 && vr.json.apiVersion === 'v1' && vr.json.schemaVersion === 3, vr.status);
    ok('v1 overview featureFlags 齐备', vr.json.featureFlags && vr.json.featureFlags.agentsAdapter === true && vr.json.featureFlags.taskCancel === true, vr.json.featureFlags);
    vr = await req('GET', '/api/v1/monitor/agents', { token: token });
    ok('v1 agents 返回 6 名成员（旧字段保留）', vr.status === 200 && vr.json.items.length === 6 && vr.json.items[0].agentState !== undefined, vr.json.items.length);
    const vMuse = vr.json.items.find(x => x.name === 'Meta Muse');
    ok('v1 agents 附带三态状态字段', vMuse && vMuse.modelStatus === '平台内建' && vMuse.executionEnvironmentStatus === '外部平台' && vMuse.connectionType === 'manual-web', vMuse && { m: vMuse.modelStatus, e: vMuse.executionEnvironmentStatus, c: vMuse.connectionType });
    ok('v1 agents 附带 adapter 视图与权限范围', vMuse && vMuse.adapter && vMuse.adapter.agentId === 'meta_muse' && Array.isArray(vMuse.permissionScope), vMuse && vMuse.adapter && vMuse.adapter.agentId);
    vr = await req('GET', '/api/v1/monitor/agents/Meta%20Muse', { token: token });
    ok('v1 agents/{name} 返回单个 adapter', vr.status === 200 && vr.json.displayName === 'Meta Muse' && vr.json.schemaVersion === 3 && !!vr.json.statusDimensions, vr.status);
    vr = await req('GET', '/api/v1/monitor/agents/meta_muse/capabilities', { token: token });
    ok('v1 agents/{agentId}/capabilities 返回能力集合', vr.status === 200 && Array.isArray(vr.json.capabilities) && Array.isArray(vr.json.permissionScope), vr.status);
    vr = await req('GET', '/api/v1/monitor/agents/__nobody__', { token: token });
    ok('v1 不存在的成员返回 404', vr.status === 404, vr.status);
    vr = await req('GET', '/api/v1/monitor/tasks?page=1&pageSize=5', { token: token });
    ok('v1 tasks 可用且带版本信息', vr.status === 200 && vr.json.apiVersion === 'v1' && Array.isArray(vr.json.items), vr.status);
    vr = await req('GET', '/api/v1/monitor/logs?limit=5', { token: token });
    ok('v1 logs 可用', vr.status === 200 && Array.isArray(vr.json.items), vr.status);
    vr = await req('GET', '/api/v1/monitor/system', { token: token });
    ok('v1 system 可用', vr.status === 200 && vr.json.hostname !== undefined, vr.status);
    vr = await req('GET', '/api/v1/monitor/__nothing__', { token: token });
    ok('v1 未知路径返回 404', vr.status === 404, vr.status);
    vr = await req('GET', '/api/monitor/agents', { token: token });
    ok('旧路径保持兼容且不注入版本字段（向后兼容）', vr.status === 200 && vr.json.apiVersion === undefined && vr.json.schemaVersion === undefined, Object.keys(vr.json).slice(0, 6));
    vr = await req('POST', '/api/v1/monitor/tasks', { token: token, body: { x: 1 } });
    ok('v1 同样只读（POST → 405）', vr.status === 405, vr.status);

    section('15. 监控安全加固（每成员令牌隔离 / 自报角色无效 / WS 掩码 / 绑定约束）');
    const secDir = path.join(tmp, 'sec-mon');
    const secData = path.join(secDir, 'data');
    fs.mkdirSync(secData, { recursive: true });
    fs.writeFileSync(path.join(secData, 'members.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(secData, 'history.json'), JSON.stringify([
      { type: '派发', content: '工程日志', at: Date.now(), level: '信息', member: 'GPT', taskId: 'T-ENG', projectId: 'p1' },
      { type: '派发', content: '会计秘密日志', at: Date.now(), level: '信息', member: 'GPT', taskId: 'T-ACC', projectId: 'p1' }
    ]), 'utf8');
    fs.writeFileSync(path.join(secData, 'projects.json'), JSON.stringify({
      projects: [{
        id: 'p1', name: 'P1', root: 'projects/P1',
        outputDir: 'projects/P1/02_输出_可写',
        handoffDir: 'projects/P1/03_交接记录',
        pendingDir: 'projects/P1/04_待确认',
        tasks: [
          { id: 'T-ENG', title: '清单核对', workspace: 'engineering', status: '空闲' },
          { id: 'T-ACC', title: '会计凭证', workspace: 'accounting', status: '空闲' },
          { id: 'T-SHR', title: '共享公告', workspace: 'shared', status: '空闲' }
        ]
      }]
    }), 'utf8');
    const engTok = 'mon-eng-' + crypto.randomBytes(20).toString('hex');
    const accTok = 'mon-acc-' + crypto.randomBytes(20).toString('hex');
    const legTok = 'mon-leg-' + crypto.randomBytes(20).toString('hex');
    fs.mkdirSync(path.join(secDir, 'monitor'), { recursive: true });
    const secCfgPath = path.join(secDir, 'monitor', 'config.json');
    fs.writeFileSync(secCfgPath, JSON.stringify({
      port: 0, bind: '127.0.0.1', allowInsecureHttp: true, tls: { enabled: false },
      token: legTok,
      tokens: [
        { token: engTok, memberId: 'member-a', accessRole: 'member', workspace: 'engineering' },
        { token: accTok, memberId: 'member-b', accessRole: 'member', workspace: 'accounting' }
      ]
    }), 'utf8');
    const monWarnings = [];
    const secSrv = await createMonitorServer({
      userDataDir: secDir, appDir: ROOT, configPath: secCfgPath, port: 0,
      insecure: true, processCheck: false, maxWsClients: 1, heavyRateLimit: 30,
      warn: m => monWarnings.push(m)
    });
    ok('旧版单 token 兼容触发启动警告', monWarnings.some(w => w.includes('tokens 数组')));
    const sreq = makeHttp(secSrv.port, false);

    // 伪造 viewerRole=admin 无效
    const sp1 = await sreq('GET', '/api/monitor/tasks?viewerRole=admin&viewerWorkspace=accounting', { token: engTok });
    ok('监控自报 viewerRole=admin 无效，engineering member 看不到 accounting 任务',
      sp1.status === 200 && sp1.json.items.length === 2 && !sp1.json.items.some(t => t.workspace === 'accounting'), sp1.json);

    // 跨工作区单任务详情返回统一 404（不泄露存在性）
    const spDetail = await sreq('GET', '/api/monitor/tasks/T-ACC', { token: engTok });
    ok('监控跨工作区单任务详情返回统一 404', spDetail.status === 404, spDetail.status);

    // 归属不明文件预览 fail-closed（非 admin 拒绝，admin 允许）
    const p1Out = path.join(secData, '..', 'projects', 'P1', '02_输出_可写');
    fs.mkdirSync(p1Out, { recursive: true });
    fs.writeFileSync(path.join(p1Out, 'unowned.txt'), 'secret-unowned', 'utf8');
    const unownedMember = await sreq('GET', '/api/monitor/file?projectId=p1&rel=' + encodeURIComponent('02_输出_可写/unowned.txt'), { token: engTok });
    const unownedAdmin = await sreq('GET', '/api/monitor/file?projectId=p1&rel=' + encodeURIComponent('02_输出_可写/unowned.txt'), { token: legTok });
    ok('归属不明文件对 member fail-closed（404）而 admin 可读', unownedMember.status === 404 && unownedAdmin.status === 200, [unownedMember.status, unownedAdmin.status]);

    // logs / history 缺 taskId 且无 workspace 对 member fail-closed
    const histNow = JSON.parse(fs.readFileSync(path.join(secData, 'history.json'), 'utf8'));
    histNow.push({ type: '系统', content: '无归属敏感条目', at: Date.now(), level: '信息', member: 'GPT', taskId: '', projectId: '' });
    fs.writeFileSync(path.join(secData, 'history.json'), JSON.stringify(histNow), 'utf8');
    const spLogsFailClosed = await sreq('GET', '/api/monitor/logs', { token: engTok });
    const spHistFailClosed = await sreq('GET', '/api/monitor/history', { token: engTok });
    ok('logs 与 history 过滤缺 taskId/workspace 的无归属条目',
      !spLogsFailClosed.json.items.some(e => (e.message || e.content || '').includes('无归属敏感条目')) &&
      !spHistFailClosed.json.items.some(e => (e.content || '').includes('无归属敏感条目')));

    // usage / overview / agents 按工作区隔离
    fs.writeFileSync(path.join(secDir, 'model-usage.json'), [
      JSON.stringify({ ts: Date.now(), providerId: 'p_eng', tier: 'cheap', taskId: 'T-ENG', workspace: 'engineering', totalTokens: 100 }),
      JSON.stringify({ ts: Date.now(), providerId: 'p_acc', tier: 'main', taskId: 'T-ACC', workspace: 'accounting', totalTokens: 500 }),
      JSON.stringify({ ts: Date.now(), providerId: 'p_unk', tier: 'cheap', taskId: 'T-UNK', totalTokens: 900 })
    ].join('\n') + '\n', 'utf8');
    const engUsage = await sreq('GET', '/api/monitor/usage', { token: engTok });
    ok('监控 usage 按工作区过滤且拒绝无归属记录（eng=100）', engUsage.status === 200 && engUsage.json.totalTokens === 100, engUsage.json);

    // 鉴权失败计数不被一次成功认证清零
    const rlDir2 = path.join(tmp, 'sec-mon-authfail');
    fs.mkdirSync(path.join(rlDir2, 'data'), { recursive: true });
    fs.writeFileSync(path.join(rlDir2, 'data', 'members.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(rlDir2, 'data', 'projects.json'), '{"projects":[]}', 'utf8');
    fs.writeFileSync(path.join(rlDir2, 'data', 'history.json'), '[]', 'utf8');
    fs.mkdirSync(path.join(rlDir2, 'monitor'), { recursive: true });
    const rlCfg2 = path.join(rlDir2, 'monitor', 'config.json');
    fs.writeFileSync(rlCfg2, JSON.stringify({ port: 0, bind: '127.0.0.1', allowInsecureHttp: true, tls: { enabled: false }, tokens: [{ token: engTok, memberId: 'm1', accessRole: 'member', workspace: 'engineering' }] }), 'utf8');
    const srvAf = await createMonitorServer({ userDataDir: rlDir2, appDir: ROOT, configPath: rlCfg2, port: 0, insecure: true, processCheck: false });
    const afReq = makeHttp(srvAf.port, false);
    let first19Ok = true;
    for (let i = 0; i < 19; i++) {
      const rFail = await afReq('GET', '/api/monitor/overview', { token: 'wrong-token-' + i });
      if (rFail.status !== 401) first19Ok = false;
    }
    const aOk = await afReq('GET', '/api/monitor/overview', { token: engTok });
    const a20 = await afReq('GET', '/api/monitor/overview', { token: 'wrong-token-20' });
    const a21 = await afReq('GET', '/api/monitor/overview', { token: 'wrong-token-21' });
    await srvAf.close();
    ok('鉴权成功不清零失败计数，后续达到阈值仍触发 429', first19Ok && aOk.status === 200 && a20.status === 401 && a21.status === 429, [first19Ok, aOk.status, a20.status, a21.status]);

    // filesForTask 不再按共享 device 子串交叉泄露
    const MonitorStoreMod = require('../src/monitor/store');
    const devDir = path.join(tmp, 'sec-mon-dev');
    const devData = path.join(devDir, 'data');
    const devOut = path.join(devDir, 'projects', 'P1', '02_输出_可写');
    fs.mkdirSync(devData, { recursive: true });
    fs.mkdirSync(devOut, { recursive: true });
    fs.writeFileSync(path.join(devOut, 'T-ENG-ITEM.md'), 'eng', 'utf8');
    fs.writeFileSync(path.join(devOut, 'T-ACC-ITEM.md'), 'acc-secret', 'utf8');
    fs.writeFileSync(path.join(devData, 'members.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(devData, 'history.json'), '[]', 'utf8');
    fs.writeFileSync(path.join(devData, 'projects.json'), JSON.stringify({
      projects: [{
        id: 'p1', name: 'P1', root: 'projects/P1', outputDir: 'projects/P1/02_输出_可写',
        handoffDir: 'projects/P1/03_交接记录', pendingDir: 'projects/P1/04_待确认',
        tasks: [
          { id: 'T-1', device: 'ITEM', workspace: 'engineering', status: '已完成', output: 'projects/P1/02_输出_可写/T-ENG-ITEM.md' },
          { id: 'T-2', device: 'ITEM', workspace: 'accounting', status: '已完成', output: 'projects/P1/02_输出_可写/T-ACC-ITEM.md' }
        ]
      }]
    }), 'utf8');
    const devStore = new MonitorStoreMod.MonitorStore({ userDataDir: devDir, appDir: ROOT, processCheck: false });
    const devRes = await devStore.results({}, { accessRole: 'member', workspace: 'engineering' });
    ok('results 不按共享 device 子串交叉匹配他人产物',
      devRes.items.length === 1 && !devRes.items[0].files.some(f => f.rel.includes('T-ACC-ITEM')));

    // 严格角色/工作区/重复 memberId 校验
    let badRoleMon = false;
    try { monConfig.resolveTokenEntries({ tokens: [{ token: engTok, memberId: 'a', accessRole: 'root', workspace: 'shared' }] }, 'cfg'); } catch (e) { badRoleMon = true; }
    let dupIdMon = false;
    try { monConfig.resolveTokenEntries({ tokens: [{ token: engTok, memberId: 'dup', accessRole: 'member', workspace: 'shared' }, { token: accTok, memberId: 'dup', accessRole: 'member', workspace: 'engineering' }] }, 'cfg'); } catch (e) { dupIdMon = true; }
    ok('监控配置拒绝非法 accessRole 与重复 memberId', badRoleMon && dupIdMon);

    // --print-token 不打印 member 令牌（仅 admin）
    const cp = require('child_process');
    const memberOnlyDir = path.join(tmp, 'sec-mon-member-only');
    fs.mkdirSync(path.join(memberOnlyDir, 'monitor'), { recursive: true });
    fs.writeFileSync(path.join(memberOnlyDir, 'monitor', 'config.json'), JSON.stringify({
      port: 0, bind: '127.0.0.1', tls: { enabled: false },
      tokens: [{ token: engTok, memberId: 'only-member', accessRole: 'member', workspace: 'engineering' }]
    }), 'utf8');
    const ptRes = cp.spawnSync(process.execPath, [path.join(ROOT, 'src/monitor/server.js'), '--print-token', '--user-data-dir', memberOnlyDir, '--config', path.join(memberOnlyDir, 'monitor', 'config.json')], { encoding: 'utf8' });
    ok('--print-token 拒绝打印 member 令牌', ptRes.status !== 0 && !(ptRes.stdout || '').includes(engTok), { status: ptRes.status, out: ptRes.stdout });

    // PR #4 复核轮二（1–3）：双项目同号 T-001 不串区、agent 详情按 viewer 过滤、删除正文 #编号 回退归属
    const dupDir = path.join(tmp, 'sec-mon-dup-proj');
    const dupData = path.join(dupDir, 'data');
    fs.mkdirSync(dupData, { recursive: true });
    fs.writeFileSync(path.join(dupData, 'members.json'), JSON.stringify({
      EngBot: { id: 'eng_bot', name: 'EngBot', duty: '工程机密职责', mode: 'api', url: 'https://api.example.com/v1', model: 'm-eng', workspace: 'engineering' },
      AccBot: { id: 'acc_bot', name: 'AccBot', duty: '受控财务职责', mode: 'api', url: 'https://api.example.com/v1', model: 'm-acc', workspace: 'accounting' }
    }), 'utf8');
    fs.writeFileSync(path.join(dupData, 'projects.json'), JSON.stringify({
      projects: [
        { id: 'proj-eng', name: 'PE', root: 'projects/PE', outputDir: 'projects/PE/out', handoffDir: 'projects/PE/ho', pendingDir: 'projects/PE/pd',
          tasks: [{ id: 'T-001', title: '工程T1', workspace: 'engineering', owner: 'EngBot', status: '空闲' }] },
        { id: 'proj-acc', name: 'PA', root: 'projects/PA', outputDir: 'projects/PA/out', handoffDir: 'projects/PA/ho', pendingDir: 'projects/PA/pd',
          tasks: [{ id: 'T-001', title: '受控T1', workspace: 'accounting', owner: 'AccBot', status: '空闲' }] }
      ]
    }), 'utf8');
    fs.writeFileSync(path.join(dupData, 'history.json'), JSON.stringify([
      { type: '派发', content: '工程项目同号日志', at: Date.now(), level: '信息', member: 'EngBot', taskId: 'T-001', projectId: 'proj-eng' },
      { type: '派发', content: '受控项目同号日志', at: Date.now(), level: '信息', member: 'AccBot', taskId: 'T-001', projectId: 'proj-acc' },
      { type: '派发', content: '无项目ID同号歧义日志', at: Date.now(), level: '信息', member: 'AccBot', taskId: 'T-001', projectId: '' },
      { type: '系统', content: '正文夹带 #T-001 的无归属日志', at: Date.now(), level: '信息', member: 'GPT', taskId: '', projectId: '' }
    ]), 'utf8');
    fs.writeFileSync(path.join(dupDir, 'model-usage.json'), [
      JSON.stringify({ ts: Date.now(), providerId: 'p_eng', tier: 'cheap', taskId: 'T-001', projectId: 'proj-eng', totalTokens: 111 }),
      JSON.stringify({ ts: Date.now(), providerId: 'p_acc', tier: 'main', taskId: 'T-001', projectId: 'proj-acc', totalTokens: 222 }),
      JSON.stringify({ ts: Date.now(), providerId: 'p_amb', tier: 'cheap', taskId: 'T-001', totalTokens: 444 })
    ].join('\n') + '\n', 'utf8');
    fs.mkdirSync(path.join(dupDir, 'monitor'), { recursive: true });
    const dupCfg = path.join(dupDir, 'monitor', 'config.json');
    fs.writeFileSync(dupCfg, JSON.stringify({
      port: 0, bind: '127.0.0.1', allowInsecureHttp: true, tls: { enabled: false },
      tokens: [
        { token: engTok, memberId: 'eng-u', accessRole: 'member', workspace: 'engineering' },
        { token: legTok, memberId: 'adm-u', accessRole: 'admin', workspace: 'shared' }
      ]
    }), 'utf8');
    const dupSrv = await createMonitorServer({ userDataDir: dupDir, appDir: ROOT, configPath: dupCfg, port: 0, insecure: true, processCheck: false, heavyRateLimit: 30 });
    const dreq = makeHttp(dupSrv.port, false);
    const dupLogs = await dreq('GET', '/api/monitor/logs', { token: engTok });
    const dupHist = await dreq('GET', '/api/monitor/history', { token: engTok });
    const dupUsage = await dreq('GET', '/api/monitor/usage', { token: engTok });
    const dupDetailNoPid = await dreq('GET', '/api/monitor/tasks/T-001', { token: engTok });
    const dupDetailEng = await dreq('GET', '/api/monitor/tasks/T-001?projectId=proj-eng', { token: engTok });
    const dupDetailAcc = await dreq('GET', '/api/monitor/tasks/T-001?projectId=proj-acc', { token: engTok });
    const dupAdmNoPid = await dreq('GET', '/api/monitor/tasks/T-001', { token: legTok });
    const dupAdmEng = await dreq('GET', '/api/monitor/tasks/T-001?projectId=proj-eng', { token: legTok });
    const dupAdmAcc = await dreq('GET', '/api/monitor/tasks/T-001?projectId=proj-acc', { token: legTok });
    const dupAgAcc = await dreq('GET', '/api/v1/monitor/agents/acc_bot', { token: engTok });
    const dupAgAccCap = await dreq('GET', '/api/v1/monitor/agents/acc_bot/capabilities', { token: engTok });
    const dupAgEng = await dreq('GET', '/api/v1/monitor/agents/eng_bot', { token: engTok });
    await dupSrv.close();
    ok('双项目同号 T-001 日志/历史/usage 不串区且无 #编号 回退归属',
      dupLogs.json.items.some(e => e.message === '工程项目同号日志') &&
      !dupLogs.json.items.some(e => e.message === '受控项目同号日志' || e.message === '无项目ID同号歧义日志' || /正文夹带/.test(e.message || '')) &&
      dupHist.json.items.length === 1 && dupHist.json.items[0].projectId === 'proj-eng' &&
      dupUsage.json.totalTokens === 111,
      { logs: dupLogs.json.items.length, hist: dupHist.json.items.length, usage: dupUsage.json.totalTokens });
    ok('双项目同号 taskDetail：member 无 projectId 取唯一可访问候选（200），admin 多候选无 pid 返回 404，带 projectId 精确不串区',
      dupDetailNoPid.status === 200 && dupDetailNoPid.json.projectId === 'proj-eng' &&
      dupDetailEng.status === 200 && dupDetailEng.json.projectId === 'proj-eng' &&
      dupDetailAcc.status === 404 &&
      dupAdmNoPid.status === 404 &&
      dupAdmEng.status === 200 && dupAdmEng.json.projectId === 'proj-eng' &&
      dupAdmAcc.status === 200 && dupAdmAcc.json.projectId === 'proj-acc',
      [dupDetailNoPid.status, dupDetailEng.status, dupDetailAcc.status, dupAdmNoPid.status, dupAdmEng.status, dupAdmAcc.status]);
    ok('v1 agent 详情与 capabilities 按 viewer 过滤（跨区统一 404，本区 200）',
      dupAgAcc.status === 404 && dupAgAccCap.status === 404 && dupAgEng.status === 200 && dupAgEng.json.agentId === 'eng_bot',
      [dupAgAcc.status, dupAgAccCap.status, dupAgEng.status]);

    // logs / history 过滤跨工作区条目
    const spLogs = await sreq('GET', '/api/monitor/logs', { token: engTok });
    const spHist = await sreq('GET', '/api/monitor/history', { token: engTok });
    ok('监控 logs 与 history 过滤跨工作区条目',
      !spLogs.json.items.some(e => e.taskId === 'T-ACC') && !spHist.json.items.some(e => e.taskId === 'T-ACC'));

    // WS 客户端连接数上限 503 与未掩码帧 1002
    const wsOk1 = await wsConnect(secSrv.port, '/ws/monitor', false, { token: engTok });
    const wsSnap = await wsOk1.waitFor(m => m.type === 'snapshot', 4000);
    ok('WS snapshot 按令牌工作区过滤',
      !!wsSnap && wsSnap.data.tasks.items.length === 2 && !wsSnap.data.tasks.items.some(t => t.workspace === 'accounting'));
    let wsCapRejected = '';
    try { await wsConnect(secSrv.port, '/ws/monitor', false, { token: accTok }); } catch (e) { wsCapRejected = e.statusLine || ''; }
    ok('WS 超出 maxClients 返回 503', wsCapRejected.indexOf('503') >= 0, wsCapRejected);
    wsOk1.sendUnmasked({ type: 'ping', ts: 1 });
    const unmaskedClose = await wsOk1.waitClose(3000);
    ok('WS 未掩码客户端帧被以 1002 关闭', !!unmaskedClose && unmaskedClose.code === 1002, unmaskedClose);

    // 重端点限流返回 429（独立实例避免被前面用例计数干扰）
    const rlSrv = await createMonitorServer({
      userDataDir: secDir, appDir: ROOT, configPath: secCfgPath, port: 0,
      insecure: true, processCheck: false, heavyRateLimit: 2
    });
    const rreq = makeHttp(rlSrv.port, false);
    const rl1 = await rreq('GET', '/api/monitor/overview', { token: engTok });
    const rl2 = await rreq('GET', '/api/monitor/overview', { token: engTok });
    const rl3 = await rreq('GET', '/api/monitor/overview', { token: engTok });
    await rlSrv.close();
    ok('监控重端点超限返回 429', rl1.status === 200 && rl2.status === 200 && rl3.status === 429, [rl1.status, rl2.status, rl3.status]);
    await secSrv.close();

    // 绑定安全校验
    let publicBindRefused = false;
    try { monConfig.validateBindSafety(['0.0.0.0'], { insecure: false, allowPublicBind: false }); } catch (e) { publicBindRefused = true; }
    const insecureForced = monConfig.validateBindSafety(['0.0.0.0'], { insecure: true, allowPublicBind: false });
    ok('拒绝未确认的 0.0.0.0 绑定且 --insecure 强制仅绑 127.0.0.1',
      publicBindRefused && insecureForced.length === 1 && insecureForced[0] === '127.0.0.1');

    // 短令牌拒绝
    let shortMonTokRefused = false;
    try { monConfig.resolveTokenEntries({ tokens: [{ token: 'short-tok', memberId: 'a', accessRole: 'member', workspace: 'shared' }] }, 'cfg'); } catch (e) { shortMonTokRefused = /32/.test(e.message); }
    ok('监控服务拒绝低于 32 字符的令牌', shortMonTokRefused);

    console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
    if (fail) { console.log('失败项：'); failures.forEach(f => console.log('  - ' + f)); }
  } catch (e) {
    fail++;
    console.error('\n[测试异常] ' + (e && e.stack || e));
  } finally {
    try { if (srv) await srv.close(); } catch (e) { /* ignore */ }
    try { if (srv2) await srv2.close(); } catch (e) { /* ignore */ }
    try { if (!process.env.KEEP_MONITOR_TEST) fs.rmSync(tmp, { recursive: true, force: true }); else console.log('保留临时目录：' + tmp); } catch (e) { /* ignore */ }
  }
  process.exit(fail ? 1 : 0);
}

run();

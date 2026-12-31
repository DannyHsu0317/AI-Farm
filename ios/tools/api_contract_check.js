#!/usr/bin/env node
/**
 * AI Farm Monitor · iOS 数据契约校验
 * 用真实的 Windows 监控服务（真实用户数据目录 + 真实 TLS 证书）启动一个临时实例，
 * 逐一请求 iOS 端会调用的全部接口与 WebSocket，校验 iOS Codable 模型要求的字段是否存在、类型是否匹配。
 * 只读：仅发起 GET 与 WebSocket 订阅，不修改任何业务数据。
 * 用法：node ios/tools/api_contract_check.js
 *       （可用环境变量 AIFARM_USER_DATA 指定用户数据目录，默认 %APPDATA%\AI 调度台）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const tls = require('tls');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const TOOLS = __dirname;
const IOS_DIR = path.dirname(TOOLS);
const PROJ = path.dirname(IOS_DIR);
const APP_DIR = path.join(PROJ, 'ai_dispatch');
const { createMonitorServer } = require(path.join(APP_DIR, 'src', 'monitor', 'server.js'));
const { encodeFrame, decodeFrames } = require(path.join(APP_DIR, 'src', 'monitor', 'ws.js'));
const { createCloudServer } = require(path.join(APP_DIR, 'src', 'server', 'server.js'));

const USE_FIXTURE = process.argv.includes('--fixture') || process.env.AIFARM_CONTRACT_FIXTURE === '1';
const CLOUD_ONLY = process.argv.includes('--cloud-only');
const REQUIRE_SWIFT_DECODE = process.argv.includes('--require-swift-decode');
const USER_DATA = process.env.AIFARM_USER_DATA || path.join(process.env.APPDATA || '', 'AI 调度台');

function buildFixtureUserData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-contract-fixture-'));
  const dataDir = path.join(dir, 'data');
  const monDir = path.join(dir, 'monitor');
  const projRoot = path.join(dir, 'projects', 'fixture-proj');
  const outDir = path.join(projRoot, '02_输出_可写');
  const srcDir = path.join(projRoot, '01_原件_只读');
  const handoffDir = path.join(projRoot, '03_交接记录');
  const pendingDir = path.join(projRoot, '04_待确认');
  for (const d of [dataDir, monDir, outDir, srcDir, handoffDir, pendingDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const seedMembers = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'config', 'members.default.json'), 'utf8'));
  const flatMembers = {};
  for (const k of Object.keys(seedMembers)) {
    if (k.charAt(0) === '_') continue;
    flatMembers[k] = seedMembers[k];
  }
  fs.writeFileSync(path.join(dataDir, 'agents.json'), JSON.stringify(flatMembers, null, 2), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'members.json'), JSON.stringify(flatMembers, null, 2), 'utf8');

  const now = Date.now();
  fs.writeFileSync(path.join(outDir, 'T-001-report.md'), '# Fixture Report\n\nAll checks passed.\n', 'utf8');
  const projects = {
    projects: [{
      id: 'fixture-proj',
      name: '契约校验示例项目',
      root: 'projects/fixture-proj',
      sourceDir: 'projects/fixture-proj/01_原件_只读',
      outputDir: 'projects/fixture-proj/02_输出_可写',
      handoffDir: 'projects/fixture-proj/03_交接记录',
      pendingDir: 'projects/fixture-proj/04_待确认',
      standards: ['SPEC-FIX-01'],
      tasks: [
        {
          id: 'T-001', device: 'ITEM-001', title: '完成示例核对', owner: 'WorkBuddy',
          status: '已完成', review: '已确认', workspace: 'engineering',
          expect: '核对报告', basis: 'SPEC-FIX-01',
          output: '已完成核对', outputPath: '02_输出_可写/T-001-report.md',
          assignedAt: now - 3600_000, startedAt: now - 3000_000, finishedAt: now - 600_000, updatedAt: now - 600_000
        },
        {
          id: 'T-002', device: 'ITEM-002', title: '持续监测示例任务', owner: 'Meta Muse',
          status: '运行中', review: '待确认', workspace: 'shared',
          expect: '阶段摘要', basis: 'SPEC-FIX-01',
          assignedAt: now - 1800_000, startedAt: now - 1200_000, updatedAt: now - 30_000
        },
        {
          id: 'T-003', device: 'ITEM-003', title: '示例失败任务', owner: 'Gemini',
          status: '失败', review: '退回', workspace: 'shared',
          expect: '复核意见', basis: 'SPEC-FIX-01',
          failReason: 'fixture timeout', finishedAt: now - 120_000, updatedAt: now - 120_000
        }
      ]
    }]
  };
  fs.writeFileSync(path.join(dataDir, 'projects.json'), JSON.stringify(projects, null, 2), 'utf8');

  const history = [];
  for (let i = 0; i < 15; i++) {
    history.push({
      id: 'H-' + (i + 1),
      at: now - (15 - i) * 60_000,
      type: i % 3 === 0 ? '启动' : (i % 3 === 1 ? '派发' : '审核'),
      member: i % 2 === 0 ? 'WorkBuddy' : 'Meta Muse',
      taskId: i % 2 === 0 ? 'T-001' : 'T-002',
      projectId: 'fixture-proj',
      level: 'info',
      content: 'fixture event ' + (i + 1)
    });
  }
  fs.writeFileSync(path.join(dataDir, 'history.json'), JSON.stringify(history, null, 2), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'heartbeat.json'), JSON.stringify({
    pid: process.pid, version: '1.16.0', ts: now, app: 'ai-dispatch-studio'
  }), 'utf8');

  // 生成临时自签名 TLS 证书
  const certScript = path.join(APP_DIR, 'scripts', 'monitor-cert.js');
  const cp = require('child_process').spawnSync(process.execPath, [certScript, '--out-dir', path.join(monDir, 'certs')], {
    env: Object.assign({}, process.env, {
      OPENSSL_BIN: process.env.OPENSSL_BIN || 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
    }),
    encoding: 'utf8'
  });
  if (cp.status !== 0) {
    throw new Error('生成 fixture TLS 证书失败：' + (cp.stderr || cp.stdout));
  }
  fs.writeFileSync(path.join(monDir, 'monitor.json'), JSON.stringify({
    token: crypto.randomBytes(24).toString('hex'),
    tls: {
      enabled: true,
      certFile: 'certs/server.crt',
      keyFile: 'certs/server.key'
    }
  }, null, 2), 'utf8');
  return dir;
}

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  OK   ' + name); }
  else {
    fail++;
    const info = extra === undefined ? '' : ' :: ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 240);
    failures.push(name + info);
    console.log('  FAIL ' + name + info);
  }
}
function section(t) { console.log('\n--- ' + t + ' ---'); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
const isStr = v => typeof v === 'string';
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isBool = v => typeof v === 'boolean';
const isArr = v => Array.isArray(v);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStrArr = v => isArr(v) && v.every(isStr);
function nullable(v, fn) { return v === null || v === undefined || fn(v); }

// 字段规格：'string' | 'number' | 'bool' | 'array' | 'object'，以及数组元素规格
function validateObject(prefix, obj, spec) {
  const bad = [];
  if (!isObj(obj)) return [prefix + ' 不是对象'];
  for (const key of Object.keys(spec)) {
    const rule = spec[key];
    const optional = rule.endsWith('?');
    const type = optional ? rule.slice(0, -1) : rule;
    const v = obj[key];
    if (v === undefined) {
      if (!optional) bad.push(prefix + '.' + key + ' 缺失');
      continue;
    }
    if (v === null) {
      if (!optional) bad.push(prefix + '.' + key + ' 为 null');
      continue;
    }
    if (type === 'string' && !isStr(v)) bad.push(prefix + '.' + key + ' 应为 string，实际 ' + typeof v);
    else if (type === 'number' && !isNum(v)) bad.push(prefix + '.' + key + ' 应为 number，实际 ' + JSON.stringify(v));
    else if (type === 'bool' && !isBool(v)) bad.push(prefix + '.' + key + ' 应为 bool，实际 ' + JSON.stringify(v));
    else if (type === 'array' && !isArr(v)) bad.push(prefix + '.' + key + ' 应为 array');
    else if (type === 'object' && !isObj(v)) bad.push(prefix + '.' + key + ' 应为 object');
    else if (type === 'strarr' && !isStrArr(v)) bad.push(prefix + '.' + key + ' 应为 string[]');
  }
  return bad;
}

const SPEC = {
  overview: {
    serverTime: 'number?', farm: 'object', host: 'object', dispatch: 'object',
    agents: 'object', tasks: 'object', agentsBrief: 'array?', dataUpdatedAt: 'number?',
    dataAgeSec: 'number?', stale: 'bool', staleThresholdSec: 'number?'
  },
  farm: { code: 'string', label: 'string', reasons: 'strarr?' },
  host: { online: 'bool', hostname: 'string?', platform: 'string?', tailscaleIPs: 'strarr?' },
  dispatch: { running: 'bool', source: 'string?', heartbeatAt: 'number?', heartbeatAgeSec: 'number?', heartbeatFresh: 'bool?', pid: 'number?', version: 'string?', note: 'string?' },
  agentCounts: { total: 'number', online: 'number', executing: 'number', waitingAuth: 'number', unconnected: 'number', error: 'number', disabled: 'number?' },
  taskCounts: { total: 'number', executing: 'number?', queued: 'number?', pendingReview: 'number?', todayCompleted: 'number?', failed: 'number?', idle: 'number?', running: 'number?', handoff: 'number?', confirm: 'number?' },
  agentBrief: { name: 'string', agentState: 'string', avatar: 'string?', currentTaskId: 'string?', lastHeartbeat: 'number?' },
  agent: {
    name: 'string', type: 'string?', role: 'string?', duty: 'string?', avatar: 'string?', enabled: 'bool?', permission: 'string?',
    capabilities: 'strarr?', suitableFor: 'strarr?', notSuitableFor: 'strarr?', tools: 'strarr?', deliverables: 'strarr?',
    access: 'string?', conn: 'string?', connSource: 'string?', connDetail: 'string?', webUrl: 'string?',
    agentState: 'string?', taskStatus: 'string?', currentTask: 'object?',
    lastHeartbeat: 'number?', lastHeartbeatSource: 'string?', lastHeartbeatAgeSec: 'number?',
    heartbeatApplicable: 'bool?', heartbeatStale: 'bool?', heartbeatThresholdSec: 'number?',
    lastCompletedTask: 'object?', lastError: 'object?', completedCount: 'number?', lastRunAt: 'number?', updatedAt: 'number?'
  },
  currentTask: { id: 'string', title: 'string?', status: 'string?', startedAt: 'number?', elapsedSec: 'number?' },
  completedTask: { id: 'string', title: 'string?', projectId: 'string?', finishedAt: 'number?' },
  agentError: { taskId: 'string', title: 'string?', projectId: 'string?', failReason: 'string?', at: 'number?' },
  agentsResp: { ok: 'bool?', serverTime: 'number?', items: 'array', counts: 'object' },
  task: {
    id: 'string', projectId: 'string?', projectName: 'string?', title: 'string?', device: 'string?', owner: 'string?',
    status: 'string', stage: 'string?', progress: 'object?', review: 'string?', assignedAt: 'number?', startedAt: 'number?',
    updatedAt: 'number?', finishedAt: 'number?', failReason: 'string?', hasOutput: 'bool?', outputPreview: 'string?',
    outputTruncated: 'bool?', elapsedSec: 'number?'
  },
  progress: { percent: 'number', label: 'string?', basis: 'string?' },
  tasksResp: { ok: 'bool?', serverTime: 'number?', items: 'array', page: 'number', pageSize: 'number', total: 'number', totalPages: 'number', counts: 'object?' },
  taskDetail: {
    id: 'string', projectId: 'string?', projectName: 'string?', title: 'string?', device: 'string?', owner: 'string?',
    status: 'string', stage: 'string?', progress: 'object?', review: 'string?', assignedAt: 'number?', startedAt: 'number?',
    updatedAt: 'number?', finishedAt: 'number?', failReason: 'string?', hasOutput: 'bool?', outputPreview: 'string?',
    output: 'string?', log: 'string?', authRecord: 'string?', input: 'strarr?', expect: 'string?', basis: 'string?',
    project: 'object?', finalResult: 'object?', handoffs: 'array?', handoffChain: 'array?', logs: 'array?', files: 'array?'
  },
  projectRef: { id: 'string?', name: 'string?', root: 'string?' },
  finalResult: { status: 'string?', review: 'string?', outputPath: 'string?', authRecord: 'string?', failReason: 'string?', finishedAt: 'number?', log: 'string?', resultFiles: 'array?', latestResult: 'object?' },
  latestResult: { name: 'string?', rel: 'string?', size: 'number?', content: 'string?', truncated: 'bool?' },
  handoffStep: { at: 'number?', type: 'string?', agent: 'string?', content: 'string?' },
  handoffEvent: { at: 'number?', type: 'string?', member: 'string?', content: 'string?' },
  taskLog: { at: 'number?', type: 'string?', level: 'string?', member: 'string?', content: 'string?' },
  projectFile: { name: 'string', rel: 'string', size: 'number?', mtime: 'number?', previewable: 'bool?', matchedBy: 'string?' },
  logsResp: { ok: 'bool?', serverTime: 'number?', items: 'array', order: 'string?', total: 'number?', nextSince: 'number?', nextBefore: 'number?', hasMore: 'bool?', sources: 'strarr?' },
  logEntry: { id: 'string', ts: 'number', iso: 'string?', level: 'string?', category: 'string?', agent: 'string?', taskId: 'string?', projectId: 'string?', message: 'string?', source: 'string?' },
  historyResp: { ok: 'bool?', items: 'array', page: 'number', pageSize: 'number', total: 'number', totalPages: 'number', types: 'strarr?' },
  historyEntry: { id: 'string', at: 'number?', iso: 'string?', type: 'string?', content: 'string?', level: 'string?', member: 'string?', taskId: 'string?', projectId: 'string?' },
  resultsResp: { ok: 'bool?', items: 'array', page: 'number', pageSize: 'number', total: 'number', totalPages: 'number', counts: 'object?' },
  resultItem: { taskId: 'string', projectId: 'string?', projectName: 'string?', title: 'string?', owner: 'string?', status: 'string?', review: 'string?', finishedAt: 'number?', updatedAt: 'number?', output: 'string?', outputTruncated: 'bool?', authRecord: 'string?', failReason: 'string?', files: 'array?', resultPreview: 'object?', readOnly: 'bool?' },
  resultCounts: { done: 'number', failed: 'number', withOutput: 'number' },
  filePreview: { ok: 'bool?', name: 'string?', rel: 'string?', size: 'number?', mtime: 'number?', readOnly: 'bool?', previewable: 'bool?', reason: 'string?', mime: 'string?', content: 'string?', truncated: 'bool?', error: 'string?' },
  system: {
    serverTime: 'number?', hostname: 'string?', platform: 'string?', osRelease: 'string?', arch: 'string?', hostOnline: 'bool?',
    uptimeSec: 'number?', processUptimeSec: 'number?', dispatch: 'object?', tailscale: 'object?', network: 'object?',
    cpu: 'object?', memory: 'object?', disk: 'object?', agents: 'array?', dataUpdatedAt: 'number?', dataAgeSec: 'number?',
    stale: 'bool?', staleThresholdSec: 'number?', tls: 'object?'
  },
  tailscale: { available: 'bool?', ok: 'bool?', backendState: 'string?', hostName: 'string?', dnsName: 'string?', ips: 'strarr?', online: 'bool?', peersOnline: 'number?', peersTotal: 'number?', note: 'string?' },
  network: { interfaces: 'array?', boundAddresses: 'strarr?' },
  netIface: { name: 'string', address: 'string', kind: 'string?' },
  cpu: { model: 'string?', cores: 'number?', usagePercent: 'number?', loadavg: 'array?', note: 'string?' },
  memory: { totalBytes: 'number?', freeBytes: 'number?', usedBytes: 'number?', usedPercent: 'number?' },
  disk: { path: 'string?', totalBytes: 'number?', freeBytes: 'number?', usedPercent: 'number?' },
  agentHealth: { name: 'string', agentState: 'string?', conn: 'string?', lastHeartbeat: 'number?', heartbeatStale: 'bool?', currentTaskId: 'string?' },
  tls: { enabled: 'bool?' },
  snapshot: { serverTime: 'number?', overview: 'object', agents: 'array', agentCounts: 'object?', tasks: 'object', system: 'object' },
  taskListBlock: { items: 'array', total: 'number', counts: 'object?', truncated: 'bool?' }
};

function getJson(port, token, urlPath) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port: port, path: urlPath, method: 'GET',
      rejectUnauthorized: false,
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'User-Agent': 'AIFarmMonitor-iOS' }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* ignore */ }
        resolve({ status: res.statusCode, json: json, text: text, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function wsConnect(port, urlPath, token) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: '127.0.0.1', port: port, rejectUnauthorized: false });
    const state = { upgraded: false, buf: Buffer.alloc(0), messages: [] };
    const onConnect = () => {
      const key = crypto.randomBytes(16).toString('base64');
      socket.write('GET ' + urlPath + ' HTTP/1.1\r\nHost: 127.0.0.1:' + port +
        '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + key +
        '\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer ' + token +
        '\r\nUser-Agent: AIFarmMonitor-iOS\r\n\r\n');
    };
    socket.on('secureConnect', onConnect);
    const client = {
      state: state,
      send: obj => socket.write(encodeFrame(0x1, JSON.stringify(obj), crypto.randomBytes(4))),
      close: () => { try { socket.write(encodeFrame(0x8, Buffer.alloc(0), crypto.randomBytes(4))); socket.end(); } catch (e) { /* ignore */ } },
      waitFor: async (pred, timeoutMs) => {
        const deadline = Date.now() + (timeoutMs || 4000);
        while (Date.now() < deadline) {
          const hit = state.messages.find(pred);
          if (hit) return hit;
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
        if (!/^HTTP\/1\.1 101/.test(head)) { socket.destroy(); reject(new Error('ws rejected: ' + head.split('\r\n')[0])); return; }
        state.upgraded = true;
        resolve(client);
      }
      try {
        const r = decodeFrames(state.buf);
        state.buf = r.rest;
        for (const f of r.frames) {
          if (f.opcode === 0x1) { try { state.messages.push(JSON.parse(f.payload.toString('utf8'))); } catch (e) { /* ignore */ } }
          else if (f.opcode === 0x9) socket.write(encodeFrame(0xA, f.payload, crypto.randomBytes(4)));
        }
      } catch (e) { /* ignore */ }
    });
    socket.on('error', e => { if (!state.upgraded) reject(e); });
  });
}

const CLOUD_SPEC = {
  health: {
    ok: 'bool', status: 'string', uptimeSec: 'number', now: 'number',
    memberId: 'string', accessRole: 'string', workspace: 'string',
    dispatchMode: 'string', openAlerts: 'number', queue: 'object'
  },
  queueCounts: {
    total: 'number', pending: 'number', claimed: 'number', running: 'number',
    done_unverified: 'number', verified: 'number', failed: 'number', cancelled: 'number'
  },
  ticketRequired: {
    ticketId: 'string', taskId: 'string', sessionId: 'string', workdirKey: 'string',
    targetExecutor: 'string', workspace: 'string', priority: 'number',
    tier: 'string', createdAt: 'number'
  },
  routingBase: {
    mode: 'string', status: 'string', actionable: 'bool', actionableReason: 'string',
    allowlisted: 'bool', wouldDispatch: 'bool', dispatchEligible: 'bool',
    targetExecutor: 'string', requestedPriority: 'number', priority: 'number',
    blockReason: 'string', decidedAt: 'number'
  },
  watchdogFlagRequired: {
    kind: 'string', flaggedAt: 'number', reason: 'string', requiresHumanAction: 'bool'
  },
  alertRequired: {
    id: 'string', kind: 'string', severity: 'string', status: 'string',
    taskId: 'string', workspace: 'string', workerId: 'string', ticketId: 'string',
    sideEffectTask: 'bool', autoRerunBlocked: 'bool', requiresHumanAction: 'bool',
    reason: 'string', message: 'string', createdAt: 'number'
  }
};

function cloudRequest(baseUrl, urlPath, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl + urlPath);
    const body = o.body !== undefined ? JSON.stringify(o.body) : '';
    const headers = Object.assign({
      Accept: 'application/json',
      'User-Agent': 'AIFarmConsole-iOS'
    }, o.headers || {});
    if (o.token) headers.Authorization = 'Bearer ' + o.token;
    if (body) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: o.method || 'GET',
      headers
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* ignore */ }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function stripSwiftComments(src) {
  let out = '';
  let i = 0;
  let inStr = false;
  let inMultiStr = false;
  while (i < src.length) {
    const c = src[i];
    const c2 = src.substr(i, 2);
    const c3 = src.substr(i, 3);
    if (inMultiStr) {
      out += c;
      if (c === '\\' && i + 1 < src.length) { out += src[i + 1]; i += 2; continue; }
      if (c3 === '"""') { out += '""'; inMultiStr = false; i += 3; continue; }
      i++; continue;
    }
    if (inStr) {
      out += c;
      if (c === '\\' && i + 1 < src.length) { out += src[i + 1]; i += 2; continue; }
      if (c === '"') inStr = false;
      i++; continue;
    }
    if (c2 === '//') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c2 === '/*') {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        const n2 = src.substr(i, 2);
        if (n2 === '/*') { depth++; i += 2; }
        else if (n2 === '*/') { depth--; i += 2; }
        else { if (src[i] === '\n') out += '\n'; i++; }
      }
      continue;
    }
    if (c3 === '"""') { out += c3; inMultiStr = true; i += 3; continue; }
    if (c === '"') { out += c; inStr = true; i++; continue; }
    out += c;
    i++;
  }
  return out;
}

function jsonValueKind(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  const t = typeof v;
  if (t === 'boolean') return 'bool';
  if (t === 'string') return 'string';
  if (t === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if (t === 'object') return 'object';
  return t;
}

function collectValueKinds(bucket, obj) {
  if (!isObj(obj)) return;
  for (const k of Object.keys(obj)) {
    if (!bucket.has(k)) bucket.set(k, new Set());
    bucket.get(k).add(jsonValueKind(obj[k]));
  }
}

function parseSwiftType(rawType) {
  const cleaned = String(rawType || '').trim();
  const isOptional = cleaned.endsWith('?') || /^Optional<.+>$/.test(cleaned);
  let baseType = cleaned;
  if (baseType.endsWith('?')) baseType = baseType.slice(0, -1).trim();
  else {
    const om = /^Optional<(.+)>$/.exec(baseType);
    if (om) baseType = om[1].trim();
  }
  return { type: cleaned, baseType, isOptional };
}

function extractSwiftStructContract(swiftSource, structName) {
  const clean = stripSwiftComments(swiftSource);
  const re = new RegExp('\\bstruct\\s+' + structName + '\\b[^{]*\\{');
  const m = re.exec(clean);
  if (!m) return null;
  const openIdx = m.index + m[0].length - 1;
  let depth = 0;
  let bodyEnd = -1;
  const topLines = [];
  let line = '';
  let codingKeysBody = null;
  let inCodingKeys = false;
  let codingKeysStartDepth = -1;
  let ckBuf = '';

  const flushLine = text => {
    const t = text.trim();
    if (t) topLines.push(t);
  };

  for (let i = openIdx; i < clean.length; i++) {
    const ch = clean[i];
    if (inCodingKeys) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === codingKeysStartDepth) {
          codingKeysBody = ckBuf;
          inCodingKeys = false;
          ckBuf = '';
          continue;
        }
      }
      ckBuf += ch;
      continue;
    }
    if (ch === '{') {
      if (depth === 1) {
        if (/^enum\s+CodingKeys\b/.test(line.trim())) {
          inCodingKeys = true;
          codingKeysStartDepth = 1;
          ckBuf = '';
          depth++;
          line = '';
          continue;
        }
        flushLine(line + ' {');
        line = '';
      }
      depth++;
      continue;
    }
    if (ch === '}') {
      depth--;
      if (depth === 0) { bodyEnd = i; break; }
      line = '';
      continue;
    }
    if (depth === 1) {
      if (ch === '\n' || ch === ';') {
        flushLine(line);
        line = '';
      } else {
        line += ch;
      }
    }
  }
  if (depth !== 0 || bodyEnd < 0) return null;

  const storedProps = new Map();
  let hasCustomDecode = false;
  for (const tl of topLines) {
    if (/\binit\s*\(\s*from\s+\w+\s*:\s*(?:any\s+)?Decoder\b/.test(tl)) {
      hasCustomDecode = true;
      continue;
    }
    if (tl.includes('{')) continue; // skip computed properties / funcs / inits
    const pm = /^(?:(private(?:\(set\))?|fileprivate|internal|public)\s+)?(let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^=]+?)(?:\s*=.*)?$/.exec(tl);
    if (!pm) continue;
    const mod = pm[1] || '';
    const isPrivate = mod === 'private' || mod === 'fileprivate';
    const propName = pm[3];
    const parsedType = parseSwiftType(pm[4]);
    storedProps.set(propName, {
      propName,
      type: parsedType.type,
      baseType: parsedType.baseType,
      isOptional: parsedType.isOptional,
      isPrivate
    });
  }

  const codingKeys = codingKeysBody === null ? null : new Map();
  if (codingKeysBody !== null) {
    const ckLines = codingKeysBody.split(/[\n;]+/);
    for (const rawLine of ckLines) {
      const t = rawLine.trim();
      if (!t.startsWith('case ')) continue;
      for (const part of t.slice(5).split(',')) {
        const seg = part.trim();
        if (!seg) continue;
        const eq = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]+)"$/.exec(seg);
        if (eq) {
          codingKeys.set(eq[2], eq[1]);
        } else {
          const nm = /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(seg);
          if (nm) codingKeys.set(nm[1], nm[1]);
        }
      }
    }
  }

  const codingKeyErrors = [];
  const decodableWireMap = new Map();
  if (codingKeys !== null) {
    const mappedProps = new Set(codingKeys.values());
    if (!hasCustomDecode) {
      for (const [propName, info] of storedProps.entries()) {
        if (!info.isPrivate && !mappedProps.has(propName)) {
          codingKeyErrors.push(`${structName}.${propName} 未出现在 CodingKeys`);
        }
      }
    }
    for (const [wireKey, propName] of codingKeys.entries()) {
      const propInfo = storedProps.get(propName);
      if (propInfo) {
        decodableWireMap.set(wireKey, Object.assign({}, propInfo, { virtual: false }));
      } else if (hasCustomDecode) {
        decodableWireMap.set(wireKey, { propName, type: 'Any', baseType: 'Any', isOptional: true, virtual: true });
      } else {
        codingKeyErrors.push(`${structName}.CodingKeys.${propName} ("${wireKey}") 无对应存储属性`);
      }
    }
  } else {
    for (const [propName, info] of storedProps.entries()) {
      if (!info.isPrivate) {
        decodableWireMap.set(propName, Object.assign({}, info, { virtual: false }));
      }
    }
  }

  return {
    structName,
    storedProps,
    codingKeys,
    hasCustomDecode,
    codingKeyErrors,
    decodableWireMap
  };
}

function isKindCompatibleWithSwiftType(kind, propInfo, expectedNestedType) {
  if (propInfo.virtual) return { ok: true };
  if (kind === 'null') {
    return propInfo.isOptional
      ? { ok: true }
      : { ok: false, reason: `运行时出现 null，但 Swift 属性为非可选 ${propInfo.type}` };
  }
  const base = propInfo.baseType;
  if (kind === 'string') {
    return base === 'String'
      ? { ok: true }
      : { ok: false, reason: `运行时为 string，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'bool') {
    return base === 'Bool'
      ? { ok: true }
      : { ok: false, reason: `运行时为 bool，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'int') {
    return (base === 'Int' || base === 'Double')
      ? { ok: true }
      : { ok: false, reason: `运行时为 int，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'float') {
    return base === 'Double'
      ? { ok: true }
      : { ok: false, reason: `运行时为 float，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'array') {
    return (/^\[.+\]$/.test(base) || base === 'CloudJSONValue')
      ? { ok: true }
      : { ok: false, reason: `运行时为 array，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'object') {
    const primitives = new Set(['String', 'Int', 'Double', 'Bool']);
    if (primitives.has(base)) {
      return { ok: false, reason: `运行时为 object，Swift 类型为基本类型 ${propInfo.type}` };
    }
    if (expectedNestedType && base !== expectedNestedType) {
      return { ok: false, reason: `运行时为 object，预期嵌套类型为 ${expectedNestedType}，实际为 ${propInfo.type}` };
    }
    return { ok: true };
  }
  return { ok: false, reason: `未知运行时值类型 ${kind}` };
}

function checkRuntimeAgainstSwiftStruct(structName, contract, observedKindMap, opts) {
  const o = opts || {};
  const requireAllKeys = o.requireAllKeys !== false;
  const nestedTypes = o.nestedTypes || {};
  const errors = [];
  if (!contract) return { ok: false, errors: [`未能解析结构体 ${structName}`] };
  for (const e of contract.codingKeyErrors) errors.push(e);
  for (const [wireKey, kinds] of observedKindMap.entries()) {
    const propInfo = contract.decodableWireMap.get(wireKey);
    if (!propInfo) {
      if (requireAllKeys) {
        errors.push(`${structName} 缺少可解码 wire key "${wireKey}"`);
      }
      continue;
    }
    const expectedNested = nestedTypes[wireKey];
    for (const kind of kinds) {
      const res = isKindCompatibleWithSwiftType(kind, propInfo, expectedNested);
      if (!res.ok) {
        errors.push(`${structName}["${wireKey}"] -> ${propInfo.propName}: ${res.reason}`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

async function runCloudContractChecks() {
  section('11. Cloud Server ↔ CloudConsoleModels.swift 契约校验（ticketId / blockReason / watchdogFlag）');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-cloud-contract-'));
  const swiftFixtureDir = path.join(tmpDir, 'swift-fixtures');
  fs.mkdirSync(swiftFixtureDir, { recursive: true });
  const writeSwiftFixture = (filename, payload) => {
    fs.writeFileSync(path.join(swiftFixtureDir, filename), JSON.stringify(payload, null, 2), 'utf8');
  };

  let clock = Date.now();
  const admTok = 'ct-adm-' + crypto.randomBytes(20).toString('hex');
  const engTok = 'ct-eng-' + crypto.randomBytes(20).toString('hex');
  const exeTok = 'ct-exe-' + crypto.randomBytes(20).toString('hex');
  const cloudSrv = await createCloudServer({
    token: admTok,
    memberTokens: {
      [engTok]: { memberId: 'member-eng', accessRole: 'member', workspace: 'engineering' },
      [exeTok]: { memberId: 'win-eng-01', accessRole: 'executor', workspace: 'engineering' }
    },
    dataDir: tmpDir,
    host: '127.0.0.1',
    port: 0,
    dispatchMode: 'auto',
    autoDispatchAllowlist: ['admin'],
    sweepMs: 60000,
    now: () => clock
  });
  console.log('临时云端服务（隔离夹具）：' + cloudSrv.url);

  const observedKinds = {
    health: new Map(),
    queueCounts: new Map(),
    task: new Map(),
    ticket: new Map(),
    routing: new Map(),
    watchdogFlag: new Map(),
    alert: new Map()
  };

  try {
    // 11.0 /healthz
    const hz = await cloudRequest(cloudSrv.url, '/healthz', { token: admTok });
    writeSwiftFixture('healthz.json', hz.json);
    collectValueKinds(observedKinds.health, hz.json);
    collectValueKinds(observedKinds.queueCounts, hz.json && hz.json.queue);
    let bad = validateObject('health', hz.json, CLOUD_SPEC.health);
    if (hz.json && hz.json.queue) bad.push(...validateObject('health.queue', hz.json.queue, CLOUD_SPEC.queueCounts));
    check('Cloud GET /healthz 匹配 CloudHealthResponse / CloudQueueCounts', hz.status === 200 && bad.length === 0, bad);

    // 11A. pending_approval -> blockReason + plannedTicket.ticketId
    const cPending = await cloudRequest(cloudSrv.url, '/api/tasks', {
      method: 'POST',
      token: engTok,
      body: {
        title: '契约测试-待审批任务',
        workspace: 'engineering',
        priority: 4,
        payload: { description: '验证 blockReason 与 plannedTicket.ticketId', idempotent: false }
      }
    });
    writeSwiftFixture('pending_approval.json', cPending.json);
    const pendingTask = cPending.json && cPending.json.task;
    const pRouting = pendingTask && pendingTask.routing;
    const pTicket = pRouting && pRouting.plannedTicket;
    collectValueKinds(observedKinds.task, pendingTask);
    collectValueKinds(observedKinds.routing, pRouting);
    collectValueKinds(observedKinds.ticket, pTicket);
    bad = validateObject('pending.routing', pRouting, CLOUD_SPEC.routingBase)
      .concat(validateObject('pending.plannedTicket', pTicket, CLOUD_SPEC.ticketRequired));
    check('场景 A：pending_approval 返回 routing.blockReason="creator_not_in_allowlist" 且无旧 reason 字段',
      cPending.status === 201 && bad.length === 0 &&
      pRouting.status === 'pending_approval' &&
      pRouting.blockReason === 'creator_not_in_allowlist' &&
      pRouting.reason === undefined &&
      /^TKT-Q-\d+-\d+$/.test(pTicket.ticketId) &&
      pTicket.id === undefined,
      bad.length ? bad : { status: cPending.status, routing: pRouting });

    // 11B. approve -> ticket.ticketId & routing.ticket.ticketId
    const appRes = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(pendingTask.id)}/approve`, {
      method: 'POST',
      token: admTok,
      body: { forceActionable: false }
    });
    writeSwiftFixture('approved.json', appRes.json);
    const appTask = appRes.json && appRes.json.task;
    const appRouting = appTask && appTask.routing;
    collectValueKinds(observedKinds.task, appTask);
    collectValueKinds(observedKinds.routing, appRouting);
    collectValueKinds(observedKinds.ticket, appTask && appTask.ticket);
    collectValueKinds(observedKinds.ticket, appRouting && appRouting.ticket);
    bad = validateObject('approved.routing', appRouting, CLOUD_SPEC.routingBase)
      .concat(validateObject('approved.task.ticket', appTask && appTask.ticket, CLOUD_SPEC.ticketRequired))
      .concat(validateObject('approved.routing.ticket', appRouting && appRouting.ticket, CLOUD_SPEC.ticketRequired));
    check('场景 B：approve 后 task.ticket / routing.ticket 均含 ticketId（匹配 plannedTicket）且 blockReason 清空',
      appRes.status === 200 && bad.length === 0 &&
      appRouting.status === 'dispatched' &&
      appRouting.blockReason === '' &&
      appRouting.approvedBy === 'admin' &&
      isNum(appRouting.approvedAt) &&
      appTask.ticket.ticketId === pTicket.ticketId &&
      appRouting.ticket.ticketId === pTicket.ticketId &&
      appTask.ticket.id === undefined &&
      appRouting.ticket.id === undefined,
      bad.length ? bad : { status: appRes.status, routing: appRouting, ticket: appTask && appTask.ticket });

    // 11C. Watchdog lease expiry -> task.watchdogFlag + CloudAlertItem.ticketId
    const claimA = await cloudRequest(cloudSrv.url, '/api/tasks/claim', {
      method: 'POST',
      token: exeTok,
      body: { workerId: 'win-eng-01', leaseMs: 1000 }
    });
    check('场景 C 前置：executor 成功领取已批准任务并拿到 leaseToken',
      claimA.status === 200 && claimA.json && claimA.json.task &&
      claimA.json.task.id === pendingTask.id && isStr(claimA.json.task.leaseToken),
      claimA.json);

    clock += 2000;
    const detA = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(pendingTask.id)}`, { token: admTok });
    const listA = await cloudRequest(cloudSrv.url, '/api/tasks?limit=100&detail=1', { token: admTok });
    writeSwiftFixture('lease_expired_detail.json', detA.json);
    writeSwiftFixture('tasks_list.json', listA.json);
    const detTaskA = detA.json && detA.json.task;
    const listTaskA = listA.json && Array.isArray(listA.json.tasks)
      ? listA.json.tasks.find(t => t.id === pendingTask.id)
      : null;
    collectValueKinds(observedKinds.task, detTaskA);
    collectValueKinds(observedKinds.queueCounts, listA.json && listA.json.counts);
    collectValueKinds(observedKinds.watchdogFlag, detTaskA && detTaskA.watchdogFlag);
    bad = validateObject('leaseExpired.detail.watchdogFlag', detTaskA && detTaskA.watchdogFlag, CLOUD_SPEC.watchdogFlagRequired)
      .concat(validateObject('leaseExpired.list.watchdogFlag', listTaskA && listTaskA.watchdogFlag, CLOUD_SPEC.watchdogFlagRequired));
    const wfA = detTaskA && detTaskA.watchdogFlag;
    check('场景 C：租约过期后 GET 详情/列表均返回完整 watchdogFlag（kind/flaggedAt/reason/requiresHumanAction）且无旧字段',
      detA.status === 200 && listA.status === 200 && bad.length === 0 &&
      detTaskA.status === 'failed' && listTaskA && listTaskA.status === 'failed' &&
      wfA.kind === 'lease_expired' &&
      wfA.reason === 'lease_expired_non_idempotent' &&
      wfA.requiresHumanAction === true &&
      wfA.alertId === undefined && wfA.message === undefined && wfA.autoRerunBlocked === undefined,
      bad.length ? bad : { detailStatus: detTaskA && detTaskA.status, wfA });

    const alertsRes = await cloudRequest(cloudSrv.url, '/api/alerts?status=open', { token: admTok });
    writeSwiftFixture('alerts_open.json', alertsRes.json);
    const alertA = alertsRes.json && Array.isArray(alertsRes.json.alerts)
      ? alertsRes.json.alerts.find(a => a.taskId === pendingTask.id)
      : null;
    collectValueKinds(observedKinds.alert, alertA);
    bad = validateObject('alertA', alertA, CLOUD_SPEC.alertRequired);
    check('场景 C：开放告警含 ticketId / workerId / reason / requiresHumanAction 且 ticketId 与工单一致',
      alertsRes.status === 200 && bad.length === 0 &&
      alertA.ticketId === appTask.ticket.ticketId &&
      alertA.workerId === 'win-eng-01' &&
      alertA.requiresHumanAction === true &&
      alertA.autoRerunBlocked === true,
      bad.length ? bad : alertA);

    // 11D. Watchdog worker_abnormal_exit -> second watchdogFlag path
    const cAdmin = await cloudRequest(cloudSrv.url, '/api/tasks', {
      method: 'POST',
      token: admTok,
      body: {
        title: '契约测试-异常退出任务',
        workspace: 'engineering',
        priority: 5,
        payload: { description: '验证 abnormalExit watchdogFlag', idempotent: false }
      }
    });
    const adminTask = cAdmin.json && cAdmin.json.task;
    collectValueKinds(observedKinds.task, adminTask);
    collectValueKinds(observedKinds.ticket, adminTask && adminTask.ticket);
    const claimD = await cloudRequest(cloudSrv.url, '/api/tasks/claim', {
      method: 'POST',
      token: exeTok,
      body: { workerId: 'win-eng-01', leaseMs: 60000 }
    });
    const tokD = claimD.json && claimD.json.task && claimD.json.task.leaseToken;
    const startD = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(adminTask.id)}/start`, {
      method: 'POST',
      token: exeTok,
      body: { workerId: 'win-eng-01', leaseToken: tokD }
    });
    const failD = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(adminTask.id)}/result`, {
      method: 'POST',
      token: exeTok,
      body: {
        workerId: 'win-eng-01',
        leaseToken: tokD,
        status: 'failed',
        error: 'executor_shutdown',
        abnormalExit: true
      }
    });
    writeSwiftFixture('abnormal_exit.json', failD.json);
    const wfD = failD.json && failD.json.task && failD.json.task.watchdogFlag;
    collectValueKinds(observedKinds.task, failD.json && failD.json.task);
    collectValueKinds(observedKinds.watchdogFlag, wfD);
    bad = validateObject('abnormalExit.watchdogFlag', wfD, CLOUD_SPEC.watchdogFlagRequired);
    check('场景 D：worker_abnormal_exit 返回完整 watchdogFlag（kind/flaggedAt/reason/requiresHumanAction）',
      cAdmin.status === 201 && claimD.status === 200 && startD.status === 200 && failD.status === 200 &&
      bad.length === 0 &&
      wfD.kind === 'worker_abnormal_exit' &&
      wfD.reason === 'executor_shutdown' &&
      wfD.requiresHumanAction === true,
      bad.length ? bad : { failStatus: failD.status, wfD });

    // 11E. observe_mode blockReason + releaseObserved releasedBy/releasedAt
    const swObs = await cloudRequest(cloudSrv.url, '/api/dispatch-mode', {
      method: 'POST',
      token: admTok,
      body: { mode: 'observe' }
    });
    const cObs = await cloudRequest(cloudSrv.url, '/api/tasks', {
      method: 'POST',
      token: admTok,
      body: {
        title: '契约测试-observe 放行',
        workspace: 'engineering',
        priority: 3,
        payload: { description: '验证 observe_mode blockReason 与 releaseObserved' }
      }
    });
    writeSwiftFixture('observed.json', cObs.json);
    const obsTask = cObs.json && cObs.json.task;
    const obsRouting = obsTask && obsTask.routing;
    collectValueKinds(observedKinds.task, obsTask);
    collectValueKinds(observedKinds.routing, obsRouting);
    collectValueKinds(observedKinds.ticket, obsRouting && obsRouting.plannedTicket);
    bad = validateObject('observe.routing', obsRouting, CLOUD_SPEC.routingBase)
      .concat(validateObject('observe.plannedTicket', obsRouting && obsRouting.plannedTicket, CLOUD_SPEC.ticketRequired));
    check('场景 E1：observe 模式返回 blockReason="observe_mode" 与 plannedTicket.ticketId',
      swObs.status === 200 && cObs.status === 201 && bad.length === 0 &&
      obsRouting.status === 'observed' &&
      obsRouting.blockReason === 'observe_mode' &&
      /^TKT-Q-\d+-\d+$/.test(obsRouting.plannedTicket.ticketId),
      bad.length ? bad : obsRouting);

    const swAuto = await cloudRequest(cloudSrv.url, '/api/dispatch-mode', {
      method: 'POST',
      token: admTok,
      body: { mode: 'auto', releaseObserved: true }
    });
    const relRes = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(obsTask.id)}`, { token: admTok });
    writeSwiftFixture('released_detail.json', relRes.json);
    const relTask = relRes.json && relRes.json.task;
    const relRouting = relTask && relTask.routing;
    collectValueKinds(observedKinds.task, relTask);
    collectValueKinds(observedKinds.routing, relRouting);
    collectValueKinds(observedKinds.ticket, relTask && relTask.ticket);
    bad = validateObject('released.routing', relRouting, CLOUD_SPEC.routingBase)
      .concat(validateObject('released.ticket', relTask && relTask.ticket, CLOUD_SPEC.ticketRequired));
    check('场景 E2：releaseObserved 放行后 blockReason 清空、含 releasedBy/releasedAt 与 task.ticket.ticketId',
      swAuto.status === 200 && relRes.status === 200 && bad.length === 0 &&
      relRouting.status === 'dispatched' &&
      relRouting.blockReason === '' &&
      isStr(relRouting.releasedBy) && relRouting.releasedBy.length > 0 &&
      isNum(relRouting.releasedAt) &&
      relTask.ticket.ticketId === obsRouting.plannedTicket.ticketId,
      bad.length ? bad : { swAuto: swAuto.status, relRouting });

    // 11F. Runtime JSON wire keys + value types + Optionality + CodingKeys ↔ Swift struct cross-check
    const modelsPath = path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Models', 'CloudConsoleModels.swift');
    const modelsSrc = fs.readFileSync(modelsPath, 'utf8');
    const structSpecs = [
      { name: 'CloudQueueCounts', kinds: observedKinds.queueCounts, requireAllKeys: true },
      { name: 'CloudTicketInfo', kinds: observedKinds.ticket, requireAllKeys: true },
      { name: 'CloudRoutingInfo', kinds: observedKinds.routing, requireAllKeys: true, nestedTypes: { plannedTicket: 'CloudTicketInfo', ticket: 'CloudTicketInfo' } },
      { name: 'CloudWatchdogFlag', kinds: observedKinds.watchdogFlag, requireAllKeys: true },
      { name: 'CloudAlertItem', kinds: observedKinds.alert, requireAllKeys: true },
      { name: 'CloudTaskItem', kinds: observedKinds.task, requireAllKeys: false, nestedTypes: { routing: 'CloudRoutingInfo', ticket: 'CloudTicketInfo', watchdogFlag: 'CloudWatchdogFlag' } },
      { name: 'CloudHealthResponse', kinds: observedKinds.health, requireAllKeys: false, nestedTypes: { queue: 'CloudQueueCounts' } }
    ];
    for (const sc of structSpecs) {
      const contract = extractSwiftStructContract(modelsSrc, sc.name);
      const res = checkRuntimeAgainstSwiftStruct(sc.name, contract, sc.kinds, {
        requireAllKeys: sc.requireAllKeys,
        nestedTypes: sc.nestedTypes
      });
      check(`Swift ${sc.name} 类型/Optional/CodingKeys 与运行时匹配（${sc.kinds.size} 个字段${sc.requireAllKeys ? '，严格全键' : '，已建模键'}）`,
        sc.kinds.size > 0 && res.ok,
        res.ok ? undefined : res.errors);
    }

    // 11F-neg. 负向自测：证明类型/CodingKeys/Optionality 校验器能捕获真实失配
    const negWrongType = extractSwiftStructContract('struct NegWF: Codable { let flaggedAt: String? }', 'NegWF');
    const negWrongTypeRes = checkRuntimeAgainstSwiftStruct('NegWF', negWrongType, new Map([['flaggedAt', new Set(['int'])]]));
    check('契约校验器负向自测：捕获 Swift 类型失配（String? vs int）', !negWrongTypeRes.ok, negWrongTypeRes.errors);

    const negBadCK = extractSwiftStructContract('struct NegTkt: Codable { let ticketId: String?; enum CodingKeys: String, CodingKey { case ticketId = "ticket_id" } }', 'NegTkt');
    const negBadCKRes = checkRuntimeAgainstSwiftStruct('NegTkt', negBadCK, new Map([['ticketId', new Set(['string'])]]));
    check('契约校验器负向自测：捕获 CodingKeys 映射失配（"ticket_id" vs "ticketId"）', !negBadCKRes.ok, negBadCKRes.errors);

    const negNonOpt = extractSwiftStructContract('struct NegRt: Codable { let approvedAt: Double }', 'NegRt');
    const negNonOptRes = checkRuntimeAgainstSwiftStruct('NegRt', negNonOpt, new Map([['approvedAt', new Set(['null'])]]));
    check('契约校验器负向自测：捕获非可选属性收到 null（Double vs null）', !negNonOptRes.ok, negNonOptRes.errors);

    // 11G. Swift Model / View 静态回归检查（键存在优先级 + autoRerunBlocked 解耦）
    const modelsClean = stripSwiftComments(modelsSrc);
    const consoleViewClean = stripSwiftComments(
      fs.readFileSync(path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Views', 'ConsoleView.swift'), 'utf8')
    );
    const detailViewClean = stripSwiftComments(
      fs.readFileSync(path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Views', 'CloudTaskDetailView.swift'), 'utf8')
    );
    check('CloudConsoleModels.swift 使用 c.contains 校验新字段键存在性且移除 effectiveRequiresHumanAction',
      modelsClean.includes('c.contains(.ticketId)') &&
      modelsClean.includes('c.contains(.targetExecutor)') &&
      modelsClean.includes('c.contains(.blockReason)') &&
      modelsClean.includes('c.contains(.reason)') &&
      !modelsClean.includes('effectiveRequiresHumanAction'));
    check('ConsoleView.swift 使用 effectiveBlockReason 且不再读取失效 routing?.reason',
      consoleViewClean.includes('routing?.effectiveBlockReason') && !/routing\?\.reason\b/.test(consoleViewClean));
    check('CloudTaskDetailView.swift 使用 effectiveTicketId / effectiveBlockReason / effectiveReason / requiresHumanAction 且不再推导或读取旧字段',
      detailViewClean.includes('current.effectiveTicketId') &&
      detailViewClean.includes('r.effectiveBlockReason') &&
      detailViewClean.includes('flag.effectiveReason') &&
      detailViewClean.includes('flag.requiresHumanAction') &&
      !/\br\.reason\b/.test(detailViewClean) &&
      !/\bflag\.message\b/.test(detailViewClean) &&
      !/effectiveRequiresHumanAction/.test(detailViewClean));

    // 11H. 真实 Swift JSONDecoder 解码验证（swiftc 可用时执行；不可用时明确标注 SKIP 与保证范围）
    const swiftProbe = spawnSync('swiftc', ['--version'], { encoding: 'utf8' });
    const hasSwiftc = !swiftProbe.error && swiftProbe.status === 0;
    if (hasSwiftc) {
      const verifierSwift = path.join(IOS_DIR, 'tools', 'verify_cloud_decode.swift');
      const binPath = path.join(tmpDir, process.platform === 'win32' ? 'verify_cloud_decode.exe' : 'verify_cloud_decode');
      const comp = spawnSync('swiftc', ['-parse-as-library', modelsPath, verifierSwift, '-o', binPath], {
        encoding: 'utf8'
      });
      if (comp.status !== 0) {
        check('Swift JSONDecoder 真实解码验证（swiftc 编译）', false, (comp.stderr || comp.stdout || '').trim());
      } else {
        const runBin = spawnSync(binPath, [swiftFixtureDir], { encoding: 'utf8' });
        if (runBin.stdout) process.stdout.write(runBin.stdout);
        if (runBin.stderr) process.stderr.write(runBin.stderr);
        check('Swift JSONDecoder 真实解码实测（9 组云端响应 + 优先级/语义边界夹具）',
          runBin.status === 0,
          runBin.status === 0 ? undefined : `exit=${runBin.status}`);
      }
    } else if (REQUIRE_SWIFT_DECODE) {
      check('Swift JSONDecoder 真实解码实测（--require-swift-decode）', false, '未找到 swiftc，无法执行真实 Swift 解码验证');
    } else {
      console.log('  SKIP Swift JSONDecoder 真实解码实测（当前环境无 swiftc，未计入通过）');
      console.log('  --- 保证范围（Guarantee Scope） ---');
      console.log('  已保证（本机已执行）：真实 createCloudServer HTTP 字段与值类型、Swift 存储属性类型/Optional/CodingKeys 静态匹配、负向自测、Model/View 键存在与解耦回归');
      console.log('  未保证（需 macOS swiftc）：Swift 编译器 + Foundation JSONDecoder 真实执行 init(from:) 键存在优先级、round-trip 编码与 DecodingError；须在 macOS CI 执行 --cloud-only --require-swift-decode 与 xcodebuild archive');
    }
  } finally {
    await cloudSrv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

async function main() {
  if (CLOUD_ONLY) {
    console.log('契约校验模式：--cloud-only（仅执行 Cloud Server ↔ CloudConsoleModels.swift 契约校验）');
    await runCloudContractChecks();
    console.log('\n========================================');
    console.log('契约校验结果：' + pass + ' 通过，' + fail + ' 失败');
    if (fail) { console.log('失败项：'); failures.forEach(f => console.log('  - ' + f)); }
    console.log('========================================');
    process.exit(fail ? 1 : 0);
  }

  let fixtureDir = '';
  let userDataDir = USER_DATA;
  if (USE_FIXTURE) {
    fixtureDir = buildFixtureUserData();
    userDataDir = fixtureDir;
    console.log('契约校验模式：--fixture（隔离临时目录）');
  } else {
    console.log('用户数据目录：' + userDataDir);
    if (!fs.existsSync(path.join(userDataDir, 'data', 'members.json')) && !fs.existsSync(path.join(userDataDir, 'data', 'agents.json'))) {
      console.error('未找到真实数据目录（data/members.json），无法进行契约校验（可传 --fixture 使用内置夹具）');
      process.exit(2);
    }
  }
  const server = await createMonitorServer({ userDataDir: userDataDir, appDir: APP_DIR, port: 0, bindList: ['127.0.0.1'], processCheck: false, pollMs: 400 });
  const port = server.addresses[0].port;
  const token = server.token;
  console.log('临时监控服务：https://127.0.0.1:' + port + '（TLS=' + server.protocol + '）');

  try {
    // 1. overview
    section('1. GET /api/monitor/overview');
    let r = await getJson(port, token, '/api/monitor/overview');
    check('HTTP 200', r.status === 200, r.status);
    let bad = validateObject('overview', r.json, SPEC.overview)
      .concat(validateObject('overview.farm', r.json.farm, SPEC.farm))
      .concat(validateObject('overview.host', r.json.host, SPEC.host))
      .concat(validateObject('overview.dispatch', r.json.dispatch, SPEC.dispatch))
      .concat(validateObject('overview.agents', r.json.agents, SPEC.agentCounts))
      .concat(validateObject('overview.tasks', r.json.tasks, { total: 'number', executing: 'number', queued: 'number', pendingReview: 'number', todayCompleted: 'number', failed: 'number', idle: 'number?' }));
    if (isArr(r.json.agentsBrief)) r.json.agentsBrief.forEach((a, i) => bad.push(...validateObject('agentsBrief[' + i + ']', a, SPEC.agentBrief)));
    check('iOS Overview 模型字段全部匹配', bad.length === 0, bad);
    console.log('       农场状态：' + r.json.farm.code + ' / ' + r.json.farm.label + '，stale=' + r.json.stale + '，数据年龄=' + r.json.dataAgeSec + 's');

    // 2. agents
    section('2. GET /api/monitor/agents');
    r = await getJson(port, token, '/api/monitor/agents');
    check('HTTP 200', r.status === 200, r.status);
    bad = validateObject('agents', r.json, SPEC.agentsResp).concat(validateObject('counts', r.json.counts, SPEC.agentCounts));
    r.json.items.forEach((a, i) => {
      bad.push(...validateObject('items[' + i + ']', a, SPEC.agent));
      if (a.currentTask) bad.push(...validateObject('items[' + i + '].currentTask', a.currentTask, SPEC.currentTask));
      if (a.lastCompletedTask) bad.push(...validateObject('items[' + i + '].lastCompletedTask', a.lastCompletedTask, SPEC.completedTask));
      if (a.lastError) bad.push(...validateObject('items[' + i + '].lastError', a.lastError, SPEC.agentError));
    });
    check('iOS Agent 模型字段全部匹配（' + r.json.items.length + ' 位成员）', bad.length === 0, bad);
    const names = r.json.items.map(a => a.name);
    check('包含 6 位成员（ChatGPT/GPT、WorkBuddy、Gemini、Antigravity、豆包、Meta Muse）',
      names.length === 6 && names.indexOf('Meta Muse') >= 0 && names.indexOf('WorkBuddy') >= 0 && names.indexOf('豆包') >= 0, names);

    // 3. tasks
    section('3. GET /api/monitor/tasks');
    r = await getJson(port, token, '/api/monitor/tasks?page=1&pageSize=20');
    check('HTTP 200', r.status === 200, r.status);
    bad = validateObject('tasks', r.json, SPEC.tasksResp);
    if (r.json.counts) bad.push(...validateObject('tasks.counts', r.json.counts, SPEC.taskCounts));
    r.json.items.forEach((t, i) => {
      bad.push(...validateObject('items[' + i + ']', t, SPEC.task));
      if (t.progress) bad.push(...validateObject('items[' + i + '].progress', t.progress, SPEC.progress));
    });
    check('iOS FarmTask / TasksResponse 模型字段全部匹配（共 ' + r.json.total + ' 个任务）', bad.length === 0, bad);

    // 3b. filters
    r = await getJson(port, token, '/api/monitor/tasks?status=' + encodeURIComponent('已完成') + '&page=1&pageSize=5');
    check('按状态筛选可用（已完成 ' + r.json.total + ' 个）', r.status === 200 && r.json.items.every(t => t.status === '已完成'));
    r = await getJson(port, token, '/api/monitor/tasks?q=T-001');
    check('关键字搜索可用', r.status === 200 && isArr(r.json.items));

    // 4. task detail
    section('4. GET /api/monitor/tasks/{id}');
    const firstId = (r.json.items[0] && r.json.items[0].id) || 'T-001';
    r = await getJson(port, token, '/api/monitor/tasks/' + encodeURIComponent(firstId));
    check('HTTP 200（' + firstId + '）', r.status === 200, r.status);
    bad = validateObject('taskDetail', r.json, SPEC.taskDetail);
    if (r.json.project) bad.push(...validateObject('taskDetail.project', r.json.project, SPEC.projectRef));
    if (r.json.finalResult) {
      bad.push(...validateObject('taskDetail.finalResult', r.json.finalResult, SPEC.finalResult));
      if (r.json.finalResult.latestResult) bad.push(...validateObject('taskDetail.finalResult.latestResult', r.json.finalResult.latestResult, SPEC.latestResult));
      (r.json.finalResult.resultFiles || []).forEach((f, i) => bad.push(...validateObject('resultFiles[' + i + ']', f, SPEC.projectFile)));
    }
    (r.json.handoffChain || []).forEach((h, i) => bad.push(...validateObject('handoffChain[' + i + ']', h, SPEC.handoffStep)));
    (r.json.handoffs || []).forEach((h, i) => bad.push(...validateObject('handoffs[' + i + ']', h, SPEC.handoffEvent)));
    (r.json.logs || []).forEach((h, i) => bad.push(...validateObject('logs[' + i + ']', h, SPEC.taskLog)));
    (r.json.files || []).forEach((f, i) => bad.push(...validateObject('files[' + i + ']', f, SPEC.projectFile)));
    check('iOS TaskDetail 模型字段全部匹配（交接链 ' + (r.json.handoffChain || []).length + ' 步，文件 ' + (r.json.files || []).length + ' 个）', bad.length === 0, bad);
    const detail = r.json;
    r = await getJson(port, token, '/api/monitor/tasks/__not_exist__');
    check('不存在的任务返回 404 且带中文错误', r.status === 404 && r.json && isStr(r.json.error));

    // 5. logs
    section('5. GET /api/monitor/logs');
    r = await getJson(port, token, '/api/monitor/logs?limit=10');
    check('HTTP 200', r.status === 200, r.status);
    bad = validateObject('logs', r.json, SPEC.logsResp);
    r.json.items.forEach((e, i) => bad.push(...validateObject('logs.items[' + i + ']', e, SPEC.logEntry)));
    check('iOS LogsResponse / LogEntry 模型字段全部匹配（返回 ' + r.json.items.length + ' 条，order=' + r.json.order + '）', bad.length === 0, bad);
    check('默认倒序且给出 nextBefore 游标', r.json.order === 'desc' && (r.json.items.length === 0 || isNum(r.json.nextBefore)));
    if (isNum(r.json.nextBefore)) {
      const r2 = await getJson(port, token, '/api/monitor/logs?limit=10&before=' + r.json.nextBefore);
      check('before 游标翻页可用（更早 ' + r2.json.items.length + ' 条）', r2.status === 200 && r2.json.items.every(e => e.ts < r.json.nextBefore));
    }
    const rSince = await getJson(port, token, '/api/monitor/logs?limit=10&since=0');
    check('since 增量模式返回升序与 nextSince', rSince.status === 200 && rSince.json.order === 'asc' && isNum(rSince.json.nextSince));
    const rAgent = await getJson(port, token, '/api/monitor/logs?limit=10&agent=' + encodeURIComponent('WorkBuddy'));
    check('按成员筛选可用', rAgent.status === 200 && rAgent.json.items.every(e => e.agent === 'WorkBuddy'));

    // 6. history
    section('6. GET /api/monitor/history');
    r = await getJson(port, token, '/api/monitor/history?page=1&pageSize=30');
    check('HTTP 200', r.status === 200, r.status);
    bad = validateObject('history', r.json, SPEC.historyResp);
    r.json.items.forEach((e, i) => bad.push(...validateObject('history.items[' + i + ']', e, SPEC.historyEntry)));
    check('iOS HistoryResponse / HistoryEntry 模型字段全部匹配（共 ' + r.json.total + ' 条）', bad.length === 0, bad);
    if (r.json.types && r.json.types.length) {
      const rType = await getJson(port, token, '/api/monitor/history?type=' + encodeURIComponent(r.json.types[0]));
      check('按类型筛选可用（' + r.json.types[0] + ' ' + rType.json.total + ' 条）', rType.status === 200 && rType.json.items.every(e => e.type === r.json.types[0]));
    }

    // 7. results + file preview
    section('7. GET /api/monitor/results 与 /api/monitor/file');
    r = await getJson(port, token, '/api/monitor/results?page=1&pageSize=15');
    check('HTTP 200', r.status === 200, r.status);
    bad = validateObject('results', r.json, SPEC.resultsResp);
    if (r.json.counts) bad.push(...validateObject('results.counts', r.json.counts, SPEC.resultCounts));
    r.json.items.forEach((it, i) => {
      bad.push(...validateObject('results.items[' + i + ']', it, SPEC.resultItem));
      if (it.resultPreview) bad.push(...validateObject('results.items[' + i + '].resultPreview', it.resultPreview, SPEC.latestResult));
      (it.files || []).forEach((f, j) => bad.push(...validateObject('results.items[' + i + '].files[' + j + ']', f, SPEC.projectFile)));
    });
    check('iOS ResultsResponse / ResultItem 模型字段全部匹配（共 ' + r.json.total + ' 条结果）', bad.length === 0, bad);

    // 找一个可预览文件
    let previewTarget = null;
    for (const it of r.json.items) {
      for (const f of (it.files || [])) {
        if (f.previewable && it.projectId) { previewTarget = { projectId: it.projectId, rel: f.rel }; break; }
      }
      if (previewTarget) break;
    }
    if (!previewTarget && detail.files) {
      for (const f of detail.files) {
        if (f.previewable && (detail.projectId || (detail.project && detail.project.id))) { previewTarget = { projectId: detail.projectId || detail.project.id, rel: f.rel }; break; }
      }
    }
    if (previewTarget) {
      r = await getJson(port, token, '/api/monitor/file?projectId=' + encodeURIComponent(previewTarget.projectId) + '&rel=' + encodeURIComponent(previewTarget.rel));
      bad = validateObject('filePreview', r.json, SPEC.filePreview);
      check('iOS FilePreview 模型字段全部匹配（' + previewTarget.rel + '，' + (r.json.size || 0) + ' 字节）', r.status === 200 && bad.length === 0 && r.json.readOnly === true, bad);
    } else {
      console.log('  SKIP 真实数据中没有可预览的结果文件，跳过文件预览校验');
    }
    r = await getJson(port, token, '/api/monitor/file?projectId=' + encodeURIComponent((detail.projectId || (detail.project && detail.project.id) || 'sample-project')) + '&rel=' + encodeURIComponent('../data/members.json'));
    check('路径穿越被拒绝（403，带中文原因）', r.status === 403 && r.json && isStr(r.json.error), r.status);
    r = await getJson(port, token, '/api/monitor/file?projectId=' + encodeURIComponent((detail.projectId || (detail.project && detail.project.id) || 'sample-project')) + '&rel=' + encodeURIComponent('01_原件_只读/x.txt'));
    check('原件目录被拒绝（403）', r.status === 403, r.status);

    // 8. system
    section('8. GET /api/monitor/system');
    r = await getJson(port, token, '/api/monitor/system');
    check('HTTP 200', r.status === 200, r.status);
    bad = validateObject('system', r.json, SPEC.system);
    if (r.json.dispatch) bad.push(...validateObject('system.dispatch', r.json.dispatch, SPEC.dispatch));
    if (r.json.tailscale) bad.push(...validateObject('system.tailscale', r.json.tailscale, SPEC.tailscale));
    if (r.json.network) {
      bad.push(...validateObject('system.network', r.json.network, SPEC.network));
      (r.json.network.interfaces || []).forEach((n, i) => bad.push(...validateObject('interfaces[' + i + ']', n, SPEC.netIface)));
    }
    if (r.json.cpu) bad.push(...validateObject('system.cpu', r.json.cpu, SPEC.cpu));
    if (r.json.memory) bad.push(...validateObject('system.memory', r.json.memory, SPEC.memory));
    if (r.json.disk) bad.push(...validateObject('system.disk', r.json.disk, SPEC.disk));
    if (r.json.tls) bad.push(...validateObject('system.tls', r.json.tls, SPEC.tls));
    (r.json.agents || []).forEach((a, i) => bad.push(...validateObject('system.agents[' + i + ']', a, SPEC.agentHealth)));
    check('iOS SystemHealth 模型字段全部匹配（Tailscale available=' + (r.json.tailscale && r.json.tailscale.available) + '，CPU ' + (r.json.cpu && r.json.cpu.usagePercent) + '%）', bad.length === 0, bad);

    // 9. auth & read-only
    section('9. 鉴权与只读约束');
    r = await getJson(port, 'wrong-token', '/api/monitor/overview');
    check('错误令牌返回 401', r.status === 401, r.status);
    r = await getJson(port, token, '/api/monitor/not-exist');
    check('未知路径返回 404', r.status === 404, r.status);

    // 9b. v1 版本化 API（AI Farm 2.0：统一 Adapter / capabilities / 版本信息）
    section('9b. /api/v1/monitor/*（统一 Agent Adapter，schemaVersion=3，兼容全部 v2 字段）');
    r = await getJson(port, token, '/api/v1/monitor/overview');
    check('v1 overview 200 且带版本信息', r.status === 200 && r.json.apiVersion === 'v1' && r.json.schemaVersion === 3 && isObj(r.json.featureFlags), r.status);
    r = await getJson(port, token, '/api/v1/monitor/agents');
    check('v1 agents 200 且成员附带三态状态', r.status === 200 && r.json.items.length === 6
      && r.json.items.every(a => isStr(a.modelStatus) && isStr(a.executionEnvironmentStatus) && isStr(a.connectionType)),
      r.status);
    const vMuse = r.json.items.find(a => a.name === 'Meta Muse');
    check('v1 Meta Muse：外部平台执行 + adapter.agentId=meta_muse + 权限范围',
      !!vMuse && vMuse.executionEnvironmentStatus === '外部平台' && vMuse.adapter && vMuse.adapter.agentId === 'meta_muse'
      && Array.isArray(vMuse.permissionScope) && vMuse.provider !== undefined, vMuse && { env: vMuse.executionEnvironmentStatus, p: vMuse.provider });
    r = await getJson(port, token, '/api/v1/monitor/agents/' + encodeURIComponent('Meta Muse'));
    check('v1 agents/{name} 返回完整 adapter（含 usageStatistics）', r.status === 200 && r.json.displayName === 'Meta Muse'
      && isObj(r.json.usageStatistics) && isStr(r.json.connectionStatus), r.status);
    r = await getJson(port, token, '/api/v1/monitor/agents/meta_muse/capabilities');
    check('v1 capabilities 返回能力集合', r.status === 200 && Array.isArray(r.json.capabilities) && Array.isArray(r.json.permissionScope)
      && isStr(r.json.modelStatus) && isStr(r.json.executionEnvironmentStatus), r.status);
    r = await getJson(port, token, '/api/v1/monitor/agents/__nobody__');
    check('v1 不存在的成员 404', r.status === 404, r.status);
    r = await getJson(port, token, '/api/v1/monitor/tasks?page=1&pageSize=5');
    check('v1 tasks 200', r.status === 200 && r.json.apiVersion === 'v1', r.status);
    r = await getJson(port, token, '/api/monitor/overview');
    check('旧路径不注入版本字段（向后兼容 iOS 1.x）', r.status === 200 && r.json.apiVersion === undefined, r.status);

    // 10. WebSocket
    section('10. WebSocket /ws/monitor（iOS 客户端握手与快照解析）');
    const ws = await wsConnect(port, '/ws/monitor', token);
    const hello = await ws.waitFor(m => m.type === 'hello');
    check('收到 hello（protocol=' + (hello && hello.protocol) + '，tls=' + (hello && hello.tls) + '）', !!hello && hello.protocol === 1 && isBool(hello.tls));
    check('hello 携带 schemaVersion / featureFlags / minimumClientVersion（iOS 兼容性协商）',
      !!hello && hello.schemaVersion === 3 && isObj(hello.featureFlags) && hello.featureFlags.agentsAdapter === true && isStr(hello.minimumClientVersion),
      hello && { sv: hello.schemaVersion, ff: hello.featureFlags && hello.featureFlags.agentsAdapter, mcv: hello.minimumClientVersion });
    const snapMsg = await ws.waitFor(m => m.type === 'snapshot');
    check('收到 snapshot', !!snapMsg && isObj(snapMsg.data));
    if (snapMsg) {
      bad = validateObject('snapshot', snapMsg.data, SPEC.snapshot)
        .concat(validateObject('snapshot.overview', snapMsg.data.overview, SPEC.overview))
        .concat(validateObject('snapshot.overview.farm', snapMsg.data.overview.farm, SPEC.farm))
        .concat(validateObject('snapshot.overview.host', snapMsg.data.overview.host, SPEC.host))
        .concat(validateObject('snapshot.overview.dispatch', snapMsg.data.overview.dispatch, SPEC.dispatch))
        .concat(validateObject('snapshot.overview.agents', snapMsg.data.overview.agents, SPEC.agentCounts))
        .concat(validateObject('snapshot.agentCounts', snapMsg.data.agentCounts, SPEC.agentCounts))
        .concat(validateObject('snapshot.tasks', snapMsg.data.tasks, SPEC.taskListBlock))
        .concat(validateObject('snapshot.system', snapMsg.data.system, SPEC.system));
      snapMsg.data.agents.forEach((a, i) => bad.push(...validateObject('snapshot.agents[' + i + ']', a, SPEC.agent)));
      snapMsg.data.tasks.items.forEach((t, i) => bad.push(...validateObject('snapshot.tasks.items[' + i + ']', t, SPEC.task)));
      if (snapMsg.data.tasks.counts) bad.push(...validateObject('snapshot.tasks.counts', snapMsg.data.tasks.counts, SPEC.taskCounts));
      check('iOS SnapshotData 模型字段全部匹配（' + snapMsg.data.agents.length + ' 成员 / ' + snapMsg.data.tasks.items.length + ' 任务）', bad.length === 0, bad);
    }
    ws.send({ type: 'ping', ts: 12345 });
    const pong = await ws.waitFor(m => m.type === 'pong');
    check('ping → pong（echo=' + (pong && pong.echo) + '）', !!pong && pong.echo === 12345);
    ws.send({ type: 'resync' });
    const snap2 = await ws.waitFor(m => m.type === 'snapshot' && m !== snapMsg);
    check('resync → 重新下发 hello + snapshot', !!snap2 && isObj(snap2.data));
    const hb = await ws.waitFor(m => m.type === 'heartbeat', ((hello && hello.heartbeatIntervalMs) || 15000) + 3000);
    check('服务端周期心跳（heartbeat 帧，间隔 ' + ((hello && hello.heartbeatIntervalMs) || 15000) + 'ms）', !!hb);
    ws.close();
  } finally {
    await server.close();
    if (fixtureDir) {
      try { fs.rmSync(fixtureDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
  }

  await runCloudContractChecks();

  console.log('\n========================================');
  console.log('契约校验结果：' + pass + ' 通过，' + fail + ' 失败');
  if (fail) { console.log('失败项：'); failures.forEach(f => console.log('  - ' + f)); }
  console.log('========================================');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('契约校验异常：', e); process.exit(3); });

#!/usr/bin/env node
/**
 * AI Farm Monitor · iOS ↔ Cloud Server API 数据契约校验
 *
 * 启动隔离临时目录中的纯 Node 云端队列服务（ai_dispatch/src/server/server.js），
 * 逐一验证 iOS 端 CloudConsoleClient 会调用的全部接口与响应字段，确保与
 * CloudConsoleModels.swift / ScreenMonitorModels.swift 的 Codable 定义严格匹配。
 *
 * 特点：
 *   - 纯云端 HTTPS 架构，不依赖桌面本地监控通道、Tailscale 或自签名证书；
 *   - 始终在临时目录运行，零副作用，不接触任何真实用户数据；
 *   - 校验 iOS 端默认云端地址（https://farm.dannyhsu.top）与 Info.plist 严格 ATS 策略。
 *
 * 用法：node ios/tools/api_contract_check.js [--fixture]
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const TOOLS = __dirname;
const IOS_DIR = path.dirname(TOOLS);
const PROJ = path.dirname(IOS_DIR);
const APP_DIR = path.join(PROJ, 'ai_dispatch');
const { createCloudServer } = require(path.join(APP_DIR, 'src', 'server', 'server.js'));

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  OK   ' + name);
  } else {
    fail++;
    const info = extra === undefined ? '' : ' :: ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 260);
    failures.push(name + info);
    console.log('  FAIL ' + name + info);
  }
}

function section(title) {
  console.log('\n--- ' + title + ' ---');
}

const isStr = v => typeof v === 'string';
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isBool = v => typeof v === 'boolean';
const isArr = v => Array.isArray(v);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function validateObject(prefix, obj, spec) {
  const bad = [];
  if (!isObj(obj)) return [prefix + ' 不是对象'];
  for (const key of Object.keys(spec)) {
    const rule = spec[key];
    const optional = rule.endsWith('?');
    const type = optional ? rule.slice(0, -1) : rule;
    const v = obj[key];
    if (v === undefined || v === null) {
      if (!optional) bad.push(prefix + '.' + key + (v === null ? ' 为 null' : ' 缺失'));
      continue;
    }
    if (type === 'string' && !isStr(v)) bad.push(prefix + '.' + key + ' 应为 string，实际 ' + typeof v);
    else if (type === 'number' && !isNum(v)) bad.push(prefix + '.' + key + ' 应为 number，实际 ' + JSON.stringify(v));
    else if (type === 'bool' && !isBool(v)) bad.push(prefix + '.' + key + ' 应为 bool，实际 ' + JSON.stringify(v));
    else if (type === 'array' && !isArr(v)) bad.push(prefix + '.' + key + ' 应为 array');
    else if (type === 'object' && !isObj(v)) bad.push(prefix + '.' + key + ' 应为 object');
  }
  return bad;
}

const SPEC = {
  health: {
    ok: 'bool?', status: 'string?', uptimeSec: 'number?', now: 'number?',
    memberId: 'string?', accessRole: 'string?', workspace: 'string?',
    dispatchMode: 'string?', openAlerts: 'number?', queue: 'object?'
  },
  queueCounts: {
    total: 'number?', pending: 'number?', claimed: 'number?', running: 'number?',
    done_unverified: 'number?', verified: 'number?', failed: 'number?', cancelled: 'number?'
  },
  routing: {
    mode: 'string?', status: 'string?', actionable: 'bool?', allowlisted: 'bool?',
    wouldDispatch: 'bool?', dispatchEligible: 'bool?', targetExecutor: 'string?',
    priority: 'number?', reason: 'string?', approvedBy: 'string?', approvedAt: 'number?'
  },
  watchdogFlag: {
    kind: 'string?', alertId: 'string?', message: 'string?', flaggedAt: 'number?', autoRerunBlocked: 'bool?'
  },
  task: {
    id: 'string', title: 'string?', workspace: 'string?', status: 'string?',
    priority: 'number?', tier: 'string?', modelTier: 'string?',
    createdBy: 'string?', owner: 'string?', workerId: 'string?', attempts: 'number?',
    createdAt: 'number?', updatedAt: 'number?', startedAt: 'number?', finishedAt: 'number?',
    verifiedAt: 'number?', verifiedBy: 'string?', leaseExpiresAt: 'number?',
    error: 'string?', routing: 'object?', ticket: 'object?', watchdogFlag: 'object?'
  },
  tasksResp: {
    ok: 'bool?', tasks: 'array', total: 'number?', limit: 'number?', offset: 'number?',
    hasMore: 'bool?', counts: 'object?'
  },
  alert: {
    id: 'string', taskId: 'string?', workspace: 'string?', kind: 'string?',
    severity: 'string?', status: 'string?', message: 'string?',
    autoRerunBlocked: 'bool?', sideEffectTask: 'bool?',
    createdAt: 'number?', acknowledgedAt: 'number?', acknowledgedBy: 'string?', note: 'string?'
  },
  alertsResp: {
    ok: 'bool?', alerts: 'array', openCount: 'number?'
  },
  screenEntry: {
    id: 'string', executorId: 'string?', workspace: 'string?', sha256: 'string?',
    sizeBytes: 'number?', taskId: 'string?', captureTarget: 'string?',
    capturedAt: 'number?', uploadedAt: 'number?'
  },
  screenExecutor: {
    executorId: 'string', workspace: 'string?', consecutiveSameHash: 'number?',
    count: 'number?', latest: 'object?', history: 'array?'
  },
  screensResp: {
    ok: 'bool?', ocrMode: 'string?', ocrAvailable: 'bool?',
    maxPerExecutor: 'number?', executors: 'array?'
  },
  errorBody: {
    error: 'string'
  }
};

function request(baseUrl, urlPath, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl + urlPath);
    const body = o.body !== undefined ? JSON.stringify(o.body) : '';
    const headers = Object.assign({
      Accept: o.accept || 'application/json',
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
        const buf = Buffer.concat(chunks);
        let json = null;
        if ((res.headers['content-type'] || '').includes('json') || o.accept !== 'image/jpeg') {
          try { json = JSON.parse(buf.toString('utf8')); } catch (e) { /* keep null */ }
        }
        resolve({ status: res.statusCode, headers: res.headers, json, buffer: buf });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-cloud-contract-'));
  const admTok = 'ct-adm-' + crypto.randomBytes(20).toString('hex');
  const engTok = 'ct-eng-' + crypto.randomBytes(20).toString('hex');
  const accTok = 'ct-acc-' + crypto.randomBytes(20).toString('hex');
  const exeTok = 'ct-exe-' + crypto.randomBytes(20).toString('hex');
  const srv = await createCloudServer({
    token: admTok,
    memberTokens: {
      [engTok]: { memberId: 'member-eng', accessRole: 'member', workspace: 'engineering' },
      [accTok]: { memberId: 'member-acc', accessRole: 'member', workspace: 'accounting' },
      [exeTok]: { memberId: 'win-eng-01', accessRole: 'executor', workspace: 'engineering' }
    },
    dataDir: tmpDir,
    host: '127.0.0.1',
    port: 0,
    dispatchMode: 'auto',
    autoDispatchAllowlist: ['admin'],
    sweepMs: 60000
  });
  console.log('临时云端服务（隔离夹具）：' + srv.url);

  try {
    // 1. /healthz
    section('1. GET /healthz（CloudHealthResponse）');
    let r = await request(srv.url, '/healthz', { token: admTok });
    check('HTTP 200', r.status === 200, r.status);
    let bad = validateObject('health', r.json, SPEC.health);
    if (r.json && r.json.queue) bad.push(...validateObject('health.queue', r.json.queue, SPEC.queueCounts));
    check('CloudHealthResponse + CloudQueueCounts 字段全部匹配', bad.length === 0 && r.json.accessRole === 'admin', bad);

    // 2. POST /api/tasks + approval flow
    section('2. POST /api/tasks & approve / cancel（CloudActionResponse）');
    const cPending = await request(srv.url, '/api/tasks', {
      method: 'POST',
      token: engTok,
      body: {
        title: 'iOS 契约待审批任务',
        workspace: 'engineering',
        priority: 4,
        payload: { description: '验证 iOS CloudCreateTaskRequest 字段契约' }
      }
    });
    check('member 创建任务 HTTP 201 且进入 pending_approval',
      cPending.status === 201 && cPending.json && cPending.json.ok === true &&
      cPending.json.task && cPending.json.task.routing && cPending.json.task.routing.status === 'pending_approval',
      cPending.json);

    const cReject = await request(srv.url, '/api/tasks', {
      method: 'POST',
      token: engTok,
      body: {
        title: 'iOS 契约待拒绝任务',
        workspace: 'engineering',
        priority: 2,
        payload: { description: '用于校验取消接口' }
      }
    });
    check('创建待取消任务 HTTP 201', cReject.status === 201 && !!cReject.json.task.id, cReject.status);

    const appRes = await request(srv.url, `/api/tasks/${encodeURIComponent(cPending.json.task.id)}/approve`, {
      method: 'POST',
      token: admTok,
      body: { forceActionable: false }
    });
    check('POST /api/tasks/:id/approve 返回 CloudActionResponse 且状态转 dispatched',
      appRes.status === 200 && appRes.json && appRes.json.ok === true &&
      appRes.json.task && appRes.json.task.routing && appRes.json.task.routing.status === 'dispatched',
      appRes.json);

    const rejRes = await request(srv.url, `/api/tasks/${encodeURIComponent(cReject.json.task.id)}/cancel`, {
      method: 'POST',
      token: admTok,
      body: { reason: 'rejected_from_ios_console' }
    });
    check('POST /api/tasks/:id/cancel 返回 CloudActionResponse 且状态转 cancelled',
      rejRes.status === 200 && rejRes.json && rejRes.json.ok === true &&
      rejRes.json.task && rejRes.json.task.status === 'cancelled',
      rejRes.json);

    // 3. GET /api/tasks & GET /api/tasks/:id
    section('3. GET /api/tasks & GET /api/tasks/:id（CloudTasksResponse / CloudTaskDetailResponse）');
    r = await request(srv.url, '/api/tasks?limit=100&detail=1', { token: admTok });
    check('GET /api/tasks HTTP 200', r.status === 200, r.status);
    bad = validateObject('tasksResp', r.json, SPEC.tasksResp);
    if (r.json && r.json.counts) bad.push(...validateObject('tasksResp.counts', r.json.counts, SPEC.queueCounts));
    (r.json && r.json.tasks || []).forEach((t, i) => {
      bad.push(...validateObject(`tasks[${i}]`, t, SPEC.task));
      if (t.routing) bad.push(...validateObject(`tasks[${i}].routing`, t.routing, SPEC.routing));
      if (t.watchdogFlag) bad.push(...validateObject(`tasks[${i}].watchdogFlag`, t.watchdogFlag, SPEC.watchdogFlag));
    });
    check('CloudTasksResponse + CloudTaskItem 模型字段全部匹配（' + r.json.tasks.length + ' 条任务）', bad.length === 0, bad);

    const detRes = await request(srv.url, `/api/tasks/${encodeURIComponent(cPending.json.task.id)}`, { token: admTok });
    bad = detRes.json && detRes.json.task ? validateObject('detail.task', detRes.json.task, SPEC.task) : ['task 缺失'];
    check('GET /api/tasks/:id 返回 CloudTaskDetailResponse 且 payload.description 可供 iOS 解码',
      detRes.status === 200 && detRes.json.ok === true && bad.length === 0 &&
      detRes.json.task.payload && isStr(detRes.json.task.payload.description),
      bad);

    // 4. Alerts
    section('4. GET /api/alerts & POST /api/alerts/:id/ack（CloudAlertsResponse）');
    const createdAlert = srv.queue.watchdog.recordAlert({
      kind: 'screen_stalled',
      taskId: cPending.json.task.id,
      workspace: 'engineering',
      sideEffectTask: false,
      autoRerunBlocked: true,
      reason: 'consecutive_same_hash',
      message: '连续 3 帧画面一致（契约校验）'
    });
    const alertsRes = await request(srv.url, '/api/alerts?status=open', { token: admTok });
    bad = validateObject('alertsResp', alertsRes.json, SPEC.alertsResp);
    (alertsRes.json && alertsRes.json.alerts || []).forEach((a, i) => {
      bad.push(...validateObject(`alerts[${i}]`, a, SPEC.alert));
    });
    check('GET /api/alerts?status=open 匹配 CloudAlertsResponse / CloudAlertItem',
      alertsRes.status === 200 && bad.length === 0 && alertsRes.json.alerts.length === 1 && alertsRes.json.openCount === 1,
      bad);

    const ackRes = await request(srv.url, `/api/alerts/${encodeURIComponent(createdAlert.id)}/ack`, {
      method: 'POST',
      token: admTok,
      body: { note: 'iOS 遥控台已确认' }
    });
    bad = ackRes.json && ackRes.json.alert ? validateObject('ack.alert', ackRes.json.alert, SPEC.alert) : ['alert 缺失'];
    check('POST /api/alerts/:id/ack 匹配 CloudAlertAckResponse',
      ackRes.status === 200 && ackRes.json.ok === true && bad.length === 0 && ackRes.json.alert.status === 'acknowledged',
      bad);

    // 5. Screen Monitor
    section('5. GET /api/screenshots & JPEG 抓取（CloudScreensListResponse）');
    const fakeJpeg = Buffer.concat([
      Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]),
      Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0contract-test-frame'),
      Buffer.from([0xFF, 0xD9])
    ]);
    await srv.screenMonitor.ingest({
      executorId: 'win-eng-01',
      workspace: 'engineering',
      jpegBuffer: fakeJpeg,
      taskId: cPending.json.task.id,
      captureTarget: 'window:AI Farm'
    });

    const scList = await request(srv.url, '/api/screenshots', { token: admTok });
    bad = validateObject('screensResp', scList.json, SPEC.screensResp);
    (scList.json && scList.json.executors || []).forEach((ex, i) => {
      bad.push(...validateObject(`executors[${i}]`, ex, SPEC.screenExecutor));
      if (ex.latest) bad.push(...validateObject(`executors[${i}].latest`, ex.latest, SPEC.screenEntry));
      (ex.history || []).forEach((h, j) => bad.push(...validateObject(`executors[${i}].history[${j}]`, h, SPEC.screenEntry)));
    });
    check('GET /api/screenshots 匹配 CloudScreensListResponse / CloudScreenExecutor / CloudScreenEntry',
      scList.status === 200 && bad.length === 0 && scList.json.executors.length === 1,
      bad);

    const scImg = await request(srv.url, '/api/screenshots/win-eng-01/latest', { token: admTok, accept: 'image/jpeg' });
    check('GET /api/screenshots/win-eng-01/latest 返回合法 JPEG（FF D8 FF）且带元数据头',
      scImg.status === 200 &&
      String(scImg.headers['content-type'] || '').startsWith('image/jpeg') &&
      scImg.buffer.length >= 4 && scImg.buffer[0] === 0xFF && scImg.buffer[1] === 0xD8 && scImg.buffer[2] === 0xFF &&
      !!scImg.headers['x-screenshot-id'],
      { status: scImg.status, ct: scImg.headers['content-type'], len: scImg.buffer.length });

    // 6. Auth & ErrorBody & Workspace Isolation
    section('6. 鉴权、工作区隔离与 ErrorBody 契约');
    const unauth = await request(srv.url, '/healthz', { token: 'invalid-token-0000' });
    check('错误令牌返回 401 且匹配 ErrorBody',
      unauth.status === 401 && validateObject('error401', unauth.json, SPEC.errorBody).length === 0,
      unauth.status);

    const crossWs = await request(srv.url, `/api/tasks/${encodeURIComponent(cPending.json.task.id)}`, { token: accTok });
    check('跨工作区读取任务返回 403 且匹配 ErrorBody',
      crossWs.status === 403 && validateObject('error403', crossWs.json, SPEC.errorBody).length === 0,
      crossWs.status);

    const notFound = await request(srv.url, '/api/tasks/Q-999999', { token: admTok });
    check('不存在任务返回 404 且匹配 ErrorBody',
      notFound.status === 404 && validateObject('error404', notFound.json, SPEC.errorBody).length === 0,
      notFound.status);

    const queryTok = await request(srv.url, '/api/tasks?token=' + admTok, {});
    check('URL query 携带 token 被拒绝（400/401）', queryTok.status === 400 || queryTok.status === 401, queryTok.status);

    // 7. iOS 纯云端配置与严格 ATS 静态契约
    section('7. iOS 纯云端配置与 Info.plist 严格 ATS 契约');
    const serverCfgSwift = fs.readFileSync(path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Services', 'ServerConfig.swift'), 'utf8');
    const infoPlist = fs.readFileSync(path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Resources', 'Info.plist'), 'utf8');
    check('ServerConfig.swift 默认指向 https://farm.dannyhsu.top 且不含 Tailscale / allowInsecure',
      serverCfgSwift.includes('defaultCloudURL = "https://farm.dannyhsu.top"') &&
      !/tailscale|allowInsecure|server\.cer/i.test(serverCfgSwift));
    check('Info.plist 移除 NSAllowsLocalNetworking / NSLocalNetworkUsageDescription，保持严格 HTTPS ATS',
      !infoPlist.includes('NSAllowsLocalNetworking') &&
      !infoPlist.includes('NSLocalNetworkUsageDescription') &&
      !infoPlist.includes('NSAppTransportSecurity') &&
      infoPlist.includes('com.aifarm.monitor'));
  } finally {
    await srv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log('\n========================================');
  console.log('契约校验结果：' + pass + ' 通过，' + fail + ' 失败');
  if (fail) {
    console.log('失败项：');
    failures.forEach(f => console.log('  - ' + f));
  }
  console.log('========================================');
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('契约校验异常：', err);
  process.exit(3);
});

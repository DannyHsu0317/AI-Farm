// AI Farm Monitor · 只读监控服务入口
//
// 用法：
//   node src/monitor/server.js [--config <path>] [--user-data-dir <dir>] [--app-dir <dir>]
//                              [--port <n>] [--bind <ip,ip|auto>] [--cert <pem>] [--key <pem>]
//                              [--insecure] [--init] [--print-token] [--help]
//
// 只读约束：
//   - 只接受 GET 与 WebSocket 订阅；POST/PUT/PATCH/DELETE 一律 405
//   - 不暴露任何调度台写接口；文件预览只读且限定在项目输出/交接/待确认目录
//   - 所有接口（含 WS）必须携带访问令牌
//   - 默认 HTTPS/WSS；缺证书时拒绝启动，绝不把明文伪装成加密
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const monConfig = require('./config');
const { MonitorStore } = require('./store');
const { attachWebSocket } = require('./ws');
const agentsMod = require('../core/agents');

const PROTOCOL = 1;

/** v1 API 能力开关（随 hello 与每个 v1 响应下发，便于两端升级兼容） */
const FEATURE_FLAGS = {
  agentsAdapter: true,
  taskCancel: true,
  parentTasks: true,
  dependencies: true,
  modelProviders: true,
  filePreview: true,
  logsIncrement: true
};

function appVersion(appDir) {
  try { return JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version || '0.0.0'; } catch (e) { return '0.0.0'; }
}

function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest(); }
function tokenEquals(a, b) {
  if (!a || !b) return false;
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function clientIp(req) {
  return String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
}

function extractToken(req, url) {
  const h = String(req.headers['authorization'] || '');
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (m) return m[1].trim();
  if (req.headers['x-monitor-token']) return String(req.headers['x-monitor-token']).trim();
  if (url && url.searchParams.get('token')) return String(url.searchParams.get('token'));
  return '';
}

function sanitizeQuery(url) {
  const out = {};
  try {
    for (const [k, v] of url.searchParams.entries()) {
      if (k === 'token') continue;
      out[k] = String(v).slice(0, 120);
    }
  } catch (e) { /* ignore */ }
  return out;
}

/** 追加写 JSON 行日志（超过 5MB 轮转一份 .1） */
class JsonLineLog {
  constructor(file) {
    this.file = file;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (e) { /* ignore */ }
  }
  write(obj) {
    try {
      try {
        const s = fs.statSync(this.file);
        if (s.size > 5 * 1024 * 1024) fs.renameSync(this.file, this.file + '.1');
      } catch (e) { /* 文件不存在时忽略 */ }
      fs.appendFileSync(this.file, JSON.stringify(obj) + '\n', 'utf8');
    } catch (e) { /* 日志失败不影响服务 */ }
  }
}

/**
 * 创建并启动监控服务（不依赖 Electron，可被测试直接调用）。
 * options: { configPath, userDataDir, appDir, port, bind, bindList, insecure, cert, key, version, tailscaleExe, pollMs }
 */
async function createMonitorServer(options) {
  const o = options || {};
  const appDir = o.appDir || path.join(__dirname, '..', '..');
  const loaded = monConfig.loadConfig({
    configPath: o.configPath, userDataDir: o.userDataDir, port: o.port, bind: o.bind,
    insecure: o.insecure, cert: o.cert, key: o.key
  });
  const cfg = loaded.config;
  if (o.pollMs) cfg.pollMs = Number(o.pollMs);
  if (o.heartbeatIntervalMs) cfg.heartbeatIntervalMs = Number(o.heartbeatIntervalMs);
  if (o.heartbeatTimeoutMs) cfg.heartbeatTimeoutMs = Number(o.heartbeatTimeoutMs);
  const tls = monConfig.loadTls(cfg, loaded.monitorDir);
  const version = o.version || appVersion(appDir);

  const store = new MonitorStore({
    userDataDir: loaded.userDataDir,
    dataDir: o.dataDir || loaded.dataDir,
    appDir: appDir,
    tlsEnabled: tls.enabled,
    staleDataSec: cfg.staleDataSec,
    agentStaleSec: cfg.agentStaleSec,
    logPreviewBytes: cfg.logPreviewBytes,
    tailscaleExe: o.tailscaleExe,
    processCheck: o.processCheck
  });

  const accessLog = new JsonLineLog(path.join(loaded.monitorDir, 'access.log'));
  const eventLog = new JsonLineLog(path.join(loaded.monitorDir, 'server.log'));
  const bindList = o.bindList || monConfig.resolveBind(cfg.bind);
  store.boundAddresses = bindList.slice();

  // ---------- 鉴权与限流 ----------
  const authFails = new Map();
  function rateLimited(ip) {
    const now = Date.now();
    const arr = (authFails.get(ip) || []).filter(t => now - t < 60000);
    if (arr.length) authFails.set(ip, arr); else authFails.delete(ip);
    return arr.length >= 20;
  }
  function noteAuthFail(ip) {
    const arr = authFails.get(ip) || [];
    arr.push(Date.now());
    authFails.set(ip, arr);
  }

  // ---------- WebSocket 客户端集合 ----------
  const clients = new Set();
  let seq = 0;
  let lastState = null;
  let polling = false;
  let closing = false;

  function broadcast(obj) {
    for (const conn of clients) conn.send(obj);
  }

  function verifyWs(req, url) {
    const ip = clientIp(req);
    const ua = String(req.headers['user-agent'] || '').slice(0, 120);
    if (rateLimited(ip)) {
      accessLog.write({ ts: Date.now(), iso: new Date().toISOString(), ip: ip, method: 'WS', path: '/ws/monitor', status: 429, auth: 'fail', ua: ua });
      return { ok: false, status: 429, body: 'Too Many Requests' };
    }
    const token = extractToken(req, url);
    if (!tokenEquals(token, cfg.token)) {
      noteAuthFail(ip);
      accessLog.write({ ts: Date.now(), iso: new Date().toISOString(), ip: ip, method: 'WS', path: '/ws/monitor', status: 401, auth: 'fail', ua: ua });
      return { ok: false, status: 401, body: 'Unauthorized' };
    }
    return { ok: true, ip: ip };
  }

  async function sendHelloAndSnapshot(conn) {
    conn.send({
      type: 'hello', protocol: PROTOCOL, serverTime: Date.now(), version: version,
      tls: tls.enabled, hostname: os.hostname(),
      apiVersion: 'v1',
      schemaVersion: agentsMod.SCHEMA_VERSION,
      minimumClientVersion: '1.0.0',
      featureFlags: FEATURE_FLAGS,
      heartbeatIntervalMs: cfg.heartbeatIntervalMs, heartbeatTimeoutMs: cfg.heartbeatTimeoutMs,
      pollMs: cfg.pollMs
    });
    const snap = await store.snapshot();
    conn.send({ type: 'snapshot', seq: ++seq, serverTime: Date.now(), data: snap });
  }

  function handleClientMessage(conn, text) {
    let msg = null;
    try { msg = JSON.parse(text); } catch (e) {
      conn.send({ type: 'error', message: '消息不是合法 JSON' });
      return;
    }
    conn.lastSeen = Date.now();
    const t = msg && msg.type;
    if (t === 'ping') conn.send({ type: 'pong', ts: Date.now(), echo: msg.ts === undefined ? null : msg.ts });
    else if (t === 'pong') { /* 仅用于刷新 lastSeen */ }
    else if (t === 'resync') { sendHelloAndSnapshot(conn).catch(() => conn.close(1011, 'snapshot failed')); }
    else conn.send({ type: 'error', message: '未知消息类型：' + String(t) });
  }

  function onWsConnection(conn, req, url, check) {
    const ip = check.ip || clientIp(req);
    clients.add(conn);
    accessLog.write({ ts: Date.now(), iso: new Date().toISOString(), ip: ip, method: 'WS', path: '/ws/monitor', status: 101, auth: 'ok', ua: String(req.headers['user-agent'] || '').slice(0, 120) });
    eventLog.write({ ts: Date.now(), iso: new Date().toISOString(), level: 'info', event: 'ws_connect', ip: ip, clients: clients.size });
    conn.on('message', text => handleClientMessage(conn, text));
    conn.on('close', () => {
      if (clients.delete(conn)) {
        eventLog.write({ ts: Date.now(), iso: new Date().toISOString(), level: 'info', event: 'ws_disconnect', ip: ip, clients: clients.size });
      }
    });
    sendHelloAndSnapshot(conn).catch(() => { try { conn.close(1011, 'snapshot failed'); } catch (e) { /* ignore */ } });
  }

  // ---------- HTTP 响应 ----------
  const BASE_HEADERS = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Pragma': 'no-cache'
  };

  function sendJson(res, status, obj) {
    if (res.headersSent || res.writableEnded) return;
    const text = JSON.stringify(obj);
    const buf = Buffer.from(text, 'utf8');
    res.writeHead(status, Object.assign({}, BASE_HEADERS, { 'Content-Length': buf.length }));
    res.end(buf);
  }

  async function handleRequest(req, res) {
    const t0 = Date.now();
    const ip = clientIp(req);
    const ua = String(req.headers['user-agent'] || '').slice(0, 120);
    let url = null;
    try { url = new URL(req.url, 'http://localhost'); } catch (e) { url = null; }
    const pathname = url ? url.pathname : '';
    // 版本化路由：/api/v1/monitor/* 与旧 /api/monitor/* 共用实现；v1 响应附带版本信息
    let routePath = pathname;
    let v1 = false;
    if (routePath.startsWith('/api/v1/monitor/')) {
      routePath = '/api/monitor/' + routePath.slice('/api/v1/monitor/'.length);
      v1 = true;
    }
    const meta = v1 ? {
      apiVersion: 'v1',
      schemaVersion: agentsMod.SCHEMA_VERSION,
      minimumClientVersion: '1.0.0',
      featureFlags: FEATURE_FLAGS,
      serverVersion: version
    } : null;
    const q = url ? url.searchParams : null;
    let authState = 'none';
    let status = 500;
    let bytes = 0;

    const finish = (st, obj, extraHeaders) => {
      status = st;
      if (obj !== undefined) {
        const text = JSON.stringify(obj);
        bytes = Buffer.byteLength(text);
        if (!res.headersSent && !res.writableEnded) {
          res.writeHead(st, Object.assign({}, BASE_HEADERS, extraHeaders || {}, { 'Content-Length': bytes }));
          res.end(text);
        }
      } else if (!res.writableEnded) {
        res.end();
      }
      accessLog.write({
        ts: Date.now(), iso: new Date().toISOString(), ip: ip, method: req.method, path: pathname,
        query: url ? sanitizeQuery(url) : {}, status: status, ms: Date.now() - t0, bytes: bytes,
        auth: authState, ua: ua
      });
    };

    try {
      if (!url || !routePath.startsWith('/api/monitor/')) {
        return finish(404, { ok: false, error: '接口不存在（只读监控服务仅提供 /api/monitor/*、/api/v1/monitor/* 与 /ws/monitor）' });
      }
      // 只读：仅允许 GET
      if (req.method !== 'GET') {
        return finish(405, { ok: false, error: '只读监控服务仅支持 GET 与 WebSocket 订阅，拒绝 ' + req.method }, { 'Allow': 'GET' });
      }
      if (rateLimited(ip)) {
        return finish(429, { ok: false, error: '鉴权失败次数过多，请稍后再试' }, { 'Retry-After': '60' });
      }
      const token = extractToken(req, url);
      if (!tokenEquals(token, cfg.token)) {
        noteAuthFail(ip);
        authState = 'fail';
        return finish(401, { ok: false, error: '未授权：缺少或错误的访问令牌（Authorization: Bearer <token>）' });
      }
      authState = 'ok';

      const num = (k, def) => {
        const v = q.get(k);
        if (v === null || v === '') return def;
        const n = Number(v);
        return Number.isFinite(n) ? n : def;
      };
      const query = {
        status: q.get('status') || '', agent: q.get('agent') || '', projectId: q.get('projectId') || '',
        workspace: q.get('workspace') || '', viewerRole: q.get('viewerRole') || '', viewerWorkspace: q.get('viewerWorkspace') || '',
        q: q.get('q') || '', page: num('page', 1), pageSize: num('pageSize', undefined), sort: q.get('sort') || '',
        taskId: q.get('taskId') || '', level: q.get('level') || '', category: q.get('category') || '',
        since: q.get('since'), before: q.get('before'), limit: num('limit', undefined),
        type: q.get('type') || '', from: q.get('from'), to: q.get('to'), member: q.get('member') || ''
      };
      // v1 响应统一附带版本信息
      const send = (st, body, extra) => finish(st, meta ? Object.assign({}, body, meta) : body, extra);

      if (routePath === '/api/monitor/overview') {
        const b = await store.overview();
        return send(200, Object.assign({ ok: true }, b));
      }
      if (routePath === '/api/monitor/agents') {
        const b = await store.agents();
        if (v1) {
          const adapters = await store.adapters();
          const byName = {};
          for (const a of adapters) byName[a.displayName] = a;
          b.items = b.items.map(x => Object.assign({}, x, {
            adapter: byName[x.name] || null,
            modelStatus: byName[x.name] ? byName[x.name].modelStatus : null,
            executionEnvironmentStatus: byName[x.name] ? byName[x.name].executionEnvironmentStatus : null,
            connectionType: byName[x.name] ? byName[x.name].connectionType : null,
            provider: byName[x.name] ? byName[x.name].provider : null,
            permissionScope: byName[x.name] ? byName[x.name].permissionScope : null
          }));
        }
        return send(200, Object.assign({ ok: true }, b));
      }
      // v1：单个成员 / 成员能力
      const agm = /^\/api\/monitor\/agents\/([^/]+)\/capabilities$/.exec(routePath);
      if (agm && v1) {
        let id = '';
        try { id = decodeURIComponent(agm[1]); } catch (e) { id = agm[1]; }
        const a = await store.agentById(id);
        if (!a) return finish(404, { ok: false, error: '成员不存在：' + id });
        return send(200, {
          ok: true, serverTime: Date.now(),
          agentId: a.agentId, displayName: a.displayName,
          capabilities: a.capabilities, availableTools: a.availableTools,
          supportedTaskTypes: a.supportedTaskTypes, notSuitableFor: a.notSuitableFor,
          deliverables: a.deliverables, permissionScope: a.permissionScope,
          connectionType: a.connectionType, connectionStatus: a.connectionStatus,
          modelStatus: a.modelStatus, executionEnvironmentStatus: a.executionEnvironmentStatus,
          provider: a.provider, enabled: a.enabled
        });
      }
      const agm2 = /^\/api\/monitor\/agents\/([^/]+)$/.exec(routePath);
      if (agm2 && v1) {
        let id = '';
        try { id = decodeURIComponent(agm2[1]); } catch (e) { id = agm2[1]; }
        const a = await store.agentById(id);
        if (!a) return finish(404, { ok: false, error: '成员不存在：' + id });
        return send(200, Object.assign({ ok: true, serverTime: Date.now() }, a));
      }
      if (routePath === '/api/monitor/tasks') {
        const b = await store.tasks(query);
        return send(200, Object.assign({ ok: true }, b));
      }
      const tm = /^\/api\/monitor\/tasks\/([^/]+)$/.exec(routePath);
      if (tm) {
        let id = '';
        try { id = decodeURIComponent(tm[1]); } catch (e) { id = tm[1]; }
        const b = await store.taskDetail(id);
        if (!b) return finish(404, { ok: false, error: '任务不存在：' + id });
        return send(200, Object.assign({ ok: true, serverTime: Date.now() }, b));
      }
      if (routePath === '/api/monitor/logs') {
        const b = await store.logs(query);
        return send(200, Object.assign({ ok: true }, b));
      }
      if (routePath === '/api/monitor/history') {
        const b = await store.history(query);
        return send(200, Object.assign({ ok: true }, b));
      }
      if (routePath === '/api/monitor/system') {
        const b = await store.system();
        return send(200, Object.assign({ ok: true }, b));
      }
      if (routePath === '/api/monitor/results') {
        const b = await store.results(query);
        return send(200, Object.assign({ ok: true }, b));
      }
      if (routePath === '/api/monitor/usage') {
        return send(200, Object.assign({ ok: true, serverTime: Date.now() }, store.monthlyUsage()));
      }
      if (routePath === '/api/monitor/file') {
        const r = store.filePreview(q.get('projectId') || '', q.get('rel') || '');
        return send(r.status, r.body);
      }
      return finish(404, { ok: false, error: '接口不存在：' + routePath });
    } catch (err) {
      eventLog.write({ ts: Date.now(), iso: new Date().toISOString(), level: 'error', event: 'request_error', path: pathname, error: String(err && err.stack || err) });
      return finish(500, { ok: false, error: '服务内部错误：' + String(err && err.message || err) });
    }
  }

  // ---------- 轮询与推送 ----------
  function metaOf(snap, hash) {
    const agents = new Map();
    for (const a of snap.agents) {
      const c = Object.assign({}, a);
      delete c.currentTask;
      agents.set(a.name, JSON.stringify(c));
    }
    const tasks = new Map();
    for (const t of snap.tasks.items) {
      const c = Object.assign({}, t);
      delete c.elapsedSec;
      tasks.set(t.id, JSON.stringify(c));
    }
    const o = snap.overview;
    const overviewHash = JSON.stringify({
      farm: o.farm, dispatch: { running: o.dispatch.running, source: o.dispatch.source, heartbeatAt: o.dispatch.heartbeatAt },
      agents: o.agents, tasks: o.tasks, dataUpdatedAt: o.dataUpdatedAt, stale: o.stale
    });
    return { hash: hash, agents: agents, tasks: tasks, overviewHash: overviewHash };
  }

  async function pollOnce() {
    if (polling || closing) return;
    polling = true;
    try {
      const snap = await store.snapshot();
      const hash = MonitorStore.fingerprintOf(snap);
      if (!lastState) {
        const meta = metaOf(snap, hash);
        meta.logCursor = store.logCursorNow();
        meta.systemAt = Date.now();
        meta.sysKey = sysKeyOf(snap);
        lastState = meta;
        return;
      }
      // 1) 新日志（增量）
      if (clients.size) {
        const fresh = store.logsAfter(lastState.logCursor, 200);
        for (const e of fresh) {
          broadcast({ type: 'event', event: 'log', ts: Date.now(), data: e });
          lastState.logCursor = { ts: e.ts, id: e.id };
        }
      } else {
        lastState.logCursor = store.logCursorNow();
      }
      // 2) 状态变更
      if (hash !== lastState.hash) {
        const meta = metaOf(snap, hash);
        if (meta.overviewHash !== lastState.overviewHash) {
          broadcast({ type: 'event', event: 'overview', ts: Date.now(), data: snap.overview });
        }
        for (const [name, h] of meta.agents) {
          if (lastState.agents.get(name) !== h) {
            const a = snap.agents.find(x => x.name === name);
            broadcast({ type: 'event', event: 'agent', action: lastState.agents.has(name) ? 'updated' : 'created', ts: Date.now(), data: a || { name: name } });
          }
        }
        for (const name of lastState.agents.keys()) {
          if (!meta.agents.has(name)) broadcast({ type: 'event', event: 'agent', action: 'deleted', ts: Date.now(), data: { name: name } });
        }
        for (const [id, h] of meta.tasks) {
          if (lastState.tasks.get(id) !== h) {
            const t = snap.tasks.items.find(x => x.id === id);
            broadcast({ type: 'event', event: 'task', action: lastState.tasks.has(id) ? 'updated' : 'created', ts: Date.now(), data: t || { id: id, changed: true } });
          }
        }
        for (const id of lastState.tasks.keys()) {
          if (!meta.tasks.has(id)) broadcast({ type: 'event', event: 'task', action: 'deleted', ts: Date.now(), data: { id: id } });
        }
        lastState = Object.assign(lastState, { hash: hash, agents: meta.agents, tasks: meta.tasks, overviewHash: meta.overviewHash });
      }
      // 3) 系统健康事件（每 10 秒或关键状态变化）
      const sk = sysKeyOf(snap);
      if (Date.now() - lastState.systemAt >= 10000 || sk !== lastState.sysKey) {
        lastState.systemAt = Date.now();
        lastState.sysKey = sk;
        broadcast({ type: 'event', event: 'system', ts: Date.now(), data: snap.system });
      }
    } catch (err) {
      eventLog.write({ ts: Date.now(), iso: new Date().toISOString(), level: 'error', event: 'poll_error', error: String(err && err.message || err) });
    } finally {
      polling = false;
    }
  }

  function sysKeyOf(snap) {
    const s = snap.system;
    return JSON.stringify({
      d: s.dispatch.running, src: s.dispatch.source,
      ts: s.tailscale ? !!s.tailscale.ok : null,
      stale: s.stale, tls: s.tls && s.tls.enabled
    });
  }

  // ---------- 启动监听 ----------
  const servers = [];
  function listen(srv, port, host) {
    return new Promise((resolve, reject) => {
      const onErr = err => { srv.removeListener('listening', onOk); reject(err); };
      const onOk = () => { srv.removeListener('error', onErr); resolve(); };
      srv.once('error', onErr);
      srv.once('listening', onOk);
      srv.listen(port, host);
    });
  }

  for (const host of bindList) {
    const srv = tls.enabled
      ? https.createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, handleRequest)
      : http.createServer(handleRequest);
    srv.keepAliveTimeout = 30000;
    srv.headersTimeout = 35000;
    attachWebSocket(srv, { path: '/ws/monitor', verify: verifyWs, onConnection: onWsConnection });
    try {
      await listen(srv, cfg.port, host);
    } catch (err) {
      for (const s of servers) { try { s.server.close(); } catch (e) { /* ignore */ } }
      if (err && err.code === 'EADDRINUSE') {
        const e = new Error('端口 ' + cfg.port + ' 已被占用（' + host + '），请关闭占用程序或修改配置中的 port');
        e.code = 'EADDRINUSE';
        throw e;
      }
      if (err && err.code === 'EADDRNOTAVAIL') {
        const e = new Error('无法监听地址 ' + host + '（该地址不属于本机，请检查 config.json 的 bind 配置或关闭 Tailscale 后重试）');
        e.code = 'EADDRNOTAVAIL';
        throw e;
      }
      throw err;
    }
    servers.push({ server: srv, host: host, port: srv.address().port });
  }

  const addresses = servers.map(s => ({
    host: s.host, port: s.port,
    protocol: tls.enabled ? 'https' : 'http',
    url: (tls.enabled ? 'https' : 'http') + '://' + s.host + ':' + s.port,
    ws: (tls.enabled ? 'wss' : 'ws') + '://' + s.host + ':' + s.port + '/ws/monitor'
  }));

  eventLog.write({
    ts: Date.now(), iso: new Date().toISOString(), level: 'info', event: 'start', version: version,
    tls: tls.enabled, addresses: addresses.map(a => a.url), dataDir: store.dataDir,
    config: loaded.configPath, created: loaded.created
  });

  // 首次状态初始化（同步完成后再开始定时轮询）
  await pollOnce();
  const pollTimer = setInterval(() => { pollOnce(); }, Math.max(200, Number(cfg.pollMs) || 1000));
  if (pollTimer.unref) pollTimer.unref();

  const hbTimer = setInterval(() => {
    const now = Date.now();
    for (const conn of Array.from(clients)) {
      if (now - conn.lastSeen > cfg.heartbeatTimeoutMs) {
        eventLog.write({ ts: now, iso: new Date(now).toISOString(), level: 'warn', event: 'ws_heartbeat_timeout', ip: conn.remoteAddress });
        conn.close(4001, 'heartbeat timeout');
        continue;
      }
      conn.send({ type: 'heartbeat', ts: now });
      conn.ping();
    }
  }, Math.max(50, Number(cfg.heartbeatIntervalMs) || 15000));
  if (hbTimer.unref) hbTimer.unref();

  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(pollTimer);
    clearInterval(hbTimer);
    for (const conn of Array.from(clients)) conn.close(1001, 'server shutting down');
    await Promise.all(servers.map(s => new Promise(resolve => {
      try { s.server.close(() => resolve()); } catch (e) { resolve(); }
      const t = setTimeout(resolve, 800);
      if (t.unref) t.unref();
    })));
    eventLog.write({ ts: Date.now(), iso: new Date().toISOString(), level: 'info', event: 'stop' });
  }

  return {
    servers: servers.map(s => s.server),
    addresses: addresses,
    port: addresses[0] ? addresses[0].port : cfg.port,
    protocol: tls.enabled ? 'https' : 'http',
    tls: { enabled: tls.enabled, fingerprint256: tls.fingerprint256 || '', validTo: tls.validTo || '', certPath: tls.certPath || '' },
    config: cfg,
    configPath: loaded.configPath,
    monitorDir: loaded.monitorDir,
    userDataDir: loaded.userDataDir,
    dataDir: store.dataDir,
    version: version,
    token: cfg.token,
    store: store,
    accessLog: accessLog,
    eventLog: eventLog,
    clients: clients,
    broadcast: broadcast,
    pollOnce: pollOnce,
    close: close
  };
}

// ---------- 命令行 ----------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--insecure') { out.insecure = true; continue; }
    if (a === '--init') { out.init = true; continue; }
    if (a === '--print-token') { out.printToken = true; continue; }
    if (a === '--help' || a === '-h') { out.help = true; continue; }
    if (a === '--version') { out.version = true; continue; }
    if (a.startsWith('--')) {
      const key = a.slice(2).replace(/-([a-z])/g, (m, c) => c.toUpperCase());
      const val = argv[i + 1];
      if (val === undefined || val.startsWith('--')) { out[key] = true; continue; }
      out[key] = val; i++;
    }
  }
  return out;
}

const HELP = [
  'AI Farm Monitor · 只读监控服务',
  '',
  '用法：node src/monitor/server.js [选项]',
  '',
  '  --user-data-dir <dir>  调度台用户数据目录（默认 %APPDATA%\\AI 调度台）',
  '  --config <file>        监控服务配置文件（默认 <用户数据目录>\\monitor\\config.json）',
  '  --app-dir <dir>        调度台程序目录（用于读取版本号与默认成员配置）',
  '  --port <n>             监听端口（覆盖配置）',
  '  --bind <ip,ip|auto>    监听地址（默认 auto：回环 + Tailscale + 局域网私有地址）',
  '  --cert <pem> --key <pem>  指定 TLS 证书与私钥（覆盖配置）',
  '  --insecure             仅本机调试：关闭 TLS，使用明文 HTTP（会显著告警）',
  '  --init                 只初始化配置并打印令牌与证书状态，不启动服务',
  '  --print-token          只打印访问令牌',
  '  --help                 显示本帮助',
  ''
].join('\n');

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { process.stdout.write(HELP); return 0; }
  if (args.version) { process.stdout.write(appVersion(path.join(__dirname, '..', '..')) + '\n'); return 0; }

  if (args.printToken) {
    const loaded = monConfig.loadConfig({ configPath: args.config, userDataDir: args.userDataDir });
    process.stdout.write(loaded.config.token + '\n');
    return 0;
  }
  if (args.init) {
    const loaded = monConfig.loadConfig({ configPath: args.config, userDataDir: args.userDataDir });
    let tlsInfo = '未启用（allowInsecureHttp=' + loaded.config.allowInsecureHttp + '）';
    try {
      const t = monConfig.loadTls(loaded.config, loaded.monitorDir);
      if (t.enabled) tlsInfo = '已就绪：' + t.certPath + '（有效期至 ' + t.validTo + '，SHA-256 ' + t.fingerprint256 + '）';
    } catch (e) { tlsInfo = '缺失：' + String(e.message || e).split('\n')[0]; }
    process.stdout.write([
      '配置文件：' + loaded.configPath + (loaded.created ? '（已新建）' : '（已存在）'),
      '数据目录：' + loaded.dataDir,
      '访问令牌：' + loaded.config.token,
      'TLS 证书：' + tlsInfo,
      ''
    ].join('\n'));
    return 0;
  }

  let srv = null;
  try {
    srv = await createMonitorServer({
      configPath: args.config, userDataDir: args.userDataDir, appDir: args.appDir,
      port: args.port, bind: args.bind, insecure: args.insecure, cert: args.cert, key: args.key
    });
  } catch (e) {
    process.stderr.write('\n[启动失败] ' + String(e && e.message || e) + '\n\n');
    return e && (e.code === 'NO_CERT' || e.code === 'BAD_CERT') ? 2 : 1;
  }

  const lines = [];
  lines.push('AI Farm Monitor 只读监控服务 v' + srv.version + ' 已启动');
  lines.push('  配置文件：' + srv.configPath + (srv.config._created ? '' : ''));
  lines.push('  数据目录：' + srv.dataDir);
  if (srv.tls.enabled) {
    lines.push('  传输安全：HTTPS / WSS（TLS 已启用）');
    lines.push('  证书指纹：SHA-256 ' + srv.tls.fingerprint256 + '（有效期至 ' + srv.tls.validTo + '）');
  } else {
    lines.push('  !! 警告：当前为明文 HTTP / WS（仅限本机调试，切勿在 Tailscale / 局域网跨设备使用）!!');
  }
  for (const a of srv.addresses) {
    lines.push('  监听地址：' + a.url + '   WebSocket：' + a.ws);
  }
  lines.push('  访问令牌：' + srv.token);
  lines.push('  接口清单：GET /api/monitor/{overview,agents,tasks,tasks/{id},logs,history,system,results,file}  ·  WS /ws/monitor');
  lines.push('  只读模式：仅接受 GET 与 WebSocket 订阅；其它方法返回 405');
  lines.push('  按 Ctrl+C 停止服务');
  process.stdout.write('\n' + lines.join('\n') + '\n\n');

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    try { await srv.close(); } catch (e) { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (process.platform === 'win32') process.on('SIGBREAK', shutdown);
  return null;
}

if (require.main === module) {
  main().then(code => {
    if (typeof code === 'number') process.exit(code);
  }).catch(e => {
    process.stderr.write('[启动失败] ' + String(e && e.stack || e) + '\n');
    process.exit(1);
  });
}

module.exports = { createMonitorServer, parseArgs, PROTOCOL };

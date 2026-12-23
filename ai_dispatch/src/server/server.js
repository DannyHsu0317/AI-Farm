// AI Farm Cloud Server · 纯 Node HTTP 任务队列服务
//
// 接口清单（全部要求 Authorization: Bearer <AI_FARM_TOKEN>）：
//   GET  /healthz                  健康检查与队列统计
//   POST /api/tasks                创建任务
//   GET  /api/tasks                列表（支持 status / workspace / tier / workerId / owner）
//   GET  /api/tasks/:id            查看单任务
//   POST /api/tasks/claim          领取队首待处理任务
//   POST /api/tasks/:id/claim      指定领取某个待处理任务
//   POST /api/tasks/:id/start      标记任务开始执行（claimed -> running）
//   POST /api/tasks/:id/heartbeat  租约续期
//   POST /api/tasks/:id/result     回传结果（done / failed）
//   POST /api/tasks/:id/cancel     取消任务
'use strict';

const http = require('http');
const path = require('path');

const bridge = require('../core/bridge');
const { canAccessWorkspace } = require('../core/workspaces');
const { verifyBearerRequest } = require('./auth');
const { TaskQueue } = require('./queue');

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

function sendJson(res, status, obj) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({}, JSON_HEADERS, { 'Content-Length': Buffer.byteLength(body) }));
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on('data', chunk => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        aborted = true;
        reject(Object.assign(new Error('请求体超过 1 MB 上限'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(Object.assign(new Error('请求体必须是 JSON 对象'), { status: 400 }));
        }
        resolve(parsed);
      } catch (e) {
        reject(Object.assign(new Error('请求体不是合法的 JSON'), { status: 400 }));
      }
    });
    req.on('error', err => {
      if (!aborted) reject(Object.assign(err, { status: 400 }));
    });
  });
}

function decodeSegment(seg) {
  try { return decodeURIComponent(seg); } catch (e) { return seg; }
}

/**
 * 创建并启动纯 Node HTTP 任务队列服务。
 * @param {object} [options]
 * @param {string} [options.token] 缺省读 process.env.AI_FARM_TOKEN；为空时拒绝启动
 * @param {string} [options.dataDir] 缺省走 bridge.resolveUserDataDir()
 * @param {string} [options.host] 缺省读 process.env.AI_FARM_HOST || '127.0.0.1'
 * @param {number} [options.port] 缺省读 process.env.AI_FARM_PORT || 8787
 * @param {number} [options.defaultLeaseMs] 缺省读 process.env.AI_FARM_LEASE_MS || 300000
 * @param {number} [options.sweepMs=10000] 定时清理过期租约间隔
 * @param {() => number} [options.now] 时钟函数（便于单测）
 */
async function createCloudServer(options) {
  const o = options || {};
  const token = String(o.token !== undefined ? o.token : (process.env.AI_FARM_TOKEN || '')).trim();
  if (!token) {
    throw new Error('缺少访问令牌：请设置环境变量 AI_FARM_TOKEN');
  }

  const dataDir = path.resolve(o.dataDir || bridge.resolveUserDataDir());
  const queueFile = o.queueFile ? path.resolve(o.queueFile) : path.join(dataDir, 'queue.json');
  const host = String(o.host || process.env.AI_FARM_HOST || '127.0.0.1').trim();
  const port = o.port !== undefined ? Number(o.port) : Number(process.env.AI_FARM_PORT || 8787);
  const defaultLeaseMs = o.defaultLeaseMs !== undefined
    ? Number(o.defaultLeaseMs)
    : Number(process.env.AI_FARM_LEASE_MS || 300000);
  const sweepMs = Number.isFinite(Number(o.sweepMs)) ? Math.max(50, Number(o.sweepMs)) : 10000;
  const startedAt = Date.now();

  const queue = new TaskQueue({
    file: queueFile,
    defaultLeaseMs,
    now: o.now
  });

  const server = http.createServer(async (req, res) => {
    try {
      const auth = verifyBearerRequest(req, token);
      if (!auth.ok) {
        return sendJson(res, 401, { ok: false, error: 'Unauthorized: 缺少或无效的 Bearer 令牌' });
      }

      let url = null;
      try { url = new URL(req.url, 'http://localhost'); } catch (e) {
        return sendJson(res, 400, { ok: false, error: '无效的请求 URL' });
      }
      const pathname = url.pathname;
      const method = String(req.method || 'GET').toUpperCase();

      // 健康检查
      if (pathname === '/healthz') {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        return sendJson(res, 200, {
          ok: true,
          status: 'ok',
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          now: Date.now(),
          queue: queue.stats()
        });
      }

      // 创建任务 / 列表
      if (pathname === '/api/tasks') {
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const created = queue.create(body);
          if (!created.ok) return sendJson(res, created.code || 400, { ok: false, error: created.error });
          return sendJson(res, 201, { ok: true, task: created.task });
        }
        if (method === 'GET') {
          const q = url.searchParams;
          const filter = {
            status: q.get('status') || '',
            workspace: q.get('workspace') || '',
            tier: q.get('tier') || '',
            workerId: q.get('workerId') || '',
            owner: q.get('owner') || ''
          };
          const viewerRole = q.get('viewerRole') || '';
          const viewerWorkspace = q.get('viewerWorkspace') || '';
          if (viewerRole || viewerWorkspace) {
            const viewer = {
              accessRole: viewerRole || 'member',
              workspace: viewerWorkspace || 'shared'
            };
            filter.predicate = task => canAccessWorkspace(viewer, task && task.workspace);
          } else if (typeof o.filterTasks === 'function') {
            filter.predicate = o.filterTasks(q);
          }
          const tasks = queue.list(filter);
          return sendJson(res, 200, { ok: true, tasks, counts: queue.stats() });
        }
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      }

      // 领取队首任务
      if (pathname === '/api/tasks/claim') {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        const body = await readJsonBody(req);
        const claimed = queue.claim({
          workerId: body.workerId,
          leaseMs: body.leaseMs,
          workspace: body.workspace,
          owner: body.owner
        });
        if (!claimed.ok) return sendJson(res, claimed.code || 409, { ok: false, error: claimed.error });
        return sendJson(res, 200, { ok: true, task: claimed.task });
      }

      // 单任务动作
      const actionMatch = /^\/api\/tasks\/([^/]+)\/(claim|start|heartbeat|result|cancel)$/.exec(pathname);
      if (actionMatch) {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        const id = decodeSegment(actionMatch[1]);
        const action = actionMatch[2];
        const body = await readJsonBody(req);
        let r = null;
        if (action === 'claim') {
          r = queue.claim({ taskId: id, workerId: body.workerId, leaseMs: body.leaseMs });
        } else if (action === 'start') {
          r = queue.start(id, body);
        } else if (action === 'heartbeat') {
          r = queue.renewLease(id, body);
        } else if (action === 'result') {
          r = queue.complete(id, body);
        } else if (action === 'cancel') {
          r = queue.cancel(id, body);
        }
        if (!r || !r.ok) {
          return sendJson(res, (r && r.code) || 409, { ok: false, error: (r && r.error) || '操作失败' });
        }
        return sendJson(res, 200, { ok: true, task: r.task });
      }

      // 查看单任务
      const itemMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
      if (itemMatch) {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        const id = decodeSegment(itemMatch[1]);
        const task = queue.get(id);
        if (!task) return sendJson(res, 404, { ok: false, error: `任务不存在：${id}` });
        return sendJson(res, 200, { ok: true, task });
      }

      return sendJson(res, 404, { ok: false, error: `接口不存在：${pathname}` });
    } catch (err) {
      const code = Number.isFinite(err && err.status) ? err.status : 500;
      return sendJson(res, code, { ok: false, error: String((err && err.message) || err) });
    }
  });

  await new Promise((resolve, reject) => {
    const onError = err => { server.removeListener('listening', onListening); reject(err); };
    const onListening = () => { server.removeListener('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const addr = server.address();
  const actualPort = addr && typeof addr === 'object' ? addr.port : port;
  const sweepTimer = setInterval(() => {
    try { queue.reclaimExpired(); } catch (e) { /* 定时回收异常不杀进程 */ }
  }, sweepMs);
  if (sweepTimer.unref) sweepTimer.unref();

  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(sweepTimer);
    await new Promise(resolve => {
      try { server.close(() => resolve()); } catch (e) { resolve(); }
      const t = setTimeout(resolve, 1000);
      if (t.unref) t.unref();
    });
  }

  return {
    server,
    queue,
    host,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    dataDir,
    queueFile,
    close
  };
}

module.exports = { createCloudServer, MAX_BODY_BYTES };

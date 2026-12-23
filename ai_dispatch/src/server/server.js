// AI Farm Cloud Server · 纯 Node HTTP 任务队列服务
//
// 鉴权（按令牌认人，服务端强制隔离）：
//   - AI_FARM_MEMBER_TOKENS（JSON）：映射 <token> -> { memberId, accessRole, workspace }
//   - AI_FARM_TOKEN（向后兼容）：映射为 admin 身份
//   - 两者都未设置时拒绝启动
//
// 接口清单（全部要求 Authorization: Bearer <token>）：
//   GET  /healthz                  健康检查与当前身份可见队列统计
//   GET  /api/usage                本月各通道与档位用量聚合（只读，按工作区可见范围过滤）
//   POST /api/tasks                创建任务（member 强制落入所属工作区；admin 可指定任意工作区）
//   GET  /api/tasks                列表（按令牌身份过滤；不含 leaseToken）
//   GET  /api/tasks/:id            查看单任务（越权 403；不含 leaseToken）
//   POST /api/tasks/claim          领取队首待处理任务（唯一返回 leaseToken）
//   POST /api/tasks/:id/claim      指定领取某个待处理任务（唯一返回 leaseToken）
//   POST /api/tasks/:id/start      标记任务开始执行（claimed -> running，越权 403）
//   POST /api/tasks/:id/heartbeat  租约续期（越权 403）
//   POST /api/tasks/:id/result     回传结果（done / failed，越权 403）
//   POST /api/tasks/:id/release    释放租约退回 pending（校验 workerId/leaseToken）
//   POST /api/tasks/:id/cancel     取消任务（仅创建者或 admin，越权 403）
'use strict';

const http = require('http');
const path = require('path');

const bridge = require('../core/bridge');
const { canAccessWorkspace, normalizeAccessRole, normalizeWorkspace } = require('../core/workspaces');
const { parseMemberTokens, authenticateRequest } = require('./auth');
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
    const declaredLen = Number(req.headers && req.headers['content-length']);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
      req.resume();
      return reject(Object.assign(new Error('请求体超过 1 MB 上限'), { status: 413 }));
    }
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on('data', chunk => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        aborted = true;
        reject(Object.assign(new Error('请求体超过 1 MB 上限'), { status: 413 }));
        req.destroy();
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
      if (!aborted) reject(Object.assign(new Error('请求读取失败'), { status: 400 }));
    });
  });
}

function decodeSegment(seg) {
  try { return decodeURIComponent(seg); } catch (e) { return seg; }
}

/** 除 claim 响应外，一律剔除 leaseToken，防止列表/查询泄露租约凭证 */
function sanitizeTask(task) {
  if (!task || typeof task !== 'object') return task;
  const copy = Object.assign({}, task);
  delete copy.leaseToken;
  return copy;
}

/**
 * 校验非 admin 调用者是否伪造了与令牌身份不一致的查询参数或工作区参数。
 * 拒绝则返回 { ok: false, error }。
 */
function checkQueryIdentity(principal, q) {
  if (principal.accessRole === 'admin') return { ok: true };

  const vr = q.get('viewerRole');
  if (vr !== null && vr !== '' && normalizeAccessRole(vr) !== principal.accessRole) {
    return { ok: false, error: 'Forbidden: viewerRole 与令牌身份不一致' };
  }
  const vw = q.get('viewerWorkspace');
  if (vw !== null && vw !== '' && normalizeWorkspace(vw) !== principal.workspace) {
    return { ok: false, error: 'Forbidden: viewerWorkspace 与令牌所属工作区不一致' };
  }
  const qMember = q.get('memberId');
  if (qMember !== null && qMember !== '' && String(qMember).trim() !== principal.memberId) {
    return { ok: false, error: 'Forbidden: memberId 与令牌身份不一致' };
  }
  const ws = q.get('workspace');
  if (ws !== null && ws !== '' && !canAccessWorkspace(principal, ws)) {
    return { ok: false, error: 'Forbidden: 无权访问该工作区' };
  }
  return { ok: true };
}

/**
 * 创建并启动纯 Node HTTP 任务队列服务。
 * @param {object} [options]
 * @param {string|object} [options.memberTokens] 缺省读 process.env.AI_FARM_MEMBER_TOKENS
 * @param {string} [options.token] 向后兼容的 admin 令牌，缺省读 process.env.AI_FARM_TOKEN
 * @param {string} [options.dataDir] 缺省走 bridge.resolveUserDataDir()
 * @param {string} [options.host] 缺省读 process.env.AI_FARM_HOST || '127.0.0.1'
 * @param {number} [options.port] 缺省读 process.env.AI_FARM_PORT || 8787
 * @param {number} [options.defaultLeaseMs] 缺省读 process.env.AI_FARM_LEASE_MS || 300000
 * @param {number} [options.sweepMs=10000] 定时清理过期租约间隔
 * @param {() => number} [options.now] 时钟函数（便于单测）
 */
async function createCloudServer(options) {
  const o = options || {};
  const rawMemberTokens = o.memberTokens !== undefined ? o.memberTokens : process.env.AI_FARM_MEMBER_TOKENS;
  const legacyToken = o.token !== undefined ? o.token : process.env.AI_FARM_TOKEN;
  const tokenEntries = parseMemberTokens(rawMemberTokens, legacyToken);
  const hasLegacyAdminToken = tokenEntries.some(e => e.principal && e.principal.legacy === true);
  const warnFn = typeof o.warn === 'function'
    ? o.warn
    : (msg => process.stderr.write(`[WARN] ${msg}\n`));
  if (hasLegacyAdminToken) {
    warnFn('检测到旧版共享 AI_FARM_TOKEN（admin 权限）。建议迁移至按成员签发的 AI_FARM_MEMBER_TOKENS 后移除 AI_FARM_TOKEN。');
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
    allowQueueReset: o.allowQueueReset,
    now: o.now
  });
  if (queue.state && queue.state.recoveredFromCorrupt) {
    warnFn(`队列文件曾损坏，已备份为 ${queue.state.corruptBackupName} 并按 AI_FARM_ALLOW_QUEUE_RESET=1 重建空队列。`);
  }

  function canViewTask(principal, task) {
    return !!task && canAccessWorkspace(principal, task.workspace);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const auth = authenticateRequest(req, tokenEntries);
      if (!auth.ok) {
        return sendJson(res, 401, { ok: false, error: 'Unauthorized: 缺少或无效的 Bearer 令牌' });
      }
      const principal = auth.principal;
      const visiblePredicate = task => canViewTask(principal, task);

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
          memberId: principal.memberId,
          accessRole: principal.accessRole,
          workspace: principal.workspace,
          queue: queue.stats(visiblePredicate)
        });
      }

      // 本月用量聚合（只读，按当前令牌身份的工作区可见范围过滤）
      if (pathname === '/api/usage') {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        const usage = queue.monthlyUsage(visiblePredicate);
        return sendJson(res, 200, Object.assign({ ok: true, serverTime: Date.now() }, usage));
      }

      // 创建任务 / 列表
      if (pathname === '/api/tasks') {
        if (method === 'POST') {
          const body = await readJsonBody(req);
          if (principal.accessRole !== 'admin') {
            if (body.createdBy && String(body.createdBy).trim() !== principal.memberId) {
              return sendJson(res, 403, { ok: false, error: 'Forbidden: createdBy 与令牌身份不一致' });
            }
            if (body.memberId && String(body.memberId).trim() !== principal.memberId) {
              return sendJson(res, 403, { ok: false, error: 'Forbidden: memberId 与令牌身份不一致' });
            }
            if (body.workspace !== undefined && body.workspace !== null && String(body.workspace).trim() !== '') {
              const reqWs = normalizeWorkspace(body.workspace);
              if (reqWs !== principal.workspace) {
                return sendJson(res, 403, { ok: false, error: 'Forbidden: member 只能在所属工作区创建任务' });
              }
            }
          }
          const enforcedBody = Object.assign({}, body, {
            createdBy: principal.memberId,
            workspace: principal.accessRole === 'admin'
              ? (body.workspace || 'shared')
              : principal.workspace
          });
          const created = queue.create(enforcedBody);
          if (!created.ok) return sendJson(res, created.code || 400, { ok: false, error: created.error });
          return sendJson(res, 201, { ok: true, task: sanitizeTask(created.task) });
        }
        if (method === 'GET') {
          const q = url.searchParams;
          const idCheck = checkQueryIdentity(principal, q);
          if (!idCheck.ok) return sendJson(res, 403, { ok: false, error: idCheck.error });
          const filter = {
            status: q.get('status') || '',
            workspace: q.get('workspace') || '',
            tier: q.get('tier') || '',
            workerId: q.get('workerId') || '',
            owner: q.get('owner') || '',
            predicate: visiblePredicate
          };
          const tasks = queue.list(filter).map(sanitizeTask);
          return sendJson(res, 200, { ok: true, tasks, counts: queue.stats(visiblePredicate) });
        }
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      }

      // 领取队首任务
      if (pathname === '/api/tasks/claim') {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        const body = await readJsonBody(req);
        if (principal.accessRole !== 'admin' && body.workspace) {
          if (!canAccessWorkspace(principal, body.workspace)) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: 无权领取该工作区任务' });
          }
        }
        const claimed = queue.claim({
          workerId: body.workerId,
          leaseMs: body.leaseMs,
          workspace: body.workspace,
          owner: body.owner,
          predicate: visiblePredicate
        });
        if (!claimed.ok) return sendJson(res, claimed.code || 409, { ok: false, error: claimed.error });
        return sendJson(res, 200, { ok: true, task: claimed.task });
      }

      // 单任务动作
      const actionMatch = /^\/api\/tasks\/([^/]+)\/(claim|start|heartbeat|result|cancel|release)$/.exec(pathname);
      if (actionMatch) {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        const id = decodeSegment(actionMatch[1]);
        const existing = queue.get(id);
        if (!existing) return sendJson(res, 404, { ok: false, error: `任务不存在：${id}` });
        if (!canViewTask(principal, existing)) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 无权操作其他工作区的任务' });
        }
        const action = actionMatch[2];
        if (action === 'cancel' && principal.accessRole !== 'admin' && existing.createdBy !== principal.memberId) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 仅任务创建者或 admin 可取消该任务' });
        }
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
        } else if (action === 'release') {
          r = queue.release(id, body);
        } else if (action === 'cancel') {
          r = queue.cancel(id, body);
        }
        if (!r || !r.ok) {
          return sendJson(res, (r && r.code) || 409, { ok: false, error: (r && r.error) || '操作失败' });
        }
        // leaseToken 仅允许出现在 claim 响应中
        return sendJson(res, 200, { ok: true, task: action === 'claim' ? r.task : sanitizeTask(r.task) });
      }

      // 查看单任务
      const itemMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
      if (itemMatch) {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        const id = decodeSegment(itemMatch[1]);
        const task = queue.get(id);
        if (!task) return sendJson(res, 404, { ok: false, error: `任务不存在：${id}` });
        if (!canViewTask(principal, task)) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 无权访问其他工作区的任务' });
        }
        return sendJson(res, 200, { ok: true, task: sanitizeTask(task) });
      }

      return sendJson(res, 404, { ok: false, error: `接口不存在：${pathname}` });
    } catch (err) {
      const code = Number.isFinite(err && err.status) ? err.status : 500;
      const msg = code >= 500 ? '服务器内部错误' : String((err && err.message) || '请求失败');
      return sendJson(res, code, { ok: false, error: msg });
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
    principalCount: tokenEntries.length,
    hasLegacyAdminToken,
    close
  };
}

module.exports = { createCloudServer, sanitizeTask, MAX_BODY_BYTES };

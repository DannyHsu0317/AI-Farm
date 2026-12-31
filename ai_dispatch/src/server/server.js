// AI Farm Cloud Server · 纯 Node HTTP 任务队列服务
//
// 鉴权（按令牌认人，服务端强制隔离）：
//   - AI_FARM_MEMBER_TOKENS（JSON）：映射 <token> -> { memberId, accessRole, workspace }
//     * admin    - 可跨工作区读写、取消、领取与查看用量
//     * member   - 仅可在所属工作区（及 shared）创建/查看/取消任务，禁止 claim/start/heartbeat/result/release
//     * executor - 仅允许 claim/start/heartbeat/result/release 且严格限于所属工作区，禁止 list/create/cancel/usage
//   - AI_FARM_TOKEN（向后兼容）：映射为 admin 身份
//   - 两者都未设置时拒绝启动
'use strict';

const http = require('http');
const path = require('path');

const bridge = require('../core/bridge');
const templatesMod = require('../core/templates');
const { canAccessWorkspace, normalizeAccessRole } = require('../core/workspaces');
const { parseMemberTokens, authenticateRequest } = require('./auth');
const { TaskQueue, parseWorkspaceStrict, normalizeTaskPromptPayload } = require('./queue');
const { isCreatorAllowlisted } = require('./router');
const { OAuthServer } = require('./oauth');
const { createMcpHandler } = require('./mcp');
const { ScreenMonitorStore, MAX_SCREENSHOT_BYTES } = require('./screen-monitor');
const { classifyWatchdogSelfTest, aggregateGateStatus, GATE_STATUS } = require('../core/honest-status');

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
const DEFAULT_MAX_CONCURRENT_BODIES = 20;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

function sendJson(res, status, obj, extraHeaders) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(obj);
  res.writeHead(
    status,
    Object.assign({}, JSON_HEADERS, extraHeaders || {}, { 'Content-Length': Buffer.byteLength(body) })
  );
  res.end(body);
}

function clientIp(req) {
  const remote = String((req.socket && req.socket.remoteAddress) || 'unknown').replace(/^::ffff:/, '');
  if (remote === '127.0.0.1' || remote === '::1') {
    const xff = String((req.headers && req.headers['x-forwarded-for']) || '').trim();
    if (xff) {
      const parts = xff.split(',').map(s => s.trim()).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
  }
  return remote;
}

function decodeSegment(seg) {
  try { return decodeURIComponent(seg); } catch (e) { return seg; }
}

/** 除 claim 响应外，一律剔除 leaseToken 与 leaseTokenHash */
function sanitizeTask(task, opts) {
  if (!task || typeof task !== 'object') return task;
  const copy = Object.assign({}, task);
  delete copy.leaseToken;
  delete copy.leaseTokenHash;
  if (opts && opts.summary) {
    delete copy.payload;
    delete copy.result;
    delete copy.history;
  }
  return copy;
}

class TokenBucketLimiter {
  constructor(capacity, refillPerMin) {
    this.capacity = Math.max(1, Number(capacity) || 60);
    this.refillPerMs = (Math.max(1, Number(refillPerMin) || 60)) / 60000;
    this.buckets = new Map();
  }

  consume(key, now) {
    const ts = Number.isFinite(now) ? now : Date.now();
    let entry = this.buckets.get(key);
    if (!entry) {
      entry = { tokens: this.capacity, lastRefill: ts };
      this.buckets.set(key, entry);
    } else {
      const elapsed = Math.max(0, ts - entry.lastRefill);
      entry.tokens = Math.min(this.capacity, entry.tokens + elapsed * this.refillPerMs);
      entry.lastRefill = ts;
    }
    if (entry.tokens < 1) {
      return false;
    }
    entry.tokens -= 1;
    return true;
  }

  prune(maxIdleMs, now) {
    const ts = Number.isFinite(now) ? now : Date.now();
    const idle = maxIdleMs || 5 * 60 * 1000;
    for (const [k, v] of this.buckets.entries()) {
      if (ts - v.lastRefill > idle) this.buckets.delete(k);
    }
  }
}

function checkQueryIdentity(principal, q) {
  if (principal.accessRole === 'admin') return { ok: true };

  const vr = q.get('viewerRole');
  if (vr !== null && vr !== '' && normalizeAccessRole(vr) !== principal.accessRole) {
    return { ok: false, status: 403, error: 'Forbidden: viewerRole 与令牌身份不一致' };
  }
  const vw = q.get('viewerWorkspace');
  if (vw !== null && vw !== '') {
    const parsedVw = parseWorkspaceStrict(vw);
    if (!parsedVw) return { ok: false, status: 400, error: 'viewerWorkspace 参数无效' };
    if (parsedVw !== principal.workspace) {
      return { ok: false, status: 403, error: 'Forbidden: viewerWorkspace 与令牌所属工作区不一致' };
    }
  }
  const qMember = q.get('memberId');
  if (qMember !== null && qMember !== '' && String(qMember).trim() !== principal.memberId) {
    return { ok: false, status: 403, error: 'Forbidden: memberId 与令牌身份不一致' };
  }
  const ws = q.get('workspace');
  if (ws !== null && ws !== '') {
    const parsedWs = parseWorkspaceStrict(ws);
    if (!parsedWs) return { ok: false, status: 400, error: 'workspace 参数无效' };
    if (!canAccessWorkspace(principal, parsedWs)) {
      return { ok: false, status: 403, error: 'Forbidden: 无权访问该工作区' };
    }
  }
  return { ok: true };
}

/**
 * 校验并绑定 workerId 到令牌身份（不允许任意自报他人 workerId）。
 */
function resolveBoundWorkerId(principal, body) {
  const provided = body && body.workerId !== undefined && body.workerId !== null
    ? String(body.workerId).trim()
    : '';
  if (provided && provided !== principal.memberId) {
    return { ok: false, error: 'Forbidden: workerId 与令牌身份不一致' };
  }
  return { ok: true, workerId: principal.memberId };
}

/**
 * 创建并启动纯 Node HTTP 任务队列服务。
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
  const maxConcurrentBodies = Number.isFinite(Number(o.maxConcurrentBodies))
    ? Math.max(1, Number(o.maxConcurrentBodies))
    : DEFAULT_MAX_CONCURRENT_BODIES;
  const startedAt = Date.now();

  if (!LOOPBACK_HOSTS.has(host)) {
    warnFn(`警告：AI_FARM_HOST=${host} 为非回环地址，直接暴露公网存在风险，建议绑定 127.0.0.1 并由 Caddy 反代 HTTPS。`);
  }

  const executors = tokenEntries
    .filter(e => e.principal && e.principal.accessRole === 'executor')
    .map(e => ({ memberId: e.principal.memberId, workspace: e.principal.workspace }));

  const queue = new TaskQueue({
    file: queueFile,
    defaultLeaseMs,
    allowQueueReset: o.allowQueueReset,
    maxTasks: o.maxTasks,
    maxActivePerWorkspace: o.maxActivePerWorkspace,
    retentionDays: o.retentionDays,
    maxAttempts: o.maxAttempts,
    maxPayloadChars: o.maxPayloadChars,
    minHeartbeatIntervalMs: o.minHeartbeatIntervalMs,
    heartbeatFlushMs: o.heartbeatFlushMs,
    heartbeatTimeoutMs: o.heartbeatTimeoutMs,
    dispatchMode: o.dispatchMode,
    autoDispatchAllowlist: o.autoDispatchAllowlist,
    allowEchoResult: o.allowEchoResult,
    executors,
    logFile: o.logFile,
    alertsFile: o.alertsFile,
    onWarn: warnFn,
    now: o.now
  });
  if (queue.state && queue.state.recoveredFromCorrupt) {
    warnFn(`队列文件曾损坏，已备份为 ${queue.state.corruptBackupName} 并按 AI_FARM_ALLOW_QUEUE_RESET=1 重建空队列。`);
  }

  // Watchdog 故障注入自测：必须证明会报警后才启用守卫（可通过 skipWatchdogSelfTest 显式跳过，保持禁用/UNMEASURED）
  if (o.skipWatchdogSelfTest !== true) {
    queue.runWatchdogSelfTest({ simulateFault: o.simulateWatchdogFault });
  }

  const screenMonitor = new ScreenMonitorStore({
    dir: o.screenshotsDir || path.join(dataDir, 'screenshots'),
    indexFile: o.screenIndexFile || path.join(dataDir, 'screen-monitor.json'),
    watchdog: queue.watchdog,
    getRunningTaskForExecutor: execId => {
      const running = queue.list({ status: 'running' }).filter(t => t && t.workerId === execId);
      running.sort((a, b) => Number(a.startedAt || a.createdAt || 0) - Number(b.startedAt || b.createdAt || 0));
      return running[0] || null;
    },
    maxPerExecutor: o.screenMaxPerExecutor,
    stallRepeatCount: o.screenStallRepeatCount,
    stallTaskMs: o.screenStallTaskMs,
    alertCooldownMs: o.screenAlertCooldownMs,
    waitKeywords: o.screenWaitKeywords,
    ocrEngine: o.screenOcrEngine,
    ocrBin: o.screenOcrBin,
    ocrLang: o.screenOcrLang,
    ocrFn: o.screenOcrFn,
    now: o.now,
    onWarn: warnFn
  });

  const rlCfg = o.rateLimit || {};
  const generalLimiter = new TokenBucketLimiter(
    rlCfg.generalCapacity || 180,
    rlCfg.generalRefillPerMin || 180
  );
  const authFailLimiter = new TokenBucketLimiter(
    rlCfg.authFailCapacity || 15,
    rlCfg.authFailRefillPerMin || 15
  );
  let activeBodyReads = 0;

  function readBinaryBody(req, limitBytes) {
    const cap = Number.isFinite(limitBytes) ? limitBytes : MAX_BODY_BYTES;
    if (activeBodyReads >= maxConcurrentBodies) {
      req.resume();
      return Promise.reject(Object.assign(new Error('并发请求过多，请稍后重试'), { status: 503 }));
    }
    activeBodyReads += 1;
    return new Promise((resolve, reject) => {
      let released = false;
      const release = () => {
        if (!released) {
          released = true;
          activeBodyReads = Math.max(0, activeBodyReads - 1);
        }
      };
      const declaredLen = Number(req.headers && req.headers['content-length']);
      if (Number.isFinite(declaredLen) && declaredLen > cap) {
        req.resume();
        release();
        return reject(Object.assign(new Error(`请求体超过 ${cap} 字节上限`), { status: 413 }));
      }
      const chunks = [];
      let size = 0;
      let aborted = false;
      req.on('data', chunk => {
        if (aborted) return;
        size += chunk.length;
        if (size > cap) {
          aborted = true;
          release();
          reject(Object.assign(new Error(`请求体超过 ${cap} 字节上限`), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        release();
        if (aborted) return;
        resolve(Buffer.concat(chunks));
      });
      req.on('error', () => {
        release();
        if (!aborted) reject(Object.assign(new Error('请求读取失败'), { status: 400 }));
      });
      req.on('close', () => {
        release();
      });
    });
  }

  async function readRawBody(req, limitBytes) {
    const buf = await readBinaryBody(req, limitBytes);
    return buf.toString('utf8');
  }

  async function readJsonBody(req) {
    const text = (await readRawBody(req, MAX_BODY_BYTES)).trim();
    if (!text) return {};
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw Object.assign(new Error('请求体不是合法的 JSON'), { status: 400 });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw Object.assign(new Error('请求体必须是 JSON 对象'), { status: 400 });
    }
    return parsed;
  }

  function canViewTask(principal, task) {
    if (!task) return false;
    if (principal.accessRole === 'executor') {
      const ws = task.workspace || 'shared';
      return ws === principal.workspace || ws === 'shared';
    }
    return canAccessWorkspace(principal, task.workspace);
  }

  function validateTaskCreateRequest(principal, body) {
    const b = (body && typeof body === 'object' && !Array.isArray(body)) ? body : {};
    const isAdmin = principal.accessRole === 'admin';
    const reqTier = String(b.tier || b.modelTier || 'cheap').trim().toLowerCase();
    if (reqTier === 'review' && !isAdmin) {
      return { ok: false, code: 403, error: 'Forbidden: review 档任务仅限 admin 创建' };
    }
    let targetWorkspace = 'shared';
    if (isAdmin) {
      if (b.workspace !== undefined && b.workspace !== null && String(b.workspace).trim() !== '') {
        const parsedWs = parseWorkspaceStrict(b.workspace);
        if (!parsedWs) {
          return { ok: false, code: 400, error: 'workspace 无效，仅允许 engineering / accounting / shared' };
        }
        targetWorkspace = parsedWs;
      }
    } else {
      if (b.createdBy && String(b.createdBy).trim() !== principal.memberId) {
        return { ok: false, code: 403, error: 'Forbidden: createdBy 与令牌身份不一致' };
      }
      if (b.memberId && String(b.memberId).trim() !== principal.memberId) {
        return { ok: false, code: 403, error: 'Forbidden: memberId 与令牌身份不一致' };
      }
      if (b.owner && String(b.owner).trim() !== principal.memberId) {
        return { ok: false, code: 403, error: 'Forbidden: owner 与令牌身份不一致' };
      }
      if (b.workspace !== undefined && b.workspace !== null && String(b.workspace).trim() !== '') {
        const reqWs = parseWorkspaceStrict(b.workspace);
        if (!reqWs) {
          return { ok: false, code: 400, error: 'workspace 无效，仅允许 engineering / accounting / shared' };
        }
        if (reqWs !== principal.workspace) {
          return { ok: false, code: 403, error: 'Forbidden: member 只能在所属工作区创建任务' };
        }
      }
      targetWorkspace = principal.workspace;
    }

    let tpl = null;
    if (b.templateId !== undefined && b.templateId !== null && String(b.templateId).trim() !== '') {
      tpl = templatesMod.getTemplate(b.templateId);
      if (!tpl) {
        return { ok: false, code: 400, error: '未知的 templateId' };
      }
      if (!isAdmin && !canAccessWorkspace(principal, tpl.workspace)) {
        return { ok: false, code: 403, error: 'Forbidden: 无权使用该工作区模板' };
      }
    }
    const normalizedPrompt = normalizeTaskPromptPayload(b);
    let sanitizedPayload = normalizedPrompt.payload;
    const hasMessages = !!(sanitizedPayload && typeof sanitizedPayload === 'object' && Array.isArray(sanitizedPayload.messages) && sanitizedPayload.messages.length > 0);
    if (!isAdmin && targetWorkspace === 'accounting' && hasMessages && !(tpl && tpl.workspace === 'accounting')) {
      return { ok: false, code: 400, error: '受控工作区（accounting）的普通成员提交带 messages 的任务必须绑定合法的受控工作区模板（templateId）' };
    }
    if (sanitizedPayload && typeof sanitizedPayload === 'object' && Array.isArray(sanitizedPayload.messages) &&
        (tpl || targetWorkspace === 'accounting')) {
      const nonSystem = sanitizedPayload.messages.filter(m => {
        const role = String((m && m.role) || '').trim().toLowerCase();
        return role !== 'system' && role !== 'developer';
      });
      const guardMsg = tpl
        ? templatesMod.buildTemplatePrompt(tpl.id, { title: '' })
        : ('【通用护栏规则（不可违反）】\n' + templatesMod.GUARDRAIL_RULES.map((r, i) => `${i + 1}. ${r}`).join('\n'));
      sanitizedPayload = Object.assign({}, sanitizedPayload, {
        messages: [{ role: 'system', content: guardMsg }].concat(nonSystem)
      });
    }

    return {
      ok: true,
      enforcedBody: Object.assign({}, b, {
        createdBy: principal.memberId,
        createdByRole: principal.accessRole,
        allowAutoDispatch: principal.allowAutoDispatch,
        owner: isAdmin ? (b.owner || '') : principal.memberId,
        workspace: targetWorkspace,
        templateId: tpl ? tpl.id : String(b.templateId || '').trim(),
        description: normalizedPrompt.canonicalPrompt,
        payload: sanitizedPayload
      })
    };
  }

  function createEnforcedTask(principal, body) {
    const validated = validateTaskCreateRequest(principal, body);
    if (!validated.ok) return validated;
    return queue.create(validated.enforcedBody);
  }

  const oauth = new OAuthServer({
    tokenEntries,
    publicBaseUrl: o.publicBaseUrl,
    accessTokenTtlSec: o.mcpTokenTtlSec,
    stateFile: o.oauthStateFile !== undefined ? o.oauthStateFile : path.join(dataDir, 'oauth-state.json'),
    onOAuthLog: o.onOAuthLog,
    now: o.now
  });
  const handleMcp = createMcpHandler({
    queue,
    oauth,
    startedAt,
    canViewTask,
    createEnforcedTask,
    onMcpLog: o.onMcpLog
  });

  const server = http.createServer({ maxHeaderSize: 32 * 1024 }, async (req, res) => {
    try {
      const ip = clientIp(req);
      if (!generalLimiter.consume(ip)) {
        return sendJson(res, 429, { ok: false, error: 'Too Many Requests' }, { 'Retry-After': '60' });
      }

      let url = null;
      try { url = new URL(req.url, 'http://localhost'); } catch (e) {
        return sendJson(res, 400, { ok: false, error: '无效的请求 URL' });
      }

      // OAuth 2.1 endpoints (metadata, DCR, authorize, token, revoke)
      const oauthHandled = await oauth.handleRequest(req, res, url, { readRawBody, authFailLimiter, clientIp });
      if (oauthHandled) return;

      // MCP Streamable HTTP endpoint (OAuth 2.1 Bearer access token required)
      if (url.pathname === '/mcp') {
        await handleMcp(req, res, url, readJsonBody);
        return;
      }

      const auth = authenticateRequest(req, tokenEntries);
      if (!auth.ok) {
        if (!authFailLimiter.consume(ip)) {
          return sendJson(res, 429, { ok: false, error: 'Too Many Requests: 鉴权失败过于频繁' }, { 'Retry-After': '60' });
        }
        return sendJson(res, 401, { ok: false, error: 'Unauthorized: 缺少或无效的 Bearer 令牌' });
      }
      const principal = auth.principal;
      const isAdmin = principal.accessRole === 'admin';
      const isExecutor = principal.accessRole === 'executor';
      const visiblePredicate = task => canViewTask(principal, task);

      const pathname = url.pathname;
      const method = String(req.method || 'GET').toUpperCase();

      // 健康检查
      if (pathname === '/healthz') {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        const watchdogStatus = queue.getWatchdogSelfTest();
        const wdGate = classifyWatchdogSelfTest(watchdogStatus);
        const scrStatus = screenMonitor.getStatus();
        const scrGate = (!scrStatus || scrStatus.ocrAvailable === false || scrStatus.ocrMode === 'none' || scrStatus.ocrMode === 'degraded_hash_only')
          ? { status: GATE_STATUS.UNMEASURED, reason: 'OCR 未就绪，仅做哈希检测' }
          : { status: GATE_STATUS.PASS, reason: 'OCR 可用' };
        const overallStatus = aggregateGateStatus([wdGate, scrGate]);
        return sendJson(res, 200, {
          ok: true,
          status: 'ok',
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          now: Date.now(),
          memberId: principal.memberId,
          accessRole: principal.accessRole,
          workspace: principal.workspace,
          dispatchMode: queue.dispatchMode,
          openAlerts: queue.watchdog.countOpen(a => canViewTask(principal, { workspace: a.workspace })),
          watchdog: watchdogStatus,
          honestGate: {
            status: overallStatus,
            checks: [
              Object.assign({ id: 'watchdog_selftest', label: 'Watchdog 守卫自测' }, wdGate),
              Object.assign({ id: 'screen_monitor', label: '画面监测 OCR' }, scrGate)
            ]
          },
          screenMonitor: scrStatus,
          queue: queue.stats(visiblePredicate)
        });
      }

      // Watchdog 守卫自测查询（member/admin）与重跑（仅 admin）
      if (pathname === '/api/watchdog/selftest') {
        if (method === 'GET') {
          if (isExecutor) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权查看自测状态' });
          }
          return sendJson(res, 200, {
            ok: true,
            selftest: queue.getWatchdogSelfTest(),
            logs: queue.watchdog.readSelfTestLogs(20)
          });
        }
        if (method === 'POST') {
          if (!isAdmin) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: 仅 admin 可重跑 Watchdog 守卫自测' });
          }
          const body = await readJsonBody(req);
          const selftestOpts = o.allowFaultInjectionApi === true && body.simulateFault
            ? { simulateFault: body.simulateFault }
            : {};
          const result = queue.runWatchdogSelfTest(selftestOpts);
          return sendJson(res, 200, { ok: result.status === 'PASS', selftest: result });
        }
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      }

      // 云端派工 dry-run 预览与确认派发（默认 dry-run，仅 confirm===true 时真实入队）
      if (pathname === '/api/dispatch') {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权派发任务' });
        }
        const body = await readJsonBody(req);
        if (body.confirm !== true) {
          const validated = validateTaskCreateRequest(principal, body);
          if (!validated.ok) return sendJson(res, validated.code || 400, { ok: false, error: validated.error });
          const preview = queue.previewDispatch(validated.enforcedBody);
          if (!preview.ok) return sendJson(res, preview.code || 400, { ok: false, error: preview.error });
          return sendJson(res, 200, preview);
        }
        const created = createEnforcedTask(principal, body);
        if (!created.ok) return sendJson(res, created.code || 400, { ok: false, error: created.error });
        return sendJson(res, 201, {
          ok: true,
          dryRun: false,
          dispatched: true,
          task: sanitizeTask(created.task)
        });
      }

      // 画面监测：截图上报（仅 executor）、列表与单图读取（仅 member/admin，按工作区隔离）
      if (pathname === '/api/screenshots') {
        if (method === 'POST') {
          if (!isExecutor) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: 仅 executor 角色可上报画面截图' });
          }
          const hdrExec = req.headers && req.headers['x-executor-id']
            ? String(req.headers['x-executor-id']).trim()
            : '';
          if (hdrExec && hdrExec !== principal.memberId) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: X-Executor-Id 与令牌身份不一致' });
          }
          const contentType = String((req.headers && req.headers['content-type']) || '').split(';')[0].trim().toLowerCase();
          if (contentType && contentType !== 'image/jpeg' && contentType !== 'image/jpg' && contentType !== 'application/octet-stream') {
            return sendJson(res, 400, { ok: false, error: 'Content-Type 必须为 image/jpeg' });
          }
          const buf = await readBinaryBody(req, screenMonitor.maxBytes);
          const ingested = await screenMonitor.ingest({
            executorId: principal.memberId,
            workspace: principal.workspace,
            jpegBuffer: buf,
            taskId: req.headers && req.headers['x-task-id'],
            captureTarget: req.headers && req.headers['x-capture-target'],
            capturedAt: req.headers && req.headers['x-captured-at']
          });
          if (!ingested.ok) {
            return sendJson(res, ingested.code || 400, { ok: false, error: ingested.error });
          }
          return sendJson(res, 201, ingested);
        }
        if (method === 'GET') {
          if (isExecutor) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权读取画面监测列表' });
          }
          const q = url.searchParams;
          const idCheck = checkQueryIdentity(principal, q);
          if (!idCheck.ok) return sendJson(res, idCheck.status || 403, { ok: false, error: idCheck.error });
          const reqWs = q.get('workspace') ? parseWorkspaceStrict(q.get('workspace')) : '';
          const executorsList = screenMonitor.listExecutors({
            executorId: q.get('executorId') || '',
            predicate: rec => {
              if (!canViewTask(principal, { workspace: rec.workspace })) return false;
              if (reqWs && rec.workspace !== reqWs) return false;
              return true;
            }
          });
          return sendJson(res, 200, Object.assign({ ok: true }, screenMonitor.getStatus(), { executors: executorsList }));
        }
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      }

      const screenMatch = /^\/api\/screenshots\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (screenMatch) {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权查看画面截图' });
        }
        const execId = decodeSegment(screenMatch[1]);
        const imgId = decodeSegment(screenMatch[2]);
        const imgRes = screenMonitor.getImage({
          executorId: execId,
          imageId: imgId,
          predicate: rec => canViewTask(principal, { workspace: rec.workspace })
        });
        if (!imgRes.ok) {
          return sendJson(res, imgRes.code || 404, { ok: false, error: imgRes.error });
        }
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': imgRes.buffer.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'X-Screenshot-Id': imgRes.meta.id,
          'X-Screenshot-Sha256': imgRes.meta.sha256,
          'X-Screenshot-Uploaded-At': String(imgRes.meta.uploadedAt),
          'X-Executor-Id': imgRes.meta.executorId,
          'X-Workspace': imgRes.meta.workspace
        });
        res.end(imgRes.buffer);
        return;
      }

      // 调度模式开关（observe / auto）
      if (pathname === '/api/dispatch-mode') {
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权访问调度模式接口' });
        }
        if (method === 'GET') {
          const resp = {
            ok: true,
            mode: queue.dispatchMode,
            allowlisted: isCreatorAllowlisted({
              createdBy: principal.memberId,
              allowAutoDispatch: principal.allowAutoDispatch,
              allowlist: queue.allowlist
            }),
            allowlistWildcard: queue.allowlist.wildcard === true,
            allowlistCount: queue.allowlist.members.size
          };
          if (isAdmin) resp.allowlist = Array.from(queue.allowlist.members);
          return sendJson(res, 200, resp);
        }
        if (method === 'POST') {
          if (!isAdmin) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: 仅 admin 可切换调度模式' });
          }
          const body = await readJsonBody(req);
          const switched = queue.setDispatchMode(body.mode, {
            releaseObserved: body.releaseObserved === true,
            by: principal.memberId
          });
          if (!switched.ok) return sendJson(res, switched.code || 400, { ok: false, error: switched.error });
          return sendJson(res, 200, switched);
        }
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      }

      // Watchdog 告警列表与确认（executor 禁止，按工作区过滤）
      if (pathname === '/api/alerts') {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权查看 Watchdog 告警' });
        }
        const q = url.searchParams;
        const alerts = queue.listAlerts({
          status: q.get('status') || '',
          taskId: q.get('taskId') || '',
          predicate: a => canViewTask(principal, { workspace: a.workspace })
        });
        return sendJson(res, 200, {
          ok: true,
          alerts,
          openCount: queue.watchdog.countOpen(a => canViewTask(principal, { workspace: a.workspace }))
        });
      }

      const alertAckMatch = /^\/api\/alerts\/([^/]+)\/ack$/.exec(pathname);
      if (alertAckMatch) {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权确认告警' });
        }
        const alertId = decodeSegment(alertAckMatch[1]);
        const existingAlert = queue.watchdog.get(alertId);
        if (!existingAlert) return sendJson(res, 404, { ok: false, error: `告警不存在：${alertId}` });
        if (!canViewTask(principal, { workspace: existingAlert.workspace })) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 无权操作其他工作区的告警' });
        }
        const body = await readJsonBody(req);
        const acked = queue.acknowledgeAlert(alertId, {
          acknowledgedBy: principal.memberId,
          note: body.note || ''
        });
        if (!acked.ok) return sendJson(res, acked.code || 409, { ok: false, error: acked.error });
        return sendJson(res, 200, acked);
      }

      // 独立日志清理接口（算存分离，仅 admin）
      if (pathname === '/api/logs/prune') {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (!isAdmin) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 仅 admin 可清理执行日志' });
        }
        const body = await readJsonBody(req);
        const pruned = queue.pruneLogs({
          beforeTs: body.beforeTs,
          maxAgeDays: body.maxAgeDays,
          taskId: body.taskId,
          clearAll: body.clearAll === true
        });
        return sendJson(res, 200, Object.assign({ ok: true }, pruned));
      }

      // 本月用量聚合（executor 禁止）
      if (pathname === '/api/usage') {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权访问用量接口' });
        }
        const usage = queue.monthlyUsage(visiblePredicate);
        return sendJson(res, 200, Object.assign({ ok: true, serverTime: Date.now() }, usage));
      }

      // 创建任务 / 列表（executor 禁止）
      if (pathname === '/api/tasks') {
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌仅允许执行器动作' });
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          if (body.dryRun === true) {
            const validated = validateTaskCreateRequest(principal, body);
            if (!validated.ok) return sendJson(res, validated.code || 400, { ok: false, error: validated.error });
            const preview = queue.previewDispatch(validated.enforcedBody);
            if (!preview.ok) return sendJson(res, preview.code || 400, { ok: false, error: preview.error });
            return sendJson(res, 200, preview);
          }
          const created = createEnforcedTask(principal, body);
          if (!created.ok) return sendJson(res, created.code || 400, { ok: false, error: created.error });
          return sendJson(res, 201, { ok: true, task: sanitizeTask(created.task) });
        }
        if (method === 'GET') {
          const q = url.searchParams;
          const idCheck = checkQueryIdentity(principal, q);
          if (!idCheck.ok) return sendJson(res, idCheck.status || 403, { ok: false, error: idCheck.error });
          const rawLimit = q.get('limit');
          const limit = rawLimit !== null && rawLimit !== ''
            ? Math.max(1, Math.min(500, Math.floor(Number(rawLimit) || 100)))
            : 100;
          const rawOffset = q.get('offset');
          const offset = rawOffset !== null && rawOffset !== ''
            ? Math.max(0, Math.floor(Number(rawOffset) || 0))
            : 0;
          const includeDetail = q.get('detail') === '1' || q.get('detail') === 'true';
          const filter = {
            status: q.get('status') || '',
            workspace: q.get('workspace') || '',
            tier: q.get('tier') || '',
            workerId: q.get('workerId') || '',
            owner: q.get('owner') || '',
            predicate: visiblePredicate
          };
          const all = queue.list(filter);
          const total = all.length;
          const page = all.slice(offset, offset + limit).map(t => sanitizeTask(t, { summary: !includeDetail }));
          return sendJson(res, 200, {
            ok: true,
            tasks: page,
            total,
            limit,
            offset,
            hasMore: offset + page.length < total,
            counts: queue.stats(visiblePredicate)
          });
        }
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      }

      // 领取队首任务（仅 executor 或 admin）
      if (pathname === '/api/tasks/claim') {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (!isExecutor && !isAdmin) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 仅 executor 或 admin 令牌可领取任务' });
        }
        const body = await readJsonBody(req);
        const widCheck = resolveBoundWorkerId(principal, body);
        if (!widCheck.ok) return sendJson(res, 403, { ok: false, error: widCheck.error });

        let reqWs = '';
        if (body.workspace !== undefined && body.workspace !== null && String(body.workspace).trim() !== '') {
          const parsedWs = parseWorkspaceStrict(body.workspace);
          if (!parsedWs) return sendJson(res, 400, { ok: false, error: 'workspace 参数无效' });
          if (isExecutor && parsedWs !== principal.workspace && parsedWs !== 'shared') {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 仅可领取所属工作区或 shared 任务' });
          }
          reqWs = parsedWs;
        }
        const claimed = queue.claim({
          workerId: widCheck.workerId,
          leaseMs: body.leaseMs,
          workspace: reqWs || undefined,
          owner: body.owner,
          predicate: visiblePredicate
        });
        if (!claimed.ok) return sendJson(res, claimed.code || 409, { ok: false, error: claimed.error });
        return sendJson(res, 200, { ok: true, task: claimed.task });
      }

      // 人工批准待确认任务（仅 admin）
      const approveMatch = /^\/api\/tasks\/([^/]+)\/approve$/.exec(pathname);
      if (approveMatch) {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (!isAdmin) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 仅 admin 可批准任务派发' });
        }
        const id = decodeSegment(approveMatch[1]);
        const body = await readJsonBody(req);
        const approved = queue.approveTask(id, {
          approvedBy: principal.memberId,
          forceActionable: body.forceActionable === true
        });
        if (!approved.ok) return sendJson(res, approved.code || 409, { ok: false, error: approved.error });
        return sendJson(res, 200, { ok: true, task: sanitizeTask(approved.task) });
      }

      // 人工复核确认 done_unverified 任务（approve -> verified / reject -> pending；executor 禁止）
      const verifyMatch = /^\/api\/tasks\/([^/]+)\/verify$/.exec(pathname);
      if (verifyMatch) {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权复核任务' });
        }
        const id = decodeSegment(verifyMatch[1]);
        const existing = queue.get(id);
        if (!existing) return sendJson(res, 404, { ok: false, error: `任务不存在：${id}` });
        if (!canViewTask(principal, existing)) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 无权复核其他工作区的任务' });
        }
        const body = await readJsonBody(req);
        const verified = queue.verify(id, {
          verdict: body.verdict || 'approve',
          verifiedBy: principal.memberId,
          note: body.note || ''
        });
        if (!verified.ok) return sendJson(res, verified.code || 409, { ok: false, error: verified.error });
        return sendJson(res, 200, { ok: true, task: sanitizeTask(verified.task) });
      }

      // 独立读取任务执行日志（算存分离，executor 禁止）
      const logsMatch = /^\/api\/tasks\/([^/]+)\/logs$/.exec(pathname);
      if (logsMatch) {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权读取任务日志' });
        }
        const id = decodeSegment(logsMatch[1]);
        const existing = queue.get(id);
        if (!existing) return sendJson(res, 404, { ok: false, error: `任务不存在：${id}` });
        if (!canViewTask(principal, existing)) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 无权读取其他工作区的任务日志' });
        }
        return sendJson(res, 200, { ok: true, taskId: id, logs: queue.getTaskLogs(id) });
      }

      // 单任务动作
      const actionMatch = /^\/api\/tasks\/([^/]+)\/(claim|start|heartbeat|result|cancel|release)$/.exec(pathname);
      if (actionMatch) {
        if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        const action = actionMatch[2];
        if (action === 'cancel') {
          if (isExecutor) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权取消任务' });
          }
        } else {
          if (!isExecutor && !isAdmin) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden: 仅 executor 或 admin 令牌可执行该动作' });
          }
        }
        const id = decodeSegment(actionMatch[1]);
        const existing = queue.get(id);
        if (!existing) return sendJson(res, 404, { ok: false, error: `任务不存在：${id}` });
        if (!canViewTask(principal, existing)) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 无权操作其他工作区的任务' });
        }
        if (action === 'cancel' && !isAdmin && existing.createdBy !== principal.memberId) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: 仅任务创建者或 admin 可取消该任务' });
        }
        const body = await readJsonBody(req);
        let r = null;
        if (action === 'cancel') {
          r = queue.cancel(id, body);
        } else {
          const widCheck = resolveBoundWorkerId(principal, body);
          if (!widCheck.ok) return sendJson(res, 403, { ok: false, error: widCheck.error });
          const boundBody = Object.assign({}, body, { workerId: widCheck.workerId });
          if (action === 'claim') {
            r = queue.claim({ taskId: id, workerId: widCheck.workerId, leaseMs: body.leaseMs });
          } else if (action === 'start') {
            r = queue.start(id, boundBody);
          } else if (action === 'heartbeat') {
            r = queue.renewLease(id, boundBody);
          } else if (action === 'result') {
            r = queue.complete(id, Object.assign({}, boundBody, { abnormalExit: body.abnormalExit === true }));
          } else if (action === 'release') {
            r = queue.release(id, boundBody);
          }
        }
        if (!r || !r.ok) {
          return sendJson(res, (r && r.code) || 409, { ok: false, error: (r && r.error) || '操作失败' });
        }
        // leaseToken 仅允许出现在 claim 响应中
        return sendJson(res, 200, { ok: true, task: action === 'claim' ? r.task : sanitizeTask(r.task) });
      }

      // 查看单任务（executor 禁止）
      const itemMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
      if (itemMatch) {
        if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
        if (isExecutor) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: executor 令牌无权查询任务详情' });
        }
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

  server.headersTimeout = Number.isFinite(Number(o.headersTimeout)) ? Number(o.headersTimeout) : 15000;
  server.requestTimeout = Number.isFinite(Number(o.requestTimeout)) ? Number(o.requestTimeout) : 30000;
  server.maxConnections = Number.isFinite(Number(o.maxConnections)) ? Number(o.maxConnections) : 100;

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
    try {
      if (queue.watchdog.enabled === true) {
        queue.reclaimExpired();
      }
      queue.pruneExpiredTerminal();
      generalLimiter.prune();
      authFailLimiter.prune();
    } catch (e) { /* 定时回收异常不杀进程 */ }
  }, sweepMs);
  if (sweepTimer.unref) sweepTimer.unref();

  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(sweepTimer);
    try { queue.close(); } catch (e) { /* ignore */ }
    await new Promise(resolve => {
      try { server.close(() => resolve()); } catch (e) { resolve(); }
      const t = setTimeout(resolve, 1000);
      if (t.unref) t.unref();
    });
  }

  return {
    server,
    queue,
    screenMonitor,
    oauth,
    host,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    dataDir,
    queueFile,
    logFile: queue.logStore.file,
    alertsFile: queue.watchdog.file,
    dispatchMode: queue.dispatchMode,
    principalCount: tokenEntries.length,
    hasLegacyAdminToken,
    close
  };
}

module.exports = { createCloudServer, sanitizeTask, MAX_BODY_BYTES, TokenBucketLimiter, clientIp };

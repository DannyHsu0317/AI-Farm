// AI Farm Cloud Server · MCP Streamable HTTP Endpoint (/mcp)
//
// Specification compliance:
//   - Streamable HTTP transport (POST /mcp; GET -> 405; DELETE -> 204)
//   - JSON-RPC 2.0 (initialize, notifications/initialized, ping, tools/list, tools/call)
//   - Protocol version negotiation (MCP-Protocol-Version header)
//   - OAuth 2.1 Bearer access tokens ONLY (no tokens in URLs, executor tokens rejected)
//   - Reuses existing workspace isolation, guardrails, and creator-only cancellation rules
//   - Audit logs record metadata only (never tokens or full task payload/result text)
'use strict';

const crypto = require('crypto');

const { canAccessWorkspace } = require('../core/workspaces');
const { parseWorkspaceStrict } = require('./queue');

const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05']);
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
const MAX_LIST_LIMIT = 100;
const DEFAULT_LIST_LIMIT = 20;
const MAX_RESULT_SUMMARY_CHARS = 1000;
const MAX_ERROR_SUMMARY_CHARS = 500;

const MCP_TOOLS = Object.freeze([
  {
    name: 'farm_health',
    description: 'Check AI Farm cloud queue health, uptime, authenticated identity scope, and visible task counts.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'farm_create_task',
    description: 'Create a new task in the AI Farm cloud queue under existing workspace and guardrail enforcement.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 256, description: 'Short task title.' },
        workspace: { type: 'string', enum: ['engineering', 'accounting', 'shared'], description: 'Target workspace (members are restricted to their assigned workspace).' },
        tier: { type: 'string', enum: ['cheap', 'main', 'review'], description: 'Model routing tier (review requires admin role).' },
        priority: { type: 'integer', minimum: 1, maximum: 10, description: 'Task priority from 1 (lowest) to 10 (highest).' },
        important: { type: 'boolean', description: 'Flag task as important.' },
        templateId: { type: 'string', description: 'Optional built-in task template ID.' },
        prompt: { type: 'string', description: 'Full task prompt text (unified with description and instructions).' },
        description: { type: 'string', description: 'Full task description text (unified with prompt and instructions).' },
        instructions: { type: 'string', description: 'Detailed execution instructions (unified with prompt and description).' },
        payload: { type: 'object', description: 'Optional JSON payload for the task.' }
      },
      required: ['title'],
      additionalProperties: false
    }
  },
  {
    name: 'farm_list_tasks',
    description: 'List tasks visible to the authenticated identity with optional filters and pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'claimed', 'running', 'done_unverified', 'verified', 'done', 'failed', 'cancelled'], description: 'Filter by task status.' },
        workspace: { type: 'string', enum: ['engineering', 'accounting', 'shared'], description: 'Filter by workspace.' },
        tier: { type: 'string', enum: ['cheap', 'main', 'review'], description: 'Filter by model tier.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum tasks to return (default 20, max 100).' },
        offset: { type: 'integer', minimum: 0, description: 'Zero-based pagination offset.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'farm_get_task',
    description: 'Fetch a single visible task status and truncated result summary (excludes lease credentials and raw payload).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1, description: 'Task identifier such as Q-0001.' }
      },
      required: ['taskId'],
      additionalProperties: false
    }
  },
  {
    name: 'farm_cancel_task',
    description: 'Cancel a task created by the authenticated identity.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1, description: 'Task identifier to cancel.' },
        reason: { type: 'string', maxLength: 200, description: 'Optional cancellation reason.' }
      },
      required: ['taskId'],
      additionalProperties: false
    }
  }
]);

const TOOL_NAMES = new Set(MCP_TOOLS.map(t => t.name));

function truncateText(value, maxChars) {
  if (value === undefined || value === null) return { text: '', truncated: false };
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  if (str.length <= maxChars) return { text: str, truncated: false };
  return { text: str.slice(0, maxChars) + '...(truncated)', truncated: true };
}

function summarizeTask(task) {
  return {
    id: task.id,
    title: task.title,
    workspace: task.workspace || 'shared',
    status: task.status,
    priority: task.priority,
    tier: task.tier,
    important: task.important === true,
    owner: task.owner || '',
    createdBy: task.createdBy || '',
    templateId: task.templateId || '',
    attempts: task.attempts || 0,
    createdAt: task.createdAt || null,
    updatedAt: task.updatedAt || null,
    finishedAt: task.finishedAt || null,
    verifiedAt: task.verifiedAt || null,
    verifiedBy: task.verifiedBy || ''
  };
}

function wantsSseOnly(req) {
  const accept = String((req && req.headers && req.headers.accept) || '').toLowerCase();
  return accept.includes('text/event-stream') && !accept.includes('application/json');
}

function sendRpc(res, req, status, payload, extraHeaders) {
  if (res.headersSent || res.writableEnded) return;
  const headers = Object.assign({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'MCP-Protocol-Version': LATEST_PROTOCOL_VERSION
  }, extraHeaders || {});

  if (wantsSseOnly(req) && payload !== undefined) {
    const body = Buffer.from(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, 'utf8');
    headers['Content-Type'] = 'text/event-stream; charset=utf-8';
    headers['Content-Length'] = body.length;
    res.writeHead(status, headers);
    res.end(body);
    return;
  }

  if (payload === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }

  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  headers['Content-Type'] = 'application/json; charset=utf-8';
  headers['Content-Length'] = body.length;
  res.writeHead(status, headers);
  res.end(body);
}

function rpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id !== undefined ? id : null, error: err };
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function toolResponse(obj, isError) {
  return {
    content: [{ type: 'text', text: JSON.stringify(obj) }],
    structuredContent: obj,
    isError: Boolean(isError)
  };
}

function createMcpHandler(deps) {
  const {
    queue,
    oauth,
    startedAt,
    canViewTask,
    createEnforcedTask,
    onMcpLog,
    serverVersion = '1.10.0'
  } = deps;

  const sessions = new Set();

  function logEvent(meta) {
    if (typeof onMcpLog !== 'function') return;
    // Strict audit sanitization: metadata only, never tokens or task content
    try {
      onMcpLog({
        at: Date.now(),
        method: String(meta.method || ''),
        toolName: String(meta.toolName || ''),
        memberId: String(meta.memberId || ''),
        workspace: String(meta.workspace || ''),
        ok: meta.ok === true,
        errorCode: meta.errorCode !== undefined ? meta.errorCode : null
      });
    } catch (e) { /* logging error must not break requests */ }
  }

  function callTool(principal, name, rawArgs) {
    const args = (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) ? rawArgs : {};
    const visiblePredicate = task => canViewTask(principal, task);

    if (name === 'farm_health') {
      return {
        isError: false,
        payload: {
          status: 'ok',
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          memberId: principal.memberId,
          accessRole: principal.accessRole,
          workspace: principal.workspace,
          queue: queue.stats(visiblePredicate)
        }
      };
    }

    if (name === 'farm_create_task') {
      if (typeof args.title !== 'string' || !args.title.trim()) {
        return { isError: true, payload: { error: 'title is required and must be a non-empty string' } };
      }
      const created = createEnforcedTask(principal, args);
      if (!created.ok) {
        return { isError: true, payload: { error: created.error, statusCode: created.code || 400 } };
      }
      return { isError: false, payload: { ok: true, task: summarizeTask(created.task) } };
    }

    if (name === 'farm_list_tasks') {
      let wsFilter = '';
      if (args.workspace !== undefined && args.workspace !== null && String(args.workspace).trim() !== '') {
        const parsedWs = parseWorkspaceStrict(args.workspace);
        if (!parsedWs) return { isError: true, payload: { error: 'Invalid workspace value' } };
        if (principal.accessRole !== 'admin' && !canAccessWorkspace(principal, parsedWs)) {
          return { isError: true, payload: { error: 'Forbidden: cannot access requested workspace', statusCode: 403 } };
        }
        wsFilter = parsedWs;
      }
      const rawLimit = args.limit !== undefined ? Number(args.limit) : DEFAULT_LIST_LIMIT;
      const limit = Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(MAX_LIST_LIMIT, Math.floor(rawLimit)))
        : DEFAULT_LIST_LIMIT;
      const rawOffset = args.offset !== undefined ? Number(args.offset) : 0;
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;

      const all = queue.list({
        status: args.status || '',
        workspace: wsFilter,
        tier: args.tier || '',
        predicate: visiblePredicate
      });
      const page = all.slice(offset, offset + limit).map(summarizeTask);
      return {
        isError: false,
        payload: {
          tasks: page,
          total: all.length,
          limit,
          offset,
          hasMore: offset + page.length < all.length
        }
      };
    }

    if (name === 'farm_get_task') {
      const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : '';
      if (!taskId) return { isError: true, payload: { error: 'taskId is required' } };
      const task = queue.get(taskId);
      if (!task) return { isError: true, payload: { error: `Task not found: ${taskId}`, statusCode: 404 } };
      if (!canViewTask(principal, task)) {
        return { isError: true, payload: { error: 'Forbidden: cannot access tasks in another workspace', statusCode: 403 } };
      }
      const resTrunc = truncateText(task.result, MAX_RESULT_SUMMARY_CHARS);
      const errTrunc = truncateText(task.error, MAX_ERROR_SUMMARY_CHARS);
      return {
        isError: false,
        payload: Object.assign(summarizeTask(task), {
          resultSummary: resTrunc.text,
          resultTruncated: resTrunc.truncated,
          error: errTrunc.text,
          errorTruncated: errTrunc.truncated
        })
      };
    }

    if (name === 'farm_cancel_task') {
      const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : '';
      if (!taskId) return { isError: true, payload: { error: 'taskId is required' } };
      const existing = queue.get(taskId);
      if (!existing) return { isError: true, payload: { error: `Task not found: ${taskId}`, statusCode: 404 } };
      if (!canViewTask(principal, existing)) {
        return { isError: true, payload: { error: 'Forbidden: cannot access tasks in another workspace', statusCode: 403 } };
      }
      // Strictly creator-only on MCP bridge
      if (existing.createdBy !== principal.memberId) {
        return {
          isError: true,
          payload: { error: 'Forbidden: MCP farm_cancel_task can only cancel tasks created by the authenticated member', statusCode: 403 }
        };
      }
      const reason = typeof args.reason === 'string' ? args.reason.slice(0, 200) : 'cancelled_via_mcp';
      const cancelled = queue.cancel(taskId, { reason });
      if (!cancelled.ok) {
        return { isError: true, payload: { error: cancelled.error, statusCode: cancelled.code || 409 } };
      }
      return { isError: false, payload: { ok: true, task: summarizeTask(cancelled.task) } };
    }

    return { isError: true, payload: { error: `Unknown tool: ${name}` } };
  }

  return async function handleMcp(req, res, url, readJsonBody) {
    const method = String(req.method || 'GET').toUpperCase();
    const auth = oauth.authenticateAccessToken(req, url);
    if (!auth.ok) {
      const headers = auth.wwwAuthenticate ? { 'WWW-Authenticate': auth.wwwAuthenticate } : undefined;
      sendRpc(res, req, auth.status || 401, { ok: false, error: auth.error }, headers);
      return;
    }
    const principal = auth.principal;

    if (method === 'DELETE') {
      const sid = String(req.headers['mcp-session-id'] || '').trim();
      if (sid) sessions.delete(sid);
      sendRpc(res, req, 204, undefined);
      return;
    }

    if (method !== 'POST') {
      sendRpc(res, req, 405, { ok: false, error: 'Method Not Allowed' }, { Allow: 'POST, DELETE' });
      return;
    }

    let msg;
    try {
      msg = await readJsonBody(req);
    } catch (err) {
      const code = Number.isFinite(err && err.status) ? err.status : 400;
      if (code === 413 || code === 503) {
        sendRpc(res, req, code, rpcError(null, -32600, err.message));
        return;
      }
      sendRpc(res, req, 400, rpcError(null, -32700, 'Parse error: invalid JSON'));
      return;
    }

    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method) {
      sendRpc(res, req, 400, rpcError(msg && msg.id, -32600, 'Invalid Request: expected JSON-RPC 2.0 object with method'));
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
    const rpcMethod = msg.method;
    const params = (msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)) ? msg.params : {};

    // Notifications carry no id and receive 202 Accepted
    if (!hasId) {
      logEvent({ method: rpcMethod, memberId: principal.memberId, workspace: principal.workspace, ok: true });
      sendRpc(res, req, 202, undefined);
      return;
    }

    if (rpcMethod === 'initialize') {
      const reqVer = typeof params.protocolVersion === 'string' ? params.protocolVersion.trim() : '';
      const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(reqVer) ? reqVer : LATEST_PROTOCOL_VERSION;
      const sessionId = 'mcp_sess_' + crypto.randomBytes(16).toString('hex');
      if (sessions.size >= 1000) sessions.clear();
      sessions.add(sessionId);
      logEvent({ method: rpcMethod, memberId: principal.memberId, workspace: principal.workspace, ok: true });
      sendRpc(res, req, 200, rpcResult(msg.id, {
        protocolVersion: negotiated,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'ai-farm-mcp', version: serverVersion }
      }), {
        'MCP-Protocol-Version': negotiated,
        'Mcp-Session-Id': sessionId
      });
      return;
    }

    if (rpcMethod === 'ping') {
      logEvent({ method: rpcMethod, memberId: principal.memberId, workspace: principal.workspace, ok: true });
      sendRpc(res, req, 200, rpcResult(msg.id, {}));
      return;
    }

    if (rpcMethod === 'tools/list') {
      logEvent({ method: rpcMethod, memberId: principal.memberId, workspace: principal.workspace, ok: true });
      sendRpc(res, req, 200, rpcResult(msg.id, { tools: MCP_TOOLS }));
      return;
    }

    if (rpcMethod === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name.trim() : '';
      if (!toolName || !TOOL_NAMES.has(toolName)) {
        logEvent({ method: rpcMethod, toolName, memberId: principal.memberId, workspace: principal.workspace, ok: false, errorCode: -32602 });
        sendRpc(res, req, 200, rpcError(msg.id, -32602, `Invalid params: unknown tool "${toolName}"`));
        return;
      }
      const outcome = callTool(principal, toolName, params.arguments);
      logEvent({
        method: rpcMethod,
        toolName,
        memberId: principal.memberId,
        workspace: principal.workspace,
        ok: !outcome.isError,
        errorCode: outcome.isError ? (outcome.payload.statusCode || 'tool_error') : null
      });
      sendRpc(res, req, 200, rpcResult(msg.id, toolResponse(outcome.payload, outcome.isError)));
      return;
    }

    logEvent({ method: rpcMethod, memberId: principal.memberId, workspace: principal.workspace, ok: false, errorCode: -32601 });
    sendRpc(res, req, 200, rpcError(msg.id, -32601, `Method not found: ${rpcMethod}`));
  };
}

module.exports = {
  SUPPORTED_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  MCP_TOOLS,
  createMcpHandler
};

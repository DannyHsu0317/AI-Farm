// AI Farm Cloud Server · MCP Streamable HTTP & OAuth 2.1 (PKCE S256) 单元测试
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { createCloudServer } = require('../src/server/server');
const { sha256Base64Url, MAX_STATE_LENGTH, extractRawQueryParam, buildRedirectWithRawState, matchesRegisteredRedirectUri } = require('../src/server/oauth');
const { SUPPORTED_PROTOCOL_VERSIONS, MCP_TOOLS } = require('../src/server/mcp');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  OK  ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''));
  }
}

function httpReq(url, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const headers = Object.assign({}, o.headers || {});
    let body = '';
    if (o.form) {
      body = new URLSearchParams(o.form).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (o.rawBody !== undefined) {
      body = String(o.rawBody);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    } else if (o.body !== undefined) {
      body = JSON.stringify(o.body);
      headers['Content-Type'] = 'application/json';
    }
    if (body) headers['Content-Length'] = Buffer.byteLength(body);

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
        try { json = JSON.parse(text); } catch (e) { /* keep null */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function extractCsrf(html) {
  const m = /name="csrf_token"\s+value="([^"]+)"/.exec(String(html || ''));
  return m ? m[1] : '';
}

function makePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = sha256Base64Url(verifier);
  return { verifier, challenge };
}

async function authorizeAndGetToken(base, { clientId, redirectUri, memberToken, state, verifierOverride }) {
  const pkce = makePkce();
  const authUrl = new URL(base + '/oauth/authorize');
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('code_challenge', pkce.challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state || 'st-1');

  const formRes = await httpReq(authUrl.toString());
  const csrf = extractCsrf(formRes.text);
  if (!csrf) return { step: 'authorize_get', formRes, pkce };

  const postRes = await httpReq(base + '/oauth/authorize', {
    method: 'POST',
    form: {
      csrf_token: csrf,
      member_token: memberToken,
      decision: 'approve'
    }
  });
  if (postRes.status !== 302) return { step: 'authorize_post', postRes, pkce };

  const loc = new URL(postRes.headers.location);
  const code = loc.searchParams.get('code');
  const retState = loc.searchParams.get('state');
  const tokRes = await httpReq(base + '/oauth/token', {
    method: 'POST',
    form: {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifierOverride !== undefined ? verifierOverride : pkce.verifier
    }
  });
  return { step: 'token', code, retState, tokRes, pkce, formRes };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-mcp-test-'));
  const admTok = 'mcp-adm-' + crypto.randomBytes(18).toString('hex');
  const engATok = 'mcp-ea1-' + crypto.randomBytes(18).toString('hex');
  const engBTok = 'mcp-eb1-' + crypto.randomBytes(18).toString('hex');
  const accTok = 'mcp-acc-' + crypto.randomBytes(18).toString('hex');
  const execTok = 'mcp-exe-' + crypto.randomBytes(18).toString('hex');
  const memberTokens = {
    [admTok]: { memberId: 'admin', accessRole: 'admin', workspace: 'shared' },
    [engATok]: { memberId: 'eng-a', accessRole: 'member', workspace: 'engineering' },
    [engBTok]: { memberId: 'eng-b', accessRole: 'member', workspace: 'engineering' },
    [accTok]: { memberId: 'acc-a', accessRole: 'member', workspace: 'accounting' },
    [execTok]: { memberId: 'win-eng-01', accessRole: 'executor', workspace: 'engineering' }
  };

  let clock = Date.now();
  const auditLogs = [];
  let srv = null;

  try {
    srv = await createCloudServer({
      memberTokens,
      dataDir: tmpDir,
      host: '127.0.0.1',
      port: 0,
      dispatchMode: 'auto',
      autoDispatchAllowlist: '*',
      mcpTokenTtlSec: 120,
      onMcpLog: entry => auditLogs.push(entry),
      now: () => clock,
      sweepMs: 60000
    });
    const base = srv.url;
    const redirectUri = 'http://127.0.0.1:19999/oauth/callback';

    console.log('--- 1. 未鉴权与 URL 塞 token 拒绝 ---');
    const unauth = await httpReq(base + '/mcp', {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: 'ping' }
    });
    ok('未鉴权 POST /mcp 返回 401 且带 resource_metadata WWW-Authenticate',
      unauth.status === 401 && /resource_metadata=/.test(String(unauth.headers['www-authenticate'] || '')),
      { status: unauth.status, header: unauth.headers['www-authenticate'] });

    const urlTokMcp = await httpReq(base + '/mcp?token=' + engATok, {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: 'ping' }
    });
    const urlTokMcp2 = await httpReq(base + '/mcp?access_token=' + engATok, {
      method: 'POST',
      body: { jsonrpc: '2.0', id: 1, method: 'ping' }
    });
    const urlTokAuth = await httpReq(base + '/oauth/authorize?token=' + engATok);
    ok('URL query 携带 token/access_token 一律拒绝（400）',
      urlTokMcp.status === 400 && urlTokMcp2.status === 400 && urlTokAuth.status === 400);

    console.log('\n--- 2. OAuth 2.1 元数据与动态客户端注册 ---');
    const asMeta = await httpReq(base + '/.well-known/oauth-authorization-server');
    const prMeta = await httpReq(base + '/.well-known/oauth-protected-resource');
    ok('OAuth 发现端点返回 S256 与完整端点元数据',
      asMeta.status === 200 &&
      asMeta.json.code_challenge_methods_supported.join(',') === 'S256' &&
      asMeta.json.authorization_endpoint.endsWith('/oauth/authorize') &&
      asMeta.json.token_endpoint.endsWith('/oauth/token') &&
      asMeta.json.registration_endpoint.endsWith('/oauth/register') &&
      prMeta.status === 200 &&
      prMeta.json.resource.endsWith('/mcp'),
      { as: asMeta.json, pr: prMeta.json });

    const badRegHttp = await httpReq(base + '/oauth/register', {
      method: 'POST',
      body: { client_name: 'Bad', redirect_uris: ['http://evil.example.com/cb'] }
    });
    const badRegFrag = await httpReq(base + '/oauth/register', {
      method: 'POST',
      body: { client_name: 'Bad2', redirect_uris: ['https://example.com/cb#frag'] }
    });
    const goodReg = await httpReq(base + '/oauth/register', {
      method: 'POST',
      body: { client_name: 'Test MCP Client', redirect_uris: [redirectUri] }
    });
    ok('动态客户端注册允许回环 http 并拒绝远程 http 与 fragment URI',
      badRegHttp.status === 400 && badRegFrag.status === 400 &&
      goodReg.status === 201 && !!goodReg.json.client_id);
    const clientId = goodReg.json.client_id;

    console.log('\n--- 3. 授权码 + PKCE（S256）与 executor 拦截 ---');
    const plainPkce = await httpReq(
      `${base}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=abc&code_challenge_method=plain`
    );
    ok('拒绝非 S256 的 PKCE plain 请求（400）', plainPkce.status === 400);

    const execAuth = await authorizeAndGetToken(base, { clientId, redirectUri, memberToken: execTok });
    ok('executor 令牌禁止经 OAuth 授权访问 MCP（403）',
      execAuth.step === 'authorize_post' && execAuth.postRes.status === 403);

    const badTokAuth = await authorizeAndGetToken(base, { clientId, redirectUri, memberToken: 'wrong-token-value' });
    ok('错误 member 令牌授权返回 401 且不回显令牌',
      badTokAuth.step === 'authorize_post' && badTokAuth.postRes.status === 401 &&
      !badTokAuth.postRes.text.includes('wrong-token-value'));

    // PKCE 错误拒绝 + 授权码一次性作废
    const wrongPkce = await authorizeAndGetToken(base, {
      clientId, redirectUri, memberToken: engATok,
      verifierOverride: 'wrong-verifier-' + 'x'.repeat(35)
    });
    const replay = await httpReq(base + '/oauth/token', {
      method: 'POST',
      form: {
        grant_type: 'authorization_code',
        code: wrongPkce.code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: wrongPkce.pkce.verifier
      }
    });
    ok('PKCE code_verifier 错误拒绝（400 invalid_grant）且授权码立即作废防重放',
      wrongPkce.tokRes.status === 400 &&
      wrongPkce.tokRes.json.error === 'invalid_grant' &&
      replay.status === 400 &&
      replay.json.error === 'invalid_grant',
      { first: wrongPkce.tokRes.json, replay: replay.json });

    // 正常签发短期 token
    const engAAuth = await authorizeAndGetToken(base, { clientId, redirectUri, memberToken: engATok, state: 'state-a' });
    const engBAuth = await authorizeAndGetToken(base, { clientId, redirectUri, memberToken: engBTok });
    const accAuth = await authorizeAndGetToken(base, { clientId, redirectUri, memberToken: accTok });
    const admAuth = await authorizeAndGetToken(base, { clientId, redirectUri, memberToken: admTok });
    ok('授权码 + 正确 PKCE S256 签发短期 Bearer access_token（带 state 回传）',
      engAAuth.tokRes.status === 200 &&
      engAAuth.retState === 'state-a' &&
      engAAuth.tokRes.json.token_type === 'Bearer' &&
      engAAuth.tokRes.json.expires_in === 120 &&
      accAuth.tokRes.status === 200 &&
      admAuth.tokRes.status === 200);

    const hEngA = { Authorization: 'Bearer ' + engAAuth.tokRes.json.access_token };
    const hEngB = { Authorization: 'Bearer ' + engBAuth.tokRes.json.access_token };
    const hAcc = { Authorization: 'Bearer ' + accAuth.tokRes.json.access_token };
    const hAdm = { Authorization: 'Bearer ' + admAuth.tokRes.json.access_token };

    console.log('\n--- 4. MCP Streamable HTTP 协议与 JSON-RPC 校验 ---');
    const getMcp = await httpReq(base + '/mcp', { method: 'GET', headers: hEngA });
    const initRes = await httpReq(base + '/mcp', {
      method: 'POST',
      headers: hEngA,
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } } }
    });
    const initFallback = await httpReq(base + '/mcp', {
      method: 'POST',
      headers: hEngA,
      body: { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } }
    });
    const notifRes = await httpReq(base + '/mcp', {
      method: 'POST',
      headers: hEngA,
      body: { jsonrpc: '2.0', method: 'notifications/initialized' }
    });
    const pingRes = await httpReq(base + '/mcp', {
      method: 'POST',
      headers: hEngA,
      body: { jsonrpc: '2.0', id: 3, method: 'ping' }
    });
    const sseRes = await httpReq(base + '/mcp', {
      method: 'POST',
      headers: Object.assign({ Accept: 'text/event-stream' }, hEngA),
      body: { jsonrpc: '2.0', id: 4, method: 'ping' }
    });
    const badJson = await httpReq(base + '/mcp', { method: 'POST', headers: hEngA, rawBody: '{broken' });
    const badMethod = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA, body: { jsonrpc: '2.0', id: 5, method: 'unknown/method' }
    });
    const toolsRes = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA, body: { jsonrpc: '2.0', id: 6, method: 'tools/list' }
    });
    ok('initialize 版本协商 / Session / ping / SSE / 通知 / 错误码符合 MCP 规范',
      getMcp.status === 405 &&
      initRes.json.result.protocolVersion === '2025-03-26' &&
      !!initRes.headers['mcp-session-id'] &&
      initFallback.json.result.protocolVersion === SUPPORTED_PROTOCOL_VERSIONS[0] &&
      notifRes.status === 202 &&
      pingRes.status === 200 &&
      sseRes.headers['content-type'].includes('text/event-stream') && sseRes.text.includes('event: message') &&
      badJson.json.error.code === -32700 &&
      badMethod.json.error.code === -32601,
      { init: initRes.json, fallback: initFallback.json, sse: sseRes.headers['content-type'] });

    const listed = (toolsRes.json && toolsRes.json.result && toolsRes.json.result.tools) || [];
    const expectedTools = MCP_TOOLS.map(t => t.name).sort().join(',');
    ok('tools/list 返回 5 个英文描述工具及 inputSchema',
      listed.map(t => t.name).sort().join(',') === expectedTools &&
      listed.every(t => typeof t.description === 'string' && !/[\u4e00-\u9fff]/.test(t.description) && t.inputSchema && t.inputSchema.type === 'object'));

    console.log('\n--- 5. 工具流程 create→list→get→cancel 与越权/护栏拦截 ---');
    const healthRes = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA,
      body: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'farm_health', arguments: {} } }
    });
    ok('farm_health 返回身份与工作区作用域',
      !healthRes.json.result.isError &&
      healthRes.json.result.structuredContent.memberId === 'eng-a' &&
      healthRes.json.result.structuredContent.workspace === 'engineering');

    const secretPayloadText = 'SENSITIVE_PAYLOAD_DO_NOT_LOG_12345';
    const createdRes = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA,
      body: {
        jsonrpc: '2.0', id: 11, method: 'tools/call',
        params: {
          name: 'farm_create_task',
          arguments: { title: 'MCP flow task', priority: 6, payload: { note: secretPayloadText } }
        }
      }
    });
    const createdTask = createdRes.json.result.structuredContent.task;
    ok('farm_create_task 创建任务成功且不含 leaseToken/payload',
      !createdRes.json.result.isError &&
      createdTask.workspace === 'engineering' &&
      createdTask.createdBy === 'eng-a' &&
      !('leaseToken' in createdTask) &&
      !('payload' in createdTask));

    // 写入超长结果验证 farm_get_task 截断
    const claimTmp = srv.queue.claim({ taskId: createdTask.id, workerId: 'win-eng-01' }).task;
    srv.queue.complete(createdTask.id, {
      workerId: 'win-eng-01',
      leaseToken: claimTmp.leaseToken,
      status: 'done_unverified',
      result: 'R'.repeat(1500)
    });

    const listRes = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA,
      body: { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'farm_list_tasks', arguments: { limit: 1 } } }
    });
    const getRes = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA,
      body: { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'farm_get_task', arguments: { taskId: createdTask.id } } }
    });
    ok('farm_list_tasks 分页生效且 farm_get_task 截断超长结果（不含 leaseToken）',
      listRes.json.result.structuredContent.tasks.length === 1 &&
      getRes.json.result.structuredContent.resultTruncated === true &&
      getRes.json.result.structuredContent.resultSummary.length < 1100 &&
      !('leaseToken' in getRes.json.result.structuredContent));

    // 创建第二条 pending 任务测试 cancel 规则（仅创建者可取消）
    const c2Res = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA,
      body: { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'farm_create_task', arguments: { title: 'Cancel target' } } }
    });
    const t2Id = c2Res.json.result.structuredContent.task.id;

    const cancelOther = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngB,
      body: { jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'farm_cancel_task', arguments: { taskId: t2Id } } }
    });
    const cancelAdmOther = await httpReq(base + '/mcp', {
      method: 'POST', headers: hAdm,
      body: { jsonrpc: '2.0', id: 16, method: 'tools/call', params: { name: 'farm_cancel_task', arguments: { taskId: t2Id } } }
    });
    const cancelOwn = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA,
      body: { jsonrpc: '2.0', id: 17, method: 'tools/call', params: { name: 'farm_cancel_task', arguments: { taskId: t2Id, reason: 'done_test' } } }
    });
    ok('farm_cancel_task 严格仅限创建者本人取消（他成员与非创建者 admin 均拒绝）',
      cancelOther.json.result.isError === true &&
      cancelAdmOther.json.result.isError === true &&
      cancelOwn.json.result.isError === false &&
      cancelOwn.json.result.structuredContent.task.status === 'cancelled');

    // 跨工作区拒绝与护栏生效
    const crossList = await httpReq(base + '/mcp', {
      method: 'POST', headers: hAcc,
      body: { jsonrpc: '2.0', id: 18, method: 'tools/call', params: { name: 'farm_list_tasks', arguments: { workspace: 'engineering' } } }
    });
    const crossGet = await httpReq(base + '/mcp', {
      method: 'POST', headers: hAcc,
      body: { jsonrpc: '2.0', id: 19, method: 'tools/call', params: { name: 'farm_get_task', arguments: { taskId: t2Id } } }
    });
    const reviewBlock = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA,
      body: { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'farm_create_task', arguments: { title: 'try review', tier: 'review' } } }
    });
    const accNoTpl = await httpReq(base + '/mcp', {
      method: 'POST', headers: hAcc,
      body: { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'farm_create_task', arguments: { title: 'no tpl', payload: { messages: [{ role: 'user', content: 'hi' }] } } } }
    });
    ok('跨工作区查询/读取、member 建 review 档与受控区无模板 messages 均被拒绝',
      crossList.json.result.isError === true &&
      crossGet.json.result.isError === true &&
      reviewBlock.json.result.isError === true &&
      accNoTpl.json.result.isError === true);

    console.log('\n--- 6. Token 撤销、过期与日志脱敏 ---');
    const revRes = await httpReq(base + '/oauth/revoke', {
      method: 'POST',
      form: { token: engAAuth.tokRes.json.access_token }
    });
    const afterRev = await httpReq(base + '/mcp', {
      method: 'POST', headers: hEngA, body: { jsonrpc: '2.0', id: 22, method: 'ping' }
    });
    clock += 121 * 1000;
    const afterExp = await httpReq(base + '/mcp', {
      method: 'POST', headers: hAcc, body: { jsonrpc: '2.0', id: 23, method: 'ping' }
    });
    const auditText = JSON.stringify(auditLogs);
    ok('access token 可立即撤销、到期自动失效，且审计日志不含 token 与任务全文',
      revRes.status === 200 &&
      afterRev.status === 401 &&
      afterExp.status === 401 &&
      auditLogs.length > 0 &&
      !auditText.includes(engATok) &&
      !auditText.includes(engAAuth.tokRes.json.access_token) &&
      !auditText.includes(secretPayloadText));

    console.log('\n--- 7. CSP 302 重定向、RFC 9728 /mcp、Basic 鉴权、TTL/重试与重启持久化 ---');
    // 7.1 RFC 9728 path-suffixed metadata
    const prMcpMeta = await httpReq(base + '/.well-known/oauth-protected-resource/mcp');
    ok('RFC 9728 路径后缀端点 /.well-known/oauth-protected-resource/mcp 返回 200',
      prMcpMeta.status === 200 && prMcpMeta.json && prMcpMeta.json.resource.endsWith('/mcp'),
      { status: prMcpMeta.status, json: prMcpMeta.json });

    // 7.2 CSP form-action allows https: & loopback http: redirects
    const cspPkce = makePkce();
    const cspAuthUrl = new URL(base + '/oauth/authorize');
    cspAuthUrl.searchParams.set('response_type', 'code');
    cspAuthUrl.searchParams.set('client_id', clientId);
    cspAuthUrl.searchParams.set('redirect_uri', redirectUri);
    cspAuthUrl.searchParams.set('code_challenge', cspPkce.challenge);
    cspAuthUrl.searchParams.set('code_challenge_method', 'S256');
    const cspFormRes = await httpReq(cspAuthUrl.toString());
    const cspHdr = String(cspFormRes.headers['content-security-policy'] || '');
    ok('authorize 页面 CSP form-action 允许 self/https/loopback（不拦截 Chromium 302 回调）',
      cspHdr.includes("form-action 'self' https: http://localhost:* http://127.0.0.1:*"),
      cspHdr);

    // 7.3 executor 403 rotates CSRF token so admin retry succeeds immediately
    const execCsrf = extractCsrf(cspFormRes.text);
    const execDeny = await httpReq(base + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: execCsrf, member_token: execTok, decision: 'approve' }
    });
    const retryCsrf = extractCsrf(execDeny.text);
    const retryApprove = await httpReq(base + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: retryCsrf, member_token: admTok, decision: 'approve' }
    });
    ok('executor 403 轮换新 csrf_token，随后填管理员令牌可直接 302 成功',
      execDeny.status === 403 && !!retryCsrf && retryCsrf !== execCsrf && retryApprove.status === 302,
      { execStatus: execDeny.status, hasRetryCsrf: !!retryCsrf, retryStatus: retryApprove.status });

    // 7.4 client_secret_basic registration & token exchange
    const basicReg = await httpReq(base + '/oauth/register', {
      method: 'POST',
      body: { client_name: 'Basic Auth Client', redirect_uris: [redirectUri], token_endpoint_auth_method: 'client_secret_basic' }
    });
    const basicPkce = makePkce();
    const basicAuthUrl = new URL(base + '/oauth/authorize');
    basicAuthUrl.searchParams.set('response_type', 'code');
    basicAuthUrl.searchParams.set('client_id', basicReg.json.client_id);
    basicAuthUrl.searchParams.set('redirect_uri', redirectUri);
    basicAuthUrl.searchParams.set('code_challenge', basicPkce.challenge);
    basicAuthUrl.searchParams.set('code_challenge_method', 'S256');
    const basicForm = await httpReq(basicAuthUrl.toString());
    const basicPost = await httpReq(base + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: extractCsrf(basicForm.text), member_token: admTok, decision: 'approve' }
    });
    const basicCode = new URL(basicPost.headers.location).searchParams.get('code');
    const basicHdr = 'Basic ' + Buffer.from(`${encodeURIComponent(basicReg.json.client_id)}:${encodeURIComponent(basicReg.json.client_secret)}`).toString('base64');
    const basicTok = await httpReq(base + '/oauth/token', {
      method: 'POST',
      headers: { Authorization: basicHdr },
      form: { grant_type: 'authorization_code', code: basicCode, redirect_uri: redirectUri, code_verifier: basicPkce.verifier }
    });
    ok('client_secret_basic 注册与 Authorization: Basic 换取令牌成功',
      basicReg.status === 201 && !!basicReg.json.client_secret &&
      basicTok.status === 200 && !!basicTok.json.access_token,
      { regStatus: basicReg.status, tokStatus: basicTok.status });

    // 7.5 Session TTL 15 min & HTML error for browser Accept: text/html
    const ttlPkce = makePkce();
    const ttlAuthUrl = new URL(base + '/oauth/authorize');
    ttlAuthUrl.searchParams.set('response_type', 'code');
    ttlAuthUrl.searchParams.set('client_id', clientId);
    ttlAuthUrl.searchParams.set('redirect_uri', redirectUri);
    ttlAuthUrl.searchParams.set('code_challenge', ttlPkce.challenge);
    ttlAuthUrl.searchParams.set('code_challenge_method', 'S256');
    const ttlForm = await httpReq(ttlAuthUrl.toString());
    const ttlCsrf = extractCsrf(ttlForm.text);
    clock += 6 * 60 * 1000; // +6 min (> old 5 min TTL, < new 15 min TTL)
    const expHtml = await httpReq(base + '/oauth/authorize', {
      method: 'POST',
      headers: { Accept: 'text/html' },
      form: { csrf_token: 'nonexistent-csrf-value', member_token: admTok, decision: 'approve' }
    });
    const expJson = await httpReq(base + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: 'nonexistent-csrf-value', member_token: admTok, decision: 'approve' }
    });
    ok('过期/无效会话按 Accept 返回 HTML 或 JSON 400（含提示文案）',
      expHtml.status === 400 && String(expHtml.headers['content-type'] || '').includes('text/html') &&
      expHtml.text.includes('Invalid or expired authorization session') &&
      expJson.status === 400 && expJson.json && expJson.json.error === 'invalid_request');

    // 7.6 Restart persistence: pending CSRF (at +6 min) and issued access token survive restart; disk stores hashes only
    const persistTok = basicTok.json.access_token;
    await srv.close();
    srv = null;

    const stateFilePath = path.join(tmpDir, 'oauth-state.json');
    const stateRaw = fs.existsSync(stateFilePath) ? fs.readFileSync(stateFilePath, 'utf8') : '';
    ok('oauth-state.json 落盘且不含明文 token/csrf/secret/memberToken',
      stateRaw.length > 10 &&
      !stateRaw.includes(ttlCsrf) &&
      !stateRaw.includes(persistTok) &&
      !stateRaw.includes(admTok) &&
      !stateRaw.includes(basicReg.json.client_secret));

    srv = await createCloudServer({
      memberTokens,
      dataDir: tmpDir,
      host: '127.0.0.1',
      port: 0,
      dispatchMode: 'auto',
      autoDispatchAllowlist: '*',
      mcpTokenTtlSec: 3600,
      now: () => clock,
      sweepMs: 60000
    });
    const base2 = srv.url;
    // Wait: access token from basicTok was issued with mcpTokenTtlSec=120 before clock+=6min,
    // so test fresh token persistence separately while verifying pending CSRF (+6 min) survives restart!
    const afterRestartPost = await httpReq(base2 + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: ttlCsrf, member_token: admTok, decision: 'approve' }
    });
    const rCode = afterRestartPost.status === 302 ? new URL(afterRestartPost.headers.location).searchParams.get('code') : '';
    const rTok = rCode ? await httpReq(base2 + '/oauth/token', {
      method: 'POST',
      form: { grant_type: 'authorization_code', code: rCode, redirect_uri: redirectUri, client_id: clientId, code_verifier: ttlPkce.verifier }
    }) : { status: 0, json: {} };
    const rMcp = rTok.status === 200 ? await httpReq(base2 + '/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + rTok.json.access_token },
      body: { jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'farm_health', arguments: {} } }
    }) : { status: 0 };
    ok('服务重启后 +6min 的 pending csrf_token 仍可完成 302 → token → MCP farm_health',
      afterRestartPost.status === 302 && rTok.status === 200 && rMcp.status === 200 && !rMcp.json.result.isError,
      { postStatus: afterRestartPost.status, tokStatus: rTok.status, mcpStatus: rMcp.status });

    // Confirm newly issued long-lived access token also survives restart
    const survivingTok = rTok.json.access_token;
    await srv.close();
    srv = await createCloudServer({
      memberTokens,
      dataDir: tmpDir,
      host: '127.0.0.1',
      port: 0,
      dispatchMode: 'auto',
      autoDispatchAllowlist: '*',
      mcpTokenTtlSec: 3600,
      now: () => clock,
      sweepMs: 60000
    });
    const rMcpAfter = await httpReq(srv.url + '/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + survivingTok },
      body: { jsonrpc: '2.0', id: 100, method: 'ping' }
    });
    ok('已签发 access_token 在服务重启后仍可访问 /mcp', rMcpAfter.status === 200);

    console.log('\n--- 8. 长 OAuth state 原样回传（不截断、不重编码）---');
    ok('MAX_STATE_LENGTH >= 4096（设为 8192）', MAX_STATE_LENGTH >= 4096 && MAX_STATE_LENGTH === 8192);

    const makeRawState = (targetLen) => {
      const special = 'g0_~A.B-C+D%2BE%2bF%2FG%3DH%20I/J==';
      const padLen = Math.max(0, targetLen - special.length);
      return special + 'x'.repeat(padLen - 2) + '==';
    };
    const buildRawAuthUrl = (baseUrl, cId, rUri, challenge, rawStateVal, extraParams) =>
      `${baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(cId)}` +
      `&redirect_uri=${encodeURIComponent(rUri)}&code_challenge=${encodeURIComponent(challenge)}` +
      `&code_challenge_method=S256&state=${rawStateVal}${extraParams || ''}`;

    // 8.1 1536-char Gemini-style state (omitted resource)
    const state1536 = makeRawState(1536);
    const pkce1536 = makePkce();
    const form1536 = await httpReq(buildRawAuthUrl(srv.url, clientId, redirectUri, pkce1536.challenge, state1536));
    const csrf1536 = extractCsrf(form1536.text);
    const auth1536 = await httpReq(srv.url + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: csrf1536, member_token: admTok, decision: 'approve' }
    });
    const loc1536 = auth1536.headers.location || '';
    const retRaw1536 = extractRawQueryParam(loc1536, 'state').raw;
    const code1536 = auth1536.status === 302 ? new URL(loc1536).searchParams.get('code') : '';
    const tok1536 = code1536 ? await httpReq(srv.url + '/oauth/token', {
      method: 'POST',
      form: { grant_type: 'authorization_code', code: code1536, redirect_uri: redirectUri, client_id: clientId, code_verifier: pkce1536.verifier }
    }) : { status: 0, json: {} };
    const mcp1536 = tok1536.status === 200 ? await httpReq(srv.url + '/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tok1536.json.access_token },
      body: { jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'farm_health', arguments: {} } }
    }) : { status: 0 };
    ok('1536 字符 state（Gemini 回归，省略 resource）原样回传不截断不重编码且完成 token/MCP',
      form1536.status === 200 &&
      auth1536.status === 302 &&
      retRaw1536.length === 1536 &&
      retRaw1536 === state1536 &&
      !loc1536.includes('%7E') &&
      tok1536.status === 200 &&
      mcp1536.status === 200,
      { form: form1536.status, auth: auth1536.status, retLen: retRaw1536.length, tok: tok1536.status, mcp: mcp1536.status });

    // 8.2 4096-char state across 403 rotation + restart + approve/deny
    const state4096 = makeRawState(4096);
    const pkce4096 = makePkce();
    const form4096 = await httpReq(buildRawAuthUrl(srv.url, clientId, redirectUri, pkce4096.challenge, state4096));
    const csrf4096a = extractCsrf(form4096.text);
    const retry4096 = await httpReq(srv.url + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: csrf4096a, member_token: execTok, decision: 'approve' }
    });
    const csrf4096b = extractCsrf(retry4096.text);
    await srv.close();
    srv = await createCloudServer({
      memberTokens,
      dataDir: tmpDir,
      host: '127.0.0.1',
      port: 0,
      dispatchMode: 'auto',
      autoDispatchAllowlist: '*',
      mcpTokenTtlSec: 3600,
      now: () => clock,
      sweepMs: 60000
    });
    const auth4096 = await httpReq(srv.url + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: csrf4096b, member_token: admTok, decision: 'approve' }
    });
    const retRaw4096 = extractRawQueryParam(auth4096.headers.location || '', 'state').raw;
    const formDeny4096 = await httpReq(buildRawAuthUrl(srv.url, clientId, redirectUri, makePkce().challenge, state4096));
    const csrfDeny4096 = extractCsrf(formDeny4096.text);
    const deny4096 = await httpReq(srv.url + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: csrfDeny4096, decision: 'deny' }
    });
    const retDenyRaw4096 = extractRawQueryParam(deny4096.headers.location || '', 'state').raw;
    ok('4096 字符 state 经 executor 403 轮换与服务重启后在 approve/deny 重定向中均原样回传',
      retry4096.status === 403 &&
      auth4096.status === 302 &&
      retRaw4096 === state4096 &&
      deny4096.status === 302 &&
      retDenyRaw4096 === state4096);

    // 8.3 Oversized state (> MAX_STATE_LENGTH) rejected 400
    const overRes = await httpReq(buildRawAuthUrl(srv.url, clientId, redirectUri, makePkce().challenge, 's'.repeat(MAX_STATE_LENGTH + 1)));
    ok('超长 state（MAX_STATE_LENGTH + 1）返回 400 invalid_request（不静默截断）',
      overRes.status === 400 && overRes.json && overRes.json.error === 'invalid_request');

    // 8.4 Fragment isolation / legacy state compat / raw preserve
    const fragParsed = extractRawQueryParam('/oauth/authorize?state=ok=val#injected', 'state');
    const legacyRedir = buildRedirectWithRawState(redirectUri, { code: 'c1' }, undefined, 'leg~1');
    const rawRedir = buildRedirectWithRawState(redirectUri, { code: 'c1' }, 'raw~1==%2b%20', undefined);
    ok('fragment 隔离、旧字段兼容、原始 state 零重编码',
      fragParsed.present && fragParsed.raw === 'ok=val' &&
      legacyRedir.includes('state=leg%7E1') &&
      rawRedir.endsWith('&state=raw~1==%2b%20'));

    console.log('\n--- 9. Codex MCP 兼容（RFC 8707 resource + RFC 8252 动态回环端口）---');
    const codexReg = await httpReq(srv.url + '/oauth/register', {
      method: 'POST',
      body: { client_name: 'Codex CLI', redirect_uris: ['http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' }
    });
    const codexCid = codexReg.json.client_id;
    const codexRedirect = 'http://127.0.0.1:43210/callback';
    const codexResource = `${srv.url}/mcp`;
    const codexPkce = makePkce();
    const codexState = makeRawState(1536);
    const codexPrm = await httpReq(srv.url + '/.well-known/oauth-protected-resource/mcp');
    const codexForm = await httpReq(
      buildRawAuthUrl(srv.url, codexCid, codexRedirect, codexPkce.challenge, codexState, `&resource=${encodeURIComponent(codexResource)}`)
    );
    const codexCsrf = extractCsrf(codexForm.text);
    const codexAuth = await httpReq(srv.url + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: codexCsrf, member_token: admTok, decision: 'approve' }
    });
    const codexLoc = codexAuth.headers.location || '';
    const codexCode = codexAuth.status === 302 ? new URL(codexLoc).searchParams.get('code') : '';
    const codexRetState = extractRawQueryParam(codexLoc, 'state').raw;
    const codexTok = await httpReq(srv.url + '/oauth/token', {
      method: 'POST',
      form: {
        grant_type: 'authorization_code',
        code: codexCode,
        redirect_uri: codexRedirect,
        client_id: codexCid,
        code_verifier: codexPkce.verifier,
        resource: codexResource
      }
    });
    const codexInit = await httpReq(srv.url + '/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + codexTok.json.access_token },
      body: { jsonrpc: '2.0', id: 201, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'codex', version: '1.0' } } }
    });
    const codexHealth = await httpReq(srv.url + '/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + codexTok.json.access_token },
      body: { jsonrpc: '2.0', id: 202, method: 'tools/call', params: { name: 'farm_health', arguments: {} } }
    });
    const codexRev = await httpReq(srv.url + '/oauth/revoke', {
      method: 'POST',
      form: { token: codexTok.json.access_token }
    });
    ok('Codex CLI 全链路（PRM /mcp + DCR + 动态回环端口 + RFC 8707 resource + 1536 raw state）通过',
      codexPrm.status === 200 &&
      codexForm.status === 200 && codexForm.text.includes('Resource:') &&
      codexAuth.status === 302 && codexRetState === codexState &&
      codexTok.status === 200 &&
      codexInit.status === 200 &&
      codexHealth.status === 200 && !codexHealth.json.result.isError &&
      codexRev.status === 200,
      { prm: codexPrm.status, form: codexForm.status, auth: codexAuth.status, tok: codexTok.status, init: codexInit.status });

    // Reject foreign resource on authorize & mismatched resource on token
    const badResAuth = await httpReq(
      buildRawAuthUrl(srv.url, codexCid, codexRedirect, makePkce().challenge, 'st-r', `&resource=${encodeURIComponent('https://evil.example.com/mcp')}`)
    );
    const misPkce = makePkce();
    const misForm = await httpReq(
      buildRawAuthUrl(srv.url, codexCid, codexRedirect, misPkce.challenge, 'st-m', `&resource=${encodeURIComponent(codexResource)}`)
    );
    const misAuth = await httpReq(srv.url + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: extractCsrf(misForm.text), member_token: admTok, decision: 'approve' }
    });
    const misCode = new URL(misAuth.headers.location).searchParams.get('code');
    const misTok = await httpReq(srv.url + '/oauth/token', {
      method: 'POST',
      form: {
        grant_type: 'authorization_code',
        code: misCode,
        redirect_uri: codexRedirect,
        client_id: codexCid,
        code_verifier: misPkce.verifier,
        resource: srv.url
      }
    });
    ok('拒绝非法外部 resource（400 invalid_target）及 token 阶段 resource 不匹配（400 invalid_target）',
      badResAuth.status === 400 && badResAuth.json && badResAuth.json.error === 'invalid_target' &&
      misTok.status === 400 && misTok.json && misTok.json.error === 'invalid_target',
      { badRes: badResAuth.status, misTok: misTok.status });

    ok('RFC 8252 动态端口仅允许回环 http，拒绝非回环或路径不匹配',
      matchesRegisteredRedirectUri(['http://127.0.0.1/callback'], 'http://127.0.0.1:54321/callback') === true &&
      matchesRegisteredRedirectUri(['http://127.0.0.1/callback'], 'http://127.0.0.1:54321/other') === false &&
      matchesRegisteredRedirectUri(['https://example.com/callback'], 'https://example.com:8443/callback') === false);

    // Gemini HTTPS regression (with omitted resource)
    const gemReg = await httpReq(srv.url + '/oauth/register', {
      method: 'POST',
      body: { client_name: 'Gemini Regression', redirect_uris: ['https://oauth.pstmn.io/v1/callback'], token_endpoint_auth_method: 'none' }
    });
    const gemPkce = makePkce();
    const gemState = makeRawState(1536);
    const gemForm = await httpReq(buildRawAuthUrl(srv.url, gemReg.json.client_id, 'https://oauth.pstmn.io/v1/callback', gemPkce.challenge, gemState));
    const gemAuth = await httpReq(srv.url + '/oauth/authorize', {
      method: 'POST',
      form: { csrf_token: extractCsrf(gemForm.text), member_token: admTok, decision: 'approve' }
    });
    const gemLoc = gemAuth.headers.location || '';
    const gemCode = new URL(gemLoc).searchParams.get('code');
    const gemTok = await httpReq(srv.url + '/oauth/token', {
      method: 'POST',
      form: {
        grant_type: 'authorization_code',
        code: gemCode,
        redirect_uri: 'https://oauth.pstmn.io/v1/callback',
        client_id: gemReg.json.client_id,
        code_verifier: gemPkce.verifier
      }
    });
    ok('Gemini HTTPS 回归（无 resource 参数 + 1536 原始 state）全流程通过',
      gemAuth.status === 302 && extractRawQueryParam(gemLoc, 'state').raw === gemState && gemTok.status === 200);

    // MCP farm_create_task 顶层 prompt / description / instructions 透传回归
    const mcpPromptTaskRes = await httpReq(srv.url + '/mcp', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + gemTok.json.access_token },
      body: {
        jsonrpc: '2.0',
        id: 301,
        method: 'tools/call',
        params: {
          name: 'farm_create_task',
          arguments: {
            title: 'MCP prompt passthrough synthetic test',
            workspace: 'engineering',
            prompt: 'Synthetic MCP prompt body: MCP-CANARY-11',
            instructions: 'Echo MCP-CANARY-11 verbatim'
          }
        }
      }
    });
    const mcpPromptId = mcpPromptTaskRes.json.result && mcpPromptTaskRes.json.result.structuredContent &&
      mcpPromptTaskRes.json.result.structuredContent.task && mcpPromptTaskRes.json.result.structuredContent.task.id;
    const mcpStored = mcpPromptId ? srv.queue.get(mcpPromptId) : null;
    ok('MCP farm_create_task 允许并完整透传顶层 prompt 与 instructions',
      !mcpPromptTaskRes.json.result.isError &&
      mcpStored &&
      mcpStored.description.includes('MCP-CANARY-11') &&
      mcpStored.description.includes('Echo MCP-CANARY-11 verbatim') &&
      mcpStored.payload.prompt.includes('MCP-CANARY-11') &&
      mcpStored.ticket && mcpStored.ticket.hasPrompt === true && mcpStored.ticket.promptChars > 0,
      { err: mcpPromptTaskRes.json.result.structuredContent, stored: mcpStored && mcpStored.description });
  } finally {
    if (srv) await srv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('mcp.test.js 执行异常:', err);
  process.exit(1);
});

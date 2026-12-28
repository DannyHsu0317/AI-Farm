// AI Farm Cloud Server · MCP Streamable HTTP & OAuth 2.1 (PKCE S256) 单元测试
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { createCloudServer } = require('../src/server/server');
const { sha256Base64Url } = require('../src/server/oauth');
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

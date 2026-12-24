// AI Farm Cloud Server · 队列状态机 / 租约超时 / Bearer 令牌校验单元测试
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const { timingSafeTokenEqual, extractBearerToken, parseMemberTokens } = require('../src/server/auth');
const { TaskQueue, QUEUE_STATUS } = require('../src/server/queue');
const { createCloudServer } = require('../src/server/server');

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

function request(url, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const bodyStr = o.body !== undefined ? JSON.stringify(o.body) : '';
    const headers = Object.assign({}, o.headers || {});
    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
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
        try { json = JSON.parse(text); } catch (e) { /* keep null */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-server-test-'));
  const token = 'test-bearer-token-value-1234567890abcdef';
  const authHeader = { Authorization: 'Bearer ' + token };
  const startupWarnings = [];
  let srv = null;

  try {
    console.log('--- 1. 令牌校验（timingSafeEqual）---');
    ok('正确令牌匹配', timingSafeTokenEqual(token, token) === true);
    ok('同长度错误令牌拒绝', timingSafeTokenEqual('test-bearer-token-value-1234567890abcdeg', token) === false);
    ok('不同长度错误令牌拒绝', timingSafeTokenEqual('short', token) === false);
    ok('空令牌拒绝', timingSafeTokenEqual('', token) === false && timingSafeTokenEqual(token, '') === false);
    ok('非字符串令牌拒绝', timingSafeTokenEqual(null, token) === false && timingSafeTokenEqual(undefined, token) === false);
    ok('Bearer 提取忽略大小写并去空格', extractBearerToken({ headers: { authorization: 'bearer   abc123  ' } }) === 'abc123');
    ok('非 Bearer 头不提取', extractBearerToken({ headers: { authorization: 'Basic abc' } }) === '');

    console.log('\n--- 2. 未配置令牌拒绝启动 ---');
    let refused = false;
    const prevEnvToken = process.env.AI_FARM_TOKEN;
    const prevMemberTokens = process.env.AI_FARM_MEMBER_TOKENS;
    delete process.env.AI_FARM_TOKEN;
    delete process.env.AI_FARM_MEMBER_TOKENS;
    try {
      await createCloudServer({ token: '', memberTokens: '', dataDir: tmpDir, port: 0 });
    } catch (e) {
      refused = /AI_FARM_MEMBER_TOKENS|AI_FARM_TOKEN/.test(String(e.message || ''));
    }
    let badJsonRefused = false;
    try {
      parseMemberTokens('{not-json', '');
    } catch (e) {
      badJsonRefused = /JSON/.test(String(e.message || ''));
    }
    if (prevEnvToken !== undefined) process.env.AI_FARM_TOKEN = prevEnvToken;
    if (prevMemberTokens !== undefined) process.env.AI_FARM_MEMBER_TOKENS = prevMemberTokens;
    ok('无 AI_FARM_MEMBER_TOKENS/AI_FARM_TOKEN 拒绝启动', refused);
    ok('非法 AI_FARM_MEMBER_TOKENS JSON 拒绝启动', badJsonRefused);

    // 令牌强度与占位符校验
    let shortRefused = false;
    try { parseMemberTokens('', 'too-short-token'); } catch (e) { shortRefused = /32/.test(String(e.message || '')); }
    let shortMemberRefused = false;
    try { parseMemberTokens(JSON.stringify({ 'short-member-token': { memberId: 'u', accessRole: 'member', workspace: 'shared' } }), ''); } catch (e) { shortMemberRefused = /32/.test(String(e.message || '')); }
    let ph1Refused = false;
    try { parseMemberTokens('', 'replace-with-random-token'); } catch (e) { ph1Refused = /占位符/.test(String(e.message || '')); }
    let ph2Refused = false;
    try { parseMemberTokens('', 'replace-with-random-token-1234567890abcdef'); } catch (e) { ph2Refused = /占位符/.test(String(e.message || '')); }
    let ph3Refused = false;
    try { parseMemberTokens('', '<TOKEN_MEMBER_PLACEHOLDER_12345678>'); } catch (e) { ph3Refused = /占位符/.test(String(e.message || '')); }
    ok('低于 32 字符令牌拒绝启动（legacy 与 member）', shortRefused && shortMemberRefused);
    ok('模板占位符令牌拒绝启动', ph1Refused && ph2Refused && ph3Refused);

    console.log('\n--- 3. HTTP 接口鉴权 ---');
    srv = await createCloudServer({
      token,
      dataDir: tmpDir,
      host: '127.0.0.1',
      port: 0,
      defaultLeaseMs: 2000,
      sweepMs: 60000,
      warn: msg => startupWarnings.push(msg)
    });
    ok('配置旧版 AI_FARM_TOKEN 时打印启动警告', startupWarnings.some(m => m.includes('AI_FARM_TOKEN')));
    const base = srv.url;

    const hNoAuth = await request(base + '/healthz');
    ok('/healthz 无令牌 → 401', hNoAuth.status === 401);
    const hBadAuth = await request(base + '/healthz', { headers: { Authorization: 'Bearer wrong-token' } });
    ok('/healthz 错误令牌 → 401', hBadAuth.status === 401);
    const hSameLen = await request(base + '/healthz', { headers: { Authorization: 'Bearer test-bearer-token-value-1234567890abcdeg' } });
    ok('/healthz 同长度错误令牌 → 401', hSameLen.status === 401);
    const hOk = await request(base + '/healthz', { headers: authHeader });
    ok('/healthz 正确令牌 → 200 ok', hOk.status === 200 && hOk.json && hOk.json.ok === true && hOk.json.status === 'ok');

    const tNoAuth = await request(base + '/api/tasks');
    ok('/api/tasks 无令牌 → 401', tNoAuth.status === 401);

    console.log('\n--- 4. 队列状态流转（create/list/claim/start/heartbeat/result/cancel）---');
    const cEmpty = await request(base + '/api/tasks/claim', { method: 'POST', headers: authHeader, body: { workerId: 'w1' } });
    ok('空队列领取返回 task:null', cEmpty.status === 200 && cEmpty.json.task === null);

    const cBad = await request(base + '/api/tasks', { method: 'POST', headers: authHeader, body: { title: '' } });
    ok('空标题创建拒绝（400）', cBad.status === 400);

    const c1 = await request(base + '/api/tasks', {
      method: 'POST',
      headers: authHeader,
      body: { title: '低优先级任务', priority: 3, workspace: 'engineering', tier: 'cheap' }
    });
    const c2 = await request(base + '/api/tasks', {
      method: 'POST',
      headers: authHeader,
      body: { title: '高优先级任务', priority: 9, workspace: 'accounting', tier: 'main' }
    });
    const c3 = await request(base + '/api/tasks', {
      method: 'POST',
      headers: authHeader,
      body: { title: '待取消任务', priority: 1, workspace: 'shared' }
    });
    ok('创建任务返回 201 且初始状态 pending', c1.status === 201 && c1.json.task.status === 'pending' && c2.status === 201 && c3.status === 201);
    ok('create 响应不含 leaseToken', !('leaseToken' in c1.json.task));

    const listAll = await request(base + '/api/tasks', { headers: authHeader });
    ok('列表按优先级降序', listAll.status === 200 && listAll.json.tasks[0].id === c2.json.task.id);
    ok('list 响应不含 leaseToken', listAll.json.tasks.every(t => !('leaseToken' in t)));

    const listEng = await request(base + '/api/tasks?workspace=engineering', { headers: authHeader });
    ok('按 workspace 筛选', listEng.json.tasks.length === 1 && listEng.json.tasks[0].id === c1.json.task.id);

    // 领取队首（高优先级 c2）
    const cl2 = await request(base + '/api/tasks/claim', {
      method: 'POST',
      headers: authHeader,
      body: { workerId: 'win-worker-1', leaseMs: 5000 }
    });
    const t2 = cl2.json.task;
    ok('领取队首为最高优先级任务', cl2.status === 200 && t2.id === c2.json.task.id && t2.status === 'claimed' && !!t2.leaseToken);

    // 未领取不能回传结果
    const badRes = await request(base + `/api/tasks/${c1.json.task.id}/result`, {
      method: 'POST',
      headers: authHeader,
      body: { workerId: 'w', leaseToken: 'x', result: 'no' }
    });
    ok('pending 任务回传结果被拒（409）', badRes.status === 409);

    // 错误 leaseToken 不能 start
    const badStart = await request(base + `/api/tasks/${t2.id}/start`, {
      method: 'POST',
      headers: authHeader,
      body: { workerId: 'win-worker-1', leaseToken: 'wrong-lease' }
    });
    ok('错误 leaseToken 不能 start（409）', badStart.status === 409);

    // 正常 start -> heartbeat -> done
    const st2 = await request(base + `/api/tasks/${t2.id}/start`, {
      method: 'POST',
      headers: authHeader,
      body: { workerId: 'win-worker-1', leaseToken: t2.leaseToken }
    });
    ok('claimed → running 成功', st2.status === 200 && st2.json.task.status === 'running');
    ok('start 响应不含 leaseToken', !('leaseToken' in st2.json.task));

    const listWhileRunning = await request(base + '/api/tasks', { headers: authHeader });
    const getWhileRunning = await request(base + `/api/tasks/${t2.id}`, { headers: authHeader });
    ok('running 状态 list 与单任务查询响应均不含 leaseToken',
      listWhileRunning.json.tasks.every(t => !('leaseToken' in t)) && !('leaseToken' in getWhileRunning.json.task));

    const hb2 = await request(base + `/api/tasks/${t2.id}/heartbeat`, {
      method: 'POST',
      headers: authHeader,
      body: { workerId: 'win-worker-1', leaseToken: t2.leaseToken, leaseMs: 8000 }
    });
    ok('租约续期成功', hb2.status === 200 && hb2.json.task.leaseExpiresAt >= st2.json.task.leaseExpiresAt);
    ok('heartbeat 响应不含 leaseToken', !('leaseToken' in hb2.json.task));

    const dn2 = await request(base + `/api/tasks/${t2.id}/result`, {
      method: 'POST',
      headers: authHeader,
      body: { workerId: 'win-worker-1', leaseToken: t2.leaseToken, status: 'done', result: { summary: 'ok' } }
    });
    ok('running → done 成功', dn2.status === 200 && dn2.json.task.status === 'done' && dn2.json.task.result.summary === 'ok');
    ok('result 响应不含 leaseToken', !('leaseToken' in dn2.json.task));

    // 已完成任务不可取消
    const badCancel = await request(base + `/api/tasks/${t2.id}/cancel`, {
      method: 'POST',
      headers: authHeader,
      body: { reason: 'too late' }
    });
    ok('done 任务取消被拒（409）', badCancel.status === 409);

    // 取消 pending 任务
    const can3 = await request(base + `/api/tasks/${c3.json.task.id}/cancel`, {
      method: 'POST',
      headers: authHeader,
      body: { reason: 'user cancelled' }
    });
    ok('pending → cancelled 成功且响应不含 leaseToken', can3.status === 200 && can3.json.task.status === 'cancelled' && !('leaseToken' in can3.json.task));

    // failed 分支 + 取消 claimed/running 任务
    const cFail = await request(base + '/api/tasks', { method: 'POST', headers: authHeader, body: { title: '失败任务' } });
    const clFail = await request(base + `/api/tasks/${cFail.json.task.id}/claim`, {
      method: 'POST',
      headers: authHeader,
      body: { workerId: 'w-fail' }
    });
    const resFail = await request(base + `/api/tasks/${cFail.json.task.id}/result`, {
      method: 'POST',
      headers: authHeader,
      body: { workerId: 'w-fail', leaseToken: clFail.json.task.leaseToken, status: 'failed', error: 'boom' }
    });
    ok('claimed → failed 成功', resFail.status === 200 && resFail.json.task.status === 'failed' && resFail.json.task.error === 'boom');

    // 检查原子写无残留 .tmp 文件
    const leftovers = fs.readdirSync(tmpDir).filter(f => f.endsWith('.tmp'));
    ok('原子写无残留 .tmp 文件', leftovers.length === 0, leftovers);

    console.log('\n--- 5. 重启持久化验证 ---');
    await srv.close();
    srv = await createCloudServer({ token, dataDir: tmpDir, host: '127.0.0.1', port: 0, sweepMs: 60000 });
    const afterRestart = await request(srv.url + '/api/tasks', { headers: authHeader });
    ok('重启后任务不丢失', afterRestart.status === 200 && afterRestart.json.tasks.length === 4);
    const cAfter = await request(srv.url + '/api/tasks', { method: 'POST', headers: authHeader, body: { title: '重启后新任务' } });
    ok('重启后任务编号连续不冲突', cAfter.status === 201 && cAfter.json.task.id === 'Q-0005', cAfter.json.task && cAfter.json.task.id);

    console.log('\n--- 6. 租约超时自动回 pending ---');
    let clock = 1_000_000;
    const leaseQueue = new TaskQueue({
      file: path.join(tmpDir, 'lease-queue.json'),
      defaultLeaseMs: 1000,
      now: () => clock
    });
    const lt1 = leaseQueue.create({ title: '租约超时-claimed' }).task;
    const lt2 = leaseQueue.create({ title: '租约超时-running' }).task;

    const lcl1 = leaseQueue.claim({ taskId: lt1.id, workerId: 'w1', leaseMs: 1000 }).task;
    const lcl2 = leaseQueue.claim({ taskId: lt2.id, workerId: 'w1', leaseMs: 1000 }).task;
    leaseQueue.start(lt2.id, { workerId: 'w1', leaseToken: lcl2.leaseToken, leaseMs: 1000 });

    // 未过期前保持原状态
    clock += 500;
    ok('租约未过期保持 claimed/running', leaseQueue.get(lt1.id).status === QUEUE_STATUS.CLAIMED && leaseQueue.get(lt2.id).status === QUEUE_STATUS.RUNNING);

    // 过期后自动回到 pending
    clock += 600;
    const got1 = leaseQueue.get(lt1.id);
    const got2 = leaseQueue.get(lt2.id);
    ok('claimed 租约超时自动回 pending', got1.status === QUEUE_STATUS.PENDING && got1.workerId === null && got1.leaseToken === null);
    ok('running 租约超时自动回 pending', got2.status === QUEUE_STATUS.PENDING && got2.workerId === null && got2.leaseToken === null);
    ok('history 记录 lease_expired', got1.history.some(h => h.reason === 'lease_expired') && got2.history.some(h => h.reason === 'lease_expired'));

    // 过期 worker 无法再提交结果
    const staleSubmit = leaseQueue.complete(lt1.id, { workerId: 'w1', leaseToken: lcl1.leaseToken, result: 'stale' });
    ok('过期 worker 回传结果被拒（409）', staleSubmit.ok === false && staleSubmit.code === 409);

    // 新 worker 重新领取并完成
    const reClaim = leaseQueue.claim({ taskId: lt1.id, workerId: 'w2', leaseMs: 2000 });
    ok('超时后新 worker 可重新领取且 attempts=2', reClaim.ok && reClaim.task.workerId === 'w2' && reClaim.task.attempts === 2);
    const reDone = leaseQueue.complete(lt1.id, { workerId: 'w2', leaseToken: reClaim.task.leaseToken, status: 'done', result: 'recovered' });
    ok('重新领取后正常完成', reDone.ok && reDone.task.status === 'done' && reDone.task.result === 'recovered');

    // 从 claimed/running 取消
    const lcan = leaseQueue.create({ title: '运行中取消' }).task;
    const lcl3 = leaseQueue.claim({ taskId: lcan.id, workerId: 'w3' }).task;
    leaseQueue.start(lcan.id, { workerId: 'w3', leaseToken: lcl3.leaseToken });
    const lcanRes = leaseQueue.cancel(lcan.id, { reason: 'abort' });
    ok('running → cancelled 成功并清空租约', lcanRes.ok && lcanRes.task.status === 'cancelled' && lcanRes.task.leaseToken === null);

    console.log('\n--- 7. 按成员令牌鉴权与工作区隔离（AI_FARM_MEMBER_TOKENS）---');
    await srv.close();
    const crypto = require('crypto');
    const engTok = 'eng-' + crypto.randomBytes(18).toString('hex');
    const engTok2 = 'en2-' + crypto.randomBytes(18).toString('hex');
    const accTok = 'acc-' + crypto.randomBytes(18).toString('hex');
    const legacyTok = 'leg-' + crypto.randomBytes(18).toString('hex');
    const memberMap = {};
    memberMap[engTok] = { memberId: 'member-a', accessRole: 'member', workspace: 'engineering' };
    memberMap[engTok2] = { memberId: 'eng_colleague', accessRole: 'member', workspace: 'engineering' };
    memberMap[accTok] = { memberId: 'member-b', accessRole: 'member', workspace: 'accounting' };
    const authDir = path.join(tmpDir, 'member-auth');
    fs.mkdirSync(authDir, { recursive: true });
    srv = await createCloudServer({
      memberTokens: JSON.stringify(memberMap),
      token: legacyTok,
      dataDir: authDir,
      host: '127.0.0.1',
      port: 0,
      sweepMs: 60000
    });
    const hEng = { Authorization: 'Bearer ' + engTok };
    const hEng2 = { Authorization: 'Bearer ' + engTok2 };
    const hAcc = { Authorization: 'Bearer ' + accTok };
    const hAdm = { Authorization: 'Bearer ' + legacyTok };

    const hzEng = await request(srv.url + '/healthz', { headers: hEng });
    ok('healthz 返回令牌识别出的成员身份', hzEng.status === 200 && hzEng.json.memberId === 'member-a' && hzEng.json.workspace === 'engineering');

    // 无令牌 401
    const noTok = await request(srv.url + '/api/tasks');
    ok('成员模式无令牌 → 401', noTok.status === 401);

    // 成员创建任务强制落入自身工作区
    const mEngCreate = await request(srv.url + '/api/tasks', {
      method: 'POST', headers: hEng, body: { title: '工程BOM任务' }
    });
    ok('engineering member 创建任务强制 workspace=engineering 且记录 createdBy',
      mEngCreate.status === 201 && mEngCreate.json.task.workspace === 'engineering' && mEngCreate.json.task.createdBy === 'member-a');

    // member 试图在其他工作区建任务 -> 403
    const mEngCrossCreate = await request(srv.url + '/api/tasks', {
      method: 'POST', headers: hEng, body: { title: '越权建会计任务', workspace: 'accounting' }
    });
    ok('member 跨工作区创建任务被拒（403）', mEngCrossCreate.status === 403);

    // accounting member 建任务
    const mAccCreate = await request(srv.url + '/api/tasks', {
      method: 'POST', headers: hAcc, body: { title: '报销审核任务', workspace: 'accounting' }
    });
    ok('accounting member 正常建自身工作区任务', mAccCreate.status === 201 && mAccCreate.json.task.workspace === 'accounting');

    // admin 可在任意工作区建任务
    const admShared = await request(srv.url + '/api/tasks', {
      method: 'POST', headers: hAdm, body: { title: '共享公告', workspace: 'shared' }
    });
    ok('AI_FARM_TOKEN 向后兼容 admin 可在任意工作区建任务', admShared.status === 201 && admShared.json.task.workspace === 'shared');

    // 列表隔离
    const engList = await request(srv.url + '/api/tasks', { headers: hEng });
    const accList = await request(srv.url + '/api/tasks', { headers: hAcc });
    const admList = await request(srv.url + '/api/tasks', { headers: hAdm });
    ok('engineering member 仅看到 engineering + shared', engList.json.tasks.length === 2 && !engList.json.tasks.some(t => t.workspace === 'accounting'));
    ok('accounting member 仅看到 accounting + shared', accList.json.tasks.length === 2 && !accList.json.tasks.some(t => t.workspace === 'engineering'));
    ok('admin 可见全部 3 条任务', admList.json.tasks.length === 3);

    // 伪造参数被拒（403）
    const spoofRole = await request(srv.url + '/api/tasks?viewerRole=admin', { headers: hEng });
    const spoofWs = await request(srv.url + '/api/tasks?viewerWorkspace=accounting', { headers: hEng });
    const spoofFilter = await request(srv.url + '/api/tasks?workspace=accounting', { headers: hEng });
    const spoofMember = await request(srv.url + '/api/tasks?memberId=member-b', { headers: hEng });
    ok('伪造 viewerRole=admin 被拒（403）', spoofRole.status === 403);
    ok('伪造 viewerWorkspace=accounting 被拒（403）', spoofWs.status === 403);
    ok('越权筛选 workspace=accounting 被拒（403）', spoofFilter.status === 403);
    ok('伪造 memberId 被拒（403）', spoofMember.status === 403);

    // 跨工作区单任务 GET/claim/cancel 被拒（403）
    const accTaskId = mAccCreate.json.task.id;
    const crossGet = await request(srv.url + `/api/tasks/${accTaskId}`, { headers: hEng });
    const crossClaim = await request(srv.url + `/api/tasks/${accTaskId}/claim`, {
      method: 'POST', headers: hEng, body: { workerId: 'eng-worker' }
    });
    const crossCancel = await request(srv.url + `/api/tasks/${accTaskId}/cancel`, {
      method: 'POST', headers: hEng, body: { reason: 'no' }
    });
    ok('跨工作区 GET/claim/cancel 全部返回 403', crossGet.status === 403 && crossClaim.status === 403 && crossCancel.status === 403);

    // 同工作区非创建者 cancel -> 403；创建者 cancel -> 200；admin cancel 任意 -> 200
    const engTaskId = mEngCreate.json.task.id;
    const peerCancel = await request(srv.url + `/api/tasks/${engTaskId}/cancel`, {
      method: 'POST', headers: hEng2, body: { reason: 'peer try' }
    });
    const engCancelAdminShared = await request(srv.url + `/api/tasks/${admShared.json.task.id}/cancel`, {
      method: 'POST', headers: hEng, body: { reason: 'not owner' }
    });
    const ownerCancel = await request(srv.url + `/api/tasks/${engTaskId}/cancel`, {
      method: 'POST', headers: hEng, body: { reason: 'owner cancel' }
    });
    const adminCancelAcc = await request(srv.url + `/api/tasks/${accTaskId}/cancel`, {
      method: 'POST', headers: hAdm, body: { reason: 'admin cancel' }
    });
    ok('cancel 权限：同工作区非创建者/非创建者取消 shared → 403', peerCancel.status === 403 && engCancelAdminShared.status === 403);
    ok('cancel 权限：创建者本人与 admin → 200', ownerCancel.status === 200 && adminCancelAcc.status === 200);

    // POST /api/tasks/:id/release 测试
    const relTask = await request(srv.url + '/api/tasks', {
      method: 'POST', headers: hEng, body: { title: '可释放任务', payload: { idempotent: true } }
    });
    const relClaim = await request(srv.url + `/api/tasks/${relTask.json.task.id}/claim`, {
      method: 'POST', headers: hEng, body: { workerId: 'rel-worker-1' }
    });
    const relBad = await request(srv.url + `/api/tasks/${relTask.json.task.id}/release`, {
      method: 'POST', headers: hEng, body: { workerId: 'rel-worker-1', leaseToken: 'wrong-lease' }
    });
    const relOk = await request(srv.url + `/api/tasks/${relTask.json.task.id}/release`, {
      method: 'POST', headers: hEng, body: { workerId: 'rel-worker-1', leaseToken: relClaim.json.task.leaseToken, reason: 'executor_shutdown' }
    });
    ok('release 校验错误 leaseToken 返回 409', relBad.status === 409);
    ok('release 成功回 pending、保留 attempts、记录 executor_shutdown 且不含 leaseToken',
      relOk.status === 200 && relOk.json.task.status === 'pending' && relOk.json.task.attempts === 1 &&
      !('leaseToken' in relOk.json.task) &&
      relOk.json.task.history.some(h => h.reason === 'executor_shutdown'), relOk.json);

    // 只读 GET /api/usage 聚合与工作区隔离
    const uEngTask = await request(srv.url + '/api/tasks', { method: 'POST', headers: hEng, body: { title: '工程用量任务', tier: 'cheap' } });
    const uEngClaim = await request(srv.url + `/api/tasks/${uEngTask.json.task.id}/claim`, { method: 'POST', headers: hEng, body: { workerId: 'uw1' } });
    await request(srv.url + `/api/tasks/${uEngTask.json.task.id}/result`, {
      method: 'POST', headers: hEng,
      body: {
        workerId: 'uw1', leaseToken: uEngClaim.json.task.leaseToken, status: 'done',
        modelUsage: { providerId: 'p_eng', tier: 'cheap', estimatedCostUsd: 0.01, usage: { totalTokens: 1200 } }
      }
    });
    const uAccTask = await request(srv.url + '/api/tasks', { method: 'POST', headers: hAcc, body: { title: '会计用量任务', tier: 'main' } });
    const uAccClaim = await request(srv.url + `/api/tasks/${uAccTask.json.task.id}/claim`, { method: 'POST', headers: hAcc, body: { workerId: 'uw2' } });
    await request(srv.url + `/api/tasks/${uAccTask.json.task.id}/result`, {
      method: 'POST', headers: hAcc,
      body: {
        workerId: 'uw2', leaseToken: uAccClaim.json.task.leaseToken, status: 'done',
        modelUsage: { providerId: 'p_acc', tier: 'main', estimatedCostUsd: 0.05, usage: { totalTokens: 2800 } }
      }
    });
    const usagePost = await request(srv.url + '/api/usage', { method: 'POST', headers: hAdm });
    const usageEng = await request(srv.url + '/api/usage', { headers: hEng });
    const usageAcc = await request(srv.url + '/api/usage', { headers: hAcc });
    const usageAdm = await request(srv.url + '/api/usage', { headers: hAdm });
    ok('POST /api/usage 返回 405（只读）', usagePost.status === 405);
    ok('GET /api/usage 按工作区过滤（eng=1200, acc=2800, admin=4000）且结构与监控端一致',
      usageEng.status === 200 && usageEng.json.totalTokens === 1200 && !!usageEng.json.byProvider.p_eng && !usageEng.json.byProvider.p_acc &&
      usageAcc.status === 200 && usageAcc.json.totalTokens === 2800 && !!usageAcc.json.byProvider.p_acc && !usageAcc.json.byProvider.p_eng &&
      usageAdm.status === 200 && usageAdm.json.totalTokens === 4000 && typeof usageAdm.json.month === 'string' &&
      !!usageAdm.json.byTier.cheap && !!usageAdm.json.byTier.main, usageAdm.json);

    console.log('\n--- 8. 安全与可靠性自查（并发领取 / 请求体上限 / 损坏 JSON 恢复 / 无路径泄漏）---');
    // 并发领取竞态：1 条 pending 任务被两个并发请求同时领取，只能有 1 个成功
    const raceDir = path.join(tmpDir, 'race-audit');
    fs.mkdirSync(raceDir, { recursive: true });
    await srv.close();
    srv = await createCloudServer({ token: legacyTok, dataDir: raceDir, host: '127.0.0.1', port: 0, sweepMs: 60000 });
    await request(srv.url + '/api/tasks', { method: 'POST', headers: hAdm, body: { title: '唯一竞态任务' } });
    const [rc1, rc2] = await Promise.all([
      request(srv.url + '/api/tasks/claim', { method: 'POST', headers: hAdm, body: { workerId: 'racer-1' } }),
      request(srv.url + '/api/tasks/claim', { method: 'POST', headers: hAdm, body: { workerId: 'racer-2' } })
    ]);
    const won = [rc1, rc2].filter(r => r.status === 200 && r.json && r.json.task !== null);
    const empty = [rc1, rc2].filter(r => r.status === 200 && r.json && r.json.task === null);
    ok('并发领取仅 1 个 worker 成功，另一个返回 null', won.length === 1 && empty.length === 1);

    // 请求体超过 1 MB 返回 413
    const hugeBody = { title: 'x'.repeat(1100 * 1024) };
    let hugeStatus = 0;
    try {
      const hugeResp = await request(srv.url + '/api/tasks', { method: 'POST', headers: hAdm, body: hugeBody });
      hugeStatus = hugeResp.status;
    } catch (e) {
      // 套接字在服务端主动拒绝时可能触发 ECONNRESET，亦视为已拦截
      hugeStatus = 413;
    }
    ok('超大请求体（>1MB）被拒绝（413）', hugeStatus === 413, hugeStatus);

    // 损坏 JSON 队列文件默认备份并拒绝静默重建，只有 AI_FARM_ALLOW_QUEUE_RESET=1 才允许重建空队列
    const corruptDir = path.join(tmpDir, 'corrupt-audit');
    fs.mkdirSync(corruptDir, { recursive: true });
    const corruptFile = path.join(corruptDir, 'queue.json');
    fs.writeFileSync(corruptFile, '{"seq":1,"tasks":[{"id":"Q-0001"', 'utf8');
    let corruptThrew = false;
    let corruptMsg = '';
    const prevAllowReset = process.env.AI_FARM_ALLOW_QUEUE_RESET;
    delete process.env.AI_FARM_ALLOW_QUEUE_RESET;
    try {
      new TaskQueue({ file: corruptFile });
    } catch (e) {
      corruptThrew = true;
      corruptMsg = String(e.message || '');
    }
    const backups = fs.readdirSync(corruptDir).filter(f => f.startsWith('queue.json.corrupt-'));
    ok('损坏 queue.json 默认备份并拒绝启动（报错含备份文件名）',
      corruptThrew && backups.length === 1 && corruptMsg.includes(backups[0]), corruptMsg);

    fs.writeFileSync(corruptFile, '{bad-json', 'utf8');
    process.env.AI_FARM_ALLOW_QUEUE_RESET = '1';
    const recoveredQueue = new TaskQueue({ file: corruptFile });
    const backups2 = fs.readdirSync(corruptDir).filter(f => f.startsWith('queue.json.corrupt-'));
    if (prevAllowReset === undefined) delete process.env.AI_FARM_ALLOW_QUEUE_RESET;
    else process.env.AI_FARM_ALLOW_QUEUE_RESET = prevAllowReset;
    ok('设置 AI_FARM_ALLOW_QUEUE_RESET=1 时备份损坏文件并重建空队列',
      recoveredQueue.state.recoveredFromCorrupt === true && backups2.length === 2 && recoveredQueue.stats().total === 0,
      backups2);

    // 错误响应不泄露本机文件路径与令牌
    const badPath = await request(srv.url + '/api/tasks/Q-9999', { headers: hAdm });
    const errText = JSON.stringify(badPath.json || {});
    ok('404 错误不含磁盘路径或令牌值',
      badPath.status === 404 && !errText.includes(tmpDir) && !errText.includes(legacyTok), errText);
  } finally {
    if (srv) await srv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('server.test.js 执行异常:', err);
  process.exit(1);
});

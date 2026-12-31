// AI Farm Windows 执行器 · 真实端到端验证脚本（零 mock）
//
// 流程：
//   1. 启动隔离的临时云端队列服务（127.0.0.1:0 + os.tmpdir()）
//   2. 通过真实 POST /api/tasks 投递一条工程类任务（payload.description）
//   3. 使用真实 TaskExecutor + createDefaultHandler 调用本机 agy CLI（--sandbox --mode plan）
//   4. 校验状态流转 pending -> claimed -> running -> done_unverified
//   5. 校验真实产出：non-empty content、agyConversationId、contentSha256、usage.totalTokens > 0、
//      任务隔离工作目录下 output/result.md 与 output/execution-record.json 落盘且哈希一致
//   6. 通过 POST /api/tasks/:id/verify (approve) 验证 done_unverified -> verified
//   7. 负向验证：远端地址拒绝 AI_FARM_HANDLER=echo 与 echo 结果回写 done_unverified
//
// 运行方式：node ai_dispatch/scripts/verify-executor-live.js
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { createCloudServer } = require('../src/server/server');
const { loadExecutorConfig } = require('../src/executor/config');
const { createDefaultHandler } = require('../src/executor/handlers');
const { TaskExecutor, validateResultBeforeReport } = require('../src/executor/executor');
const { parseAgyPrintJson } = require('../src/core/agy-direct');
const taskWorkdir = require('../src/core/task-workdir');

function httpJson(url, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = o.body !== undefined ? Buffer.from(JSON.stringify(o.body), 'utf8') : null;
    const headers = Object.assign({ Accept: 'application/json' }, o.headers || {});
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = body.length;
    }
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: o.method || 'GET',
      headers,
      timeout: 15000
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* ignore */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-live-e2e-'));
  const srvDir = path.join(tmpRoot, 'server');
  const dataDir = path.join(tmpRoot, 'executor-data');
  const workdirBase = path.join(tmpRoot, 'workdirs');
  fs.mkdirSync(srvDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workdirBase, { recursive: true });

  const adminToken = 'live-adm-' + crypto.randomBytes(18).toString('hex');
  const execToken = 'live-exe-' + crypto.randomBytes(18).toString('hex');
  let srv = null;
  const checks = [];
  const assertCheck = (name, cond, detail) => {
    checks.push({ name, ok: Boolean(cond), detail });
    if (!cond) {
      console.error(`FAIL  ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
    } else {
      console.log(`PASS  ${name}`);
    }
  };

  try {
    // 1. 负向验证：远端地址拒绝 echo 配置与 echo 结果回写
    let remoteCfgRejected = false;
    try {
      loadExecutorConfig({
        AI_FARM_SERVER_URL: 'https://farm.dannyhsu.top',
        AI_FARM_EXECUTOR_TOKEN: execToken,
        AI_FARM_HANDLER: 'echo'
      });
    } catch (e) {
      remoteCfgRejected = /echo/.test(e.message);
    }
    assertCheck('远端队列拒绝 AI_FARM_HANDLER=echo 配置', remoteCfgRejected);

    let remoteEchoResultRejected = false;
    try {
      validateResultBeforeReport({ result: { mode: 'echo', taskId: 'Q-NEG' } }, { serverUrl: 'https://farm.dannyhsu.top' });
    } catch (e) {
      remoteEchoResultRejected = /echo/.test(e.message);
    }
    assertCheck('远端队列拒绝 echo 结果回写 done_unverified', remoteEchoResultRejected);

    const tfParsed = parseAgyPrintJson('plain non-json warning banner');
    assertCheck('parseAgyPrintJson 拒绝 TEXT_FALLBACK 非结构化输出（ok=false, FAIL）',
      tfParsed.ok === false && tfParsed.status === 'TEXT_FALLBACK' && tfParsed.gateStatus === 'FAIL', tfParsed);

    // 2. 启动隔离云端队列服务（默认禁 echo）
    srv = await createCloudServer({
      token: adminToken,
      memberTokens: {
        [execToken]: { memberId: 'win-eng-live', accessRole: 'executor', workspace: 'engineering' }
      },
      dataDir: srvDir,
      host: '127.0.0.1',
      port: 0,
      dispatchMode: 'auto',
      autoDispatchAllowlist: '*',
      sweepMs: 60000
    });

    // 3. 通过 HTTP 创建真实工程重活任务（触发三路分工 -> Antigravity agy CLI 真执行）
    const createResp = await httpJson(srv.url + '/api/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + adminToken },
      body: {
        title: '代码架构重构审查：只读输出核验 JSON',
        workspace: 'engineering',
        priority: 5,
        payload: {
          description: '请不要调用任何工具，直接用一行纯 JSON 回复：{"e2e":"real_agy","check":"anti_fake_done","sum":42}'
        }
      }
    });
    assertCheck('POST /api/tasks 创建任务成功', createResp.status === 201 && createResp.json && createResp.json.task, createResp.status);
    const taskId = createResp.json.task.id;

    // 4. 运行真实 TaskExecutor + createDefaultHandler（零 mock）
    const cfg = loadExecutorConfig({
      serverUrl: srv.url,
      token: execToken,
      workerId: 'win-eng-live',
      pollMs: 50,
      leaseMs: 180000,
      heartbeatMs: 15000,
      handlerMode: 'default',
      agyTimeoutSec: 90
    });
    const handler = createDefaultHandler({
      dataDir,
      appDir: path.join(__dirname, '..'),
      allowAgyDirect: cfg.allowAgyDirect,
      agyTimeoutSec: cfg.agyTimeoutSec
    });
    const logs = [];
    const executor = new TaskExecutor({
      config: cfg,
      handler,
      workdirBase,
      logger: {
        info: m => logs.push(m),
        warn: m => logs.push('[WARN] ' + m),
        error: m => logs.push('[ERR] ' + m)
      }
    });

    const worked = await executor.runOnce();
    assertCheck('TaskExecutor.runOnce() 领取并执行真实任务', worked === true, { stats: executor.stats });

    const detailResp = await httpJson(srv.url + `/api/tasks/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: 'Bearer ' + adminToken }
    });
    const task = detailResp.json && detailResp.json.task;
    const res = (task && task.result) || {};
    assertCheck('任务状态进入 done_unverified（未自标 verified）',
      task && task.status === 'done_unverified' && res.mode === 'agy-direct' && res.executed === true,
      { status: task && task.status, mode: res.mode, error: task && task.error });
    assertCheck('返回真实可核验内容与 SHA-256 / agyConversationId',
      typeof res.content === 'string' && res.content.trim().length > 0 &&
      typeof res.contentSha256 === 'string' && res.contentSha256.length === 64 &&
      typeof res.agyConversationId === 'string' && res.agyConversationId.length > 0,
      { contentChars: res.contentChars, hasSha: Boolean(res.contentSha256), hasConv: Boolean(res.agyConversationId) });
    assertCheck('记录真实模型用量（usage.totalTokens > 0）',
      task && task.modelUsage && task.modelUsage.usage && task.modelUsage.usage.totalTokens > 0,
      task && task.modelUsage);

    // 5. 校验隔离工作目录落盘产出与 SHA-256 一致
    const ticket = (task.routing && task.routing.ticket) || task.ticket || null;
    const workdirKey = (ticket && ticket.workdirKey) || task.id;
    const wd = taskWorkdir.taskWorkdirRoot(workdirBase, workdirKey);
    const resultFile = path.join(wd, 'output', 'result.md');
    const recordFile = path.join(wd, 'output', 'execution-record.json');
    const diskContent = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8') : '';
    const diskSha = diskContent ? crypto.createHash('sha256').update(diskContent, 'utf8').digest('hex') : '';
    const diskRecord = fs.existsSync(recordFile) ? JSON.parse(fs.readFileSync(recordFile, 'utf8')) : null;
    assertCheck('隔离工作目录 output/result.md 与 execution-record.json 哈希一致',
      diskSha === res.contentSha256 && diskRecord && diskRecord.contentSha256 === res.contentSha256 &&
      diskRecord.agyConversationId === res.agyConversationId,
      { diskSha, expectedSha: res.contentSha256, hasRecord: Boolean(diskRecord) });

    // 6. 校验独立复核 approve -> verified
    const verifyResp = await httpJson(srv.url + `/api/tasks/${encodeURIComponent(taskId)}/verify`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + adminToken },
      body: { verdict: 'approve', note: 'live E2E verified' }
    });
    assertCheck('独立复核 approve 后转入 verified',
      verifyResp.status === 200 && verifyResp.json && verifyResp.json.task && verifyResp.json.task.status === 'verified',
      verifyResp.status);

    // 7. 服务端默认禁 echo 实测（真实 HTTP POST /api/tasks/:id/result 返回 400）
    const negCreate = await httpJson(srv.url + '/api/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + adminToken },
      body: { title: '服务端禁 echo 负向实测', workspace: 'engineering', payload: { description: 'negative test' } }
    });
    const negClaim = await httpJson(srv.url + '/api/tasks/claim', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + execToken },
      body: { workerId: 'win-eng-live', leaseMs: 10000 }
    });
    const negTaskId = negClaim.json && negClaim.json.task && negClaim.json.task.id;
    const negLease = negClaim.json && negClaim.json.task && negClaim.json.task.leaseToken;
    const negRes = await httpJson(srv.url + `/api/tasks/${encodeURIComponent(negTaskId)}/result`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + execToken },
      body: { workerId: 'win-eng-live', leaseToken: negLease, status: 'done_unverified', result: { mode: 'echo', taskId: negTaskId } }
    });
    assertCheck('真实服务端默认 HTTP 400 拒绝 echo 回写 done_unverified',
      negCreate.status === 201 && negClaim.status === 200 && negRes.status === 400,
      { create: negCreate.status, claim: negClaim.status, result: negRes.status });

    // 输出结构化证据摘要（不含任何令牌）
    console.log('\n=== LIVE E2E EVIDENCE SUMMARY ===');
    console.log(JSON.stringify({
      taskId,
      mode: res.mode,
      providerId: res.providerId,
      model: res.model,
      readonly: res.readonly,
      agyConversationId: res.agyConversationId,
      latencyMs: res.latencyMs,
      durationSeconds: res.durationSeconds,
      numTurns: res.numTurns,
      contentChars: res.contentChars,
      contentSha256: res.contentSha256,
      contentPreview: String(res.content || '').trim().slice(0, 200),
      usage: task.modelUsage && task.modelUsage.usage,
      artifactRelPath: res.artifactRelPath,
      evidenceRecordRelPath: res.evidenceRecordRelPath,
      statusBeforeVerify: task.status,
      statusAfterVerify: verifyResp.json && verifyResp.json.task && verifyResp.json.task.status,
      passed: checks.filter(c => c.ok).length,
      failed: checks.filter(c => !c.ok).length
    }, null, 2));

    const failCount = checks.filter(c => !c.ok).length;
    if (failCount > 0) process.exit(1);
  } finally {
    if (srv) await srv.close();
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

main().catch(err => {
  console.error('[LIVE E2E FAILED]', err && err.message ? err.message : err);
  process.exit(1);
});

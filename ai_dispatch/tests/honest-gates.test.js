'use strict';

// Honest Gates 专项测试（15 套单元测试之一）：
//   1. done_unverified -> verified 状态机（执行者不可直达 verified，仅复核可转 verified）
//   2. 默认 dry-run 派工（云端 /api/dispatch + /api/tasks dryRun + 桌面 buildDispatchPreview）
//   3. UNMEASURED 状态与聚合优先级（FAIL > UNMEASURED > PASS）
//   4. Watchdog 守卫故障注入自测（默认禁用 UNMEASURED，证明会报警才启用，日志落盘）

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const {
  GATE_STATUS,
  normalizeGateStatus,
  aggregateGateStatus,
  summarizeGates,
  classifyModelProbe,
  classifyMemberProbe,
  classifyWatchdogSelfTest,
  classifyScreenMonitor,
  classifyQuotaEstimate,
  classifyCloudHealth
} = require('../src/core/honest-status');
const { buildDispatchPreview } = require('../src/core/dispatch-preview');
const { WatchdogStore } = require('../src/server/watchdog');
const { TaskQueue, QUEUE_STATUS } = require('../src/server/queue');
const { createCloudServer } = require('../src/server/server');

let pass = 0;
let fail = 0;

function ok(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('  [PASS] ' + name);
  } else {
    fail += 1;
    console.error('  [FAIL] ' + name, detail !== undefined ? JSON.stringify(detail) : '');
  }
}

function makeToken() {
  return crypto.randomBytes(24).toString('hex');
}

function request(url, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const o = opts || {};
    const body = o.body !== undefined ? Buffer.from(JSON.stringify(o.body), 'utf8') : null;
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: o.method || 'GET',
      headers: Object.assign(
        body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {},
        o.headers || {}
      )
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-honest-gates-'));
  const adminTok = makeToken();
  const engTok = makeToken();
  const accTok = makeToken();
  const execEngTok = makeToken();
  const memberTokens = {
    [adminTok]: { memberId: 'admin', accessRole: 'admin', workspace: 'shared' },
    [engTok]: { memberId: 'eng-member', accessRole: 'member', workspace: 'engineering' },
    [accTok]: { memberId: 'acc-member', accessRole: 'member', workspace: 'accounting' },
    [execEngTok]: { memberId: 'exec-eng', accessRole: 'executor', workspace: 'engineering' }
  };
  const hAdm = { Authorization: 'Bearer ' + adminTok };
  const hEng = { Authorization: 'Bearer ' + engTok };
  const hAcc = { Authorization: 'Bearer ' + accTok };
  const hExec = { Authorization: 'Bearer ' + execEngTok };

  let srv = null;
  let srvSkip = null;
  let srvFault = null;

  try {
    console.log('\n--- 1. UNMEASURED 状态与优先级（FAIL > UNMEASURED > PASS）---');
    ok('空检查列表聚合为 UNMEASURED', aggregateGateStatus([]) === GATE_STATUS.UNMEASURED);
    ok('未知状态归一化为 UNMEASURED', normalizeGateStatus('unknown_val') === GATE_STATUS.UNMEASURED);
    ok('全 PASS 才聚合为 PASS', aggregateGateStatus(['PASS', 'PASS']) === GATE_STATUS.PASS);
    ok('UNMEASURED 优先级高于 PASS', aggregateGateStatus(['PASS', 'UNMEASURED']) === GATE_STATUS.UNMEASURED);
    ok('FAIL 优先级高于 UNMEASURED 与 PASS',
      aggregateGateStatus(['PASS', 'UNMEASURED', 'FAIL']) === GATE_STATUS.FAIL &&
      aggregateGateStatus(['UNMEASURED', 'FAIL']) === GATE_STATUS.FAIL);
    const sum = summarizeGates([
      { id: 'a', status: 'PASS' },
      { id: 'b', status: 'UNMEASURED' },
      { id: 'c', status: 'FAIL' }
    ]);
    ok('summarizeGates 统计各状态数量并取最高优先级',
      sum.status === 'FAIL' && sum.counts.PASS === 1 && sum.counts.UNMEASURED === 1 && sum.counts.FAIL === 1, sum);

    ok('classifyModelProbe 映射正确',
      classifyModelProbe(null).status === 'UNMEASURED' &&
      classifyModelProbe({ status: '未探测' }).status === 'UNMEASURED' &&
      classifyModelProbe({ status: '未配置密钥' }).status === 'UNMEASURED' &&
      classifyModelProbe({ status: '限流' }).status === 'UNMEASURED' &&
      classifyModelProbe({ status: '可用' }).status === 'PASS' &&
      classifyModelProbe({ status: '密钥无效' }).status === 'FAIL' &&
      classifyModelProbe({ status: '连接失败' }).status === 'FAIL');
    ok('classifyMemberProbe 映射正确',
      classifyMemberProbe(null).status === 'UNMEASURED' &&
      classifyMemberProbe({ enabled: false }).status === 'UNMEASURED' &&
      classifyMemberProbe({ runtime: { probeStatus: '未验证' } }).status === 'UNMEASURED' &&
      classifyMemberProbe({ runtime: { probeStatus: '可用' } }).status === 'PASS' &&
      classifyMemberProbe({ runtime: { probeStatus: '异常' } }).status === 'FAIL');
    ok('classifyWatchdogSelfTest 映射正确',
      classifyWatchdogSelfTest(null).status === 'UNMEASURED' &&
      classifyWatchdogSelfTest({ status: 'PASS', enabled: false }).status === 'UNMEASURED' &&
      classifyWatchdogSelfTest({ status: 'PASS', enabled: true }).status === 'PASS' &&
      classifyWatchdogSelfTest({ status: 'FAIL', enabled: false }).status === 'FAIL');
    ok('classifyScreenMonitor 映射正确',
      classifyScreenMonitor(null).status === 'UNMEASURED' &&
      classifyScreenMonitor({ enabled: false }).status === 'UNMEASURED' &&
      classifyScreenMonitor({ ocrAvailable: false }).status === 'UNMEASURED' &&
      classifyScreenMonitor({ error: 'boom' }).status === 'FAIL' &&
      classifyScreenMonitor({ enabled: true, ocrAvailable: true, count: 1 }).status === 'PASS');
    ok('classifyQuotaEstimate 映射正确',
      classifyQuotaEstimate(null).status === 'UNMEASURED' &&
      classifyQuotaEstimate({ hasLimit: false, estimatedTokens: 100, priceKnown: false }).status === 'UNMEASURED' &&
      classifyQuotaEstimate({ hasLimit: true, estimatedTokens: 100, priceKnown: true, exceeded: true }).status === 'FAIL' &&
      classifyQuotaEstimate({ hasLimit: true, estimatedTokens: 100, priceKnown: true, exceeded: false }).status === 'PASS');
    ok('classifyCloudHealth 映射正确',
      classifyCloudHealth(null).status === 'UNMEASURED' &&
      classifyCloudHealth({ ok: false, error: 'down' }).status === 'FAIL' &&
      classifyCloudHealth({ ok: true, watchdog: { status: 'UNMEASURED', enabled: false } }).status === 'UNMEASURED' &&
      classifyCloudHealth({ ok: true, watchdog: { status: 'PASS', enabled: true } }).status === 'PASS');

    console.log('\n--- 2. 桌面端派工 dry-run 预览（buildDispatchPreview）---');
    const prevUnm = buildDispatchPreview({
      task: { id: 'T-001', title: '测试预览', workspace: 'engineering', modelTier: 'cheap' },
      member: { id: 'GPT', name: 'GPT', enabled: true },
      channel: 'handoff',
      promptText: '测试提示词内容'
    });
    ok('无单价时 buildDispatchPreview 返回 UNMEASURED 且 dryRun=true',
      prevUnm.dryRun === true && prevUnm.dispatched === false &&
      prevUnm.requiresConfirm === true && prevUnm.quota.gateStatus === 'UNMEASURED', prevUnm);

    const prevFail = buildDispatchPreview({
      task: { id: 'T-002', title: '超额预览', workspace: 'engineering', modelTier: 'main' },
      member: { id: 'GPT', name: 'GPT', enabled: true, costLimit: { monthlyTokens: 1000 } },
      channel: 'api',
      promptText: 'a'.repeat(500),
      provider: { defaultModel: 'mock-m', inputPricePer1k: 0.001 },
      usage: { monthlyTokens: 900 }
    });
    ok('超出月度上限时 buildDispatchPreview 返回 FAIL',
      prevFail.quota.gateStatus === 'FAIL' && prevFail.quota.exceeded === true, prevFail);

    const prevPass = buildDispatchPreview({
      task: { id: 'T-003', title: '正常预览', workspace: 'engineering', modelTier: 'cheap' },
      member: { id: 'GPT', name: 'GPT', enabled: true, costLimit: { monthlyTokens: 5000 } },
      channel: 'api',
      promptText: 'hello world',
      provider: { defaultModel: 'mock-m', inputPricePer1k: 0.001 },
      usage: { monthlyTokens: 100 }
    });
    ok('有单价且在额度内时 buildDispatchPreview 返回 PASS',
      prevPass.quota.gateStatus === 'PASS' && prevPass.quota.exceeded === false, prevPass);

    console.log('\n--- 3. Watchdog 默认禁用（fail-closed）与隔离故障自测 ---');
    const standaloneWd = new WatchdogStore({ file: path.join(tmpDir, 'standalone-alerts.json') });
    ok('新建 WatchdogStore 默认 enabled=false 且状态为 UNMEASURED',
      standaloneWd.enabled === false && standaloneWd.getSelfTestStatus().status === 'UNMEASURED');

    const skipDir = path.join(tmpDir, 'skip-wd');
    srvSkip = await createCloudServer({
      memberTokens, dataDir: skipDir, host: '127.0.0.1', port: 0,
      skipWatchdogSelfTest: true, sweepMs: 60000
    });
    const skipHealth = await request(srvSkip.url + '/healthz', { headers: hAdm });
    ok('skipWatchdogSelfTest 启动时守卫保持禁用且 healthz.watchdog=UNMEASURED',
      srvSkip.queue.watchdog.enabled === false &&
      skipHealth.status === 200 &&
      skipHealth.json.watchdog.status === 'UNMEASURED' &&
      skipHealth.json.honestGate.status === 'UNMEASURED', skipHealth.json);
    await srvSkip.close();
    srvSkip = null;

    // 默认启动：自动执行 4 项隔离故障自测，通过后启用，且生产告警表零污染
    // 显式传 screenOcrEngine:'none' 以确定性验证 OCR 降级时 healthz.honestGate 报 UNMEASURED（UNMEASURED > PASS）
    const normalDir = path.join(tmpDir, 'normal');
    srv = await createCloudServer({
      memberTokens, dataDir: normalDir, host: '127.0.0.1', port: 0,
      screenOcrEngine: 'none',
      dispatchMode: 'auto', autoDispatchAllowlist: '*', sweepMs: 60000
    });
    const stRes = await request(srv.url + '/healthz', { headers: hAdm });
    const wdSt = stRes.json && stRes.json.watchdog;
    const logPath = path.join(normalDir, wdSt.logFile);
    const logLines = fs.existsSync(logPath)
      ? fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean)
      : [];
    ok('默认启动 4 项隔离故障自测通过、enabled=true、写 JSONL 日志且生产告警表零假告警',
      wdSt.status === 'PASS' && wdSt.enabled === true &&
      Array.isArray(wdSt.checks) && wdSt.checks.length === 4 &&
      srv.queue.watchdog.countOpen() === 0 &&
      logLines.length === 1, { wdSt, openAlerts: srv.queue.watchdog.countOpen(), logCount: logLines.length });
    ok('OCR 未就绪（degraded_hash_only）时即使 Watchdog PASS，healthz.honestGate 仍标 UNMEASURED（UNMEASURED > PASS）',
      stRes.json.screenMonitor.ocrAvailable === false &&
      stRes.json.honestGate.status === 'UNMEASURED', stRes.json.honestGate);

    // 故障注入失败：守卫保持禁用，healthz.honestGate 为 FAIL，sweepTimer 不自动回收
    const faultDir = path.join(tmpDir, 'fault-wd');
    srvFault = await createCloudServer({
      memberTokens, dataDir: faultDir, host: '127.0.0.1', port: 0,
      simulateWatchdogFault: 'lease_expired',
      dispatchMode: 'auto', autoDispatchAllowlist: '*',
      allowFaultInjectionApi: false,
      sweepMs: 60
    });
    const faultHealth = await request(srvFault.url + '/healthz', { headers: hAdm });
    const faultTask = srvFault.queue.create({ title: 'no-sweep-when-disabled', workspace: 'shared', payload: { idempotent: true } }).task;
    srvFault.queue.claim({ taskId: faultTask.id, workerId: 'w1', leaseMs: 50 });
    await new Promise(r => setTimeout(r, 150));
    const rawStateAfter = srvFault.queue.state.tasks.find(t => t.id === faultTask.id);
    ok('自测注入失败后守卫禁用（FAIL）且 sweepTimer 不自动回收租约',
      srvFault.queue.watchdog.enabled === false &&
      faultHealth.json.watchdog.status === 'FAIL' &&
      faultHealth.json.honestGate.status === 'FAIL' &&
      rawStateAfter && rawStateAfter.status === QUEUE_STATUS.CLAIMED,
      { enabled: srvFault.queue.watchdog.enabled, gate: faultHealth.json.honestGate, taskStatus: rawStateAfter && rawStateAfter.status });

    // API 权限：GET member/admin 200, executor 403；POST 仅 admin，且默认忽略请求里的 simulateFault
    const wdGetExec = await request(srvFault.url + '/api/watchdog/selftest', { headers: hExec });
    const wdGetEng = await request(srvFault.url + '/api/watchdog/selftest', { headers: hEng });
    const wdPostEng = await request(srvFault.url + '/api/watchdog/selftest', { method: 'POST', headers: hEng, body: {} });
    const wdPostAdm = await request(srvFault.url + '/api/watchdog/selftest', {
      method: 'POST', headers: hAdm, body: { simulateFault: 'lease_expired' }
    });
    ok('GET /api/watchdog/selftest 鉴权正确且 POST 默认忽略外部 simulateFault（admin 重跑后恢复启用）',
      wdGetExec.status === 403 && wdGetEng.status === 200 &&
      wdPostEng.status === 403 &&
      wdPostAdm.status === 200 && wdPostAdm.json.ok === true &&
      srvFault.queue.watchdog.enabled === true,
      { wdGetExec: wdGetExec.status, wdGetEng: wdGetEng.status, wdPostEng: wdPostEng.status, wdPostAdm: wdPostAdm.json });
    await srvFault.close();
    srvFault = null;

    console.log('\n--- 4. done_unverified -> verified 状态机 ---');
    const c1 = await request(srv.url + '/api/tasks', {
      method: 'POST', headers: hEng, body: { title: '待验流程任务' }
    });
    const tId = c1.json.task.id;
    const cl1 = await request(srv.url + `/api/tasks/${tId}/claim`, {
      method: 'POST', headers: hExec, body: {}
    });
    const leaseToken = cl1.json.task.leaseToken;

    const badVerified = await request(srv.url + `/api/tasks/${tId}/result`, {
      method: 'POST', headers: hExec,
      body: { leaseToken, status: 'verified', result: 'skip review' }
    });
    ok('执行者直接报告 verified 被拒（403）', badVerified.status === 403, badVerified.json);

    const repDone = await request(srv.url + `/api/tasks/${tId}/result`, {
      method: 'POST', headers: hExec,
      body: { leaseToken, status: 'done', result: 'work output' }
    });
    ok('执行者报告 done 强制落入 done_unverified',
      repDone.status === 200 && repDone.json.task.status === 'done_unverified', repDone.json);

    const canDu = await request(srv.url + `/api/tasks/${tId}/cancel`, {
      method: 'POST', headers: hEng, body: { reason: 'try cancel' }
    });
    ok('done_unverified 不可取消（409）且不被终态清理删除',
      canDu.status === 409 && srv.queue.pruneExpiredTerminal(Date.now() + 365 * 24 * 3600 * 1000).length === 0);

    const verExec = await request(srv.url + `/api/tasks/${tId}/verify`, {
      method: 'POST', headers: hExec, body: { verdict: 'approve' }
    });
    const verAcc = await request(srv.url + `/api/tasks/${tId}/verify`, {
      method: 'POST', headers: hAcc, body: { verdict: 'approve' }
    });
    ok('executor 与跨工作区 member 无法复核（403）',
      verExec.status === 403 && verAcc.status === 403);

    const verRej = await request(srv.url + `/api/tasks/${tId}/verify`, {
      method: 'POST', headers: hEng, body: { verdict: 'reject', note: '需补充证据' }
    });
    ok('复核退回 done_unverified -> pending',
      verRej.status === 200 && verRej.json.task.status === 'pending', verRej.json);

    const cl2 = await request(srv.url + `/api/tasks/${tId}/claim`, {
      method: 'POST', headers: hExec, body: {}
    });
    await request(srv.url + `/api/tasks/${tId}/result`, {
      method: 'POST', headers: hExec,
      body: { leaseToken: cl2.json.task.leaseToken, status: 'done_unverified', result: 'revised output' }
    });
    const verOk = await request(srv.url + `/api/tasks/${tId}/verify`, {
      method: 'POST', headers: hEng, body: { verdict: 'approve', note: 'verified ok' }
    });
    const verDup = await request(srv.url + `/api/tasks/${tId}/verify`, {
      method: 'POST', headers: hEng, body: { verdict: 'approve' }
    });
    ok('复核通过 done_unverified -> verified，重复复核被拒（409）',
      verOk.status === 200 && verOk.json.task.status === 'verified' &&
      verOk.json.task.verifiedBy === 'eng-member' && !!verOk.json.task.verifiedAt &&
      verDup.status === 409, verOk.json);

    // 兼容历史 queue.json status: 'done'
    const legacyFile = path.join(tmpDir, 'legacy-done.json');
    fs.writeFileSync(legacyFile, JSON.stringify({
      schemaVersion: 2,
      seq: 1,
      tasks: [{ id: 'Q-0001', title: 'legacy', status: 'done', workspace: 'shared' }]
    }), 'utf8');
    const legacyQ = new TaskQueue({ file: legacyFile });
    ok('历史 queue.json 中的 status=done 可正常加载且不进隔离',
      legacyQ.get('Q-0001').status === QUEUE_STATUS.DONE);
    legacyQ.close();

    console.log('\n--- 5. 云端派工默认 dry-run 与权限一致性 ---');
    const beforeSeq = srv.queue.state.seq;
    const beforeTotal = srv.queue.stats().total;
    const dDry = await request(srv.url + '/api/dispatch', {
      method: 'POST', headers: hEng, body: { title: 'dry-run 云端任务', tier: 'cheap' }
    });
    ok('POST /api/dispatch 默认 dry-run 且不入队、不自增 seq',
      dDry.status === 200 && dDry.json.dryRun === true && dDry.json.dispatched === false &&
      dDry.json.preview.quota.gateStatus === 'UNMEASURED' &&
      srv.queue.state.seq === beforeSeq && srv.queue.stats().total === beforeTotal, dDry.json);

    const dCrossWs = await request(srv.url + '/api/dispatch', {
      method: 'POST', headers: hEng, body: { title: '跨区探测', workspace: 'accounting' }
    });
    const dRev = await request(srv.url + '/api/dispatch', {
      method: 'POST', headers: hEng, body: { title: '越权 review', tier: 'review' }
    });
    const dExec = await request(srv.url + '/api/dispatch', {
      method: 'POST', headers: hExec, body: { title: 'exec 越权' }
    });
    ok('dry-run 权限与真实创建一致（跨区/review/executor 均 403）',
      dCrossWs.status === 403 && dRev.status === 403 && dExec.status === 403,
      { dCrossWs: dCrossWs.status, dRev: dRev.status, dExec: dExec.status });

    const tDry = await request(srv.url + '/api/tasks', {
      method: 'POST', headers: hEng, body: { title: 'tasks dryRun', dryRun: true }
    });
    ok('POST /api/tasks dryRun:true 返回预览且不入队',
      tDry.status === 200 && tDry.json.dryRun === true && srv.queue.state.seq === beforeSeq, tDry.json);

    const dReal = await request(srv.url + '/api/dispatch', {
      method: 'POST', headers: hEng, body: { title: '确认派发任务', confirm: true }
    });
    ok('POST /api/dispatch confirm:true 真实入队（201）',
      dReal.status === 201 && dReal.json.dryRun === false && dReal.json.dispatched === true &&
      srv.queue.state.seq === beforeSeq + 1, dReal.json);
  } finally {
    if (srv) await srv.close();
    if (srvSkip) await srvSkip.close();
    if (srvFault) await srvFault.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('honest-gates.test.js 执行异常:', err);
  process.exit(1);
});

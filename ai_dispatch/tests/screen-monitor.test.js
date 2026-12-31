// AI Farm · 画面监测单元测试（鉴权、隔离、限大小、清理、卡死检测、等待确认检测、降级、执行器隔离与桌面 core）
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { createCloudServer } = require('../src/server/server');
const { MAX_SCREENSHOT_BYTES, isValidJpegBuffer, sanitizeId } = require('../src/server/screen-monitor');
const { loadExecutorConfig } = require('../src/executor/config');
const { QueueClient } = require('../src/executor/client');
const { ScreenCaptureAgent } = require('../src/executor/screen-capture');
const { TaskExecutor } = require('../src/executor/executor');
const { createEchoHandler } = require('../src/executor/handlers');
const cloudMod = require('../src/core/cloud');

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

function makeFakeJpeg(tag, extraLen) {
  const header = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const body = Buffer.from(String(tag || 'frame'), 'utf8');
  const pad = extraLen > 0 ? Buffer.alloc(extraLen, 0x2A) : Buffer.alloc(0);
  const footer = Buffer.from([0xFF, 0xD9]);
  return Buffer.concat([header, body, pad, footer]);
}

function rawHttp(urlStr, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const body = o.body;
    const headers = Object.assign({}, o.headers || {});
    if (body !== undefined && headers['Content-Length'] === undefined) {
      headers['Content-Length'] = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body);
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
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch (e) { /* binary */ }
        resolve({ status: res.statusCode, headers: res.headers, buffer: buf, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function makeFakeSafeStorage() {
  const key = crypto.randomBytes(16);
  const xor = b => {
    const out = Buffer.alloc(b.length);
    for (let i = 0; i < b.length; i++) out[i] = b[i] ^ key[i % key.length];
    return out;
  };
  return {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.concat([Buffer.from('ENC:'), xor(Buffer.from(String(s), 'utf8'))]),
    decryptString: b => xor(Buffer.from(b).subarray(4)).toString('utf8')
  };
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-screen-test-'));
  const admTok = 'sm-adm-' + crypto.randomBytes(18).toString('hex');
  const engMemTok = 'sm-em-' + crypto.randomBytes(18).toString('hex');
  const accMemTok = 'sm-am-' + crypto.randomBytes(18).toString('hex');
  const engExecTok = 'sm-ee-' + crypto.randomBytes(18).toString('hex');
  const accExecTok = 'sm-ae-' + crypto.randomBytes(18).toString('hex');

  let fakeNow = 1700000000000;
  let ocrTextToReturn = '';
  const warnings = [];
  const srvDir = path.join(tmpRoot, 'srv');
  const srv = await createCloudServer({
    dataDir: srvDir,
    host: '127.0.0.1',
    port: 0,
    memberTokens: {
      [admTok]: { memberId: 'admin-1', accessRole: 'admin', workspace: 'shared' },
      [engMemTok]: { memberId: 'mem-eng', accessRole: 'member', workspace: 'engineering' },
      [accMemTok]: { memberId: 'mem-acc', accessRole: 'member', workspace: 'accounting' },
      [engExecTok]: { memberId: 'exec-eng', accessRole: 'executor', workspace: 'engineering' },
      [accExecTok]: { memberId: 'exec-acc', accessRole: 'executor', workspace: 'accounting' }
    },
    dispatchMode: 'auto',
    autoDispatchAllowlist: '*',
    allowEchoResult: true,
    screenOcrFn: () => ocrTextToReturn,
    screenWaitKeywords: '等待确认,需要签名,Approve',
    now: () => fakeNow,
    warn: m => warnings.push(String(m)),
    sweepMs: 60000
  });

  try {
    console.log('--- 1. 基础校验与鉴权 ---');
    ok('JPEG 魔数校验与 sanitizeId 防穿越',
      isValidJpegBuffer(makeFakeJpeg('a')) &&
      !isValidJpegBuffer(Buffer.from('not-a-jpeg')) &&
      sanitizeId('../evil') === '' &&
      sanitizeId('exec-eng') === 'exec-eng');

    const noAuth = await rawHttp(srv.url + '/api/screenshots', { method: 'POST', body: makeFakeJpeg('x'), headers: { 'Content-Type': 'image/jpeg' } });
    const memPost = await rawHttp(srv.url + '/api/screenshots', { method: 'POST', body: makeFakeJpeg('x'), headers: { Authorization: 'Bearer ' + engMemTok, 'Content-Type': 'image/jpeg' } });
    const admPost = await rawHttp(srv.url + '/api/screenshots', { method: 'POST', body: makeFakeJpeg('x'), headers: { Authorization: 'Bearer ' + admTok, 'Content-Type': 'image/jpeg' } });
    const spoofExec = await rawHttp(srv.url + '/api/screenshots', { method: 'POST', body: makeFakeJpeg('x'), headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg', 'X-Executor-Id': 'exec-acc' } });
    ok('POST /api/screenshots 仅允许 executor 且防伪造 X-Executor-Id',
      noAuth.status === 401 && memPost.status === 403 && admPost.status === 403 && spoofExec.status === 403,
      { noAuth: noAuth.status, memPost: memPost.status, admPost: admPost.status, spoofExec: spoofExec.status });

    const badMime = await rawHttp(srv.url + '/api/screenshots', { method: 'POST', body: '{"a":1}', headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'application/json' } });
    const badMagic = await rawHttp(srv.url + '/api/screenshots', { method: 'POST', body: Buffer.from('PNG-NOT-JPEG-CONTENT'), headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' } });
    const tooBig = await rawHttp(srv.url + '/api/screenshots', { method: 'POST', body: makeFakeJpeg('big', MAX_SCREENSHOT_BYTES), headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' } });
    ok('拒绝非 JPEG、错 Content-Type 与超 500KB 图片（400/413）',
      badMime.status === 400 && badMagic.status === 400 && tooBig.status === 413,
      { badMime: badMime.status, badMagic: badMagic.status, tooBig: tooBig.status });

    console.log('\n--- 2. 上报、读取隔离与 executor 互不可见 ---');
    const engImg = makeFakeJpeg('eng-frame-1');
    const accImg = makeFakeJpeg('acc-frame-1');
    const upEng = await rawHttp(srv.url + '/api/screenshots', {
      method: 'POST', body: engImg,
      headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg', 'X-Capture-Target': 'window:Antigravity' }
    });
    const upAcc = await rawHttp(srv.url + '/api/screenshots', {
      method: 'POST', body: accImg,
      headers: { Authorization: 'Bearer ' + accExecTok, 'Content-Type': 'image/jpeg' }
    });
    ok('两个工作区的 executor 上报 JPEG 成功（201）',
      upEng.status === 201 && upEng.json.ok && upAcc.status === 201 && upAcc.json.ok);

    const execList = await rawHttp(srv.url + '/api/screenshots', { headers: { Authorization: 'Bearer ' + engExecTok } });
    const execGetOther = await rawHttp(srv.url + '/api/screenshots/exec-acc/latest', { headers: { Authorization: 'Bearer ' + engExecTok } });
    const execGetSelf = await rawHttp(srv.url + '/api/screenshots/exec-eng/latest', { headers: { Authorization: 'Bearer ' + engExecTok } });
    ok('executor 禁止读取截图列表与任何截图（互不可见）',
      execList.status === 403 && execGetOther.status === 403 && execGetSelf.status === 403);

    const engList = await rawHttp(srv.url + '/api/screenshots', { headers: { Authorization: 'Bearer ' + engMemTok } });
    const accList = await rawHttp(srv.url + '/api/screenshots', { headers: { Authorization: 'Bearer ' + accMemTok } });
    const admList = await rawHttp(srv.url + '/api/screenshots', { headers: { Authorization: 'Bearer ' + admTok } });
    const engCross = await rawHttp(srv.url + '/api/screenshots/exec-acc/latest', { headers: { Authorization: 'Bearer ' + engMemTok } });
    const accCross = await rawHttp(srv.url + '/api/screenshots/exec-eng/latest', { headers: { Authorization: 'Bearer ' + accMemTok } });
    const engLatest = await rawHttp(srv.url + '/api/screenshots/exec-eng/latest', { headers: { Authorization: 'Bearer ' + engMemTok } });
    const traversal = await rawHttp(srv.url + '/api/screenshots/exec-eng/..%2F..%2Fqueue.json', { headers: { Authorization: 'Bearer ' + admTok } });
    ok('member/admin 读取按工作区严格隔离，且阻止路径穿越',
      engList.status === 200 && engList.json.executors.length === 1 && engList.json.executors[0].executorId === 'exec-eng' &&
      accList.status === 200 && accList.json.executors.length === 1 && accList.json.executors[0].executorId === 'exec-acc' &&
      admList.status === 200 && admList.json.executors.length === 2 &&
      engCross.status === 403 && accCross.status === 403 &&
      engLatest.status === 200 && engLatest.headers['content-type'] === 'image/jpeg' &&
      engLatest.headers['cache-control'] === 'no-store' &&
      engLatest.buffer.equals(engImg) &&
      (traversal.status === 400 || traversal.status === 404),
      { engCross: engCross.status, accCross: accCross.status, trav: traversal.status });

    console.log('\n--- 3. 保留最近 20 张与自动清理 ---');
    let firstDroppedId = upEng.json.screenshot.id;
    for (let i = 2; i <= 25; i++) {
      fakeNow += 1000;
      await rawHttp(srv.url + '/api/screenshots', {
        method: 'POST', body: makeFakeJpeg('eng-frame-' + i),
        headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
      });
    }
    const afterPruneList = await rawHttp(srv.url + '/api/screenshots?executorId=exec-eng', { headers: { Authorization: 'Bearer ' + admTok } });
    const diskFiles = fs.readdirSync(path.join(srvDir, 'screenshots', 'exec-eng')).filter(f => f.endsWith('.jpg'));
    const droppedResp = await rawHttp(srv.url + '/api/screenshots/exec-eng/' + firstDroppedId, { headers: { Authorization: 'Bearer ' + admTok } });
    ok('单执行器最多保留 20 张，磁盘旧文件自动清理且返回 404',
      afterPruneList.json.executors[0].history.length === 20 &&
      diskFiles.length === 20 &&
      droppedResp.status === 404,
      { hist: afterPruneList.json.executors[0].history.length, disk: diskFiles.length, dropped: droppedResp.status });

    console.log('\n--- 4. 卡死检测（连续 3 张相同哈希 + running 超 10 分钟 + 10 分钟去重）---');
    const sameFrame = makeFakeJpeg('frozen-screen');
    // 无 running 任务时连续 3 张相同不告警
    for (let i = 0; i < 3; i++) {
      fakeNow += 1000;
      await rawHttp(srv.url + '/api/screenshots', {
        method: 'POST', body: sameFrame,
        headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
      });
    }
    const alertsNoTask = srv.queue.listAlerts({ status: 'open' }).filter(a => a.kind === 'screen_stalled');

    // 创建并启动任务，但运行不足 10 分钟不告警
    const created = srv.queue.create({ title: '长运行测试任务', workspace: 'engineering', createdBy: 'mem-eng' });
    const claimed = srv.queue.claim({ taskId: created.task.id, workerId: 'exec-eng', leaseMs: 3600000 });
    srv.queue.start(created.task.id, { workerId: 'exec-eng', leaseToken: claimed.task.leaseToken });
    fakeNow += 5 * 60 * 1000;
    const stallUnder10 = await rawHttp(srv.url + '/api/screenshots', {
      method: 'POST', body: sameFrame,
      headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
    });
    const alertsUnder10 = srv.queue.listAlerts({ status: 'open' }).filter(a => a.kind === 'screen_stalled');

    // 推进至 > 10 分钟触发卡死告警
    fakeNow += 6 * 60 * 1000;
    const stallHit = await rawHttp(srv.url + '/api/screenshots', {
      method: 'POST', body: sameFrame,
      headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
    });
    // 冷却期内再传相同画面去重
    fakeNow += 2 * 60 * 1000;
    const stallDedup = await rawHttp(srv.url + '/api/screenshots', {
      method: 'POST', body: sameFrame,
      headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
    });
    const stallAlerts = srv.queue.listAlerts({ status: 'open' }).filter(a => a.kind === 'screen_stalled');
    // 不同画面重置连续相同计数
    fakeNow += 1000;
    const resetFrame = await rawHttp(srv.url + '/api/screenshots', {
      method: 'POST', body: makeFakeJpeg('new-active-screen'),
      headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
    });
    ok('卡死检测：无任务/未超10min不报，超10min触发告警，10min内去重，新画面重置计数',
      alertsNoTask.length === 0 &&
      alertsUnder10.length === 0 &&
      stallUnder10.json.alertsTriggered.length === 0 &&
      stallHit.json.alertsTriggered.some(x => x.kind === 'screen_stalled') &&
      stallDedup.json.alertsTriggered.length === 0 &&
      stallAlerts.length === 1 &&
      stallAlerts[0].taskId === created.task.id &&
      resetFrame.json.consecutiveSameHash === 1,
      { noTask: alertsNoTask.length, under10: alertsUnder10.length, hit: stallHit.json.alertsTriggered, dedup: stallDedup.json.alertsTriggered, total: stallAlerts.length });

    console.log('\n--- 5. 弹窗/等待人工确认检测（关键词 + 10 分钟去重 + 不落盘原文）---');
    const secretOcrLine = 'PRIVATE_SCREEN_TEXT_SHOULD_NOT_BE_STORED';
    ocrTextToReturn = `${secretOcrLine} 需要签名 以继续执行`;
    fakeNow += 1000;
    const waitHit = await rawHttp(srv.url + '/api/screenshots', {
      method: 'POST', body: makeFakeJpeg('popup-1'),
      headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
    });
    fakeNow += 5 * 60 * 1000;
    const waitDedup = await rawHttp(srv.url + '/api/screenshots', {
      method: 'POST', body: makeFakeJpeg('popup-2'),
      headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
    });
    fakeNow += 6 * 60 * 1000;
    const waitAgain = await rawHttp(srv.url + '/api/screenshots', {
      method: 'POST', body: makeFakeJpeg('popup-3'),
      headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
    });
    ocrTextToReturn = '';
    const waitAlerts = srv.queue.listAlerts({ status: 'open' }).filter(a => a.kind === 'screen_waiting_confirm');
    const alertsDisk = fs.readFileSync(srv.alertsFile, 'utf8');
    const indexDisk = fs.readFileSync(path.join(srvDir, 'screen-monitor.json'), 'utf8');
    const logsDisk = fs.existsSync(srv.logFile) ? fs.readFileSync(srv.logFile, 'utf8') : '';
    const taskDetail = srv.queue.get(created.task.id);
    const taskStr = JSON.stringify(taskDetail);
    ok('等待确认检测命中关键词、10min去重，且 OCR 原文与截图不落盘/不进任务结果或日志',
      waitHit.json.alertsTriggered.some(x => x.kind === 'screen_waiting_confirm') &&
      waitDedup.json.alertsTriggered.length === 0 &&
      waitAgain.json.alertsTriggered.some(x => x.kind === 'screen_waiting_confirm') &&
      waitAlerts.length === 2 &&
      !alertsDisk.includes(secretOcrLine) &&
      !indexDisk.includes(secretOcrLine) &&
      !logsDisk.includes(secretOcrLine) &&
      !logsDisk.includes('SCR-') &&
      !taskStr.includes('SCR-') &&
      !taskStr.includes(secretOcrLine) &&
      warnings.every(w => !w.includes(secretOcrLine)),
      { waitCount: waitAlerts.length, hit: waitHit.json.alertsTriggered, again: waitAgain.json.alertsTriggered });

    console.log('\n--- 6. 无本地 OCR 引擎降级模式 ---');
    const degDir = path.join(tmpRoot, 'srv-degraded');
    const degSrv = await createCloudServer({
      dataDir: degDir,
      host: '127.0.0.1',
      port: 0,
      memberTokens: {
        [admTok]: { memberId: 'admin-1', accessRole: 'admin', workspace: 'shared' },
        [engExecTok]: { memberId: 'exec-eng', accessRole: 'executor', workspace: 'engineering' }
      },
      screenOcrEngine: 'none',
      sweepMs: 60000
    });
    try {
      const hz = await rawHttp(degSrv.url + '/healthz', { headers: { Authorization: 'Bearer ' + admTok } });
      const degUp = await rawHttp(degSrv.url + '/api/screenshots', {
        method: 'POST', body: makeFakeJpeg('deg-1'),
        headers: { Authorization: 'Bearer ' + engExecTok, 'Content-Type': 'image/jpeg' }
      });
      ok('无 OCR 引擎时诚实报告 degraded_hash_only 且上报仍正常工作',
        hz.status === 200 &&
        hz.json.screenMonitor.ocrMode === 'degraded_hash_only' &&
        hz.json.screenMonitor.ocrAvailable === false &&
        degUp.status === 201 &&
        degUp.json.ocrMode === 'degraded_hash_only',
        { hz: hz.json && hz.json.screenMonitor, up: degUp.json });
    } finally {
      await degSrv.close();
    }

    console.log('\n--- 7. Windows 执行器截图模块（默认关闭 / 状态文件 / 异常隔离）---');
    const defCfg = loadExecutorConfig({
      AI_FARM_SERVER_URL: srv.url,
      AI_FARM_EXECUTOR_TOKEN: engExecTok
    });
    ok('执行器画面监测默认关闭且默认窗口关键词为 Antigravity',
      defCfg.screenMonitorEnabled === false &&
      defCfg.screenIntervalMs === 60000 &&
      defCfg.screenWindowTitle === 'Antigravity');

    const stateFile = path.join(tmpRoot, 'executor-screen-state.json');
    const client = new QueueClient({ serverUrl: srv.url, token: engExecTok, timeoutMs: 5000 });
    const disAgent = new ScreenCaptureAgent({ enabled: false, client, stateFile, captureFn: () => { throw new Error('should_not_run'); } });
    const disStarted = disAgent.start();
    const disState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    ok('关闭状态下 start() 不启动采集且状态文件标为 disabled', disStarted === false && disState.enabled === false && disState.lastStatus === 'disabled');

    const capBuf = makeFakeJpeg('executor-live-shot');
    const liveAgent = new ScreenCaptureAgent({
      enabled: true,
      client,
      executorId: 'exec-eng',
      stateFile,
      intervalMs: 60000,
      captureFn: async () => ({ ok: true, buffer: capBuf, captureTarget: 'window:Antigravity' })
    });
    const upOnce = await liveAgent.captureAndUploadOnce();
    const okState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const okStateRaw = fs.readFileSync(stateFile, 'utf8');
    ok('开启状态上传截图并写本机状态文件（含时间/哈希，无图片字节/无令牌）',
      upOnce.ok && okState.uploadCount === 1 && okState.lastStatus === 'ok' &&
      Boolean(okState.lastCapturedAt) && Boolean(okState.lastUploadedAt) && okState.lastHash.length === 64 &&
      !okStateRaw.includes(engExecTok) && !okStateRaw.includes('executor-live-shot'),
      okState);

    const skipAgent = new ScreenCaptureAgent({
      enabled: true, client, executorId: 'exec-eng', stateFile,
      captureFn: async () => ({ ok: false, skipped: true, reason: 'window_not_found' })
    });
    const skipRes = await skipAgent.captureAndUploadOnce();
    ok('截不到目标窗口时安静跳过不报错', skipRes.ok && skipRes.skipped === true && skipAgent.getState().skipCount === 1);

    // 失败隔离：截图抛出异常时 TaskExecutor 仍正常执行 echo 任务
    const failAgent = new ScreenCaptureAgent({
      enabled: true, client, executorId: 'exec-eng', stateFile, intervalMs: 50,
      captureFn: async () => { throw new Error('simulated_capture_crash'); }
    });
    const isoTask = srv.queue.create({ title: '截图故障隔离任务', workspace: 'engineering', createdBy: 'mem-eng' });
    const execCfg = loadExecutorConfig({
      AI_FARM_SERVER_URL: srv.url,
      AI_FARM_EXECUTOR_TOKEN: engExecTok,
      pollMs: 40,
      leaseMs: 10000,
      screenMonitorEnabled: true
    });
    const executor = new TaskExecutor({
      config: execCfg,
      handler: createEchoHandler(),
      client,
      screenAgent: failAgent,
      logger: { info: () => {}, warn: () => {}, error: () => {} }
    });
    failAgent.start();
    await failAgent.captureAndUploadOnce();
    const worked = await executor.runOnce();
    await failAgent.stop(500);
    const isoDone = srv.queue.get(isoTask.task.id);
    ok('截图异常被完全隔离，不影响执行器正常完成主任务',
      worked === true && isoDone && isoDone.status === 'done_unverified' && failAgent.getState().failCount >= 1,
      { status: isoDone && isoDone.status, failCount: failAgent.getState().failCount });

    console.log('\n--- 8. 桌面端 core/cloud.js 读取与脱敏 ---');
    const deskDir = path.join(tmpRoot, 'desk');
    fs.mkdirSync(deskDir, { recursive: true });
    fs.writeFileSync(path.join(deskDir, 'executor-screen-state.json'), JSON.stringify(okState), 'utf8');
    const fakeSS = makeFakeSafeStorage();
    cloudMod.saveConfig(deskDir, { serverUrl: srv.url, adminToken: admTok }, fakeSS);
    const scList = await cloudMod.fetchCloudScreenshots(deskDir, fakeSS, {});
    const scImg = await cloudMod.fetchCloudScreenshotImage(deskDir, fakeSS, { executorId: 'exec-eng', imageId: 'latest' });
    const localSt = cloudMod.readLocalScreenState(deskDir);
    const noLeak = !JSON.stringify([scList, scImg, localSt]).includes(admTok);
    ok('cloud.js 读取截图列表/dataUrl/本机状态且绝不泄漏令牌',
      scList.ok && scList.executors.length === 2 &&
      scImg.ok && scImg.dataUrl.startsWith('data:image/jpeg;base64,') &&
      localSt.ok && localSt.available && localSt.state.lastHash === okState.lastHash &&
      noLeak,
      { listOk: scList.ok, imgOk: scImg.ok, localOk: localSt.available, noLeak });
  } finally {
    await srv.close();
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('screen-monitor.test.js 执行异常:', err);
  process.exit(1);
});

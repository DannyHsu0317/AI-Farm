// AI Farm · 本地端到端自测（E2E）
//
// 流程：
//   1. 临时目录起纯 Node 云端队列服务（随机临时成员令牌，零真实密钥）
//   2. 分别为 engineering / accounting 成员创建任务，验证工作区隔离与 403 越权拦截
//   3. 两个执行器（经由可插拔路由处理器桩）各自领取并完成所属工作区任务，写入 model-usage.json
//   4. 起只读监控服务验证 GET /api/monitor/usage 汇总本月各通道与档位用量
//   5. 重启云端队列服务，验证任务与结果持久化不丢失
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { createCloudServer } = require('../src/server/server');
const { loadExecutorConfig } = require('../src/executor/config');
const { createDefaultHandler } = require('../src/executor/handlers');
const { TaskExecutor } = require('../src/executor/executor');
const { createMonitorServer } = require('../src/monitor/server');
const templates = require('../src/core/templates');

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

function reqJson(url, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = o.body !== undefined ? JSON.stringify(o.body) : '';
    const headers = Object.assign({}, o.headers || {});
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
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
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-e2e-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'members.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'projects.json'), '{"projects":[]}', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'history.json'), '[]', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'models.json'), JSON.stringify({
    schemaVersion: 1,
    tiers: {
      cheap: [{ providerId: 'demo_cheap', model: 'demo-flash' }],
      main: [{ providerId: 'demo_main', model: 'demo-main' }],
      review: [{ providerId: 'demo_review', model: 'demo-review' }]
    },
    providers: [
      { id: 'demo_cheap', name: 'Demo Cheap', baseUrl: 'https://example.com/v1', defaultModel: 'demo-flash', enabled: true, pricing: { inputPer1M: 0.2, outputPer1M: 0.6 } },
      { id: 'demo_main', name: 'Demo Main', baseUrl: 'https://example.com/v1', defaultModel: 'demo-main', enabled: true, pricing: { inputPer1M: 1.0, outputPer1M: 2.0 } },
      { id: 'demo_review', name: 'Demo Review', baseUrl: 'https://example.com/v1', defaultModel: 'demo-review', enabled: true, pricing: { inputPer1M: 5.0, outputPer1M: 10.0 } }
    ]
  }), 'utf8');

  // 全部使用随机生成的临时令牌，绝不包含任何真实令牌
  const engToken = 'e2e-eng-' + crypto.randomBytes(24).toString('hex');
  const accToken = 'e2e-acc-' + crypto.randomBytes(24).toString('hex');
  const execEngToken = 'e2e-exe-' + crypto.randomBytes(24).toString('hex');
  const execAccToken = 'e2e-exa-' + crypto.randomBytes(24).toString('hex');
  const adminToken = 'e2e-adm-' + crypto.randomBytes(24).toString('hex');
  const memberTokens = {};
  memberTokens[engToken] = { memberId: 'member-a', accessRole: 'member', workspace: 'engineering' };
  memberTokens[accToken] = { memberId: 'member-b', accessRole: 'member', workspace: 'accounting' };
  memberTokens[execEngToken] = { memberId: 'e2e-eng-worker', accessRole: 'executor', workspace: 'engineering' };
  memberTokens[execAccToken] = { memberId: 'e2e-acc-worker', accessRole: 'executor', workspace: 'accounting' };
  memberTokens[adminToken] = { memberId: 'admin', accessRole: 'admin', workspace: 'shared' };

  const quiet = { info: () => {}, warn: () => {}, error: () => {} };
  let srv = null;
  let monSrv = null;

  try {
    console.log('--- 1. 启动临时云端队列服务 ---');
    srv = await createCloudServer({ memberTokens, dataDir, host: '127.0.0.1', port: 0, dispatchMode: 'auto', autoDispatchAllowlist: '*', sweepMs: 60000 });
    const hEng = { Authorization: 'Bearer ' + engToken };
    const hAcc = { Authorization: 'Bearer ' + accToken };
    const hAdm = { Authorization: 'Bearer ' + adminToken };

    console.log('\n--- 2. 创建双工作区任务并验证隔离 ---');
    const engPrompt = templates.buildTemplatePrompt('parts-list-verification', { title: 'E2E-清单核对' });
    const accPrompt = templates.buildTemplatePrompt('claim-review-checks', { title: 'E2E-申报四查' });
    const engTask = await reqJson(srv.url + '/api/tasks', {
      method: 'POST',
      headers: hEng,
      body: {
        title: 'E2E-清单核对',
        templateId: 'parts-list-verification',
        tier: 'cheap',
        payload: { messages: [{ role: 'user', content: engPrompt }] }
      }
    });
    const accTask = await reqJson(srv.url + '/api/tasks', {
      method: 'POST',
      headers: hAcc,
      body: {
        title: 'E2E-申报四查',
        templateId: 'claim-review-checks',
        tier: 'main',
        payload: { messages: [{ role: 'user', content: accPrompt }] }
      }
    });
    ok('两个工作区任务创建成功且工作区归属正确',
      engTask.status === 201 && engTask.json.task.workspace === 'engineering' &&
      accTask.status === 201 && accTask.json.task.workspace === 'accounting');

    const engCross = await reqJson(srv.url + `/api/tasks/${accTask.json.task.id}`, { headers: hEng });
    const accCross = await reqJson(srv.url + `/api/tasks/${engTask.json.task.id}`, { headers: hAcc });
    ok('互相访问对方工作区任务返回 403', engCross.status === 403 && accCross.status === 403);

    const engList = await reqJson(srv.url + '/api/tasks', { headers: hEng });
    const accList = await reqJson(srv.url + '/api/tasks', { headers: hAcc });
    const admList = await reqJson(srv.url + '/api/tasks', { headers: hAdm });
    ok('列表严格隔离（eng=1, acc=1, admin=2）',
      engList.json.tasks.length === 1 && accList.json.tasks.length === 1 && admList.json.tasks.length === 2);

    console.log('\n--- 3. 执行器领取、执行并回传（写入用量）---');
    const stubCallFn = async (_reg, _dir, p) => ({
      ok: true,
      model: p.modelOverride,
      content: `handled:${p.tier}:${p.taskId}`,
      usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 }
    });
    const handler = createDefaultHandler({ dataDir: tmpDir, callFn: stubCallFn });

    const exEng = new TaskExecutor({
      config: loadExecutorConfig({ serverUrl: srv.url, token: execEngToken, workerId: 'e2e-eng-worker', pollMs: 50, leaseMs: 5000 }),
      handler,
      logger: quiet
    });
    const exAcc = new TaskExecutor({
      config: loadExecutorConfig({ serverUrl: srv.url, token: execAccToken, workerId: 'e2e-acc-worker', pollMs: 50, leaseMs: 5000 }),
      handler,
      logger: quiet
    });

    const w1 = await exEng.runOnce();
    const w2 = await exAcc.runOnce();
    const w3 = await exEng.runOnce();
    ok('各自仅领取自己工作区的任务并完成', w1 === true && w2 === true && w3 === false);

    const engAfter = await reqJson(srv.url + `/api/tasks/${engTask.json.task.id}`, { headers: hEng });
    const accAfter = await reqJson(srv.url + `/api/tasks/${accTask.json.task.id}`, { headers: hAcc });
    ok('任务均已回传 done_unverified 并携带模型用量信息',
      engAfter.json.task.status === 'done_unverified' && engAfter.json.task.modelUsage.providerId === 'demo_cheap' &&
      accAfter.json.task.status === 'done_unverified' && accAfter.json.task.modelUsage.providerId === 'demo_main');

    console.log('\n--- 4. 监控服务验证本月通道用量 ---');
    monSrv = await createMonitorServer({
      userDataDir: tmpDir,
      dataDir,
      port: 0,
      bindList: ['127.0.0.1'],
      insecure: true,
      processCheck: false,
      pollMs: 60000
    });
    const monUsage = await reqJson(`http://127.0.0.1:${monSrv.port}/api/monitor/usage`, {
      headers: { Authorization: 'Bearer ' + monSrv.token }
    });
    ok('监控服务汇总本月各通道与档位用量（totalTokens=3000）',
      monUsage.status === 200 && monUsage.json.totalTokens === 3000 &&
      !!monUsage.json.byProvider.demo_cheap && !!monUsage.json.byProvider.demo_main &&
      !!monUsage.json.byTier.cheap && !!monUsage.json.byTier.main, monUsage.json);

    const cloudUsageEng = await reqJson(srv.url + '/api/usage', { headers: hEng });
    const cloudUsageAdm = await reqJson(srv.url + '/api/usage', { headers: hAdm });
    ok('云端 /api/usage 按工作区聚合且结构与监控端一致',
      cloudUsageEng.status === 200 && cloudUsageEng.json.totalTokens === 1500 && !!cloudUsageEng.json.byProvider.demo_cheap &&
      cloudUsageAdm.status === 200 && cloudUsageAdm.json.totalTokens === 3000 && !!cloudUsageAdm.json.byProvider.demo_main,
      cloudUsageAdm.json);

    console.log('\n--- 5. 重启云端队列服务，任务不丢失 ---');
    await srv.close();
    srv = await createCloudServer({ memberTokens, dataDir, host: '127.0.0.1', port: 0, dispatchMode: 'auto', autoDispatchAllowlist: '*', sweepMs: 60000 });
    const afterRestart = await reqJson(srv.url + '/api/tasks', { headers: hAdm });
    ok('重启后 2 条任务与 done_unverified 状态完整保留',
      afterRestart.status === 200 && afterRestart.json.tasks.length === 2 &&
      afterRestart.json.tasks.every(t => t.status === 'done_unverified'));
  } finally {
    if (monSrv) await monSrv.close();
    if (srv) await srv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('e2e.test.js 执行异常:', err);
  process.exit(1);
});

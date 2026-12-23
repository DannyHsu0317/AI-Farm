// AI Farm · 三档模型路由与本月通道用量单元测试
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const modelsMod = require('../src/core/models');
const router = require('../src/core/router');
const tasksMod = require('../src/core/tasks');
const { MonitorStore } = require('../src/monitor/store');
const { createMonitorServer } = require('../src/monitor/server');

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

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-routing-test-'));
  const registry = modelsMod.normalizeRegistry({
    schemaVersion: 1,
    tiers: {
      cheap: [{ providerId: 'p_cheap', model: 'cheap-1' }],
      main: [{ providerId: 'p_main', model: 'main-1' }],
      review: [{ providerId: 'p_review', model: 'review-1' }]
    },
    providers: [
      {
        id: 'p_cheap', name: 'Cheap Provider', baseUrl: 'https://example.com/v1/chat/completions',
        defaultModel: 'cheap-1', tier: 'cheap', enabled: true,
        pricing: { inputPer1M: 0.1, outputPer1M: 0.4 }
      },
      {
        id: 'p_main', name: 'Main Provider', baseUrl: 'https://example.com/v1/chat/completions',
        defaultModel: 'main-1', tier: 'main', enabled: true,
        pricing: { inputPer1M: 1.0, outputPer1M: 3.0 }
      },
      {
        id: 'p_review', name: 'Review Provider', baseUrl: 'https://example.com/v1/chat/completions',
        defaultModel: 'review-1', tier: 'review', enabled: true,
        pricing: { inputPer1M: 5.0, outputPer1M: 15.0 }
      }
    ]
  });

  try {
    console.log('--- 1. 任务缺省档位与升级链规划 ---');
    const tpl = tasksMod.taskTemplate('T-001', 'GPT');
    ok('任务模板缺省 modelTier=cheap', tpl.modelTier === 'cheap' && tpl.important === false);
    ok('缺省 cheap 升级链: cheap -> main -> review', JSON.stringify(router.planTierChain({})) === '["cheap","main","review"]');
    ok('main 非 important 不升级 review', JSON.stringify(router.planTierChain({ modelTier: 'main', important: false })) === '["main"]');
    ok('main + important 可升级 review', JSON.stringify(router.planTierChain({ modelTier: 'main', important: true })) === '["main","review"]');
    ok('review + important 直接走 review', JSON.stringify(router.planTierChain({ modelTier: 'review', important: true })) === '["review"]');
    ok('review 非 important 不能直接跳过 cheap/main', JSON.stringify(router.planTierChain({ modelTier: 'review', important: false })) === '["cheap","main","review"]');

    console.log('\n--- 2. cheap 成功不升级 ---');
    const task1 = tasksMod.taskTemplate('T-101', 'GPT');
    const called1 = [];
    const r1 = await router.routeAndCall({
      registry, userDataDir: tmpDir, task: task1,
      messages: [{ role: 'user', content: '翻译' }],
      callFn: async (_reg, _dir, p) => {
        called1.push(p.tier + ':' + p.modelOverride);
        return { ok: true, model: p.modelOverride, content: 'ok', usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 } };
      }
    });
    ok('cheap 成功仅调用一次', r1.ok && called1.length === 1 && r1.tier === 'cheap' && r1.escalated === false);
    ok('任务记录实际模型与估算消耗', task1.actualModel === 'cheap-1' && task1.actualTier === 'cheap' && task1.estimatedCostUsd > 0, task1.estimatedCostUsd);

    console.log('\n--- 3. cheap 失败自动升级 main ---');
    const task2 = tasksMod.taskTemplate('T-102', 'GPT');
    const called2 = [];
    const r2 = await router.routeAndCall({
      registry, userDataDir: tmpDir, task: task2,
      messages: [{ role: 'user', content: '整理' }],
      callFn: async (_reg, _dir, p) => {
        called2.push(p.tier);
        if (p.tier === 'cheap') return { ok: false, error: 'rate limit' };
        return { ok: true, model: p.modelOverride, content: 'ok-main', usage: { promptTokens: 2000, completionTokens: 1000, totalTokens: 3000 } };
      }
    });
    ok('cheap 失败升级 main', r2.ok && JSON.stringify(called2) === '["cheap","main"]' && r2.tier === 'main' && r2.escalated === true);
    ok('task2 记录实际模型 main-1', task2.actualModel === 'main-1' && task2.actualProvider === 'p_main');

    console.log('\n--- 4. cheap + main 都失败才升级 review ---');
    const task3 = tasksMod.taskTemplate('T-103', 'GPT');
    const called3 = [];
    const r3 = await router.routeAndCall({
      registry, userDataDir: tmpDir, task: task3,
      messages: [{ role: 'user', content: '疑难' }],
      callFn: async (_reg, _dir, p) => {
        called3.push(p.tier);
        if (p.tier !== 'review') return { ok: false, error: 'fail-' + p.tier };
        return { ok: true, model: p.modelOverride, content: 'ok-review', usage: { promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 } };
      }
    });
    ok('cheap 与 main 都失败才升级 review', r3.ok && JSON.stringify(called3) === '["cheap","main","review"]' && r3.tier === 'review');

    console.log('\n--- 5. main 非 important 失败不升级 review ---');
    const task4 = Object.assign(tasksMod.taskTemplate('T-104', 'GPT'), { modelTier: 'main', important: false });
    const called4 = [];
    const r4 = await router.routeAndCall({
      registry, userDataDir: tmpDir, task: task4,
      messages: [{ role: 'user', content: '日常' }],
      callFn: async (_reg, _dir, p) => {
        called4.push(p.tier);
        return { ok: false, error: 'main down' };
      }
    });
    ok('main 非 important 失败止步于 main', !r4.ok && JSON.stringify(called4) === '["main"]');

    console.log('\n--- 6. 本月通道用量统计与 Monitor 暴露 ---');
    const summary = modelsMod.usageSummary(tmpDir);
    ok('usageSummary 含月度总 calls 与 tokens', summary.monthlyCalls >= 7 && summary.monthlyTotalTokens === 6500, summary);
    ok('usageSummary 按 provider 聚合', !!summary.monthlyByProvider.p_cheap && !!summary.monthlyByProvider.p_main && !!summary.monthlyByProvider.p_review);
    ok('usageSummary 按 tier 聚合', !!summary.monthlyByTier.cheap && !!summary.monthlyByTier.main && !!summary.monthlyByTier.review);
    ok('usageSummary 计算估算美元消耗', summary.monthlyEstimatedCostUsd > 0, summary.monthlyEstimatedCostUsd);

    const store = new MonitorStore({ userDataDir: tmpDir, dataDir: path.join(tmpDir, 'data'), processCheck: false });
    const monUsage = store.monthlyUsage();
    ok('MonitorStore.monthlyUsage 返回本月各通道用量', monUsage.totalTokens === 6500 && !!monUsage.byProvider.p_main && !!monUsage.byTier.review);

    const ov = await store.overview();
    ok('overview 附带 modelUsage 字段', !!ov.modelUsage && ov.modelUsage.totalTokens === 6500);

    // HTTP 端到端验证 /api/monitor/usage 只读接口
    const monDataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(monDataDir, { recursive: true });
    fs.writeFileSync(path.join(monDataDir, 'members.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(monDataDir, 'projects.json'), '{"projects":[]}', 'utf8');
    fs.writeFileSync(path.join(monDataDir, 'history.json'), '[]', 'utf8');
    const monSrv = await createMonitorServer({
      userDataDir: tmpDir,
      dataDir: monDataDir,
      port: 0,
      bindList: ['127.0.0.1'],
      insecure: true,
      processCheck: false,
      pollMs: 60000
    });
    try {
      const doReq = (method, p) => new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port: monSrv.port,
          path: p,
          method,
          headers: { Authorization: 'Bearer ' + monSrv.token }
        }, res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try { json = JSON.parse(text); } catch (e) { /* ignore */ }
            resolve({ status: res.statusCode, json });
          });
        });
        req.on('error', reject);
        req.end();
      });
      const getUsage = await doReq('GET', '/api/monitor/usage');
      ok('GET /api/monitor/usage 返回 200 且含本月 byProvider/byTier',
        getUsage.status === 200 && getUsage.json && getUsage.json.ok === true &&
        getUsage.json.totalTokens === 6500 && !!getUsage.json.byProvider.p_main && !!getUsage.json.byTier.review,
        getUsage.json);
      const postUsage = await doReq('POST', '/api/monitor/usage');
      ok('POST /api/monitor/usage 返回 405（保持只读）', postUsage.status === 405);
    } finally {
      await monSrv.close();
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('routing.test.js 执行异常:', err);
  process.exit(1);
});

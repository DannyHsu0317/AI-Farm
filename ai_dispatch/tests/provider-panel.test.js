'use strict';

// 模型供应商实时管理面板单元测试：
// - Gemini /v1beta/models 实时拉取、generateContent 过滤、下线标灰、动态选最新 Flash、Key 走请求头
// - Antigravity agy models / agy usage JSON+TSV 解析、失败标 UNMEASURED
// - 豆包 / WorkBuddy / GPT / Meta Muse 恒标 UNMEASURED、手动维护、safeStorage 加密
// - 轻活/重活分档联动模型与思考强度、dry-run 预览与 handoff brief 透传

const fs = require('fs');
const os = require('os');
const path = require('path');
const gem = require('../src/core/executor-gemini');
const pp = require('../src/core/provider-panel');
const tierMod = require('../src/core/task-tier-routing');
const { buildDispatchPreview } = require('../src/core/dispatch-preview');
const workflow = require('../src/core/workflow');

let passed = 0;
let failed = 0;
function ok(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } else {
    failed += 1;
    console.error(`  [FAIL] ${name}${detail !== undefined ? ' -> ' + String(detail) : ''}`);
  }
}

function makeFakeSafeStorage(available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: s => Buffer.from('ENC::' + String(s), 'utf8'),
    decryptString: buf => {
      const str = buf.toString('utf8');
      if (!str.startsWith('ENC::')) throw new Error('bad cipher');
      return str.slice(5);
    }
  };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-pp-'));
  const appDir = path.join(__dirname, '..');
  const prevEnv = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  try {
    const safe = makeFakeSafeStorage(true);
    const unsafe = makeFakeSafeStorage(false);
    const fakeKey = 'TEST-FAKE-GEMINI-KEY-000000000000';

    // 1. 初始 6 张卡片与诚实 UNMEASURED 默认状态
    const init = pp.getPublicSnapshot(tmpDir, safe, appDir);
    const ids = init.cards.map(c => c.id);
    ok('包含 6 张程序卡片',
      JSON.stringify(ids) === JSON.stringify(['gemini', 'antigravity', 'doubao', 'workbuddy', 'gpt', 'metamuse']),
      JSON.stringify(ids));
    ok('Gemini 默认月上限 HK$78 且无写死旧型号',
      init.cards[0].monthlyCapHkd === 78 && init.cards[0].model === '' && init.cards[0].quotaGateStatus === 'UNMEASURED');
    ok('豆包/WorkBuddy/GPT/Meta Muse 默认整体 UNMEASURED',
      ['doubao', 'workbuddy', 'gpt', 'metamuse'].every(id => init.cards.find(c => c.id === id).gate.status === 'UNMEASURED'));

    // 2. Gemini API 实时拉取与下线标灰 + 动态选当前 Flash
    const saveGem = pp.saveProviderCard(tmpDir, { id: 'gemini', apiKey: fakeKey, monthlyCapHkd: 78 }, safe, appDir);
    ok('Gemini Key 加密保存且公开视图不含 Key',
      saveGem.ok && saveGem.card.keyConfigured === true && !JSON.stringify(saveGem).includes(fakeKey));

    let capturedUrl = '';
    let capturedHeaders = null;
    const ref1 = await pp.refreshGemini({
      userDataDir: tmpDir,
      safeStorage: safe,
      appDir,
      nowOverride: 1000000,
      fetchGeminiModelsFn: async (url, headers) => {
        capturedUrl = url;
        capturedHeaders = headers;
        return {
          status: 200,
          json: {
            models: [
              {
                name: 'models/gemini-2.5-flash',
                displayName: 'Gemini 2.5 Flash',
                description: 'Fast multimodal model',
                inputTokenLimit: 1048576,
                outputTokenLimit: 65536,
                supportedGenerationMethods: ['generateContent', 'countTokens']
              },
              {
                name: 'models/gemini-3.0-flash',
                displayName: 'Gemini 3.0 Flash',
                description: 'Latest fast model',
                inputTokenLimit: 1048576,
                outputTokenLimit: 65536,
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/text-embedding-004',
                displayName: 'Embedding',
                description: 'Only embeddings',
                inputTokenLimit: 2048,
                outputTokenLimit: 1,
                supportedGenerationMethods: ['embedContent']
              }
            ]
          }
        };
      }
    });
    ok('Gemini 拉取 Key 仅走 x-goog-api-key 请求头不进 URL',
      !capturedUrl.includes(fakeKey) && capturedHeaders && capturedHeaders['x-goog-api-key'] === fakeKey);
    ok('Gemini 只保留 generateContent 且动态选最新稳定 Flash（gemini-3.0-flash）',
      ref1.ok && ref1.count === 2 && ref1.defaultFlash === 'gemini-3.0-flash', JSON.stringify(ref1));

    // 第二次刷新：gemini-2.5-flash 下线，应自动保留并标灰 deprecated=true
    const ref2 = await pp.refreshGemini({
      userDataDir: tmpDir,
      safeStorage: safe,
      appDir,
      nowOverride: 1000000 + pp.REFRESH_TTL_MS,
      fetchGeminiModelsFn: async () => ({
        status: 200,
        json: {
          models: [
            {
              name: 'models/gemini-3.0-flash',
              displayName: 'Gemini 3.0 Flash',
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
              supportedGenerationMethods: ['generateContent']
            }
          ]
        }
      })
    });
    const snapAfter = pp.getPublicSnapshot(tmpDir, safe, appDir);
    const gemCard = snapAfter.cards.find(c => c.id === 'gemini');
    const depItem = gemCard.models.find(m => m.id === 'gemini-2.5-flash');
    ok('Gemini 下线模型自动标灰 deprecated=true 且保留在下拉列表',
      ref2.ok && depItem && depItem.deprecated === true && depItem.status === 'deprecated');
    ok('Gemini 官方额度仍标 UNMEASURED（优先于绿 PASS）',
      gemCard.quotaGateStatus === 'UNMEASURED' && gemCard.gate.status === 'UNMEASURED');

    // 6 小时缓存 TTL 判断
    ok('shouldRefresh 在 6 小时内返回 false，过期后返回 true',
      pp.shouldRefresh({ lastRefreshedAt: 1000 }, 1000 + pp.REFRESH_TTL_MS - 10) === false &&
      pp.shouldRefresh({ lastRefreshedAt: 1000 }, 1000 + pp.REFRESH_TTL_MS) === true);

    // 3. Antigravity agy models / agy usage 解析与失败 UNMEASURED
    const agyModelsSample = 'Fetching available models...\ngemini-4-neon-high\tGemini Neon (High)\nclaude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)\n';
    const parsedM = pp.parseAgyModels(agyModelsSample);
    ok('parseAgyModels 解析 TSV 列表与思考强度提示',
      parsedM.ok && parsedM.models.length === 2 && parsedM.models[0].effortHint === 'high' && parsedM.models[1].effortHint === 'medium');

    const agyUsageJson = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.99, reset_time: '2027-01-04T06:04:41Z' },
                { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.72, reset_time: '2026-12-28T10:15:38Z' }
              ]
            }
          ]
        }
      }
    });
    const parsedUj = pp.parseAgyUsage(agyUsageJson);
    ok('parseAgyUsage 解析 JSON 额度与重置时间',
      parsedUj.ok && parsedUj.buckets.length === 2 && parsedUj.buckets[1].remainingPct === 72 && parsedUj.gateStatus === 'PASS');

    const parsedUt = pp.parseAgyUsage('Gemini Models\tWeekly Limit Remaining\t99%\t2027-01-04T06:04:41Z\n');
    ok('parseAgyUsage 回退 TSV 解析',
      parsedUt.ok && parsedUt.buckets.length === 1 && parsedUt.buckets[0].remainingPct === 99);

    const parsedBad = pp.parseAgyUsage('garbled non-quota output');
    ok('parseAgyUsage 解析失败返回 UNMEASURED（绝不猜测）',
      !parsedBad.ok && parsedBad.gateStatus === 'UNMEASURED' && parsedBad.buckets.length === 0);

    const agyRef = await pp.refreshAntigravity({
      userDataDir: tmpDir,
      nowOverride: 2000000,
      execFileFn: async (_bin, args) => {
        if (args[0] === 'models') return { stdout: agyModelsSample };
        if (args[0] === 'usage') return { stdout: agyUsageJson };
        throw new Error('unexpected arg');
      }
    });
    ok('refreshAntigravity 成功刷新模型与额度并标记 PASS',
      agyRef.ok && agyRef.gateStatus === 'PASS');

    // 4. 手动卡片（豆包）安全与 UNMEASURED
    const badManual = pp.saveProviderCard(tmpDir, { id: 'doubao', apiKey: 'FAKE-MANUAL-KEY' }, unsafe, appDir);
    ok('safeStorage 不可用时拒绝明文保存手动卡片 Key', !badManual.ok);

    const savedDb = pp.saveProviderCard(tmpDir, {
      id: 'doubao',
      model: 'doubao-pro-32k',
      contextLength: 32768,
      thinkingEffort: 'high',
      note: '仅手动维护',
      apiKey: 'FAKE-MANUAL-KEY-123456'
    }, safe, appDir);
    ok('豆包保存模型/上下文/思考强度/备注/加密Key 且恒标 UNMEASURED',
      savedDb.ok && savedDb.card.model === 'doubao-pro-32k' && savedDb.card.contextLength === 32768 &&
      savedDb.card.thinkingEffort === 'high' && savedDb.card.keyConfigured === true &&
      savedDb.card.gate.status === 'UNMEASURED' && !JSON.stringify(savedDb).includes('FAKE-MANUAL-KEY-123456'));

    const dbPing = await pp.pingProvider({ userDataDir: tmpDir, safeStorage: safe, appDir, providerId: 'doubao' });
    ok('无公开 API 程序 ping 返回 UNMEASURED（绝不伪造通过）',
      !dbPing.ok && dbPing.gateStatus === 'UNMEASURED');

    // 5. 任务分档联动模型与思考强度 + dry-run + handoff brief
    const snapFinal = pp.getPublicSnapshot(tmpDir, safe, appDir);
    const rules = tierMod.normalizeTierRules({}, tierMod.DEFAULT_TIER_RULES);
    const lightRes = tierMod.classifyTaskTier({ title: '文档翻译摘要' }, rules, '', { providerPanel: snapFinal });
    const heavyRes = tierMod.classifyTaskTier({ title: '架构重构与安全审查' }, rules, '', { providerPanel: snapFinal });
    ok('轻活联动 Gemini 最新 Flash 模型与 low 思考强度',
      lightRes.providerId === 'gemini' && lightRes.model === 'gemini-3.0-flash' && lightRes.thinkingEffort === 'low',
      JSON.stringify(lightRes));
    ok('重活联动 Antigravity 模型与 high 思考强度',
      heavyRes.providerId === 'antigravity' && heavyRes.model === 'gemini-4-neon-high' && heavyRes.thinkingEffort === 'high',
      JSON.stringify(heavyRes));

    const preview = buildDispatchPreview({
      task: { id: 'T-10', title: '架构重构' },
      member: { id: 'Antigravity', name: 'Antigravity' },
      channel: 'handoff',
      tierRouting: heavyRes
    });
    ok('buildDispatchPreview 透传联动模型与思考强度',
      preview.executor.model === 'gemini-4-neon-high' && preview.executor.thinkingEffort === 'high',
      JSON.stringify(preview.executor));

    const brief = workflow.assemblePrompt(
      { id: 'T-10', title: '架构重构', expect: '设计文档', basis: '规范' },
      'Antigravity',
      { name: '测试项目', standards: [] },
      { execMode: workflow.EXEC_MODE.MANUAL, tierRouting: heavyRes }
    );
    ok('handoff brief 注明模型与思考强度',
      brief.includes('【模型与思考强度】') && brief.includes('gemini-4-neon-high') && brief.includes('high'),
      brief);

    // 6. 源码检查：ai_dispatch/src 与 ai_dispatch/config 不得写死 gemini-2.0-flash
    const gemSrc = fs.readFileSync(path.join(appDir, 'src', 'core', 'executor-gemini.js'), 'utf8');
    const modDef = fs.readFileSync(path.join(appDir, 'config', 'models.default.json'), 'utf8');
    ok('executor-gemini.js 与 models.default.json 均无写死 gemini-2.0-flash',
      !gemSrc.includes('gemini-2.0-flash') && !modDef.includes('gemini-2.0-flash'));

    // 7. Gemini ping 未指定模型时通过实时列表动态选 Flash（零硬编码）
    const pingRes = await gem.runMinimalTest({
      userDataDir: tmpDir,
      safeStorage: safe,
      appDir,
      fetchModelsFn: async () => ({
        status: 200,
        json: { models: [{ name: 'models/gemini-3.0-flash', supportedGenerationMethods: ['generateContent'] }] }
      }),
      requestFn: async (_url, _key, body) => ({
        status: 200,
        json: {
          model: body.model,
          choices: [{ message: { content: 'p' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
        }
      })
    });
    ok('runMinimalTest 动态选 Flash 完成 1-token ping 且不泄漏 Key',
      pingRes.ok && pingRes.model === 'gemini-3.0-flash' && !JSON.stringify(pingRes).includes(fakeKey));
  } finally {
    if (prevEnv === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevEnv;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  if (failed > 0) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });

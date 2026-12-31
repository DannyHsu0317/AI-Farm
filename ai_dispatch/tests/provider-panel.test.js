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
const ark = require('../src/core/executor-ark');
const netGuard = require('../src/core/net-guard');
const modelsMod = require('../src/core/models');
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

    // 1. 初始 3 张真实 Model Provider 卡片（workbuddy/gpt/metamuse 已剥离回成员域）与诚实 UNMEASURED 默认状态
    const init = pp.getPublicSnapshot(tmpDir, safe, appDir);
    const ids = init.cards.map(c => c.id);
    ok('包含 6 张真实模型供应商卡片（含 Adaption / AMD / Groq）',
      JSON.stringify(ids) === JSON.stringify(['gemini', 'antigravity', 'doubao', 'adaption', 'amd', 'groq']),
      JSON.stringify(ids));
    ok('Gemini 默认月上限 HK$78、默认模型 gemini-flash-latest 且无写死旧型号',
      init.cards[0].monthlyCapHkd === 78 && init.cards[0].model === 'gemini-flash-latest' && init.cards[0].quotaGateStatus === 'UNMEASURED');
    ok('豆包默认整体 UNMEASURED 且已剥离成员域 ID 在 MIGRATED_MEMBER_IDS 中',
      init.cards.find(c => c.id === 'doubao').gate.status === 'UNMEASURED' &&
      JSON.stringify(pp.MIGRATED_MEMBER_IDS) === JSON.stringify(['workbuddy', 'gpt', 'metamuse']));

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

    // 4. 手动卡片（WorkBuddy）安全与 UNMEASURED；豆包（火山方舟）真实 API ping 校验
    const badManual = pp.saveProviderCard(tmpDir, { id: 'doubao', apiKey: 'FAKE-MANUAL-KEY' }, unsafe, appDir);
    ok('safeStorage 不可用时拒绝明文保存手动卡片 Key', !badManual.ok);

    ok('net-guard 允许火山方舟官方域名并拒绝非官方域名',
      netGuard.validateProviderHost(ark.DEFAULT_ARK_ENDPOINT, 'doubao', 'ARK_API_KEY').ok &&
      !netGuard.validateProviderHost('https://evil.example.com/api/v3/chat/completions', 'doubao', 'ARK_API_KEY').ok);

    const savedWb = pp.saveProviderCard(tmpDir, { id: 'workbuddy', model: 'wb-local', note: '仅手动维护' }, safe, appDir);
    const wbPing = await pp.pingProvider({ userDataDir: tmpDir, safeStorage: safe, appDir, providerId: 'workbuddy' });
    ok('已剥离回成员域的 workbuddy 拒绝保存/ping 并返回 migratedToMembers',
      !savedWb.ok && savedWb.migratedToMembers === true && !wbPing.ok && wbPing.migratedToMembers === true);

    const prevArkEnv = process.env.ARK_API_KEY;
    const prevVolcEnv = process.env.VOLCENGINE_ARK_API_KEY;
    const prevDbEnv = process.env.DOUBAO_API_KEY;
    delete process.env.ARK_API_KEY;
    delete process.env.VOLCENGINE_ARK_API_KEY;
    delete process.env.DOUBAO_API_KEY;
    try {
      const fakeArkKey = 'TEST-FAKE-ARK-KEY-000000000000';
      const noKeyPing = await pp.pingProvider({ userDataDir: tmpDir, safeStorage: safe, appDir, providerId: 'doubao', modelOverride: 'ep-test-ark-001' });
      ok('豆包（火山方舟）未配置 Key 时 ping 返回 UNMEASURED',
        !noKeyPing.ok && noKeyPing.status === '未配置密钥' && noKeyPing.gateStatus === 'UNMEASURED');

      const badModelSave = pp.saveProviderCard(tmpDir, { id: 'doubao', model: 'bad model with space!' }, safe, appDir);
      ok('豆包（火山方舟）拒绝非法模型/接入点 ID', !badModelSave.ok);

      const savedDb = pp.saveProviderCard(tmpDir, {
        id: 'doubao',
        model: 'ep-test-ark-001',
        contextLength: 32768,
        thinkingEffort: 'high',
        note: '火山方舟测试',
        apiKey: fakeArkKey
      }, safe, appDir);
      const modelsRegText = fs.readFileSync(path.join(tmpDir, 'models.json'), 'utf8');
      const modelsRegJson = JSON.parse(modelsRegText);
      const arkProv = modelsRegJson.providers.find(p => p.id === 'doubao');
      ok('豆包保存 ep-test-ark-001 与加密 Key 并同步 models.json（仅存 ARK_API_KEY）',
        savedDb.ok && savedDb.card.model === 'ep-test-ark-001' && savedDb.card.contextLength === 32768 &&
        savedDb.card.thinkingEffort === 'high' && savedDb.card.keyConfigured === true &&
        savedDb.card.gate.status === 'UNMEASURED' &&
        !JSON.stringify(savedDb).includes(fakeArkKey) &&
        arkProv && arkProv.apiKeyEnv === 'ARK_API_KEY' && arkProv.defaultModel === 'ep-test-ark-001' &&
        !modelsRegText.includes(fakeArkKey));

      const savedEmptyModel = pp.saveProviderCard(tmpDir, { id: 'doubao', model: '' }, safe, appDir);
      const noModelPing = await pp.pingProvider({ userDataDir: tmpDir, safeStorage: safe, appDir, providerId: 'doubao' });
      ok('豆包（火山方舟）未填写模型/接入点时 ping 返回 UNMEASURED',
        savedEmptyModel.ok && !noModelPing.ok && noModelPing.status === '未填写模型' && noModelPing.gateStatus === 'UNMEASURED');

      pp.saveProviderCard(tmpDir, { id: 'doubao', model: 'ep-test-ark-001' }, safe, appDir);
      let arkReqUrl = '';
      let arkReqKey = '';
      let arkReqBody = null;
      const dbOkPing = await pp.pingProvider({
        userDataDir: tmpDir,
        safeStorage: safe,
        appDir,
        providerId: 'doubao',
        nowOverride: 3000000,
        requestFn: async (url, apiKey, body) => {
          arkReqUrl = url;
          arkReqKey = apiKey;
          arkReqBody = body;
          return {
            status: 200,
            json: {
              model: body.model,
              choices: [{ message: { content: 'pong' } }],
              usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }
            }
          };
        }
      });
      const cacheText = fs.readFileSync(path.join(tmpDir, pp.CACHE_FILE), 'utf8');
      const usageSum = modelsMod.usageSummary(tmpDir, 3000000);
      ok('豆包（火山方舟）mock 200 ping 成功、Key 不进 URL/缓存、记录本地用量且整体额度仍保持 UNMEASURED',
        dbOkPing.ok && dbOkPing.gateStatus === 'PASS' && dbOkPing.model === 'ep-test-ark-001' &&
        arkReqUrl === ark.DEFAULT_ARK_ENDPOINT && !arkReqUrl.includes(fakeArkKey) &&
        arkReqKey === fakeArkKey && arkReqBody && arkReqBody.model === 'ep-test-ark-001' &&
        dbOkPing.card.gate.status === 'UNMEASURED' &&
        dbOkPing.card.lastPing && dbOkPing.card.lastPing.gateStatus === 'PASS' &&
        usageSum.monthlyByProvider && usageSum.monthlyByProvider.doubao && usageSum.monthlyByProvider.doubao.tokens === 5 &&
        !JSON.stringify(dbOkPing).includes(fakeArkKey) && !cacheText.includes(fakeArkKey),
        JSON.stringify(dbOkPing));

      const dbFailPing = await pp.pingProvider({
        userDataDir: tmpDir,
        safeStorage: safe,
        appDir,
        providerId: 'doubao',
        nowOverride: 3001000,
        requestFn: async () => ({
          status: 401,
          json: { error: { message: 'Invalid API key: ' + fakeArkKey } }
        })
      });
      ok('豆包（火山方舟）mock 401 ping 返回 FAIL、脱敏 Key 且卡片门禁转为 FAIL',
        !dbFailPing.ok && dbFailPing.gateStatus === 'FAIL' &&
        dbFailPing.card.gate.status === 'FAIL' &&
        !JSON.stringify(dbFailPing).includes(fakeArkKey));

      // 多模型目录（20 个语言模型各 50 万免费 tokens + 用途说明 + 自动选与人工覆盖）
      const snapArk = pp.getPublicSnapshot(tmpDir, safe, appDir);
      const dbCard = snapArk.cards.find(c => c.id === 'doubao');
      ok('豆包卡内置 20 个语言模型（含 Doubao/DeepSeek/GLM/Kimi），各标称 50 万免费 tokens 且含用途说明',
        dbCard.models.length === 20 &&
        dbCard.models.every(m => m.freeQuotaTokens === 500000 && m.purpose && m.purpose.length >= 6) &&
        ['Doubao', 'DeepSeek', 'GLM', 'Kimi'].every(fam => dbCard.models.some(m => m.family === fam)) &&
        dbCard.dailyDefaultModel === 'doubao-seed-evolving',
        { count: dbCard.models.length });

      const selDaily = ark.selectArkModelForTask({ title: '整理今天的工作总结' }, { models: dbCard.models, selectionMode: 'auto' });
      const selCode = ark.selectArkModelForTask({ title: '编写脚本并修复单元测试 bug' }, { models: dbCard.models, selectionMode: 'auto' });
      const selReason = ark.selectArkModelForTask({ title: '核心架构安全审查', important: true }, { models: dbCard.models, selectionMode: 'auto' });
      const selTrans = ark.selectArkModelForTask({ title: '英文文档双语翻译' }, { models: dbCard.models, selectionMode: 'auto' });
      const selLong = ark.selectArkModelForTask({ title: '整本合同资料汇总', desc: 'x'.repeat(450) }, { models: dbCard.models, selectionMode: 'auto' });
      const selFast = ark.selectArkModelForTask({ title: '批量标签分类与 JSON 提取' }, { models: dbCard.models, selectionMode: 'auto' });
      const selManualCard = ark.selectArkModelForTask({ title: '架构安全审查' }, { models: dbCard.models, selectionMode: 'manual', model: 'glm-4-plus' });
      const selManualOv = ark.selectArkModelForTask({ title: '日常问答' }, { models: dbCard.models, selectionMode: 'auto' }, { manualModel: 'kimi-k2-250711' });
      ok('总控按任务自动选模型（日常优先 Doubao-Seed-Evolving），同时支持卡片锁定与单次人工覆盖',
        selDaily.catalogId === 'doubao-seed-evolving' &&
        selCode.catalogId === 'doubao-seed-code' &&
        selReason.catalogId === 'deepseek-r1-250528' &&
        selTrans.catalogId === 'doubao-seed-translation' &&
        selLong.catalogId === 'doubao-1-5-pro-256k-250115' &&
        selFast.catalogId === 'doubao-seed-1-6-flash-250615' &&
        selManualCard.mode === 'manual' && selManualCard.catalogId === 'glm-4-plus' &&
        selManualOv.mode === 'manual' && selManualOv.overridden === true && selManualOv.catalogId === 'kimi-k2-250711',
        { d: selDaily.catalogId, c: selCode.catalogId, r: selReason.catalogId, t: selTrans.catalogId, l: selLong.catalogId, f: selFast.catalogId });

      // 为 Doubao-Seed-Evolving 绑定 ep-... 后 ping 自动解析为 ep-...
      pp.saveProviderCard(tmpDir, {
        id: 'doubao',
        model: 'doubao-seed-evolving',
        selectionMode: 'auto',
        endpointId: 'ep-test-evolving-001'
      }, safe, appDir);
      let resolvedPingModel = '';
      const epBindPing = await pp.pingProvider({
        userDataDir: tmpDir,
        safeStorage: safe,
        appDir,
        providerId: 'doubao',
        modelOverride: 'doubao-seed-evolving',
        nowOverride: 3002000,
        requestFn: async (_url, _key, body) => {
          resolvedPingModel = body.model;
          return { status: 200, json: { model: body.model, choices: [{ message: { content: 'ok' } }], usage: { total_tokens: 2 } } };
        }
      });
      ok('选择 Doubao-Seed-Evolving 时 ping 自动映射其绑定的 ep-... 接入点',
        epBindPing.ok && resolvedPingModel === 'ep-test-evolving-001',
        { resolvedPingModel });
    } finally {
      if (prevArkEnv === undefined) delete process.env.ARK_API_KEY; else process.env.ARK_API_KEY = prevArkEnv;
      if (prevVolcEnv === undefined) delete process.env.VOLCENGINE_ARK_API_KEY; else process.env.VOLCENGINE_ARK_API_KEY = prevVolcEnv;
      if (prevDbEnv === undefined) delete process.env.DOUBAO_API_KEY; else process.env.DOUBAO_API_KEY = prevDbEnv;
    }

    // 5. 任务三路分工联动模型与思考强度 + dry-run + handoff brief
    const snapFinal = pp.getPublicSnapshot(tmpDir, safe, appDir);
    const rules = tierMod.normalizeTierRules({}, tierMod.DEFAULT_TIER_RULES);
    const lightRes = tierMod.classifyTaskTier({ title: '文档翻译摘要' }, rules, '', { providerPanel: snapFinal });
    const reviewRes = tierMod.classifyTaskTier({ title: '界面视觉设计审查' }, rules, '', { providerPanel: snapFinal });
    const heavyRes = tierMod.classifyTaskTier({ title: '架构重构与代码开发' }, rules, '', { providerPanel: snapFinal });
    ok('轻活联动豆包方舟自动选模型与 low 思考强度',
      lightRes.providerId === 'doubao' && lightRes.model === 'doubao-seed-translation' && lightRes.thinkingEffort === 'low',
      JSON.stringify(lightRes));
    ok('设计审查联动 Gemini 最新 Flash 模型与 medium 思考强度',
      reviewRes.providerId === 'gemini' && reviewRes.model === 'gemini-3.0-flash' && reviewRes.thinkingEffort === 'medium',
      JSON.stringify(reviewRes));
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
    const pkgJson = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
    ok('executor-gemini.js 与 models.default.json 均无写死旧型号且默认 gemini-flash-latest',
      !gemSrc.includes('gemini-2.0-flash') && !modDef.includes('gemini-2.0-flash') &&
      !gemSrc.includes('gemini-1.5-') && !modDef.includes('gemini-1.5-') &&
      modDef.includes('"defaultModel": "gemini-flash-latest"'));
    ok('package.json build.files 包含 src/core/executor-ark.js',
      Array.isArray(pkgJson.build && pkgJson.build.files) &&
      pkgJson.build.files.includes('src/core/executor-ark.js'));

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

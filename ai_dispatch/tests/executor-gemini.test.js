'use strict';

// 执行器 Gemini API 配置、safeStorage 加密、HK$78 月上限与脱敏单元测试

const fs = require('fs');
const os = require('os');
const path = require('path');

const gem = require('../src/core/executor-gemini');
const modelsMod = require('../src/core/models');
const { createDefaultHandler } = require('../src/executor/handlers');
const { ExecutorManager } = require('../src/core/executor-manager');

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

function makeFakeSafeStorage(available) {
  return {
    isEncryptionAvailable: () => available !== false,
    encryptString: s => Buffer.from('ENC:' + Buffer.from(String(s), 'utf8').toString('base64'), 'utf8'),
    decryptString: b => {
      const str = b.toString('utf8');
      if (!str.startsWith('ENC:')) throw new Error('bad cipher');
      return Buffer.from(str.slice(4), 'base64').toString('utf8');
    }
  };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-gem-'));
  const appDir = path.join(__dirname, '..');
  const fakeKey = 'DUMMY_KEY_TEST_ONLY_998877665544332211';
  const prevEnv = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  try {
    const ssOk = makeFakeSafeStorage(true);
    const ssNo = makeFakeSafeStorage(false);

    const def = gem.getPublicConfig(tmpDir, ssOk);
    ok('默认月上限 HK$78、默认模型 gemini-flash-latest 且未配置 Key',
      def.monthlyCapHkd === 78 && def.model === 'gemini-flash-latest' && def.keyConfigured === false && def.budget.capReached === false, def);

    const latestPicked = gem.pickDefaultFlashModel([
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.0-flash', supportedGenerationMethods: ['generateContent'] }
    ]);
    const fallbackPicked = gem.pickDefaultFlashModel([
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.0-flash', supportedGenerationMethods: ['generateContent'] }
    ]);
    ok('pickDefaultFlashModel 优先选择 gemini-flash-latest，缺失时回退最高稳定版 Flash',
      latestPicked === 'gemini-flash-latest' && fallbackPicked === 'gemini-3.0-flash',
      { latestPicked, fallbackPicked });

    const denied = gem.saveConfig(tmpDir, { apiKey: fakeKey }, ssNo, appDir);
    ok('safeStorage 不可用时拒绝明文保存 Key', !denied.ok && denied.error.includes('safeStorage'), denied);

    const saved = gem.saveConfig(tmpDir, {
      enabled: true,
      model: 'gemini-3.0-flash',
      monthlyCapHkd: 78,
      apiKey: fakeKey
    }, ssOk, appDir);
    ok('safeStorage 加密保存成功且公开视图不泄漏 Key/密文',
      saved.ok && saved.config.keyConfigured === true &&
      !JSON.stringify(saved.config).includes(fakeKey) &&
      !('apiKeyEnc' in saved.config) && !('apiKey' in saved.config), saved);

    const modelsRaw = fs.readFileSync(path.join(tmpDir, 'models.json'), 'utf8');
    ok('models.json 仅存环境变量名，不含真实 Key 值',
      modelsRaw.includes('GEMINI_API_KEY') && !modelsRaw.includes(fakeKey));

    const dec = gem.getDecryptedKey(tmpDir, ssOk);
    ok('主进程内部可正确解密 Key', dec.apiKey === fakeKey && dec.monthlyCapHkd === 78);

    // 最小测试（低于上限，注入 mock HTTP）
    let calls = 0;
    const okTest = await gem.runMinimalTest({
      userDataDir: tmpDir,
      safeStorage: ssOk,
      requestFn: async (url, key) => {
        calls += 1;
        ok('最小测试请求带 Bearer Key', key === fakeKey && url.includes('generativelanguage.googleapis.com'));
        return {
          status: 200,
          json: {
            choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 }
          },
          text: ''
        };
      }
    });
    ok('未超额时最小测试成功并记录估算费用',
      okTest.ok && okTest.gateStatus === 'PASS' && calls === 1 && okTest.estimatedCostUsd >= 0, okTest);

    // 模拟达到本月 HK$78 上限（US$10.00）
    modelsMod.appendUsage(tmpDir, {
      ts: Date.now(),
      providerId: 'gemini',
      model: 'gemini-3.0-flash',
      tier: 'cheap',
      ok: true,
      promptTokens: 1000,
      completionTokens: 1000,
      totalTokens: 2000,
      estimatedCostUsd: 10.05
    });
    const budgetOver = gem.checkMonthlyBudget(tmpDir, 78);
    ok('超额后 checkMonthlyBudget 返回 capReached=true', budgetOver.capReached === true && budgetOver.remainingHkd === 0, budgetOver);

    let blockedCalls = 0;
    const blockedRes = await gem.runMinimalTest({
      userDataDir: tmpDir,
      safeStorage: ssOk,
      requestFn: async () => { blockedCalls += 1; return { status: 200, json: {} }; }
    });
    ok('超额时最小测试在发起 HTTP 前硬阻止',
      !blockedRes.ok && blockedRes.capReached === true && blockedCalls === 0, blockedRes);

    // Executor default handler 在超额时拒绝调用 Gemini
    process.env.GEMINI_API_KEY = fakeKey;
    const handler = createDefaultHandler({ dataDir: tmpDir, appDir, geminiMonthlyCapHkd: 78 });
    let handlerErr = '';
    try {
      await handler({ id: 'Q-1', title: 'test', workspace: 'engineering', payload: { messages: [{ role: 'user', content: 'hi' }] } }, {});
    } catch (e) {
      handlerErr = e.message || String(e);
    }
    ok('执行器默认处理器超额时硬阻止 Gemini 调用', handlerErr.includes('上限'), handlerErr);

    // ExecutorManager 日志脱敏
    const mgr = new ExecutorManager();
    mgr._secrets = [fakeKey];
    mgr._appendLog('stdout', `debug leaked ${fakeKey}`);
    const st = mgr.getStatus();
    ok('ExecutorManager 日志自动脱敏 Gemini Key',
      st.logs.length === 1 && !st.logs[0].text.includes(fakeKey) && st.logs[0].text.includes('[REDACTED]'), st.logs);

    // 清除已存 Key
    const cleared = gem.saveConfig(tmpDir, { clearKey: true }, ssOk, appDir);
    ok('clearKey 清空加密 Key', cleared.ok && cleared.config.keyConfigured === false);
  } finally {
    if (prevEnv === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevEnv;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

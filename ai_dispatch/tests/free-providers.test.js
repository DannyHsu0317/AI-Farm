'use strict';

// 免费 / 赠金模型服务商（Adaption Labs / AMD Token Lab / Groq Free）综合测试
// 覆盖：net-guard 白名单、Responses API 请求/响应/用量、provider-panel safeStorage/refresh/ping、
// 分档路由与手动覆盖、以及本地回环 HTTP 合成端到端（含失败自动降级与显式标注）。

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const netGuard = require('../src/core/net-guard');
const modelsMod = require('../src/core/models');
const fp = require('../src/core/executor-free-providers');
const pp = require('../src/core/provider-panel');
const tierMod = require('../src/core/task-tier-routing');
const { createCloudServer } = require('../src/server/server');
const { loadExecutorConfig } = require('../src/executor/config');
const { createDefaultHandler } = require('../src/executor/handlers');
const { TaskExecutor } = require('../src/executor/executor');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  [PASS] ' + name);
  } else {
    fail++;
    console.error('  [FAIL] ' + name, extra !== undefined ? JSON.stringify(extra) : '');
  }
}

function makeFakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from('ENC:' + s, 'utf8'),
    decryptString: b => {
      const t = b.toString('utf8');
      if (!t.startsWith('ENC:')) throw new Error('decrypt failed');
      return t.slice(4);
    }
  };
}

function readJsonBody(req) {
  return new Promise(resolve => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { resolve({}); }
    });
  });
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-free-prov-'));
  const appDir = path.resolve(__dirname, '..');
  const safe = makeFakeSafeStorage();

  const origEnv = {
    ADAPTION_API_KEY: process.env.ADAPTION_API_KEY,
    AMD_API_KEY: process.env.AMD_API_KEY,
    AMD_TOKENLAB_API_KEY: process.env.AMD_TOKENLAB_API_KEY,
    GROQ_API_KEY: process.env.GROQ_API_KEY,
    ARK_API_KEY: process.env.ARK_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY
  };

  let srv = null;
  let mockServer = null;

  try {
    console.log('--- 1. net-guard 官方域名与环境变量白名单 ---');
    ok('adaption 官方域名与 ADAPTION_API_KEY 放行',
      netGuard.validateApiUrl('https://api.prod.adaptionlabs.ai/api/v1/responses').ok &&
      netGuard.validateApiKeyEnv('ADAPTION_API_KEY', 'adaption').ok &&
      netGuard.validateProviderHost('https://api.prod.adaptionlabs.ai/api/v1/responses', 'adaption', 'ADAPTION_API_KEY').ok);
    ok('adaption 仿冒域名与非法变量名被拒',
      !netGuard.validateProviderHost('https://evil.example.com/api/v1/responses', 'adaption', 'ADAPTION_API_KEY').ok &&
      !netGuard.validateApiKeyEnv('ADAPTION_TOKEN', 'adaption').ok);
    ok('amd 官方域名与 AMD_API_KEY / AMD_TOKENLAB_API_KEY 放行',
      netGuard.validateApiUrl('https://api.tokenlab.amd.com/v1/chat/completions').ok &&
      netGuard.validateApiKeyEnv('AMD_API_KEY', 'amd').ok &&
      netGuard.validateApiKeyEnv('AMD_TOKENLAB_API_KEY', 'amd').ok &&
      netGuard.validateProviderHost('https://api.tokenlab.amd.com/v1/chat/completions', 'amd', 'AMD_API_KEY').ok);
    ok('groq 官方域名与 GROQ_API_KEY 放行且仿冒域名被拒',
      netGuard.validateApiUrl('https://api.groq.com/openai/v1/chat/completions').ok &&
      netGuard.validateApiKeyEnv('GROQ_API_KEY', 'groq').ok &&
      !netGuard.validateProviderHost('https://api.groq.evil.com/openai/v1/chat/completions', 'groq', 'GROQ_API_KEY').ok);

    console.log('\n--- 2. OpenAI Responses API 请求构建与响应/用量解析 ---');
    const respBody = modelsMod.buildResponsesBody([
      { role: 'system', content: '你是只读助理' },
      { role: 'user', content: '你好' }
    ], 'qwen4-35b-a3b', { maxTokens: 128, temperature: 0.2 });
    ok('buildResponsesBody 拆分 instructions 与 input 并使用 max_output_tokens',
      respBody.model === 'qwen4-35b-a3b' &&
      respBody.instructions === '你是只读助理' &&
      Array.isArray(respBody.input) && respBody.input[0].role === 'user' &&
      respBody.max_output_tokens === 128 &&
      respBody.temperature === 0.2 &&
      !('max_tokens' in respBody), respBody);

    const ext1 = modelsMod.extractResponsesCompletion({
      status: 'completed',
      output_text: '来自 output_text 的结果',
      output: [{ type: 'function_call', call_id: 'fc_1', name: 'noop', arguments: '{"a":1}' }]
    });
    const ext2 = modelsMod.extractResponsesCompletion({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '来自 message.content 的结果' }] }]
    });
    const uResp = modelsMod.extractUsage({ usage: { input_tokens: 45, output_tokens: 15 } });
    ok('extractResponsesCompletion 支持 output_text / output[].content 并上报 function_call（不执行）',
      ext1.content === '来自 output_text 的结果' && ext1.toolCalls.length === 1 && ext1.toolCalls[0].name === 'noop' &&
      ext2.content === '来自 message.content 的结果' &&
      uResp.promptTokens === 45 && uResp.completionTokens === 15 && uResp.totalTokens === 60,
      { ext1, ext2, uResp });

    console.log('\n--- 3. provider-panel 6 张卡片、safeStorage 加密、刷新与 Ping ---');
    const snap0 = pp.getPublicSnapshot(tmpDir, safe, appDir);
    const ids0 = snap0.cards.map(c => c.id);
    ok('provider-panel 含全部 6 个真实服务商（gemini/antigravity/doubao/adaption/amd/groq）',
      snap0.cards.length === 6 &&
      ['gemini', 'antigravity', 'doubao', 'adaption', 'amd', 'groq'].every(x => ids0.includes(x)),
      ids0);

    const saveAd = pp.saveProviderCard(tmpDir, { id: 'adaption', apiKey: 'test-adaption-secret-key', model: 'glm-5.2', selectionMode: 'manual' }, safe, appDir);
    const rawSec = fs.readFileSync(path.join(tmpDir, pp.SECRETS_FILE), 'utf8');
    ok('Adaption Key 仅经 safeStorage 加密落盘且绝不回传明文',
      saveAd.ok && saveAd.card.keyConfigured === true &&
      !JSON.stringify(saveAd.snapshot).includes('test-adaption-secret-key') &&
      !rawSec.includes('test-adaption-secret-key'));

    const adPing = await pp.pingProvider({
      userDataDir: tmpDir,
      safeStorage: safe,
      appDir,
      providerId: 'adaption',
      modelOverride: 'glm-5.2',
      requestFn: async (url, _key, body) => {
        if (!url.includes('/responses') || !Array.isArray(body.input)) return { status: 400, json: { error: { message: 'bad format' } } };
        return { status: 200, json: { model: body.model, output_text: 'pong', usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } };
      }
    });
    ok('Adaption Ping 走 Responses API 且记录 PASS 与延迟',
      adPing.ok && adPing.gateStatus === 'PASS' && adPing.model === 'glm-5.2' && adPing.usage.totalTokens === 7, adPing);

    // AMD /v1/models 实时刷新
    pp.saveProviderCard(tmpDir, { id: 'amd', apiKey: 'test-amd-secret-key' }, safe, appDir);
    const amdRef = await pp.refreshAll({
      userDataDir: tmpDir,
      safeStorage: safe,
      appDir,
      providerId: 'amd',
      requestFn: async ({ url }) => {
        if (url === 'https://api.tokenlab.amd.com/v1/models') {
          return { status: 200, json: { data: [{ id: 'DeepSeek-V4-Flash' }, { id: 'AMD-Live-Extra-7B', description: '实时测试模型' }] } };
        }
        return { status: 404, json: {} };
      }
    });
    const amdCard = amdRef.snapshot.cards.find(c => c.id === 'amd');
    ok('AMD /v1/models 实时刷新合并自定义与默认目录（保留中文用途说明）',
      amdRef.results.amd.ok &&
      amdCard.models.some(m => m.id === 'AMD-Live-Extra-7B') &&
      amdCard.models.some(m => m.id === 'DeepSeek-V4-Flash' && m.purpose.includes('AMD')));

    // Groq 选型与默认说明
    const selAdaptDaily = fp.selectModelForProvider('adaption', { title: '每日文档整理' }, {});
    const selAdaptCode = fp.selectModelForProvider('adaption', { title: '重构登录脚本代码' }, {});
    const selAdaptHeavy = fp.selectModelForProvider('adaption', { title: '核心架构审查', important: true }, {});
    const selAdaptManual = fp.selectModelForProvider('adaption', { title: '重构代码' }, {}, { manualModel: 'glm-5.3-flash' });
    ok('Adaption 自动选型（qwen4-35b-a3b 日常 / glm-5.2 代码 / qwen3.5-397b 难活）与手动覆盖生效',
      selAdaptDaily.model === 'qwen4-35b-a3b' &&
      selAdaptCode.model === 'glm-5.2' &&
      selAdaptHeavy.model === 'qwen3.5-397b' &&
      selAdaptManual.model === 'glm-5.3-flash' && selAdaptManual.overridden === true &&
      selAdaptDaily.candidates.every(m => m.purpose && m.purpose.length > 0),
      { daily: selAdaptDaily.model, code: selAdaptCode.model, heavy: selAdaptHeavy.model });

    // 分档路由联动 Adaption card
    const adRules = tierMod.normalizeTierRules({ lightMember: 'Adaption', heavyMember: 'Adaption' }, tierMod.DEFAULT_TIER_RULES);
    const adTierRes = tierMod.classifyTaskTier({ title: '编写脚本测试' }, adRules, '', { providerPanel: { cards: [{ id: 'adaption', name: 'Adaption Labs', selectionMode: 'auto', models: fp.normalizeCatalog('adaption', []) }] } });
    ok('task-tier-routing 联动 Adaption 自动选 glm-5.2 并保留用途说明',
      adTierRes.providerId === 'adaption' && adTierRes.model === 'glm-5.2' && adTierRes.modelPurpose.includes('代码'), adTierRes);

    console.log('\n--- 4. 本地回环 HTTP 合成端到端（Adaption/AMD/Groq + 失败自动降级并标注）---');
    let failAdaptionWith429 = false;
    const hitLog = [];
    mockServer = http.createServer(async (req, res) => {
      const body = await readJsonBody(req);
      hitLog.push({ url: req.url, model: body.model });
      if (req.url === '/adaption/responses') {
        if (failAdaptionWith429) {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'rate limit exceeded (synthetic)' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: body.model,
          status: 'completed',
          output_text: `ADAPTION_SYN_OK(${body.model})`,
          usage: { input_tokens: 30, output_tokens: 12, total_tokens: 42 }
        }));
        return;
      }
      if (req.url === '/amd/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: body.model,
          choices: [{ message: { role: 'assistant', content: `AMD_SYN_OK(${body.model})` }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 25, completion_tokens: 10, total_tokens: 35 }
        }));
        return;
      }
      if (req.url === '/groq/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: body.model,
          choices: [{ message: { role: 'assistant', content: `GROQ_SYN_OK(${body.model})` }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 }
        }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
    });
    await new Promise(r => mockServer.listen(0, '127.0.0.1', r));
    const mockBase = `http://127.0.0.1:${mockServer.address().port}`;

    // 在临时目录保存本地回环测试用 models.json 与 auto 卡片配置
    const e2eDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-free-e2e-'));
    modelsMod.saveModels(e2eDir, {
      schemaVersion: 1,
      tiers: { cheap: [], main: [], review: [] },
      providers: [
        {
          id: 'adaption', name: 'Adaption Labs', baseUrl: mockBase + '/adaption/responses', apiFormat: 'responses',
          apiKeyEnv: 'ADAPTION_API_KEY', allowLocalHttp: true, allowCustomHost: true, defaultModel: 'qwen4-35b-a3b',
          models: ['qwen4-35b-a3b', 'glm-5.2', 'qwen3.5-397b'], capabilities: ['chat'], timeoutMs: 5000, enabled: true
        },
        {
          id: 'amd', name: 'AMD Token Lab', baseUrl: mockBase + '/amd/chat/completions', apiFormat: 'chat-completions',
          apiKeyEnv: 'AMD_API_KEY', allowLocalHttp: true, allowCustomHost: true, defaultModel: 'DeepSeek-V4-Flash',
          models: ['DeepSeek-V4-Flash', 'Qwen4-35B-A3B'], capabilities: ['chat'], timeoutMs: 5000, enabled: true
        },
        {
          id: 'groq', name: 'Groq Free', baseUrl: mockBase + '/groq/chat/completions', apiFormat: 'chat-completions',
          apiKeyEnv: 'GROQ_API_KEY', allowLocalHttp: true, allowCustomHost: true, defaultModel: 'openai/gpt-oss-120b',
          models: ['openai/gpt-oss-120b'], capabilities: ['chat'], timeoutMs: 5000, enabled: true
        }
      ]
    });

    const admTok = 'fp-adm-' + crypto.randomBytes(18).toString('hex');
    srv = await createCloudServer({
      token: admTok, dataDir: e2eDir, host: '127.0.0.1', port: 0,
      dispatchMode: 'auto', autoDispatchAllowlist: '*', sweepMs: 60000
    });
    const cfgRun = loadExecutorConfig({
      serverUrl: srv.url, token: admTok, workerId: 'admin', pollMs: 30, leaseMs: 30000, heartbeatMs: 10000
    });
    const quiet = { info: () => {}, warn: () => {}, error: () => {} };

    delete process.env.ARK_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.ADAPTION_API_KEY = 'fake-adaption-e2e-key';
    process.env.AMD_API_KEY = 'fake-amd-e2e-key';
    process.env.GROQ_API_KEY = 'fake-groq-e2e-key';

    const ex = new TaskExecutor({
      config: cfgRun, logger: quiet,
      handler: createDefaultHandler({ dataDir: e2eDir, allowAgyDirect: false })
    });

    // 4.1 Adaption 轻任务 -> qwen4-35b-a3b
    const qAdLight = srv.queue.create({ title: '整理今日摘要清单', workspace: 'shared', payload: { prompt: '合成轻任务测试' } }).task;
    await ex.runOnce();
    const rAdLight = srv.queue.get(qAdLight.id);
    ok('Adaption 轻任务经 Responses API 走 qwen4-35b-a3b',
      rAdLight.status === 'done_unverified' && rAdLight.result.mode === 'adaption-executor' &&
      rAdLight.result.model === 'qwen4-35b-a3b' && rAdLight.modelUsage.usage.totalTokens === 42, rAdLight.result);

    // 4.2 Adaption 代码任务 -> glm-5.2
    const qAdCode = srv.queue.create({ title: '编写脚本代码与单元测试', workspace: 'engineering', payload: { prompt: '合成代码任务测试' } }).task;
    await ex.runOnce();
    const rAdCode = srv.queue.get(qAdCode.id);
    ok('Adaption 代码任务自动选 glm-5.2',
      rAdCode.status === 'done_unverified' && rAdCode.result.mode === 'adaption-executor' &&
      rAdCode.result.model === 'glm-5.2' && rAdCode.result.content.includes('glm-5.2'), rAdCode.result);

    // 4.3 AMD 合成任务
    const qAmd = srv.queue.create({ title: 'AMD 合成验证任务', workspace: 'shared', payload: { prompt: '合成 AMD 测试', provider: 'amd' } }).task;
    await ex.runOnce();
    const rAmd = srv.queue.get(qAmd.id);
    ok('AMD 通道合成任务通过并记录 usage',
      rAmd.status === 'done_unverified' && rAmd.result.mode === 'amd-executor' &&
      rAmd.modelUsage.usage.totalTokens === 35, rAmd.result);

    // 4.4 Groq 合成任务
    const qGroq = srv.queue.create({ title: 'Groq 合成验证任务', workspace: 'shared', payload: { prompt: '合成 Groq 测试', provider: 'groq' } }).task;
    await ex.runOnce();
    const rGroq = srv.queue.get(qGroq.id);
    ok('Groq 通道合成任务通过并记录 usage',
      rGroq.status === 'done_unverified' && rGroq.result.mode === 'groq-executor' &&
      rGroq.modelUsage.usage.totalTokens === 28, rGroq.result);

    // 4.5 失败自动降级并标注：Adaption 429 -> AMD，且结果头部带 [降级标注：...]
    failAdaptionWith429 = true;
    const qFb = srv.queue.create({ title: '整理清单（触发 429 降级）', workspace: 'shared', payload: { prompt: '测试自动降级标注' } }).task;
    await ex.runOnce();
    const rFb = srv.queue.get(qFb.id);
    ok('Adaption 429 失败自动降级至 AMD 并显式标注（fallback/fallbackFrom/fallbackAttempts/正文标注）',
      rFb.status === 'done_unverified' &&
      rFb.result.mode === 'amd-executor' &&
      rFb.result.fallback === true &&
      rFb.result.fallbackFrom === 'adaption' &&
      Array.isArray(rFb.result.fallbackAttempts) && rFb.result.fallbackAttempts.length === 1 &&
      rFb.result.content.startsWith('[降级标注：首选 adaption 失败') &&
      !rFb.result.content.includes('fake-adaption-e2e-key'),
      { status: rFb.status, mode: rFb.result && rFb.result.mode, fallback: rFb.result && rFb.result.fallback, content: rFb.result && rFb.result.content });

    console.log('SYNTHETIC_METRICS=' + JSON.stringify([
      { task: rAdLight.id, provider: 'adaption', model: rAdLight.result.model, latencyMs: rAdLight.result.latencyMs, tokens: rAdLight.modelUsage.usage.totalTokens },
      { task: rAdCode.id, provider: 'adaption', model: rAdCode.result.model, latencyMs: rAdCode.result.latencyMs, tokens: rAdCode.modelUsage.usage.totalTokens },
      { task: rAmd.id, provider: 'amd', model: rAmd.result.model, latencyMs: rAmd.result.latencyMs, tokens: rAmd.modelUsage.usage.totalTokens },
      { task: rGroq.id, provider: 'groq', model: rGroq.result.model, latencyMs: rGroq.result.latencyMs, tokens: rGroq.modelUsage.usage.totalTokens },
      { task: rFb.id, provider: 'amd(fallback from adaption)', model: rFb.result.model, latencyMs: rFb.result.latencyMs, tokens: rFb.modelUsage.usage.totalTokens }
    ]));

    // 4.6 路由优先级回归（allowAgyDirect='auto' 时不得被 agy 提前劫持代码 glm-5.2 与难活 Gemini）
    failAdaptionWith429 = false;
    let agyInvokedCount = 0;
    let geminiFail500 = false;
    process.env.GEMINI_API_KEY = 'fake-gem-priority-key';
    const prioHandler = createDefaultHandler({
      dataDir: e2eDir,
      allowAgyDirect: 'auto',
      agyRunFn: async () => {
        agyInvokedCount += 1;
        return { ok: true, status: 'SUCCESS', gateStatus: 'PASS', response: 'should-not-hijack' };
      },
      modelCallFn: async (reg, dir, params) => {
        if (params.providerId === 'gemini') {
          if (geminiFail500) return { ok: false, error: 'HTTP 500 synthetic gemini outage' };
          return { ok: true, content: 'GEMINI_HEAVY_OK', model: params.modelOverride, latencyMs: 11, usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 } };
        }
        return modelsMod.callModel(reg, dir, params);
      }
    });
    const exPrio = new TaskExecutor({ config: cfgRun, logger: quiet, handler: prioHandler });

    // 难活（纯非代码）→ Gemini 优先（不被 agy 劫持）
    const qHeavyGem = srv.queue.create({ title: '复杂方案深度推导（架构分析难活）', workspace: 'shared', important: true, payload: { prompt: '请推导' } }).task;
    await exPrio.runOnce();
    const rHeavyGem = srv.queue.get(qHeavyGem.id);
    ok('allowAgyDirect=auto 时难活优先走 Gemini 而非被 agy 劫持',
      rHeavyGem.status === 'done_unverified' && rHeavyGem.result.mode === 'gemini-executor' && agyInvokedCount === 0,
      { status: rHeavyGem.status, mode: rHeavyGem.result && rHeavyGem.result.mode, agyInvokedCount });

    // 代码重活（allowAgyDirect=auto）→ Adaption glm-5.2 优先（不被 agy 劫持）
    const qCodePrio = srv.queue.create({ title: '核心代码架构重构与调试修复', workspace: 'engineering', important: true, payload: { prompt: '重构代码' } }).task;
    await exPrio.runOnce();
    const rCodePrio = srv.queue.get(qCodePrio.id);
    ok('allowAgyDirect=auto 时代码重活优先走 Adaption glm-5.2 而非被 agy 劫持',
      rCodePrio.status === 'done_unverified' && rCodePrio.result.mode === 'adaption-executor' &&
      rCodePrio.result.model === 'glm-5.2' && agyInvokedCount === 0,
      { status: rCodePrio.status, mode: rCodePrio.result && rCodePrio.result.mode, model: rCodePrio.result && rCodePrio.result.model, agyInvokedCount });

    // 难活 Gemini 500 失败 → 自动降级 Adaption qwen3.5-397b 并标注
    geminiFail500 = true;
    const qHeavyFb = srv.queue.create({ title: '复杂多步风险推导（触发 Gemini→Adaption 降级）', workspace: 'shared', important: true, payload: { prompt: '请评估' } }).task;
    await exPrio.runOnce();
    const rHeavyFb = srv.queue.get(qHeavyFb.id);
    ok('难活 Gemini 500 失败后自动降级至 Adaption qwen3.5-397b 并显式标注',
      rHeavyFb.status === 'done_unverified' &&
      rHeavyFb.result.mode === 'adaption-executor' &&
      rHeavyFb.result.model === 'qwen3.5-397b' &&
      rHeavyFb.result.fallback === true &&
      rHeavyFb.result.fallbackFrom === 'gemini' &&
      rHeavyFb.result.content.startsWith('[降级标注：首选 gemini 失败') &&
      agyInvokedCount === 0,
      { status: rHeavyFb.status, mode: rHeavyFb.result && rHeavyFb.result.mode, model: rHeavyFb.result && rHeavyFb.result.model, content: rHeavyFb.result && rHeavyFb.result.content });

    try { fs.rmSync(e2eDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  } finally {
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (mockServer) mockServer.close();
    if (srv) await srv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('free-providers.test.js 执行异常:', err);
  process.exit(1);
});

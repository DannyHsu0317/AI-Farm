'use strict';

// Antigravity（agy CLI）直派执行通道单元测试

const agy = require('../src/core/agy-direct');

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

async function main() {
  // 1. 参数构造与安全护栏
  const roArgs = agy.buildAgyArgs({
    prompt: '只读自检',
    model: 'gemini-4-carbon-low',
    effort: 'low',
    readonly: true,
    timeoutSec: 45
  });
  ok('readonly 模式附加 --sandbox --mode plan 且不含跳过权限参数',
    roArgs.includes('--sandbox') && roArgs.includes('plan') &&
    roArgs.includes('--model') && roArgs.includes('low') &&
    roArgs.includes('45s') && !roArgs.includes('--dangerously-skip-permissions'),
    JSON.stringify(roArgs));

  let emptyErr = '';
  try { agy.buildAgyArgs({ prompt: '   ' }); } catch (e) { emptyErr = e.message; }
  ok('空提示词被拒绝', emptyErr.includes('不能为空'));

  let badEffortErr = '';
  try { agy.buildAgyArgs({ prompt: 'hi', effort: 'ultra' }); } catch (e) { badEffortErr = e.message; }
  ok('非法思考强度档位被拒绝', badEffortErr.includes('非法'));

  // 2. 输出解析
  const sampleJson = JSON.stringify({
    conversation_id: 'conv-1',
    status: 'SUCCESS',
    response: 'OK',
    duration_seconds: 2.3,
    num_turns: 1,
    usage: { input_tokens: 120, output_tokens: 4, thinking_tokens: 12, cache_read_tokens: 0, total_tokens: 136 }
  });
  const parsed = agy.parseAgyPrintJson(sampleJson);
  ok('parseAgyPrintJson 正确解析 JSON 用量与状态',
    parsed.ok && parsed.response === 'OK' && parsed.usageMeasured && parsed.usage.totalTokens === 136 && parsed.gateStatus === 'PASS');

  const textFallback = agy.parseAgyPrintJson('OK plain text');
  ok('纯文本非 JSON 输出（TEXT_FALLBACK）诚实拒绝假完成并标 FAIL',
    !textFallback.ok && textFallback.status === 'TEXT_FALLBACK' &&
    textFallback.usageMeasured === false && textFallback.gateStatus === 'FAIL' &&
    textFallback.response === '',
    JSON.stringify(textFallback));

  const missingStatus = agy.parseAgyPrintJson(JSON.stringify({ response: 'hello without status' }));
  ok('JSON 缺少 status 字段拒绝假完成并标 MISSING_STATUS / FAIL',
    !missingStatus.ok && missingStatus.status === 'MISSING_STATUS' && missingStatus.gateStatus === 'FAIL',
    JSON.stringify(missingStatus));

  // 3. 额度差值计算
  const delta = agy.computeUsageDelta(
    { ok: true, buckets: [{ id: 'gemini-5h', group: 'Gemini Models', window: '5h', remainingFraction: 0.72, remainingPct: 72, resetTime: '2026-12-28T10:15:38Z' }] },
    { ok: true, buckets: [{ id: 'gemini-5h', group: 'Gemini Models', window: '5h', remainingFraction: 0.71, remainingPct: 71, resetTime: '2026-12-28T10:15:38Z' }] }
  );
  ok('computeUsageDelta 精确计算额度变化百分比',
    delta.gateStatus === 'PASS' && delta.buckets.length === 1 && delta.buckets[0].deltaPct === -1);

  const deltaUnm = agy.computeUsageDelta({ ok: false, buckets: [] }, { ok: true, buckets: [] });
  ok('任一端额度缺失时 delta 标 UNMEASURED', deltaUnm.gateStatus === 'UNMEASURED');

  // 4. 端到端 mock 调用
  let usageCall = 0;
  const runRes = await agy.runAgyDirectTask({
    prompt: '只读连通自检',
    model: 'gemini-4-carbon-low',
    effort: 'low',
    readonly: true,
    execFileFn: async (_bin, args) => {
      if (args[0] === 'usage') {
        usageCall += 1;
        const frac = usageCall === 1 ? 0.80 : 0.79;
        return {
          stdout: JSON.stringify({
            command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'g-5h', window: '5h', remaining_fraction: frac }] }] } }
          })
        };
      }
      return { stdout: sampleJson };
    }
  });
  ok('runAgyDirectTask 完成只读直派与前后额度采样',
    runRes.ok && runRes.response === 'OK' && runRes.usage.totalTokens === 136 &&
    runRes.conversationId === 'conv-1' &&
    runRes.quotaDelta.gateStatus === 'PASS' && runRes.quotaDelta.buckets[0].deltaPct === -1,
    JSON.stringify(runRes));

  // 4b. SUCCESS 但空 response 必须判为 EMPTY_RESPONSE / FAIL（防假完成）
  const emptyRespParsed = agy.parseAgyPrintJson(JSON.stringify({
    conversation_id: 'conv-empty',
    status: 'SUCCESS',
    response: '   \n\t ',
    usage: { input_tokens: 10, output_tokens: 0, total_tokens: 10 }
  }));
  ok('parseAgyPrintJson 拒绝 SUCCESS+空 response（标 EMPTY_RESPONSE / FAIL）',
    !emptyRespParsed.ok && emptyRespParsed.status === 'EMPTY_RESPONSE' && emptyRespParsed.gateStatus === 'FAIL',
    JSON.stringify(emptyRespParsed));

  // 4c. 透传第 4 参数 cwd/signal 且尊重已取消 AbortSignal
  let gotExtraOpts = null;
  const acRun = new AbortController();
  const extraRes = await agy.runAgyDirectTask({
    prompt: '透传测试',
    cwd: '/tmp/work',
    signal: acRun.signal,
    measureUsage: false,
    execFileFn: async (_bin, _args, _timeout, extraOpts) => {
      gotExtraOpts = extraOpts;
      return { stdout: sampleJson };
    }
  });
  ok('runAgyDirectTask 返回 conversationId 并透传 cwd/signal',
    extraRes.ok && extraRes.conversationId === 'conv-1' &&
    gotExtraOpts && gotExtraOpts.cwd === '/tmp/work' && gotExtraOpts.signal === acRun.signal,
    JSON.stringify({ extraRes, hasExtra: !!gotExtraOpts }));

  const acAborted = new AbortController();
  acAborted.abort();
  let spawnCount = 0;
  const abortRes = await agy.runAgyDirectTask({
    prompt: '中止测试',
    signal: acAborted.signal,
    measureUsage: false,
    execFileFn: async () => { spawnCount += 1; return { stdout: sampleJson }; }
  });
  ok('runAgyDirectTask 遇已中止 signal 立即返回 ABORTED 且不触发 exec',
    !abortRes.ok && abortRes.status === 'ABORTED' && abortRes.gateStatus === 'FAIL' && spawnCount === 0,
    JSON.stringify(abortRes));

  // 5. CLI 报错处理
  const errRes = await agy.runAgyDirectTask({
    prompt: 'hi',
    measureUsage: false,
    execFileFn: async () => { throw new Error('binary missing'); }
  });
  ok('CLI 异常时返回 FAIL 与可读错误', !errRes.ok && errRes.gateStatus === 'FAIL' && errRes.error.includes('binary missing'));

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  if (failed > 0) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });

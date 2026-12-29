'use strict';

// P2 顶栏异常优先引擎单元测试

const {
  PRIORITY,
  MIN_DEBOUNCE_MS,
  MAX_DEBOUNCE_MS,
  clampDebounce,
  createTopbarExceptionEngine
} = require('../src/renderer/topbar-engine');

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log('  [PASS] ' + name); }
  else { fail += 1; console.error('  [FAIL] ' + name, detail !== undefined ? JSON.stringify(detail) : ''); }
}

function main() {
  ok('防抖时间钳制在 5–10 秒区间',
    clampDebounce(100) === MIN_DEBOUNCE_MS &&
    clampDebounce(20000) === MAX_DEBOUNCE_MS &&
    clampDebounce(6000) === 6000);

  const eng = createTopbarExceptionEngine({ debounceMs: 6000 });
  const r0 = eng.evaluate({
    executor: { state: 'running', running: true },
    cloudConfig: { serverUrl: 'https://farm.example.com', executorTokenConfigured: true },
    cloudStatus: { health: { ok: true }, alerts: { items: [] } }
  }, { now: 1000 });
  ok('健康态拆分本地/云端信号且 summary 为健康无异常',
    r0.mode === 'healthy' &&
    r0.localSignal.gate === 'PASS' &&
    r0.cloudSignal.gate === 'PASS' &&
    r0.totalCount === 0, r0);

  // 严格优先级排序：执行器崩溃(10) / 云端断连(10) > 画面卡死(20) > FAIL(30) > 阻断 UNMEASURED(40)
  const r1 = eng.evaluate({
    executor: { state: 'crashed', lastError: 'exit 1' },
    cloudStatus: {
      health: { ok: false, error: 'ECONNREFUSED' },
      alerts: { items: [{ id: 'A-1', kind: 'screen_stalled', message: '画面冻结' }] }
    },
    providers: [
      { id: 'gemini', name: 'Gemini API', statusDimensions: { rootCause: { dimension: 'connection', gate: 'FAIL', code: 'ping_fail', reason: '401' } } },
      { id: 'doubao', name: '豆包', statusDimensions: { config: { blockedBy: '' }, rootCause: { dimension: 'config', gate: 'UNMEASURED', code: 'missing_key', reason: '未填 Key' } } }
    ]
  }, { now: 2000 });
  const priorities = r1.items.map(i => i.priority);
  ok('异常按严格优先级排序且包含定位/重试/忽略元数据',
    r1.totalCount === 5 &&
    priorities[0] === PRIORITY.CRASH_OR_OFFLINE &&
    priorities[1] === PRIORITY.CRASH_OR_OFFLINE &&
    priorities[2] === PRIORITY.SCREEN_ALERT &&
    priorities[3] === PRIORITY.FAIL &&
    priorities[4] === PRIORITY.BLOCKED_UNMEASURED &&
    r1.extraCount === 4 &&
    r1.items.every(it => it.locatePage && it.retryAction && it.dismissible === true),
    r1.items);

  // 防抖 6s：非升级变动在 3s 内被抑制，满 6s 后更新
  const rDeb = eng.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: { health: { ok: true }, alerts: { items: [] } }
  }, { now: 5000 });
  ok('6s 防抖窗口内抑制状态抖动', rDeb.debounced === true && rDeb.mode === 'alert', rDeb);

  const rAfter = eng.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: { health: { ok: true }, alerts: { items: [] } }
  }, { now: 9000 });
  ok('超过 6s 防抖窗口后正常更新为健康态', rAfter.debounced === false && rAfter.mode === 'healthy', rAfter);

  // 忽略单条异常后不影响其他异常，清空忽略后恢复
  eng.dismiss('cloud:offline', 10000);
  const rDis = eng.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: {
      health: { ok: false, error: 'timeout' },
      alerts: { items: [{ id: 'A-2', kind: 'screen_waiting_confirm', message: '等确认' }] }
    }
  }, { now: 10000, forceImmediate: true });
  ok('单条忽略过滤目标异常但保留画面待确认告警',
    rDis.totalCount === 1 && rDis.topItem.alertId === 'A-2', rDis);

  eng.clearDismissed();
  const rClr = eng.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: {
      health: { ok: false, error: 'timeout' },
      alerts: { items: [{ id: 'A-2', kind: 'screen_waiting_confirm', message: '等确认' }] }
    }
  }, { now: 11000, forceImmediate: true });
  ok('清空忽略后云端断连重新置顶',
    rClr.totalCount === 2 && rClr.topItem.id === 'cloud:offline', rClr);

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();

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

async function main() {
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

  // P5: trailing-edge 防抖刷新
  let flushedSnap = null;
  let scheduledFn = null;
  const engT = createTopbarExceptionEngine({
    debounceMs: 6000,
    onFlush: s => { flushedSnap = s; },
    setTimer: fn => { scheduledFn = fn; return { id: 1 }; },
    clearTimer: () => { scheduledFn = null; }
  });
  engT.evaluate({ executor: { state: 'crashed', lastError: 'e1' }, cloudStatus: { health: { ok: true }, alerts: { items: [] } } }, { now: 1000 });
  const rPend = engT.evaluate({ executor: { state: 'running', running: true }, cloudStatus: { health: { ok: true }, alerts: { items: [] } } }, { now: 2500 });
  const hadPending = rPend.debounced === true && engT.hasPending() === true && typeof scheduledFn === 'function';
  if (scheduledFn) scheduledFn();
  ok('P5 trailing-edge 防抖：窗口内暂存并在定时器触发后自动落稳为健康态',
    hadPending && flushedSnap && flushedSnap.mode === 'healthy' && engT.hasPending() === false,
    { rPend, flushedSnap });

  // P5: 故障指纹聚合同类告警
  const engFp = createTopbarExceptionEngine({ debounceMs: 6000 });
  const rAgg = engFp.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: {
      health: { ok: true },
      alerts: {
        items: [
          { id: 'A-10', kind: 'screen_stalled', workspace: 'engineering', message: 'stalled 1' },
          { id: 'A-11', kind: 'screen_stalled', workspace: 'engineering', message: 'stalled 2' },
          { id: 'A-12', kind: 'screen_stalled', workspace: 'shared', message: 'stalled 3' }
        ]
      }
    }
  }, { now: 1000, forceImmediate: true });
  const engGroup = rAgg.items.find(x => x.fingerprint === 'cloud:alert:screen_stalled:engineering');
  ok('P5 故障指纹聚合：同 kind+workspace 合并 count=2 且保留独立 workspace 与完整 alertIds[]',
    rAgg.totalCount === 2 && engGroup && engGroup.count === 2 &&
    engGroup.affectedIds.length === 2 &&
    Array.isArray(engGroup.alertIds) && engGroup.alertIds.join(',') === 'A-10,A-11', rAgg.items);

  // P5: 忽略后故障恢复自动解除，复发时可重新提醒
  engFp.dismiss('cloud:alert:screen_stalled:engineering', 2000);
  const rMuted = engFp.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: { health: { ok: true }, alerts: { items: [{ id: 'A-10', kind: 'screen_stalled', workspace: 'engineering', message: 'still stalled' }] } }
  }, { now: 3000, forceImmediate: true });
  const rRecovered = engFp.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: { health: { ok: true }, alerts: { items: [] } }
  }, { now: 4000, forceImmediate: true });
  const rRecurred = engFp.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: { health: { ok: true }, alerts: { items: [{ id: 'A-19', kind: 'screen_stalled', workspace: 'engineering', message: 'stalled again' }] } }
  }, { now: 5000, forceImmediate: true });
  ok('P5 忽略生命周期：恢复后自动解除忽略，同类故障复发可重新提醒',
    rMuted.totalCount === 0 && rRecovered.mode === 'healthy' &&
    engFp.dismissedIds(4000).length === 0 &&
    rRecurred.totalCount === 1 && rRecurred.topItem.fingerprint === 'cloud:alert:screen_stalled:engineering',
    { rMuted, rRecovered, rRecurred });

  // P5: 主动停用成员/Provider 不作为异常上报
  const rDisOnly = engFp.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: { health: { ok: true }, alerts: { items: [] } },
    providers: [{ id: 'doubao', enabled: false, statusDimensions: { config: { blockedBy: '' }, rootCause: { dimension: 'config', gate: 'UNMEASURED', kind: 'disabled', isFault: false, code: 'provider_disabled' } } }],
    members: [{ memberId: 'gpt', enabled: false, statusDimensions: { rootCause: { dimension: 'config', gate: 'UNMEASURED', kind: 'disabled', isFault: false, code: 'member_disabled' } } }]
  }, { now: 12000, forceImmediate: true });
  ok('P5 停用≠故障：主动停用的成员与模型通道不产生顶栏异常', rDisOnly.mode === 'healthy' && rDisOnly.totalCount === 0, rDisOnly);

  // v1.16.1: 云端信号缺失/未查询时不误判为恢复，真实观测到恢复后才自动解除忽略
  const engGuard = createTopbarExceptionEngine({ debounceMs: 6000 });
  engGuard.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: {
      health: { ok: false, error: 'offline' },
      alerts: { items: [{ id: 'A-77', kind: 'screen_stalled', workspace: 'engineering', message: 'stalled' }] }
    }
  }, { now: 1000, forceImmediate: true });
  engGuard.dismiss('cloud:offline', 1000);
  engGuard.dismiss('cloud:alert:screen_stalled:engineering', 1000);
  engGuard.evaluate({ executor: { state: 'running', running: true }, cloudStatus: null }, { now: 2000, forceImmediate: true });
  const keptOnMissing = engGuard.dismissedIds(2000).slice().sort();
  engGuard.evaluate({ executor: { state: 'running', running: true }, cloudStatus: { health: { ok: true }, alerts: { items: [] } } }, { now: 3000, forceImmediate: true });
  const clearedOnObserved = engGuard.dismissedIds(3000);
  const reAlert = engGuard.evaluate({
    executor: { state: 'running', running: true },
    cloudStatus: {
      health: { ok: false, error: 'offline again' },
      alerts: { items: [{ id: 'A-78', kind: 'screen_stalled', workspace: 'engineering', message: 'stalled again' }] }
    }
  }, { now: 4000, forceImmediate: true });
  ok('v1.16.1 云端信号缺失不误判恢复，真实观测恢复后自动解除并可重提醒',
    keptOnMissing.join(',') === 'cloud:alert:screen_stalled:engineering,cloud:offline' &&
    clearedOnObserved.length === 0 &&
    reAlert.totalCount === 2,
    { keptOnMissing, clearedOnObserved, reAlert });

  // v1.16.1: 真实 setTimeout trailing-edge 防抖集成测试（5000ms）
  let realFlushed = null;
  const engReal = createTopbarExceptionEngine({
    debounceMs: 5000,
    onFlush: s => { realFlushed = s; }
  });
  const t0 = Date.now();
  engReal.evaluate({ executor: { state: 'crashed', lastError: 'boom' }, cloudStatus: { health: { ok: true }, alerts: { items: [] } } }, { now: t0 });
  const mid = engReal.evaluate({ executor: { state: 'running', running: true }, cloudStatus: { health: { ok: true }, alerts: { items: [] } } }, { now: t0 + 50 });
  const pendingBefore = mid.debounced === true && engReal.hasPending() === true;
  await new Promise(r => setTimeout(r, 5250));
  const okReal = pendingBefore && realFlushed && realFlushed.mode === 'healthy' && engReal.hasPending() === false;
  engReal.dispose();
  ok('v1.16.1 真实计时器 trailing-edge 防抖集成测试（5s 后自动触发 onFlush 落稳健康态）', okReal, { pendingBefore, realFlushed });

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();

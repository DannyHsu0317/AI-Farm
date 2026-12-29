'use strict';

// Electron 单实例锁与奶蛙悬浮窗防重开单元测试

const fs = require('fs');
const path = require('path');

const si = require('../src/core/single-instance');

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

function makeFakeApp(gotLock) {
  const events = new Map();
  let quitCalled = false;
  return {
    requestSingleInstanceLock: () => gotLock,
    quit: () => { quitCalled = true; },
    on: (ev, fn) => events.set(ev, fn),
    get quitCalled() { return quitCalled; },
    hasHandler: ev => events.has(ev)
  };
}

async function main() {
  const app1 = makeFakeApp(true);
  const r1 = si.acquireSingleInstanceLock(app1, () => {});
  ok('主实例获得锁且绑定 second-instance 不退出',
    r1.isPrimary === true && !r1.quitCalled && !app1.quitCalled && app1.hasHandler('second-instance'));

  const app2 = makeFakeApp(false);
  const r2 = si.acquireSingleInstanceLock(app2, () => {});
  ok('第二实例拿锁失败立即 quit 且不绑定 second-instance',
    r2.isPrimary === false && r2.quitCalled && app2.quitCalled && !app2.hasHandler('second-instance'));

  // 隐藏窗口呼出聚焦，不重开奶蛙
  let shown = 0, focused = 0, restored = 0, expanded = 0, created = 0;
  const hiddenWin = {
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: () => { restored += 1; },
    show: () => { shown += 1; },
    focus: () => { focused += 1; }
  };
  const h1 = si.handleSecondInstance({
    getMainWindow: () => hiddenWin,
    createMainWindow: () => { created += 1; },
    isFolded: () => false,
    expandWindow: () => { expanded += 1; },
    getNaiwaWindow: () => ({ isDestroyed: () => false })
  });
  ok('second-instance 呼出隐藏主窗口且不重复开奶蛙',
    h1.action === 'focused_main' && shown === 1 && focused === 1 && restored === 0 && created === 0 && !h1.naiwaDuplicated);

  // 最小化窗口先 restore 再 show/focus
  shown = 0; focused = 0; restored = 0;
  const minWin = {
    isDestroyed: () => false,
    isMinimized: () => true,
    restore: () => { restored += 1; },
    show: () => { shown += 1; },
    focus: () => { focused += 1; }
  };
  const h2 = si.handleSecondInstance({ getMainWindow: () => minWin });
  ok('second-instance 恢复最小化主窗口并聚焦',
    h2.action === 'focused_main' && h2.restored === true && restored === 1 && shown === 1 && focused === 1);

  // 折叠状态先 expand
  shown = 0; focused = 0; expanded = 0;
  const h3 = si.handleSecondInstance({
    getMainWindow: () => hiddenWin,
    isFolded: () => true,
    expandWindow: () => { expanded += 1; }
  });
  ok('second-instance 折叠状态下先 expandWindow', expanded === 1 && h3.action === 'focused_main');

  // 主窗口已销毁则重建一次，不重开奶蛙
  created = 0;
  const h4 = si.handleSecondInstance({
    getMainWindow: () => ({ isDestroyed: () => true }),
    createMainWindow: () => { created += 1; }
  });
  ok('second-instance 主窗口已销毁时重建主窗口且不重复开奶蛙',
    h4.action === 'recreated_main' && created === 1 && !h4.naiwaDuplicated);

  // findExistingNaiwaWindow 查找未销毁的奶蛙悬浮窗
  const mainWinFake = { isDestroyed: () => false, getTitle: () => 'AI 调度台', webContents: { getURL: () => 'file:///app/index.html' } };
  const deadNaiwa = { isDestroyed: () => true, getTitle: () => '奶蛙悬浮窗', webContents: { getURL: () => 'file:///app/naiwa-float.html' } };
  const liveNaiwa = { isDestroyed: () => false, getTitle: () => '奶蛙悬浮窗', webContents: { getURL: () => 'file:///app/naiwa-float.html' } };
  ok('findExistingNaiwaWindow 跳过主窗与已销毁窗口，复用现有奶蛙悬浮窗',
    si.findExistingNaiwaWindow([mainWinFake, deadNaiwa, liveNaiwa]) === liveNaiwa &&
    si.findExistingNaiwaWindow([mainWinFake, deadNaiwa]) === null);

  // 静态顺序契约：src/main.js
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const setPathIdx = mainSrc.indexOf("app.setPath('userData'");
  const lockIdx = mainSrc.indexOf('acquireSingleInstanceLock(');
  const whenReadyIdx = mainSrc.indexOf('app.whenReady()');
  const guardIdx = mainSrc.indexOf('if (lockResult.isPrimary)');
  const reuseIdx = mainSrc.indexOf('findExistingNaiwaWindow(');
  ok('main.js 在 setPath 之后、whenReady 之前抢锁，并防重开奶蛙悬浮窗',
    setPathIdx > 0 && lockIdx > setPathIdx && guardIdx > lockIdx && whenReadyIdx > guardIdx && reuseIdx > 0,
    { setPathIdx, lockIdx, guardIdx, whenReadyIdx, reuseIdx });

  // 跨开发版/正式版命名管道单实例锁与单奶蛙守卫
  ok('isDualDebugAllowed 仅在显式调试参数或环境变量时允许双开',
    si.isDualDebugAllowed([], {}) === false &&
    si.isDualDebugAllowed(['--remote-debugging-port=19230'], {}) === true &&
    si.isDualDebugAllowed([], { AI_FARM_ALLOW_DUAL_INSTANCE: '1' }) === true);

  const appPipe = si.defaultPipeName(`ai-farm-test-app-${process.pid}-${Date.now()}`);
  let focusHit = 0;
  const cm1 = await si.acquireCrossModeLock({
    pipeName: appPipe,
    isPackaged: true,
    allowDual: false,
    onFocusRequest: () => { focusHit += 1; }
  });
  const cm2 = await si.acquireCrossModeLock({
    pipeName: appPipe,
    isPackaged: false,
    allowDual: false
  });
  const cmDual = await si.acquireCrossModeLock({
    pipeName: appPipe,
    isPackaged: false,
    allowDual: true
  });
  await new Promise(r => setTimeout(r, 80));
  cm1.release();
  const cm3 = await si.acquireCrossModeLock({ pipeName: appPipe, isPackaged: false, allowDual: false });
  cm3.release();
  ok('跨开发版/正式版单实例锁：常规双开通知主实例并退出，释放后可重拿锁',
    cm1.isPrimary === true && cm2.isPrimary === false && cm2.notifiedPrimary === true &&
    focusHit === 1 && cmDual.isPrimary === true && cmDual.dualDebug === true && cm3.isPrimary === true,
    { cm1: cm1.isPrimary, cm2: cm2.isPrimary, notified: cm2.notifiedPrimary, focusHit, dual: cmDual.dualDebug, cm3: cm3.isPrimary });

  const naiwaPipe = si.defaultPipeName(`ai-farm-test-naiwa-${process.pid}-${Date.now()}`);
  const nl1 = await si.acquireNaiwaSingletonLock({ pipeName: naiwaPipe });
  const nl2 = await si.acquireNaiwaSingletonLock({ pipeName: naiwaPipe });
  nl1.release();
  const nl3 = await si.acquireNaiwaSingletonLock({ pipeName: naiwaPipe });
  nl3.release();
  ok('奶蛙悬浮窗跨进程全局单实例锁：禁止双开两个奶蛙，释放后可重拿锁',
    nl1.acquired === true && nl2.acquired === false && nl3.acquired === true,
    { nl1: nl1.acquired, nl2: nl2.acquired, nl3: nl3.acquired });

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });

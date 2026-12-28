'use strict';

// 奶蛙桌面悬浮窗纯逻辑单元测试

const fs = require('fs');
const os = require('os');
const path = require('path');

const nf = require('../src/core/naiwa-float');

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

function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-naiwa-float-'));
  try {
    console.log('\n--- 1. 姿态与素材映射（无表情系统，仅复用透明抠图）---');
    ok('待机默认 base.webp', nf.resolveNaiwaPose({ page: 'members' }).src === nf.NAIWA_ASSETS.base);
    ok('工作/任务/派发/运行/审核 → home.webp',
      nf.resolveNaiwaPose({ page: 'home' }).src === nf.NAIWA_ASSETS.home &&
      nf.resolveNaiwaPose({ page: 'dispatch' }).src === nf.NAIWA_ASSETS.home &&
      nf.resolveNaiwaPose({ page: 'running' }).src === nf.NAIWA_ASSETS.home &&
      nf.resolveNaiwaPose({ page: 'review' }).src === nf.NAIWA_ASSETS.home);
    ok('云端 → cloud.webp', nf.resolveNaiwaPose({ page: 'cloud' }).src === nf.NAIWA_ASSETS.cloud);
    ok('画面监测 → screen.webp', nf.resolveNaiwaPose({ page: 'screen' }).src === nf.NAIWA_ASSETS.screen);
    ok('告警 → alerts.webp', nf.resolveNaiwaPose({ page: 'home', tone: 'alert' }).src === nf.NAIWA_ASSETS.alerts);
    ok('完成庆祝 → celebrate.webp', nf.resolveNaiwaPose({ page: 'home', celebrating: true }).src === nf.NAIWA_ASSETS.celebrate);
    ok('设置浅色 → settings.webp / 深色 → night.webp',
      nf.resolveNaiwaPose({ page: 'settings', dark: false }).src === nf.NAIWA_ASSETS.settings &&
      nf.resolveNaiwaPose({ page: 'settings', dark: true, autoNightRobe: true }).src === nf.NAIWA_ASSETS.night);
    ok('久闲 10 分钟 → melancholic.webp（忧郁云端）',
      nf.resolveNaiwaPose({ page: 'home', idleNap: true }).src === nf.NAIWA_ASSETS.melancholic);

    console.log('\n--- 2. 四边贴边检测与坐标计算 ---');
    const wa = { x: 0, y: 0, width: 1920, height: 1040 };
    ok('左/右/上/下/无贴边检测准确',
      nf.detectDockEdge({ x: 8, y: 200, width: 180, height: 160 }, wa) === 'left' &&
      nf.detectDockEdge({ x: 1730, y: 200, width: 180, height: 160 }, wa) === 'right' &&
      nf.detectDockEdge({ x: 500, y: 6, width: 180, height: 160 }, wa) === 'top' &&
      nf.detectDockEdge({ x: 500, y: 874, width: 180, height: 160 }, wa) === 'bottom' &&
      nf.detectDockEdge({ x: 500, y: 400, width: 180, height: 160 }, wa) === 'none');

    const leftRet = nf.computeDockBounds('left', { x: 10, y: 200, width: 180, height: 160 }, wa, false);
    const leftPeek = nf.computeDockBounds('left', { x: 10, y: 200, width: 180, height: 160 }, wa, true);
    ok('左侧缩回部分在屏外，探出回到工作区内', leftRet.x < 0 && leftPeek.x >= wa.x, { leftRet, leftPeek });

    const rightRet = nf.computeDockBounds('right', { x: 1700, y: 200, width: 180, height: 160 }, wa, false);
    const rightPeek = nf.computeDockBounds('right', { x: 1700, y: 200, width: 180, height: 160 }, wa, true);
    ok('右侧缩回部分在屏外，探出回到工作区内', rightRet.x + 180 > wa.width && rightPeek.x + 180 <= wa.width, { rightRet, rightPeek });

    const topRet = nf.computeDockBounds('top', { x: 400, y: 0, width: 180, height: 160 }, wa, false);
    const bottomRet = nf.computeDockBounds('bottom', { x: 400, y: 880, width: 180, height: 160 }, wa, false);
    ok('上下贴边缩回均保留可见露头', topRet.y < 0 && topRet.y + 160 > 0 && bottomRet.y < wa.height && bottomRet.y + 160 > wa.height, { topRet, bottomRet });

    console.log('\n--- 3. 四边贴边视觉呈现（镜像/旋转/忧郁坐姿）---');
    const pLeft = nf.edgePresentation('left', false, false);
    const pRight = nf.edgePresentation('right', false, false);
    const pBottomNap = nf.edgePresentation('bottom', false, true);
    const pTop = nf.edgePresentation('top', false, false);
    ok('左侧探头 / 右侧镜像探头 / 下边忧郁云端 / 上边吊挂映射正确',
      pLeft.className === 'edge-left-peek' && !pLeft.mirrorX &&
      pRight.className === 'edge-right-peek' && pRight.mirrorX &&
      pBottomNap.className === 'edge-bottom-peek' && pBottomNap.overrideSrc === nf.NAIWA_ASSETS.melancholic &&
      pTop.className === 'edge-top-hang' && pTop.rotateDeg === 180);

    console.log('\n--- 4. 多显示器 DPI 钳制与状态持久化 ---');
    const displays = [
      { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { id: 2, workArea: { x: 1920, y: 0, width: 1280, height: 720 } }
    ];
    const clampedOut = nf.clampBoundsToDisplays({ x: 5000, y: 2000, width: 180, height: 160 }, displays);
    ok('越界坐标被钳制到最近显示器工作区内',
      clampedOut.displayId === 2 &&
      clampedOut.x === 1920 + 1280 - 180 &&
      clampedOut.y === 720 - 160, clampedOut);

    const saved = nf.saveFloatState(tmpDir, { enabled: true, size: 'lg', autoNightRobe: false, edge: 'left', x: 12, y: 120, displayId: 1 });
    const loaded = nf.loadFloatState(tmpDir);
    ok('状态原子落盘与重读一致',
      saved.size === 'lg' && loaded.size === 'lg' && loaded.edge === 'left' &&
      loaded.autoNightRobe === false && loaded.x === 12 && loaded.y === 120 && loaded.displayId === 1, loaded);

    ok('拖动阈值与缩回延时符合规格', nf.DRAG_THRESHOLD_PX === 6 && nf.DOCK_RETRACT_MS === 1000);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();

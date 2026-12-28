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
    ok('待机默认 base.webp（正对捧腹）与 side（侧站扭头）',
      nf.resolveNaiwaPose({ page: 'members' }).src === nf.NAIWA_ASSETS.base &&
      nf.resolveStandingPose({ page: 'members', standPose: 'side' }).src === nf.NAIWA_ASSETS.side);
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

    console.log('\n--- 2. 四边无缝贴边检测、紧凑尺寸与坐标计算 ---');
    const wa = { x: 0, y: 0, width: 1920, height: 1040 };
    const fb = { x: 0, y: 0, width: 1920, height: 1080 };
    ok('左/右/上/下/无贴边检测准确（含任务栏顶边与越界拖回吸附）',
      nf.detectDockEdge({ x: 8, y: 200, width: 72, height: 116 }, wa, undefined, fb) === 'left' &&
      nf.detectDockEdge({ x: -60, y: 200, width: 172, height: 156 }, wa, undefined, fb) === 'left' &&
      nf.detectDockEdge({ x: 1840, y: 200, width: 72, height: 116 }, wa, undefined, fb) === 'right' &&
      nf.detectDockEdge({ x: 1825, y: 604, width: 172, height: 156 }, wa, undefined, fb) === 'right' &&
      nf.detectDockEdge({ x: 500, y: 6, width: 84, height: 116 }, wa, undefined, fb) === 'top' &&
      nf.detectDockEdge({ x: 500, y: -40, width: 172, height: 156 }, wa, undefined, fb) === 'top' &&
      nf.detectDockEdge({ x: 500, y: 950, width: 102, height: 116 }, wa, undefined, fb) === 'bottom' &&
      nf.detectDockEdge({ x: 500, y: 400, width: 172, height: 156 }, wa, undefined, fb) === 'none');

    const leftDims = nf.windowDimensionsForEdge('md', 'left');
    const rightDims = nf.windowDimensionsForEdge('md', 'right');
    const topDims = nf.windowDimensionsForEdge('md', 'top');
    const bottomDims = nf.windowDimensionsForEdge('md', 'bottom');
    const freeDims = nf.windowDimensionsForEdge('md', 'none');
    ok('紧凑窗口保持 figurePx=116 不缩小角色',
      leftDims.figurePx === 116 && leftDims.width < freeDims.width &&
      rightDims.figurePx === 116 && topDims.figurePx === 116 &&
      bottomDims.figurePx === 116 && freeDims.figurePx === 116,
      { leftDims, topDims, bottomDims, freeDims });

    const leftDock = nf.computeDockBounds('left', { x: 10, y: 200, width: leftDims.width, height: leftDims.height }, wa, false, fb);
    const leftHover = nf.computeDockBounds('left', { x: 10, y: 200, width: leftDims.width, height: leftDims.height }, wa, true, fb);
    ok('左侧无缝贴齐 x=0 且悬停不位移不改尺寸',
      leftDock.x === fb.x && leftDock.width === leftDims.width &&
      leftHover.x === leftDock.x && leftHover.y === leftDock.y && leftHover.width === leftDock.width,
      { leftDock, leftHover });

    const rightDock = nf.computeDockBounds('right', { x: 1700, y: 200, width: rightDims.width, height: rightDims.height }, wa, false, fb);
    const rightHover = nf.computeDockBounds('right', { x: 1700, y: 200, width: rightDims.width, height: rightDims.height }, wa, true, fb);
    ok('右侧无缝贴齐 x+w=1920 且悬停不位移不改尺寸',
      rightDock.x + rightDock.width === fb.x + fb.width &&
      rightHover.x === rightDock.x && rightHover.y === rightDock.y,
      { rightDock, rightHover });

    const topDock = nf.computeDockBounds('top', { x: 400, y: 20, width: topDims.width, height: topDims.height }, wa, false, fb);
    const bottomDock = nf.computeDockBounds('bottom', { x: 400, y: 880, width: bottomDims.width, height: bottomDims.height }, wa, false, fb);
    const bottomNoTb = nf.computeDockBounds('bottom', { x: 400, y: 880, width: bottomDims.width, height: bottomDims.height }, fb, false, fb);
    const expectedSeatTop = (wa.y + wa.height) - (bottomDims.height - Math.round(bottomDims.height * nf.SIT_LEG_OVERHANG_RATIO));
    ok('上边贴齐 y=0 不裁手，下边坐任务栏顶边双腿垂下且不超出屏幕底边',
      topDock.y === fb.y &&
      bottomDock.y === expectedSeatTop &&
      bottomDock.y + bottomDock.height > wa.y + wa.height &&
      bottomDock.y + bottomDock.height <= fb.y + fb.height &&
      bottomNoTb.y + bottomNoTb.height === fb.y + fb.height,
      { topDock, bottomDock, bottomNoTb, expectedSeatTop });

    console.log('\n--- 3. 四边贴边视觉呈现（专用透明抠图，悬停绝不换装/缩小）---');
    const pLeft = nf.edgePresentation('left', false, false);
    const pLeftHover = nf.edgePresentation('left', true, false);
    const pRight = nf.edgePresentation('right', false, false);
    const pRightHover = nf.edgePresentation('right', true, false);
    const pBottom = nf.edgePresentation('bottom', false, false);
    const pBottomHover = nf.edgePresentation('bottom', true, false);
    const pBottomNap = nf.edgePresentation('bottom', false, true);
    const pTop = nf.edgePresentation('top', false, false);
    const pTopHover = nf.edgePresentation('top', true, false);
    const pFree = nf.edgePresentation('none', false, false);
    ok('四边均使用专用图、悬停不换装切回站立、自由态 edge-open',
      pLeft.className === 'edge-left-peek' && pLeft.overrideSrc === nf.NAIWA_ASSETS.peekLeft &&
      pLeftHover.className === pLeft.className && pLeftHover.overrideSrc === pLeft.overrideSrc &&
      pRight.className === 'edge-right-peek' && pRight.overrideSrc === nf.NAIWA_ASSETS.peekRight &&
      pRightHover.overrideSrc === pRight.overrideSrc &&
      pBottom.className === 'edge-bottom-peek' && pBottom.overrideSrc === nf.NAIWA_ASSETS.sitEdge &&
      pBottomHover.overrideSrc === pBottom.overrideSrc &&
      pBottomNap.className === 'edge-bottom-peek' && pBottomNap.overrideSrc === nf.NAIWA_ASSETS.melancholic &&
      pTop.className === 'edge-top-hang' && pTop.overrideSrc === nf.NAIWA_ASSETS.hang &&
      pTopHover.overrideSrc === pTop.overrideSrc &&
      pFree.className === 'edge-open' && pFree.overrideSrc === '' && !pFree.retracted &&
      !pLeft.mirrorX && pLeft.rotateDeg === 0 && !pRight.mirrorX && pTop.rotateDeg === 0,
      { pLeft, pLeftHover, pRight, pBottom, pBottomNap, pTop, pFree });

    const assetRoot = path.join(__dirname, '..');
    const webpFiles = [
      nf.NAIWA_ASSETS.peekLeft,
      nf.NAIWA_ASSETS.peekRight,
      nf.NAIWA_ASSETS.hang,
      nf.NAIWA_ASSETS.sitEdge
    ];
    const webpOk = webpFiles.every(rel => {
      const full = path.join(assetRoot, rel);
      if (!fs.existsSync(full)) return false;
      const buf = fs.readFileSync(full);
      return buf.length > 1000 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    });
    const mascotDir = path.join(assetRoot, 'assets', 'naiwa', 'mascot');
    const totalMascotBytes = fs.readdirSync(mascotDir).filter(f => f.endsWith('.webp'))
      .reduce((acc, f) => acc + fs.statSync(path.join(mascotDir, f)).size, 0);
    ok('四张专用 WebP 文件有效且全部 mascot WebP 总量 < 2MB', webpOk && totalMascotBytes < 2 * 1024 * 1024, { totalMascotBytes });

    console.log('\n--- 4. 多显示器 DPI 钳制与状态持久化 ---');
    const displays = [
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, workArea: { x: 1920, y: 0, width: 1280, height: 720 } }
    ];
    const clampedOut = nf.clampBoundsToDisplays({ x: 5000, y: 2000, width: 180, height: 160 }, displays);
    ok('越界坐标被钳制到最近显示器工作区内并返回 displayBounds',
      clampedOut.displayId === 2 &&
      clampedOut.x === 1920 + 1280 - 180 &&
      clampedOut.y === 720 - 160 &&
      clampedOut.displayBounds.width === 1280, clampedOut);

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

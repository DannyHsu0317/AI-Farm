'use strict';

/**
 * 奶蛙（Naiwa）桌面悬浮窗纯逻辑与状态持久化模块。
 * - 只使用现有透明底抠图（assets/naiwa/mascot/*.webp）配合 CSS 裁切/旋转/镜像；
 * - 无表情系统，平时静止托肚子（animationName === 'none'），事件触发才动；
 * - 位置、贴边状态、大小与偏好原子落盘至 userData/naiwa-float.json（mode 0600）。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FLOAT_STATE_FILE = 'naiwa-float.json';
const DRAG_THRESHOLD_PX = 6;
const EDGE_SNAP_MARGIN_PX = 32;
const DOCK_RETRACT_MS = 1000;
const IDLE_NAP_MS = 10 * 60 * 1000;
const WORKAREA_INSET_PX = 8;
// Measured from docs/mascot/peek-hang-sheet.webp cutouts (512x512):
// - peek_left / peek_right: straight torso cut sits 37/512 (~0.0723) inside the fingertips so
//   tucking the image by this ratio aligns the cut head/belly flush (0px gap) to the screen border.
// - sit_edge: palms rest flat at y=372/512, leaving 140/512 (~0.2734) of legs dangling below the seat line.
const PEEK_WALL_CUT_RATIO = 0.0723;
const SIT_LEG_OVERHANG_RATIO = 0.2734;

const FLOAT_SIZES = Object.freeze({
  sm: 92,
  md: 116,
  lg: 140
});

const VALID_EDGES = new Set(['none', 'left', 'right', 'top', 'bottom']);

const NAIWA_ASSETS = Object.freeze({
  base: 'assets/naiwa/mascot/base.webp',
  side: 'assets/naiwa/mascot/base_side.webp',
  peekLeft: 'assets/naiwa/mascot/peek_left.webp',
  peekRight: 'assets/naiwa/mascot/peek_right.webp',
  hang: 'assets/naiwa/mascot/hang.webp',
  sitEdge: 'assets/naiwa/mascot/sit_edge.webp',
  home: 'assets/naiwa/mascot/home.webp',
  cloud: 'assets/naiwa/mascot/cloud.webp',
  screen: 'assets/naiwa/mascot/screen.webp',
  alerts: 'assets/naiwa/mascot/alerts.webp',
  settings: 'assets/naiwa/mascot/settings.webp',
  celebrate: 'assets/naiwa/mascot/celebrate.webp',
  night: 'assets/naiwa/mascot/night.webp',
  melancholic: 'assets/naiwa/mascot/melancholic.webp'
});

const POSE_LABELS = Object.freeze({
  base: '待机·托肚子',
  home: '工装·工作',
  cloud: '宇航·云端',
  screen: '侦探·查找',
  alerts: '消防·告警',
  settings: '睡衣·设置',
  celebrate: '西装·完成',
  night: '星袍·夜间',
  melancholic: '忧郁·云端'
});

function defaultFloatState() {
  return {
    schemaVersion: 1,
    enabled: true,
    size: 'md',
    autoNightRobe: true,
    edge: 'right',
    x: null,
    y: null,
    displayId: null
  };
}

function normalizeSize(size) {
  const k = String(size || 'md').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(FLOAT_SIZES, k) ? k : 'md';
}

function normalizeEdge(edge) {
  const e = String(edge || 'none').trim().toLowerCase();
  return VALID_EDGES.has(e) ? e : 'none';
}

function windowDimensionsForSize(sizeKey) {
  const fig = FLOAT_SIZES[normalizeSize(sizeKey)];
  return {
    figurePx: fig,
    width: fig + 64,
    height: fig + 44
  };
}

/**
 * 按停靠边返回紧凑无缝窗口尺寸（figurePx 始终不变，绝不缩小角色）。
 */
function windowDimensionsForEdge(sizeKey, edge) {
  const fig = FLOAT_SIZES[normalizeSize(sizeKey)];
  const e = normalizeEdge(edge);
  if (e === 'left' || e === 'right') {
    return { figurePx: fig, width: Math.round(fig * 0.62), height: fig };
  }
  if (e === 'top') {
    return { figurePx: fig, width: Math.round(fig * 0.72), height: fig };
  }
  if (e === 'bottom') {
    return { figurePx: fig, width: Math.round(fig * 0.88), height: fig };
  }
  return { figurePx: fig, width: fig + 56, height: fig + 40 };
}

function isNightClock(date) {
  const d = date instanceof Date ? date : new Date();
  const h = d.getHours();
  return h >= 22 || h < 6;
}

/**
 * 解析自由站立（非贴边）姿态：支持正对捧腹（base.webp）与侧站扭头（base_side.webp），
 * 有板块主题时穿对应衣服并保留奶油圆肚子露出。
 */
function resolveStandingPose(input) {
  const o = input || {};
  const stance = String(o.standPose || 'front').trim().toLowerCase();
  if (o.idleNap === true) {
    return { pose: 'melancholic', src: NAIWA_ASSETS.melancholic, label: POSE_LABELS.melancholic };
  }
  if (o.celebrating === true || o.state === 'celebrate') {
    return { pose: 'celebrate', src: NAIWA_ASSETS.celebrate, label: POSE_LABELS.celebrate };
  }
  if (o.tone === 'alert' || o.state === 'alert' || o.page === 'alerts') {
    return { pose: 'alerts', src: NAIWA_ASSETS.alerts, label: POSE_LABELS.alerts };
  }
  if (o.page === 'settings') {
    if (o.dark === true && o.autoNightRobe !== false) {
      return { pose: 'night', src: NAIWA_ASSETS.night, label: POSE_LABELS.night };
    }
    return { pose: 'settings', src: NAIWA_ASSETS.settings, label: POSE_LABELS.settings };
  }
  if (o.dark === true && o.autoNightRobe !== false && isNightClock(o.nowDate)) {
    return { pose: 'night', src: NAIWA_ASSETS.night, label: POSE_LABELS.night };
  }
  switch (String(o.page || 'home')) {
    case 'cloud':
      return { pose: 'cloud', src: NAIWA_ASSETS.cloud, label: POSE_LABELS.cloud };
    case 'screen':
      return { pose: 'screen', src: NAIWA_ASSETS.screen, label: POSE_LABELS.screen };
    case 'home':
    case 'dispatch':
    case 'running':
    case 'review':
      return { pose: 'home', src: NAIWA_ASSETS.home, label: POSE_LABELS.home };
    case 'members':
    case 'workbench':
    case 'history':
    case 'mcp':
    case 'models':
    case 'library':
    case 'base':
    default:
      if (stance === 'side') {
        return { pose: 'side', src: NAIWA_ASSETS.side, label: '侧站·扭头' };
      }
      return { pose: 'base', src: NAIWA_ASSETS.base, label: POSE_LABELS.base };
  }
}

/**
 * 依据当前页面、状态与主题解析奶蛙姿态与素材。
 */
function resolveNaiwaPose(input) {
  return resolveStandingPose(input);
}

/**
 * 贴边视觉呈现（使用四张专用透明抠图：peek_left / peek_right / hang / sit_edge）。
 * 规则：悬停绝不换装、不缩小、不切回站立衣服；只要停靠在边缘就始终保持对应贴边姿势。
 */
function edgePresentation(edge, _peeked, idleNap) {
  const e = normalizeEdge(edge);
  if (e === 'none') {
    return {
      edge: 'none',
      retracted: false,
      className: 'edge-open',
      overrideSrc: idleNap ? NAIWA_ASSETS.melancholic : '',
      mirrorX: false,
      rotateDeg: 0
    };
  }
  if (e === 'left') {
    return {
      edge: 'left',
      retracted: true,
      className: 'edge-left-peek',
      overrideSrc: NAIWA_ASSETS.peekLeft,
      mirrorX: false,
      rotateDeg: 0
    };
  }
  if (e === 'right') {
    return {
      edge: 'right',
      retracted: true,
      className: 'edge-right-peek',
      overrideSrc: NAIWA_ASSETS.peekRight,
      mirrorX: false,
      rotateDeg: 0
    };
  }
  if (e === 'bottom') {
    return {
      edge: 'bottom',
      retracted: true,
      className: 'edge-bottom-peek',
      overrideSrc: idleNap ? NAIWA_ASSETS.melancholic : NAIWA_ASSETS.sitEdge,
      mirrorX: false,
      rotateDeg: 0
    };
  }
  return {
    edge: 'top',
    retracted: true,
    className: 'edge-top-hang',
    overrideSrc: NAIWA_ASSETS.hang,
    mirrorX: false,
    rotateDeg: 0
  };
}

/**
 * 根据窗口与屏幕工作区/物理边界判断应吸附哪条边。
 * 当用户拖到边缘或略微拖过边缘时，均准确吸附（避免 Math.abs 因超出边界而失吸附）。
 */
function detectDockEdge(bounds, workArea, margin, displayBounds) {
  const b = bounds || { x: 0, y: 0, width: 180, height: 160 };
  const wa = workArea || { x: 0, y: 0, width: 1920, height: 1080 };
  const fb = displayBounds || wa;
  const m = Number.isFinite(Number(margin)) ? Number(margin) : EDGE_SNAP_MARGIN_PX;

  const leftEdge = Math.min(wa.x, fb.x);
  const rightEdge = Math.max(wa.x + wa.width, fb.x + fb.width);
  const topEdge = Math.min(wa.y, fb.y);
  const bottomTaskbarTop = wa.y + wa.height;
  const bottomFull = fb.y + fb.height;

  // 若已贴到/越过边缘，距离记为 0；否则为到边缘的正距离
  const distLeft = Math.max(0, b.x - leftEdge);
  const distRight = Math.max(0, rightEdge - (b.x + b.width));
  const distTop = Math.max(0, b.y - topEdge);
  const legOverhang = Math.round(b.height * SIT_LEG_OVERHANG_RATIO);
  const distBottom = Math.min(
    Math.max(0, bottomTaskbarTop - (b.y + b.height)),
    Math.max(0, bottomTaskbarTop - (b.y + b.height - legOverhang)),
    Math.max(0, bottomFull - (b.y + b.height))
  );

  const candidates = [
    { edge: 'left', dist: distLeft },
    { edge: 'right', dist: distRight },
    { edge: 'top', dist: distTop },
    { edge: 'bottom', dist: distBottom }
  ].filter(c => c.dist <= m);

  if (candidates.length === 0) return 'none';
  candidates.sort((a, b2) => a.dist - b2.dist);
  return candidates[0].edge;
}

/**
 * 选择包含或最接近窗口中心点的显示器（兼容多显示器 DPI 变化）。
 */
function findNearestDisplay(bounds, displays) {
  const list = Array.isArray(displays) ? displays.filter(d => d && d.workArea) : [];
  if (list.length === 0) return null;
  const cx = (Number(bounds && bounds.x) || 0) + (Number(bounds && bounds.width) || 0) / 2;
  const cy = (Number(bounds && bounds.y) || 0) + (Number(bounds && bounds.height) || 0) / 2;

  for (const d of list) {
    const wa = d.workArea;
    if (cx >= wa.x && cx <= wa.x + wa.width && cy >= wa.y && cy <= wa.y + wa.height) {
      return d;
    }
  }

  let best = list[0];
  let bestDist = Infinity;
  for (const d of list) {
    const wa = d.workArea;
    const dcx = wa.x + wa.width / 2;
    const dcy = wa.y + wa.height / 2;
    const dist = Math.hypot(cx - dcx, cy - dcy);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

/**
 * 将窗口位置限制在有效显示器工作区内，防止热插拔/DPI 变化跑出屏幕。
 */
function clampBoundsToDisplays(bounds, displays) {
  const w = Math.max(80, Math.round(Number(bounds && bounds.width) || 180));
  const h = Math.max(80, Math.round(Number(bounds && bounds.height) || 160));
  const disp = findNearestDisplay({ x: bounds && bounds.x, y: bounds && bounds.y, width: w, height: h }, displays);
  const wa = (disp && disp.workArea) || { x: 0, y: 0, width: 1280, height: 720 };

  const minX = wa.x;
  const maxX = Math.max(wa.x, wa.x + wa.width - w);
  const minY = wa.y;
  const maxY = Math.max(wa.y, wa.y + wa.height - h);

  const rawX = Number.isFinite(Number(bounds && bounds.x)) ? Number(bounds.x) : maxX - WORKAREA_INSET_PX;
  const rawY = Number.isFinite(Number(bounds && bounds.y)) ? Number(bounds.y) : maxY - WORKAREA_INSET_PX;

  return {
    x: Math.round(Math.max(minX, Math.min(maxX, rawX))),
    y: Math.round(Math.max(minY, Math.min(maxY, rawY))),
    width: w,
    height: h,
    displayId: disp && disp.id !== undefined ? disp.id : null,
    workArea: wa,
    displayBounds: (disp && disp.bounds) || wa
  };
}

/**
 * 计算四边无缝贴边坐标。
 * - left / right：窗口严格贴齐显示器物理边缘（0px 缝隙，躯干切线由 CSS 内移对齐边框）。
 * - top：窗口严格贴齐显示器顶边（y = fb.y，双手紧抓顶边不裁切）。
 * - bottom：存在底边任务栏时，双掌与坐线精确落在任务栏顶边（wa.y + wa.height），双腿垂挂在任务栏前方且不超出显示器底边；
 *           无底边任务栏时贴齐底边。
 * - 悬停（peeked）不改变窗口位置与尺寸，只做高亮。
 */
function computeDockBounds(edge, bounds, workArea, _peeked, displayBounds) {
  const e = normalizeEdge(edge);
  const w = Math.round(Number(bounds && bounds.width) || 180);
  const h = Math.round(Number(bounds && bounds.height) || 160);
  const wa = workArea || { x: 0, y: 0, width: 1280, height: 720 };
  const fb = displayBounds || wa;

  const clampedX = Math.round(Math.max(wa.x, Math.min(wa.x + wa.width - w, Number(bounds && bounds.x) || wa.x)));
  const clampedY = Math.round(Math.max(wa.y, Math.min(wa.y + wa.height - h, Number(bounds && bounds.y) || wa.y)));

  if (e === 'none') {
    return { x: clampedX, y: clampedY, width: w, height: h };
  }
  if (e === 'left') {
    return { x: fb.x, y: clampedY, width: w, height: h };
  }
  if (e === 'right') {
    return { x: fb.x + fb.width - w, y: clampedY, width: w, height: h };
  }
  if (e === 'top') {
    return { x: clampedX, y: fb.y, width: w, height: h };
  }
  // bottom: sit palms flush on taskbar top edge with legs dangling over taskbar
  const taskbarBottomH = Math.max(0, (fb.y + fb.height) - (wa.y + wa.height));
  if (taskbarBottomH > 0) {
    const legOverhang = Math.round(h * SIT_LEG_OVERHANG_RATIO);
    const desiredY = (wa.y + wa.height) - (h - legOverhang);
    const maxBottomY = fb.y + fb.height - h;
    return { x: clampedX, y: Math.round(Math.min(desiredY, maxBottomY)), width: w, height: h };
  }
  return { x: clampedX, y: fb.y + fb.height - h, width: w, height: h };
}

function stateFilePath(userDataDir) {
  return path.join(String(userDataDir || ''), FLOAT_STATE_FILE);
}

function loadFloatState(userDataDir) {
  const def = defaultFloatState();
  if (!userDataDir) return def;
  const file = stateFilePath(userDataDir);
  if (!fs.existsSync(file)) return def;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return def;
    return {
      schemaVersion: 1,
      enabled: raw.enabled !== false,
      size: normalizeSize(raw.size),
      autoNightRobe: raw.autoNightRobe !== false,
      edge: normalizeEdge(raw.edge),
      x: Number.isFinite(Number(raw.x)) ? Math.round(Number(raw.x)) : null,
      y: Number.isFinite(Number(raw.y)) ? Math.round(Number(raw.y)) : null,
      displayId: raw.displayId !== undefined && raw.displayId !== null ? raw.displayId : null
    };
  } catch (e) {
    return def;
  }
}

function saveFloatState(userDataDir, patch) {
  if (!userDataDir) return defaultFloatState();
  const cur = loadFloatState(userDataDir);
  const p = patch || {};
  const next = {
    schemaVersion: 1,
    enabled: p.enabled !== undefined ? p.enabled !== false : cur.enabled,
    size: p.size !== undefined ? normalizeSize(p.size) : cur.size,
    autoNightRobe: p.autoNightRobe !== undefined ? p.autoNightRobe !== false : cur.autoNightRobe,
    edge: p.edge !== undefined ? normalizeEdge(p.edge) : cur.edge,
    x: p.x === null ? null : (Number.isFinite(Number(p.x)) ? Math.round(Number(p.x)) : cur.x),
    y: p.y === null ? null : (Number.isFinite(Number(p.y)) ? Math.round(Number(p.y)) : cur.y),
    displayId: p.displayId !== undefined ? p.displayId : cur.displayId
  };
  const file = stateFilePath(userDataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
    throw err;
  }
  return next;
}

module.exports = {
  FLOAT_STATE_FILE,
  DRAG_THRESHOLD_PX,
  EDGE_SNAP_MARGIN_PX,
  DOCK_RETRACT_MS,
  IDLE_NAP_MS,
  PEEK_WALL_CUT_RATIO,
  SIT_LEG_OVERHANG_RATIO,
  FLOAT_SIZES,
  NAIWA_ASSETS,
  POSE_LABELS,
  defaultFloatState,
  normalizeSize,
  normalizeEdge,
  windowDimensionsForSize,
  windowDimensionsForEdge,
  resolveStandingPose,
  resolveNaiwaPose,
  edgePresentation,
  detectDockEdge,
  findNearestDisplay,
  clampBoundsToDisplays,
  computeDockBounds,
  loadFloatState,
  saveFloatState
};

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
const EDGE_SNAP_MARGIN_PX = 24;
const DOCK_RETRACT_MS = 1000;
const IDLE_NAP_MS = 10 * 60 * 1000;
const VISIBLE_PEEK_RATIO = 0.65;
const WORKAREA_INSET_PX = 8;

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

function isNightClock(date) {
  const d = date instanceof Date ? date : new Date();
  const h = d.getHours();
  return h >= 22 || h < 6;
}

/**
 * 依据当前页面、状态与主题解析奶蛙姿态与素材。
 */
function resolveNaiwaPose(input) {
  const o = input || {};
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
      return { pose: 'base', src: NAIWA_ASSETS.base, label: POSE_LABELS.base };
  }
}

/**
 * 贴边视觉呈现（使用四张专用透明抠图：peek_left / peek_right / hang / sit_edge，无 CSS 翻转/旋转复用）。
 */
function edgePresentation(edge, peeked, idleNap) {
  const e = normalizeEdge(edge);
  const isRetracted = e !== 'none' && !peeked;
  if (!isRetracted) {
    return {
      edge: e,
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
 * 根据窗口与屏幕工作区判断应吸附哪条边。
 */
function detectDockEdge(bounds, workArea, margin) {
  const b = bounds || { x: 0, y: 0, width: 180, height: 160 };
  const wa = workArea || { x: 0, y: 0, width: 1920, height: 1080 };
  const m = Number.isFinite(Number(margin)) ? Number(margin) : EDGE_SNAP_MARGIN_PX;

  const distLeft = Math.abs(b.x - wa.x);
  const distRight = Math.abs((wa.x + wa.width) - (b.x + b.width));
  const distTop = Math.abs(b.y - wa.y);
  const distBottom = Math.abs((wa.y + wa.height) - (b.y + b.height));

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
    workArea: wa
  };
}

/**
 * 计算贴边隐藏（peeked=false）与鼠标靠近探出（peeked=true）的窗口坐标。
 */
function computeDockBounds(edge, bounds, workArea, peeked) {
  const e = normalizeEdge(edge);
  const w = Math.round(Number(bounds && bounds.width) || 180);
  const h = Math.round(Number(bounds && bounds.height) || 160);
  const wa = workArea || { x: 0, y: 0, width: 1280, height: 720 };

  const clampedX = Math.round(Math.max(wa.x, Math.min(wa.x + wa.width - w, Number(bounds && bounds.x) || wa.x)));
  const clampedY = Math.round(Math.max(wa.y, Math.min(wa.y + wa.height - h, Number(bounds && bounds.y) || wa.y)));

  if (e === 'none') {
    return { x: clampedX, y: clampedY, width: w, height: h };
  }

  const visibleW = Math.round(w * VISIBLE_PEEK_RATIO);
  const visibleH = Math.round(h * VISIBLE_PEEK_RATIO);

  if (e === 'left') {
    return {
      x: peeked ? wa.x + WORKAREA_INSET_PX : wa.x - (w - visibleW),
      y: clampedY,
      width: w,
      height: h
    };
  }
  if (e === 'right') {
    return {
      x: peeked ? wa.x + wa.width - w - WORKAREA_INSET_PX : wa.x + wa.width - visibleW,
      y: clampedY,
      width: w,
      height: h
    };
  }
  if (e === 'top') {
    return {
      x: clampedX,
      y: peeked ? wa.y + WORKAREA_INSET_PX : wa.y - (h - visibleH),
      width: w,
      height: h
    };
  }
  // bottom
  return {
    x: clampedX,
    y: peeked ? wa.y + wa.height - h - WORKAREA_INSET_PX : wa.y + wa.height - visibleH,
    width: w,
    height: h
  };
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
  FLOAT_SIZES,
  NAIWA_ASSETS,
  POSE_LABELS,
  defaultFloatState,
  normalizeSize,
  normalizeEdge,
  windowDimensionsForSize,
  resolveNaiwaPose,
  edgePresentation,
  detectDockEdge,
  findNearestDisplay,
  clampBoundsToDisplays,
  computeDockBounds,
  loadFloatState,
  saveFloatState
};

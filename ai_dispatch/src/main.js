// 主进程入口：应用生命周期、窗口管理、系统托盘、单实例锁
//
// 职责边界：本文件只管「窗口与进程」，业务逻辑全部在 src/core/ 下，
// IPC 注册在 src/ipc.js。
'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, screen, shell, session } = require('electron');
const { pathToFileURL } = require('url');
const fs = require('fs');
const path = require('path');

const paths = require('./paths');
const logger = require('./core/logger');
const naiwaFloatCore = require('./core/naiwa-float');
const singleInstance = require('./core/single-instance');

// 程序根目录：本文件在 src/ 下，根目录是它的上一级
const ROOT = path.join(__dirname, '..');

// ---------- 路径与数据目录 ----------
// 配置与数据统一放在用户数据目录（与源码分离）。
// 开发态用独立目录，避免与安装版抢单实例锁、互相覆盖数据。
// setPath 必须在 requestSingleInstanceLock() 之前调用，
// 否则两者的实例锁仍指向同一个目录。
if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'AI 调度台-开发'));
}
// 立即申请单实例锁：第二实例立刻退出，绝不触碰窗口、托盘、心跳或 IPC
const lockResult = singleInstance.acquireSingleInstanceLock(app, () => {
  singleInstance.handleSecondInstance({
    getMainWindow: () => win,
    createMainWindow: createWindow,
    isFolded: () => folded,
    expandWindow,
    getNaiwaWindow: () => naiwaWin
  });
});
const USER_DIR = app.getPath('userData');
const DATA_DIR = path.join(USER_DIR, 'data');
const LOG_DIR = path.join(USER_DIR, 'logs');
// 项目文件基准目录：安装态在用户数据目录；开发态用独立目录，避免写脏源码树
const BASE = USER_DIR;

for (const d of [USER_DIR, DATA_DIR, LOG_DIR]) {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}

const FILES = {
  agents: path.join(DATA_DIR, 'members.json'),
  projects: path.join(DATA_DIR, 'projects.json'),
  history: path.join(DATA_DIR, 'history.json'),
  mcp: path.join(DATA_DIR, 'mcp.json'),
  app: path.join(DATA_DIR, 'app.json')
};

/**
 * 首次运行初始化。
 * 优先级：userData 根层的旧版本配置（1.4 及更早） > config/ 里的默认配置。
 * 说明：不再从程序目录的 agents.json / projects.json 迁移，避免把某台电脑的
 * 旧配置（含本机客户端路径）复制给新环境；新用户一律从 config/ 默认配置起步。
 */
function migrateLegacy() {
  // 1) 从 userData 根层的旧文件迁移（1.4 及更早直接写在 userData 根下）
  const legacy = [
    [path.join(USER_DIR, 'agents.json'), FILES.agents],
    [path.join(USER_DIR, 'projects.json'), FILES.projects],
    [path.join(USER_DIR, 'history.json'), FILES.history]
  ];
  for (const [oldF, newF] of legacy) {
    if (!fs.existsSync(oldF)) continue;
    // 仅当目标不存在或内容为空时才迁移，避免覆盖有效数据
    if (fs.existsSync(newF) && !isEmptyJson(newF)) continue;
    try {
      fs.copyFileSync(oldF, newF);
    } catch (e) { /* 迁移失败不阻塞启动 */ }
  }

  // 2) 仍无成员配置 → 从默认配置初始化
  if (!fs.existsSync(FILES.agents)) {
    const seed = readDefault('members.default.json', {});
    const out = {};
    for (const k of Object.keys(seed)) {
      if (k.charAt(0) === '_') continue;   // 跳过说明字段
      out[k] = seed[k];
    }
    fs.writeFileSync(FILES.agents, JSON.stringify(out, null, 2), 'utf8');
  }
  // 3) 仍无项目配置 → 从默认配置初始化
  if (!fs.existsSync(FILES.projects)) {
    const seed = readDefault('projects.default.json', { projects: [] });
    fs.writeFileSync(FILES.projects, JSON.stringify(seed, null, 2), 'utf8');
  }
  // 4) 仍无 MCP 清单 → 用内置默认
  if (!fs.existsSync(FILES.mcp)) {
    const mcpMod = require('./core/mcp');
    mcpMod.save(FILES.mcp, mcpMod.defaultCapabilities());
  }
}

/** 读取 config/ 下的默认配置 */
function readDefault(name, fallback) {
  try {
    const p = path.join(ROOT, 'config', name);
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback;
  } catch (e) {
    return fallback;
  }
}

/** 判断 JSON 文件是否为空（{} 或 [] 或解析失败） */
function isEmptyJson(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (!raw) return true;
    const obj = JSON.parse(raw);
    if (Array.isArray(obj)) return obj.length === 0;
    if (obj && typeof obj === 'object') return Object.keys(obj).length === 0;
    return false;
  } catch (e) {
    return true;   // 解析失败视为空，允许迁移覆盖
  }
}

// ---------- 应用图标 ----------
function appIcon() {
  const p = path.join(ROOT, 'icon.png');
  return fs.existsSync(p) ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
}
// 托盘与小尺寸场景用 64px 版，保留清晰脸部轮廓
function trayIcon() {
  const p = path.join(ROOT, 'icon-small.png');
  if (fs.existsSync(p)) {
    const img = nativeImage.createFromPath(p);
    if (!img.isEmpty()) return img;
  }
  return appIcon();
}

// ---------- 窗口状态 ----------
let win = null;
let naiwaWin = null;
let tray = null;
let folded = false;
let savedBounds = null;
let savedTopmost = false;
let isPin = true;
let isQuitting = false;
let crossModeLock = null;
let naiwaSingletonLock = null;

// ---------- 奶蛙桌面悬浮窗 ----------
let naiwaState = {
  page: 'home',
  tone: 'idle',
  statusLabel: '待机',
  bubbleText: '',
  bubbleTone: 'idle',
  bubbleHoldMs: 0,
  dark: false,
  celebrating: false,
  idleNap: false,
  action: '',
  hovered: false,
  standPose: 'front',
  draggingFree: false
};
let naiwaPrefs = naiwaFloatCore.defaultFloatState();
let naiwaCelebrateTimer = null;
let naiwaDrag = null;
let naiwaIdleTimer = null;

function clearNaiwaTimers() {
  if (naiwaCelebrateTimer) { clearTimeout(naiwaCelebrateTimer); naiwaCelebrateTimer = null; }
  if (naiwaIdleTimer) { clearTimeout(naiwaIdleTimer); naiwaIdleTimer = null; }
}

function keepNaiwaOnTop() {
  if (!naiwaWin || naiwaWin.isDestroyed()) return;
  try {
    naiwaWin.setAlwaysOnTop(true, 'screen-saver', 1);
    if (typeof naiwaWin.setVisibleOnAllWorkspaces === 'function') {
      naiwaWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    if (typeof naiwaWin.moveTop === 'function') naiwaWin.moveTop();
  } catch (e) { /* ignore */ }
}

function resetNaiwaIdleTimer() {
  if (naiwaIdleTimer) { clearTimeout(naiwaIdleTimer); naiwaIdleTimer = null; }
  if (!naiwaPrefs.enabled) return;
  naiwaIdleTimer = setTimeout(() => {
    naiwaState.idleNap = true;
    pushNaiwaState({ animateTurn: false });
  }, naiwaFloatCore.IDLE_NAP_MS);
  if (naiwaIdleTimer.unref) naiwaIdleTimer.unref();
}

function getNaiwaPayload(extra) {
  const effectiveEdge = naiwaState.draggingFree ? 'none' : naiwaPrefs.edge;
  const pose = naiwaFloatCore.resolveNaiwaPose({
    page: naiwaState.page,
    tone: naiwaState.tone,
    dark: naiwaState.dark,
    autoNightRobe: naiwaPrefs.autoNightRobe,
    celebrating: naiwaState.celebrating,
    idleNap: naiwaState.idleNap,
    standPose: naiwaState.standPose
  });
  const presentation = naiwaFloatCore.edgePresentation(
    effectiveEdge,
    false,
    naiwaState.idleNap
  );
  const bounds = (naiwaWin && !naiwaWin.isDestroyed()) ? naiwaWin.getBounds() : null;
  const alwaysOnTop = (naiwaWin && !naiwaWin.isDestroyed()) ? naiwaWin.isAlwaysOnTop() : false;
  return Object.assign({
    enabled: naiwaPrefs.enabled,
    size: naiwaPrefs.size,
    autoNightRobe: naiwaPrefs.autoNightRobe,
    edge: effectiveEdge,
    savedEdge: naiwaPrefs.edge,
    hovered: naiwaState.hovered,
    standPose: naiwaState.standPose,
    dragging: naiwaState.draggingFree,
    bounds,
    alwaysOnTop,
    dark: naiwaState.dark,
    page: naiwaState.page,
    tone: naiwaState.tone,
    statusLabel: naiwaState.statusLabel,
    bubbleText: naiwaState.bubbleText,
    bubbleTone: naiwaState.bubbleTone,
    bubbleHoldMs: naiwaState.bubbleHoldMs,
    pose: pose.pose,
    poseLabel: pose.label,
    src: pose.src,
    presentation,
    idleNap: naiwaState.idleNap,
    celebrating: naiwaState.celebrating,
    action: ''
  }, extra || {});
}

function pushNaiwaState(extra) {
  if (!naiwaWin || naiwaWin.isDestroyed()) return;
  try {
    naiwaWin.webContents.send('naiwa:state', getNaiwaPayload(extra));
  } catch (e) { /* ignore */ }
}

function applyNaiwaDockPosition() {
  if (!naiwaWin || naiwaWin.isDestroyed()) return;
  naiwaState.draggingFree = false;
  const dims = naiwaFloatCore.windowDimensionsForEdge(naiwaPrefs.size, naiwaPrefs.edge);
  const cur = naiwaWin.getBounds();
  const displays = screen.getAllDisplays();
  const clamped = naiwaFloatCore.clampBoundsToDisplays(
    { x: cur.x, y: cur.y, width: dims.width, height: dims.height },
    displays
  );
  const target = naiwaFloatCore.computeDockBounds(
    naiwaPrefs.edge,
    { x: clamped.x, y: clamped.y, width: dims.width, height: dims.height },
    clamped.workArea,
    false,
    clamped.displayBounds
  );
  naiwaWin.setBounds(target);
  keepNaiwaOnTop();
  pushNaiwaState({ animateTurn: false });
}

function reclampNaiwaToDisplays() {
  if (!naiwaWin || naiwaWin.isDestroyed()) return;
  const dims = naiwaFloatCore.windowDimensionsForEdge(naiwaPrefs.size, naiwaPrefs.edge);
  const displays = screen.getAllDisplays();
  const cur = naiwaWin.getBounds();
  const clamped = naiwaFloatCore.clampBoundsToDisplays(
    {
      x: Number.isFinite(naiwaPrefs.x) ? naiwaPrefs.x : cur.x,
      y: Number.isFinite(naiwaPrefs.y) ? naiwaPrefs.y : cur.y,
      width: dims.width,
      height: dims.height
    },
    displays
  );
  naiwaPrefs.x = clamped.x;
  naiwaPrefs.y = clamped.y;
  naiwaPrefs.displayId = clamped.displayId;
  try { naiwaFloatCore.saveFloatState(USER_DIR, naiwaPrefs); } catch (e) { /* ignore */ }
  applyNaiwaDockPosition();
}

function createNaiwaWindow() {
  naiwaPrefs = naiwaFloatCore.loadFloatState(USER_DIR);
  if (!naiwaPrefs.enabled) return null;
  if (naiwaWin && !naiwaWin.isDestroyed()) {
    naiwaWin.showInactive();
    keepNaiwaOnTop();
    return naiwaWin;
  }
  const existingNaiwa = singleInstance.findExistingNaiwaWindow(BrowserWindow.getAllWindows());
  if (existingNaiwa) {
    naiwaWin = existingNaiwa;
    naiwaWin.showInactive();
    keepNaiwaOnTop();
    return naiwaWin;
  }
  if (naiwaSingletonLock && !naiwaSingletonLock.acquired) {
    logger.record('奶蛙悬浮窗防重开', '检测到已有奶蛙悬浮窗实例运行中，跳过重复创建', { level: logger.LEVEL.INFO });
    return null;
  }
  const floatHtmlPath = path.join(ROOT, 'naiwa-float.html');
  const floatFileUrl = pathToFileURL(floatHtmlPath).href.toLowerCase();
  const dims = naiwaFloatCore.windowDimensionsForEdge(naiwaPrefs.size, naiwaPrefs.edge);
  const displays = screen.getAllDisplays();
  const initial = naiwaFloatCore.clampBoundsToDisplays(
    { x: naiwaPrefs.x, y: naiwaPrefs.y, width: dims.width, height: dims.height },
    displays
  );
  const startBounds = naiwaFloatCore.computeDockBounds(
    naiwaPrefs.edge,
    { x: initial.x, y: initial.y, width: dims.width, height: dims.height },
    initial.workArea,
    false,
    initial.displayBounds
  );
  naiwaWin = new BrowserWindow({
    x: startBounds.x,
    y: startBounds.y,
    width: startBounds.width,
    height: startBounds.height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    focusable: false,
    backgroundColor: '#00000000',
    title: '奶蛙悬浮窗',
    webPreferences: {
      preload: path.join(ROOT, 'src', 'preload-float.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false
    }
  });
  keepNaiwaOnTop();
  naiwaWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  naiwaWin.webContents.on('will-navigate', (e, url) => {
    const norm = String(url || '').split('#')[0].split('?')[0].toLowerCase();
    if (norm !== floatFileUrl) e.preventDefault();
  });
  naiwaWin.loadFile(floatHtmlPath);
  naiwaWin.webContents.once('did-finish-load', () => {
    naiwaWin.setBounds(startBounds);
    keepNaiwaOnTop();
    pushNaiwaState({ animateTurn: false });
  });
  naiwaWin.on('closed', () => {
    naiwaWin = null;
    clearNaiwaTimers();
  });
  resetNaiwaIdleTimer();
  return naiwaWin;
}

function destroyNaiwaWindow() {
  clearNaiwaTimers();
  naiwaDrag = null;
  naiwaState.draggingFree = false;
  naiwaState.hovered = false;
  if (naiwaWin && !naiwaWin.isDestroyed()) {
    try { naiwaWin.destroy(); } catch (e) { /* ignore */ }
  }
  naiwaWin = null;
}

function toggleMainWindowVisibility() {
  if (!win || win.isDestroyed()) {
    createWindow();
    keepNaiwaOnTop();
    return { ok: true, visible: true };
  }
  if (win.isVisible() && !win.isMinimized()) {
    win.hide();
    keepNaiwaOnTop();
    return { ok: true, visible: false };
  }
  win.restore();
  win.show();
  win.focus();
  keepNaiwaOnTop();
  return { ok: true, visible: true };
}

function handleNaiwaPointerDown(screenX, screenY) {
  if (!naiwaWin || naiwaWin.isDestroyed()) return;
  const b = naiwaWin.getBounds();
  naiwaDrag = {
    startX: Number(screenX) || 0,
    startY: Number(screenY) || 0,
    winX: b.x,
    winY: b.y,
    winW: b.width,
    winH: b.height,
    moved: false
  };
}

function handleNaiwaPointerMove(screenX, screenY) {
  if (!naiwaDrag || !naiwaWin || naiwaWin.isDestroyed()) return;
  const dx = (Number(screenX) || 0) - naiwaDrag.startX;
  const dy = (Number(screenY) || 0) - naiwaDrag.startY;
  if (!naiwaDrag.moved && Math.hypot(dx, dy) >= naiwaFloatCore.DRAG_THRESHOLD_PX) {
    naiwaDrag.moved = true;
    naiwaState.hovered = false;
    // Dragging off an edge immediately switches to free-floating standing pose (belly exposed / section outfit)
    if (!naiwaState.draggingFree) {
      naiwaState.draggingFree = true;
      const freeDims = naiwaFloatCore.windowDimensionsForEdge(naiwaPrefs.size, 'none');
      // Center resized window around prior window center so the frog stays under the cursor smoothly
      const cx = naiwaDrag.winX + naiwaDrag.winW / 2;
      const cy = naiwaDrag.winY + naiwaDrag.winH / 2;
      naiwaDrag.winX = Math.round(cx - freeDims.width / 2);
      naiwaDrag.winY = Math.round(cy - freeDims.height / 2);
      naiwaDrag.winW = freeDims.width;
      naiwaDrag.winH = freeDims.height;
      naiwaWin.setBounds({
        x: Math.round(naiwaDrag.winX + dx),
        y: Math.round(naiwaDrag.winY + dy),
        width: freeDims.width,
        height: freeDims.height
      });
      keepNaiwaOnTop();
      pushNaiwaState({ animateTurn: false });
      return;
    }
  }
  if (naiwaDrag.moved) {
    naiwaWin.setPosition(Math.round(naiwaDrag.winX + dx), Math.round(naiwaDrag.winY + dy));
  }
}

function handleNaiwaPointerUp() {
  if (!naiwaDrag) return;
  const drag = naiwaDrag;
  naiwaDrag = null;
  if (!naiwaWin || naiwaWin.isDestroyed()) return;
  if (!drag.moved) {
    if (naiwaState.idleNap) {
      naiwaState.idleNap = false;
      pushNaiwaState({ animateTurn: false });
    }
    resetNaiwaIdleTimer();
    toggleMainWindowVisibility();
    return;
  }
  const cur = naiwaWin.getBounds();
  const displays = screen.getAllDisplays();
  const clamped = naiwaFloatCore.clampBoundsToDisplays(cur, displays);
  const edge = naiwaFloatCore.detectDockEdge(
    cur,
    clamped.workArea,
    naiwaFloatCore.EDGE_SNAP_MARGIN_PX,
    clamped.displayBounds
  );
  naiwaPrefs.edge = edge;
  naiwaPrefs.x = clamped.x;
  naiwaPrefs.y = clamped.y;
  naiwaPrefs.displayId = clamped.displayId;
  try { naiwaFloatCore.saveFloatState(USER_DIR, naiwaPrefs); } catch (e) { /* ignore */ }
  applyNaiwaDockPosition();
}

function handleNaiwaHover(entering) {
  if (!naiwaWin || naiwaWin.isDestroyed()) return;
  if (naiwaDrag && naiwaDrag.moved) return;
  const next = entering === true;
  if (naiwaState.hovered === next) return;
  naiwaState.hovered = next;
  // Hover ONLY highlights — never moves window, never shrinks, never switches pose/outfit
  pushNaiwaState({ animateTurn: false });
}

function setNaiwaDockEdge(edge) {
  const norm = naiwaFloatCore.normalizeEdge(edge);
  naiwaPrefs.edge = norm;
  naiwaState.draggingFree = false;
  try { naiwaFloatCore.saveFloatState(USER_DIR, naiwaPrefs); } catch (e) { /* ignore */ }
  applyNaiwaDockPosition();
  return getNaiwaPayload();
}

function setNaiwaStandPose(stance) {
  naiwaState.standPose = String(stance || 'front').toLowerCase() === 'side' ? 'side' : 'front';
  pushNaiwaState({ animateTurn: true });
  return getNaiwaPayload();
}

function updateNaiwaPrefs(patch) {
  const p = patch || {};
  naiwaPrefs = naiwaFloatCore.saveFloatState(USER_DIR, p);
  if (!naiwaPrefs.enabled) {
    destroyNaiwaWindow();
    return getNaiwaPayload();
  }
  if (!naiwaWin || naiwaWin.isDestroyed()) {
    createNaiwaWindow();
  } else {
    applyNaiwaDockPosition();
  }
  return getNaiwaPayload();
}

function syncNaiwaState(patch) {
  const p = patch || {};
  const prevPage = naiwaState.page;
  if (p.page !== undefined) naiwaState.page = String(p.page || 'home');
  if (p.tone !== undefined) naiwaState.tone = String(p.tone || 'idle');
  if (p.statusLabel !== undefined) naiwaState.statusLabel = String(p.statusLabel || '');
  if (p.bubbleText !== undefined) naiwaState.bubbleText = String(p.bubbleText || '');
  if (p.bubbleTone !== undefined) naiwaState.bubbleTone = String(p.bubbleTone || naiwaState.tone);
  if (p.bubbleHoldMs !== undefined) naiwaState.bubbleHoldMs = Number(p.bubbleHoldMs) || 0;
  if (p.dark !== undefined) naiwaState.dark = p.dark === true;
  if (p.standPose === 'front' || p.standPose === 'side') naiwaState.standPose = p.standPose;
  if (p.idleNap !== undefined) naiwaState.idleNap = p.idleNap === true;
  else if (p.page !== undefined) {
    naiwaState.idleNap = false;
    resetNaiwaIdleTimer();
  }
  let action = '';
  if (p.action === 'alert' || p.action === 'celebrate') {
    action = p.action;
    if (p.action === 'celebrate') {
      naiwaState.celebrating = true;
      if (naiwaCelebrateTimer) clearTimeout(naiwaCelebrateTimer);
      naiwaCelebrateTimer = setTimeout(() => {
        naiwaState.celebrating = false;
        naiwaCelebrateTimer = null;
        pushNaiwaState({ animateTurn: false });
      }, 2000);
      if (naiwaCelebrateTimer.unref) naiwaCelebrateTimer.unref();
    }
  }
  pushNaiwaState({ animateTurn: p.page !== undefined && p.page !== prevPage, action });
  return getNaiwaPayload();
}

function showNaiwaContextMenu() {
  if (!naiwaWin || naiwaWin.isDestroyed()) return;
  const mainVisible = Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
  const menu = Menu.buildFromTemplate([
    {
      label: mainVisible ? '隐藏主界面' : '打开主界面',
      click: () => toggleMainWindowVisibility()
    },
    { type: 'separator' },
    {
      label: '贴边停靠',
      submenu: [
        { label: '左侧贴边', type: 'radio', checked: naiwaPrefs.edge === 'left', click: () => setNaiwaDockEdge('left') },
        { label: '右侧贴边', type: 'radio', checked: naiwaPrefs.edge === 'right', click: () => setNaiwaDockEdge('right') },
        { label: '上边吊挂', type: 'radio', checked: naiwaPrefs.edge === 'top', click: () => setNaiwaDockEdge('top') },
        { label: '下边坐边', type: 'radio', checked: naiwaPrefs.edge === 'bottom', click: () => setNaiwaDockEdge('bottom') },
        { label: '取消贴边（站立）', type: 'radio', checked: naiwaPrefs.edge === 'none', click: () => setNaiwaDockEdge('none') }
      ]
    },
    {
      label: '站立姿态',
      submenu: [
        { label: '正对捧腹', type: 'radio', checked: naiwaState.standPose === 'front', click: () => setNaiwaStandPose('front') },
        { label: '侧站扭头', type: 'radio', checked: naiwaState.standPose === 'side', click: () => setNaiwaStandPose('side') }
      ]
    },
    {
      label: '隐藏奶蛙',
      click: () => updateNaiwaPrefs({ enabled: false })
    },
    { type: 'separator' },
    {
      label: '退出 AI 调度台',
      click: () => { isQuitting = true; app.quit(); }
    }
  ]);
  menu.popup({ window: naiwaWin });
}

function buildMainWindowOptions(platform, rootDir, icon) {
  const isWin = platform === 'win32';
  const winOpts = {
    width: 1400, height: 860, minWidth: 1040, minHeight: 660,
    title: 'AI 调度台', icon,
    backgroundColor: '#f5f5f7',
    webPreferences: {
      preload: path.join(rootDir, 'src', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false
    }
  };
  if (isWin) {
    // Apple HIG Principles adapted for Windows 11: native Snap Layouts via titleBarOverlay
    winOpts.titleBarStyle = 'hidden';
    winOpts.titleBarOverlay = {
      color: '#F1EFE8',
      symbolColor: '#2B2A26',
      height: 46
    };
  } else {
    winOpts.frame = true;
  }
  return winOpts;
}

function createWindow() {
  const indexHtmlPath = path.join(ROOT, 'index.html');
  const indexFileUrl = pathToFileURL(indexHtmlPath).href.toLowerCase();
  win = new BrowserWindow(buildMainWindowOptions(process.platform, ROOT, appIcon()));
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const { validateExternalHttpsUrl } = require('./core/net-guard');
      const v = validateExternalHttpsUrl(url);
      if (v.ok) shell.openExternal(v.url);
    } catch (e) { /* ignore */ }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const norm = String(url || '').split('#')[0].split('?')[0].toLowerCase();
    if (norm !== indexFileUrl) e.preventDefault();
  });
  win.loadFile(indexHtmlPath);
  win.on('focus', () => keepNaiwaOnTop());
  win.on('show', () => keepNaiwaOnTop());
  // 关闭按钮 = 隐藏到托盘，不退出
  win.on('close', e => { if (!isQuitting) { e.preventDefault(); win.hide(); } });
  win.on('closed', () => { win = null; });
}

function buildTray() {
  if (tray) return;
  tray = new Tray(trayIcon());
  tray.setToolTip('AI 调度台');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => restoreFromTray() },
    { label: '显示/隐藏奶蛙悬浮窗', click: () => updateNaiwaPrefs({ enabled: !naiwaPrefs.enabled }) },
    { type: 'separator' },
    { label: '退出', click: () => { isQuitting = true; app.quit(); } }
  ]));
  tray.on('click', () => restoreFromTray());
}

function restoreFromTray() {
  if (!win) createWindow();
  win.show();
  win.focus();
}

/** 原折叠小框已并入独立奶蛙悬浮窗 */
function foldWindow() {
  if (win && !win.isDestroyed()) win.hide();
  if (!naiwaPrefs.enabled) updateNaiwaPrefs({ enabled: true });
  else if (!naiwaWin || naiwaWin.isDestroyed()) createNaiwaWindow();
  else naiwaWin.showInactive();
  folded = true;
  return { mode: 'naiwa-float' };
}

/** 从奶蛙悬浮窗恢复主窗口 */
function expandWindow() {
  folded = false;
  restoreFromTray();
}

/** 动态同步 Windows 11 原生 titleBarOverlay 颜色（浅/深色切换） */
function updateTitleBarOverlay(isDark) {
  if (!win || win.isDestroyed() || process.platform !== 'win32') return false;
  if (typeof win.setTitleBarOverlay !== 'function') return false;
  try {
    win.setTitleBarOverlay({
      color: isDark ? '#24231F' : '#F1EFE8',
      symbolColor: isDark ? '#F4F1E8' : '#2B2A26',
      height: 46
    });
    return true;
  } catch (e) {
    return false;
  }
}

/** 切换置顶 */
function togglePin() {
  if (!win) return false;
  isPin = !isPin;
  win.setAlwaysOnTop(isPin);
  return isPin;
}

// ---------- 单实例锁 ----------
// ---------- 启动 ----------
if (lockResult.isPrimary) {
  app.disableHardwareAcceleration();

  app.whenReady().then(async () => {
    crossModeLock = await singleInstance.acquireCrossModeLock({
      isPackaged: app.isPackaged,
      allowDual: singleInstance.isDualDebugAllowed(process.argv, process.env),
      onFocusRequest: () => {
        singleInstance.handleSecondInstance({
          getMainWindow: () => win,
          createMainWindow: createWindow,
          isFolded: () => folded,
          expandWindow,
          getNaiwaWindow: () => naiwaWin
        });
      }
    });
    if (!crossModeLock.isPrimary) {
      isQuitting = true;
      app.quit();
      return;
    }
    naiwaSingletonLock = await singleInstance.acquireNaiwaSingletonLock();

    Menu.setApplicationMenu(null);
    try {
      session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    } catch (e) { /* ignore */ }
    migrateLegacy();
    logger.init({ eventsFile: FILES.history, logDir: LOG_DIR });
    try {
      const { cleanupLegacyMonitorAutostart } = require('./core/legacy-cleanup');
      const cleanupRes = cleanupLegacyMonitorAutostart({ userDataDir: USER_DIR });
      if (cleanupRes.vbsStatus === 'removed' || cleanupRes.taskStatus === 'removed') {
        logger.record('升级清理', `已清理旧本地监控自启项（vbs=${cleanupRes.vbsStatus}, task=${cleanupRes.taskStatus}）`, { level: logger.LEVEL.INFO });
      } else if (!cleanupRes.ok && !cleanupRes.skipped) {
        logger.record('升级清理', `旧本地监控自启项未完全清理（vbs=${cleanupRes.vbsStatus}, task=${cleanupRes.taskStatus}），可手动执行：schtasks /Delete /TN AIFarmMonitor /F`, { level: logger.LEVEL.WARN });
      }
    } catch (e) { /* 升级清理异常不阻塞启动 */ }
    paths.init({ appDir: ROOT, baseDir: BASE, userDataDir: USER_DIR, dataDir: DATA_DIR, files: FILES });
    try {
      const cfgMod = require('./core/config');
      const idCheck = cfgMod.validateUniqueMemberIds(require('./project').loadMembers());
      if (!idCheck.ok) {
        logger.record('成员ID冲突', JSON.stringify(idCheck.duplicates), { level: logger.LEVEL.WARN });
      }
    } catch (e) { /* ignore */ }

    // 项目目录骨架（原件只读 / 输出可写 / 交接记录 / 待确认）
    require('./project').ensureDirs();

    createWindow();
    buildTray();
    createNaiwaWindow();

    screen.on('display-metrics-changed', () => reclampNaiwaToDisplays());
    screen.on('display-removed', () => reclampNaiwaToDisplays());

    // 启动后异步探测接入通道，不阻塞界面；若已开启自动领活则自动拉起云端执行器
    const ipcMod = require('./ipc');
    ipcMod.probeAll();
    if (typeof ipcMod.maybeAutoStartExecutor === 'function') {
      setTimeout(() => { try { ipcMod.maybeAutoStartExecutor(); } catch (e) { /* ignore */ } }, 1200).unref();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else restoreFromTray();
    });
    logger.record('启动', 'AI 调度台已启动（' + (app.isPackaged ? '安装版' : '开发版') + '）',
      { level: logger.LEVEL.INFO });
  });

  // 关闭窗口时驻留托盘，不退出
  app.on('window-all-closed', e => { e.preventDefault(); });
  app.on('before-quit', () => {
    isQuitting = true;
    destroyNaiwaWindow();
    if (naiwaSingletonLock) { try { naiwaSingletonLock.release(); } catch (e) { /* 忽略 */ } naiwaSingletonLock = null; }
    if (crossModeLock) { try { crossModeLock.release(); } catch (e) { /* 忽略 */ } crossModeLock = null; }
    try { require('./ipc').stopExecutor(); } catch (e) { /* 忽略 */ }
  });
}

module.exports = {
  get win() { return win; },
  get naiwaWin() { return naiwaWin; },
  get folded() { return folded; },
  get pinned() { return isPin; },
  FILES, BASE, USER_DIR, DATA_DIR, LOG_DIR, ROOT,
  buildMainWindowOptions,
  createWindow, createNaiwaWindow, destroyNaiwaWindow,
  handleNaiwaPointerDown, handleNaiwaPointerMove, handleNaiwaPointerUp,
  handleNaiwaHover, setNaiwaDockEdge, updateNaiwaPrefs, syncNaiwaState,
  getNaiwaPayload, showNaiwaContextMenu, toggleMainWindowVisibility,
  buildTray, restoreFromTray, foldWindow, expandWindow, togglePin, updateTitleBarOverlay,
  appIcon, trayIcon
};

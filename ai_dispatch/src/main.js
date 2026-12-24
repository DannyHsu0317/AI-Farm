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
let tray = null;
let folded = false;
let savedBounds = null;
let savedTopmost = false;
let isPin = true;
let isQuitting = false;
let monitorBeat = null;

function createWindow() {
  const indexHtmlPath = path.join(ROOT, 'index.html');
  const indexFileUrl = pathToFileURL(indexHtmlPath).href.toLowerCase();
  win = new BrowserWindow({
    width: 1400, height: 860, minWidth: 1040, minHeight: 660,
    title: 'AI 调度台', icon: appIcon(), frame: false,
    backgroundColor: '#f5f5f7',
    webPreferences: {
      preload: path.join(ROOT, 'src', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false
    }
  });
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

/** 折叠为桌面小框 */
function foldWindow() {
  if (!win || folded) return null;
  savedBounds = win.getBounds();
  savedTopmost = win.isAlwaysOnTop();
  win.setResizable(false);
  win.webContents.send('view:folded', true);
  const disp = screen.getDisplayMatching(savedBounds);
  const x = disp.workArea.x + disp.workArea.width - 392 - 12;
  const y = disp.workArea.y + 44;
  // 折叠小框高度随成员数量自适应（默认 5 名成员为 212，每多一名 +34）
  let memberCount = 5;
  try {
    const cfg = require('./core/config');
    const raw = cfg.readJSON(paths.context().files.agents, {});
    const defs = cfg.readJSON(path.join(ROOT, 'config', 'members.default.json'), {});
    const cnt = list => Object.keys(list || {}).filter(k => k.charAt(0) !== '_').length;
    memberCount = Math.max(cnt(raw), cnt(defs), 5);
  } catch (e) { /* 读取失败时使用默认高度 */ }
  const height = 212 + Math.max(0, memberCount - 5) * 34;
  const bounds = { x, y, width: 380, height };
  win.setBounds(bounds);
  win.setAlwaysOnTop(true);
  folded = true;
  isPin = true;
  logger.record('折叠窗口', '主窗口已折叠为桌面小框', { level: logger.LEVEL.ACTION });
  return bounds;
}

/** 展开回原窗口 */
function expandWindow() {
  if (!win || !folded) return;
  win.webContents.send('view:folded', false);
  win.setResizable(true);
  if (savedBounds) win.setBounds(savedBounds);
  win.setAlwaysOnTop(savedTopmost);
  folded = false;
  logger.record('展开窗口', '主窗口已展开', { level: logger.LEVEL.ACTION });
}

/** 切换置顶 */
function togglePin() {
  if (!win) return false;
  isPin = !isPin;
  win.setAlwaysOnTop(isPin);
  return isPin;
}

// ---------- 单实例锁 ----------
// 重复启动时聚焦已有窗口，不新开实例（避免两个进程争抢同一 userData 缓存）
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (folded) expandWindow();
    win.show();
    win.focus();
  });
}

// ---------- 启动 ----------
app.disableHardwareAcceleration();

app.whenReady().then(() => {
  if (!isPrimaryInstance) return;
  Menu.setApplicationMenu(null);
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
  } catch (e) { /* ignore */ }
  migrateLegacy();
  logger.init({ eventsFile: FILES.history, logDir: LOG_DIR });
  paths.init({ appDir: ROOT, baseDir: BASE, userDataDir: USER_DIR, dataDir: DATA_DIR, files: FILES });
  try {
    const cfgMod = require('./core/config');
    const idCheck = cfgMod.validateUniqueMemberIds(require('./project').loadMembers());
    if (!idCheck.ok) {
      logger.record('成员ID冲突', JSON.stringify(idCheck.duplicates), { level: logger.LEVEL.WARN });
    }
  } catch (e) { /* ignore */ }

  // 只读监控服务心跳：每 5 秒写一次，供 AI Farm Monitor 判断调度台是否在运行
  monitorBeat = require('./monitor/heartbeat').start({ dataDir: DATA_DIR, version: app.getVersion() });

  // 项目目录骨架（原件只读 / 输出可写 / 交接记录 / 待确认）
  require('./project').ensureDirs();

  createWindow();
  buildTray();

  // 启动后异步探测接入通道，不阻塞界面
  require('./ipc').probeAll();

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
  if (monitorBeat) { try { monitorBeat.stop(); } catch (e) { /* 忽略 */ } monitorBeat = null; }
  try { require('./ipc').stopExecutor(); } catch (e) { /* 忽略 */ }
});

module.exports = {
  get win() { return win; },
  get folded() { return folded; },
  get pinned() { return isPin; },
  FILES, BASE, USER_DIR, DATA_DIR, LOG_DIR, ROOT,
  createWindow, buildTray, restoreFromTray, foldWindow, expandWindow, togglePin,
  appIcon, trayIcon
};

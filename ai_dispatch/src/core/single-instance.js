'use strict';

/**
 * Electron 单实例锁与奶蛙悬浮窗防重开辅助模块。
 *
 * 目标：
 *   1. 在 app.setPath('userData', ...) 之后、whenReady / ipc 加载之前立即申请单实例锁；
 *   2. 第二实例拿不到锁时立即 app.quit()，不触碰窗口、托盘、心跳或 IPC；
 *   3. 主实例收到 second-instance 时仅呼出/聚焦已有主窗口，不重复打开奶蛙悬浮窗；
 *   4. createNaiwaWindow() 前检查所有 BrowserWindow，确保始终最多只有一个奶蛙悬浮窗。
 */

function acquireSingleInstanceLock(appObj, onSecondInstance) {
  if (!appObj || typeof appObj.requestSingleInstanceLock !== 'function') {
    return { isPrimary: true, quitCalled: false };
  }
  const gotLock = Boolean(appObj.requestSingleInstanceLock());
  if (!gotLock) {
    if (typeof appObj.quit === 'function') appObj.quit();
    return { isPrimary: false, quitCalled: true };
  }
  if (typeof onSecondInstance === 'function' && typeof appObj.on === 'function') {
    appObj.on('second-instance', onSecondInstance);
  }
  return { isPrimary: true, quitCalled: false };
}

function handleSecondInstance(ctx) {
  const c = ctx || {};
  if (typeof c.isFolded === 'function' && c.isFolded() && typeof c.expandWindow === 'function') {
    c.expandWindow();
  }
  const w = typeof c.getMainWindow === 'function' ? c.getMainWindow() : null;
  if (!w || (typeof w.isDestroyed === 'function' && w.isDestroyed())) {
    if (typeof c.createMainWindow === 'function') c.createMainWindow();
    return { action: 'recreated_main', restored: false, naiwaDuplicated: false };
  }
  let restored = false;
  if (typeof w.isMinimized === 'function' && w.isMinimized()) {
    if (typeof w.restore === 'function') w.restore();
    restored = true;
  }
  if (typeof w.show === 'function') w.show();
  if (typeof w.focus === 'function') w.focus();
  return { action: 'focused_main', restored, naiwaDuplicated: false };
}

function findExistingNaiwaWindow(allWindows) {
  if (!Array.isArray(allWindows)) return null;
  for (const w of allWindows) {
    if (!w) continue;
    if (typeof w.isDestroyed === 'function' && w.isDestroyed()) continue;
    let title = '';
    try { title = typeof w.getTitle === 'function' ? String(w.getTitle() || '') : ''; } catch (e) { /* ignore */ }
    let url = '';
    try {
      url = (w.webContents && typeof w.webContents.getURL === 'function')
        ? String(w.webContents.getURL() || '')
        : '';
    } catch (e) { /* ignore */ }
    if (title === '奶蛙悬浮窗' || /naiwa-float\.html/i.test(url)) {
      return w;
    }
  }
  return null;
}

module.exports = {
  acquireSingleInstanceLock,
  handleSecondInstance,
  findExistingNaiwaWindow
};

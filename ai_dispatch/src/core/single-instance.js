'use strict';

/**
 * Electron 单实例锁与跨开发版/正式版单奶蛙守卫模块。
 *
 * 目标：
 *   1. 在 app.setPath('userData', ...) 之后、whenReady / ipc 加载之前立即申请单实例锁；
 *   2. 第二实例拿不到锁时立即 app.quit()，不触碰窗口、托盘、心跳或 IPC；
 *   3. 跨开发版（%APPDATA%\AI 调度台-开发）与正式版（%APPDATA%\AI 调度台）使用共享命名管道锁，
 *      常规双开时通知主实例呼出聚焦并立即退出，避免出现两个主实例和两个奶蛙悬浮窗；
 *   4. 奶蛙悬浮窗独立持有全局命名管道锁（除非显式设置隔离命名空间），确保全局始终最多一个奶蛙；
 *   5. 仅当显式传入 --remote-debugging-port 或 AI_FARM_ALLOW_DUAL_INSTANCE=1 时允许调试双开主窗。
 */

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

function defaultPipeName(baseName) {
  const safe = String(baseName || 'ai-farm-singleton-v1').replace(/[^a-zA-Z0-9._-]/g, '-');
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\${safe}`;
  }
  return path.join(os.tmpdir(), `${safe}.sock`);
}

function isDualDebugAllowed(argv, env) {
  const args = Array.isArray(argv) ? argv : [];
  const e = env && typeof env === 'object' ? env : {};
  if (String(e.AI_FARM_ALLOW_DUAL_INSTANCE || '').trim() === '1') return true;
  return args.some(a => String(a || '').startsWith('--remote-debugging-port'));
}

function tryListenPipe(pipeName, onConnection) {
  return new Promise(resolve => {
    const server = net.createServer(sock => {
      if (typeof onConnection === 'function') onConnection(sock);
    });
    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    server.once('error', err => {
      finish({ ok: false, code: (err && err.code) || 'ERROR', error: err });
    });
    server.listen(pipeName, () => {
      server.removeAllListeners('error');
      server.on('error', () => { /* ignore post-listen pipe errors */ });
      finish({ ok: true, server });
    });
  });
}

function sendFocusMessage(pipeName, payload, timeoutMs) {
  return new Promise(resolve => {
    let settled = false;
    const done = val => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const sock = net.createConnection(pipeName);
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch (e) { /* ignore */ }
      done({ ok: false, reason: 'timeout' });
    }, timeoutMs || 1200);
    if (timer.unref) timer.unref();

    sock.once('connect', () => {
      try {
        sock.write(JSON.stringify(payload || { cmd: 'focus-main' }) + '\n');
      } catch (e) { /* ignore */ }
      sock.end();
    });
    sock.once('close', () => {
      clearTimeout(timer);
      done({ ok: true });
    });
    sock.once('error', err => {
      clearTimeout(timer);
      done({ ok: false, code: (err && err.code) || 'ERROR' });
    });
  });
}

function makeReleaser(server, pipeName) {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try { server.close(); } catch (e) { /* ignore */ }
    if (process.platform !== 'win32' && pipeName) {
      try { if (fs.existsSync(pipeName)) fs.unlinkSync(pipeName); } catch (e) { /* ignore */ }
    }
  };
}

/**
 * 跨开发版/正式版单实例锁（基于 OS 命名管道 / Unix socket）。
 * 若已有另一实例（例如正式版正在运行，用户又开了开发版），非调试双开下自动发送 focus-main 并返回 isPrimary=false。
 */
async function acquireCrossModeLock(options) {
  const o = options || {};
  const pipeName = o.pipeName || defaultPipeName('ai-farm-app-singleton-v1');
  const allowDual = o.allowDual === true;
  const fromMode = o.isPackaged ? 'packaged' : 'dev';
  const onFocusRequest = typeof o.onFocusRequest === 'function' ? o.onFocusRequest : null;

  const attachHandler = sock => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', chunk => {
      buf += chunk;
      if (buf.length > 4096) {
        try { sock.destroy(); } catch (e) { /* ignore */ }
        return;
      }
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      try {
        const msg = JSON.parse(line);
        if (msg && msg.cmd === 'focus-main' && onFocusRequest) {
          onFocusRequest(msg);
        }
      } catch (e) { /* ignore malformed IPC message */ }
    });
    sock.on('error', () => { /* ignore client disconnect errors */ });
  };

  let listen = await tryListenPipe(pipeName, attachHandler);
  if (listen.ok) {
    return {
      isPrimary: true,
      dualDebug: false,
      notifiedPrimary: false,
      pipeName,
      release: makeReleaser(listen.server, pipeName)
    };
  }

  if (listen.code === 'EADDRINUSE') {
    if (allowDual) {
      return { isPrimary: true, dualDebug: true, notifiedPrimary: false, pipeName, release() {} };
    }
    const notify = await sendFocusMessage(pipeName, { cmd: 'focus-main', fromMode }, o.timeoutMs || 1200);
    if (!notify.ok && notify.code === 'ECONNREFUSED' && process.platform !== 'win32') {
      // Stale POSIX socket cleanup and single retry
      try { if (fs.existsSync(pipeName)) fs.unlinkSync(pipeName); } catch (e) { /* ignore */ }
      listen = await tryListenPipe(pipeName, attachHandler);
      if (listen.ok) {
        return {
          isPrimary: true,
          dualDebug: false,
          notifiedPrimary: false,
          pipeName,
          release: makeReleaser(listen.server, pipeName)
        };
      }
    }
    return {
      isPrimary: false,
      dualDebug: false,
      notifiedPrimary: notify.ok === true,
      pipeName,
      release() {}
    };
  }

  // Fallback on unexpected OS pipe errors: do not block app startup completely
  return { isPrimary: true, dualDebug: false, notifiedPrimary: false, pipeName, fallback: true, release() {} };
}

/**
 * 奶蛙悬浮窗跨进程全局单实例锁。
 * 保证开发版 + 正式版同时存在时也绝不弹出两个奶蛙悬浮窗。
 */
async function acquireNaiwaSingletonLock(options) {
  const o = options || {};
  const ns = String((o.env && o.env.AI_FARM_NAIWA_LOCK_NS) || process.env.AI_FARM_NAIWA_LOCK_NS || '').trim();
  const baseName = ns ? `ai-farm-naiwa-${ns}` : 'ai-farm-naiwa-singleton-v1';
  const pipeName = o.pipeName || defaultPipeName(baseName);

  const listen = await tryListenPipe(pipeName, sock => {
    sock.on('error', () => { /* ignore */ });
    try { sock.end(); } catch (e) { /* ignore */ }
  });
  if (listen.ok) {
    return {
      acquired: true,
      pipeName,
      release: makeReleaser(listen.server, pipeName)
    };
  }
  if (listen.code === 'EADDRINUSE') {
    return {
      acquired: false,
      pipeName,
      release() {}
    };
  }
  return { acquired: true, fallback: true, pipeName, release() {} };
}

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
  defaultPipeName,
  isDualDebugAllowed,
  acquireCrossModeLock,
  acquireNaiwaSingletonLock,
  acquireSingleInstanceLock,
  handleSecondInstance,
  findExistingNaiwaWindow
};

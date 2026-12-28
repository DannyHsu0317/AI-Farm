// 奶蛙悬浮窗安全预加载桥接（最小白名单）
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('naiwaFloat', {
  getState: () => ipcRenderer.invoke('naiwa:getState'),
  pointerDown: (screenX, screenY) => ipcRenderer.send('naiwa:pointerDown', { screenX, screenY }),
  pointerMove: (screenX, screenY) => ipcRenderer.send('naiwa:pointerMove', { screenX, screenY }),
  pointerUp: (screenX, screenY) => ipcRenderer.send('naiwa:pointerUp', { screenX, screenY }),
  hover: entering => ipcRenderer.send('naiwa:hover', { entering: Boolean(entering) }),
  contextMenu: () => ipcRenderer.send('naiwa:contextMenu'),
  onState: cb => ipcRenderer.on('naiwa:state', (_e, st) => cb(st))
});

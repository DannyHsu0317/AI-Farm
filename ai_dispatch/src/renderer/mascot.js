// 奶蛙（Naiwa）主窗口桥接层
//
// 职责：主窗口内不再挂载右下角奶蛙节点；全部状态、页面、主题、告警、庆祝与贴边控制
//       统一经 IPC 同步到独立置顶透明悬浮窗（naiwa-float.html）。
//       侧栏小图标与页面内图标保留不变。
'use strict';

(function (global) {
  const PREFS_KEY = 'aifarm-naiwa-prefs';
  const DEFAULT_PREFS = Object.freeze({
    enabled: true,
    size: 'md',
    autoNightRobe: true
  });

  const BASE_ASSETS = Object.freeze({
    idle: 'assets/naiwa/mascot/base.webp',
    side: 'assets/naiwa/mascot/base_side.webp',
    melancholic: 'assets/naiwa/mascot/melancholic.webp'
  });

  const OUTFIT_LABELS = Object.freeze({
    base: '待机·托肚子',
    home: '工装·任务',
    cloud: '宇航·云端',
    screen: '侦探·画面',
    alerts: '消防·告警',
    settings: '睡衣·设置',
    celebrate: '西装·完成',
    night: '星袍·夜间',
    melancholic: '忧郁·云端'
  });

  const OUTFIT_ASSETS = Object.freeze({
    base: BASE_ASSETS.idle,
    home: 'assets/naiwa/mascot/home.webp',
    cloud: 'assets/naiwa/mascot/cloud.webp',
    screen: 'assets/naiwa/mascot/screen.webp',
    alerts: 'assets/naiwa/mascot/alerts.webp',
    settings: 'assets/naiwa/mascot/settings.webp',
    celebrate: 'assets/naiwa/mascot/celebrate.webp',
    night: 'assets/naiwa/mascot/night.webp',
    melancholic: BASE_ASSETS.melancholic
  });

  const SIZE_PX = Object.freeze({ sm: 92, md: 116, lg: 140 });

  function isEffectiveDark() {
    const force = document.documentElement && document.documentElement.dataset
      ? document.documentElement.dataset.force : '';
    if (force === 'dark') return true;
    if (force === 'light') return false;
    return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function loadLocalPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        return {
          enabled: raw.enabled !== false,
          size: SIZE_PX[raw.size] ? raw.size : 'md',
          autoNightRobe: raw.autoNightRobe !== false
        };
      }
    } catch (e) { /* ignore */ }
    return Object.assign({}, DEFAULT_PREFS);
  }

  const state = {
    prefs: loadLocalPrefs(),
    page: 'home',
    tone: 'idle',
    statusLabel: '待机',
    outfit: 'home',
    edge: 'right',
    celebrating: false,
    napping: false
  };

  function mapPageToOutfit(page) {
    switch (String(page || 'home')) {
      case 'home':
      case 'dispatch':
      case 'running':
      case 'review': return 'home';
      case 'cloud': return 'cloud';
      case 'screen': return 'screen';
      case 'alerts': return 'alerts';
      case 'settings': return 'settings';
      default: return 'base';
    }
  }

  function sync(patch) {
    const payload = Object.assign({
      page: state.page,
      dark: isEffectiveDark(),
      tone: state.tone,
      statusLabel: state.statusLabel
    }, patch || {});
    if (global.api && typeof global.api.naiwaSync === 'function') {
      global.api.naiwaSync(payload).catch(() => {});
    }
  }

  function init() {
    // 清理可能残留的旧版应用内奶蛙节点
    const oldEl = document.getElementById('naiwaMascot');
    if (oldEl && oldEl.parentNode) oldEl.parentNode.removeChild(oldEl);
    if (global.api && typeof global.api.naiwaGetState === 'function') {
      global.api.naiwaGetState().then(res => {
        if (res && res.ok && res.state) {
          state.prefs = {
            enabled: res.state.enabled !== false,
            size: SIZE_PX[res.state.size] ? res.state.size : 'md',
            autoNightRobe: res.state.autoNightRobe !== false
          };
          state.edge = res.state.edge || 'right';
        }
      }).catch(() => {});
    }
    sync({ page: state.page });
  }

  function setPage(pageName) {
    state.page = String(pageName || 'home');
    state.napping = false;
    state.outfit = mapPageToOutfit(state.page);
    sync({ page: state.page, idleNap: false });
  }

  function syncThemeOutfit() {
    sync({ dark: isEffectiveDark() });
  }

  function updateStatus(info) {
    const i = info || {};
    state.tone = String(i.tone || 'idle');
    const lbl = String(i.label || '待机');
    const cnt = Number(i.count) || 0;
    state.statusLabel = cnt > 0 ? `${lbl} ${cnt}` : lbl;
    sync({
      tone: state.tone,
      statusLabel: state.statusLabel,
      bubbleText: state.tone === 'idle' ? '' : state.statusLabel,
      bubbleTone: state.tone,
      bubbleHoldMs: 0
    });
  }

  function triggerAlert(text) {
    const msg = String(text || '有新告警');
    state.tone = 'alert';
    state.statusLabel = msg;
    sync({
      tone: 'alert',
      action: 'alert',
      bubbleText: msg,
      bubbleTone: 'alert',
      bubbleHoldMs: 3600
    });
  }

  function celebrate(text) {
    const msg = String(text || '任务已完成');
    state.celebrating = true;
    sync({
      action: 'celebrate',
      bubbleText: msg,
      bubbleTone: 'done',
      bubbleHoldMs: 2400
    });
    setTimeout(() => { state.celebrating = false; }, 2000);
  }

  function triggerIdle() {
    state.napping = true;
    state.outfit = 'melancholic';
    sync({
      idleNap: true,
      bubbleText: '放空中…',
      bubbleTone: 'idle',
      bubbleHoldMs: 0
    });
  }

  function setDockEdge(edge, peeked) {
    state.edge = String(edge || 'right');
    if (global.api && typeof global.api.naiwaSetDockEdge === 'function') {
      return global.api.naiwaSetDockEdge(state.edge, peeked === true);
    }
    return Promise.resolve({ ok: false });
  }

  function setPrefs(patch) {
    const p = patch || {};
    state.prefs = {
      enabled: p.enabled !== undefined ? p.enabled !== false : state.prefs.enabled,
      size: p.size && SIZE_PX[p.size] ? p.size : state.prefs.size,
      autoNightRobe: p.autoNightRobe !== undefined ? p.autoNightRobe !== false : state.prefs.autoNightRobe
    };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs)); } catch (e) { /* ignore */ }
    if (global.api && typeof global.api.naiwaSetPrefs === 'function') {
      global.api.naiwaSetPrefs(state.prefs).catch(() => {});
    }
    return Object.assign({}, state.prefs);
  }

  function getPrefs() {
    return Object.assign({}, state.prefs);
  }

  function getState() {
    return {
      mounted: false, // 主窗口内不再挂载
      floating: state.prefs.enabled,
      enabled: state.prefs.enabled,
      size: state.prefs.size,
      autoNightRobe: state.prefs.autoNightRobe,
      outfit: state.outfit,
      edge: state.edge,
      celebrating: state.celebrating,
      napping: state.napping,
      status: { tone: state.tone, label: state.statusLabel }
    };
  }

  const api = {
    BASE_ASSETS,
    OUTFIT_LABELS,
    OUTFIT_ASSETS,
    SIZE_PX,
    init,
    mount: init,
    unmount: () => setPrefs({ enabled: false }),
    setPage,
    syncThemeOutfit,
    updateStatus,
    celebrate,
    triggerAlert,
    triggerIdle,
    setDockEdge,
    setPrefs,
    getPrefs,
    getState
  };

  global.Naiwa = api;
  global.NaiwaMascot = api; // 兼容旧调用名
})(window);

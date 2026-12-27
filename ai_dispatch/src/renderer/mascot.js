// 奶蛙吉祥物系统 · Blender 4.2 3D 建模透明底 PNG（正面 + 侧面，7 套服装）
//
// 设计原则：
//   1. 7 套服装正/侧面均由 Blender 4.2 Python 脚本建模并 Cycles 透明底渲染（assets/naiwa/mascot/*.png）；
//   2. 奶白大肚子为身份锚点，所有服装均为敞开式/侧围设计，绝不遮挡肚子；
//   3. 平时完全静止（无常驻呼吸/眨眼/晃动），仅在切换换装、告警触发或任务完成时播放单次 <= 1s 动画；
//   4. 切换换装时在中段闪切真实 3D 侧面渲染图（_side.png），强化立体转身质感；
//   5. 关闭开关后彻底销毁 DOM、清除全部计时器、解绑监听并释放预加载缓存，零资源占用。
'use strict';

(function (global) {
  const PREFS_KEY = 'aifarm-mascot-prefs';
  const IDLE_NAP_MS = 10 * 60 * 1000; // 10 分钟无操作进入打盹
  const TURN_SIDE_MS = 120; // 转身前段切真实 3D 侧面图
  const TURN_FRONT_MS = 240; // 转身中段切新服装正面图
  const TURN_TOTAL_MS = 420; // 转身换装总时长 420ms（<= 0.5s）
  const CELEBRATE_HOLD_MS = 2000;
  const CAPSULE_EXPAND_MS = 2000;
  const ALERT_ACTION_MS = 750;
  const CELEBRATE_ACTION_MS = 850;

  const DEFAULT_PREFS = Object.freeze({
    enabled: true,
    size: 'md', // sm | md | lg
    autoNightRobe: true
  });

  const SIZE_PX = Object.freeze({ sm: 72, md: 96, lg: 120 });

  const OUTFIT_LABELS = Object.freeze({
    home: '工装·任务',
    cloud: '宇航·云端',
    screen: '侦探·画面',
    alerts: '消防·告警',
    settings: '睡衣·设置',
    celebrate: '庆功·完成',
    night: '星袍·夜间'
  });

  const OUTFIT_ASSETS = Object.freeze({
    home: 'assets/naiwa/mascot/home.png',
    cloud: 'assets/naiwa/mascot/cloud.png',
    screen: 'assets/naiwa/mascot/screen.png',
    alerts: 'assets/naiwa/mascot/alerts.png',
    settings: 'assets/naiwa/mascot/settings.png',
    celebrate: 'assets/naiwa/mascot/celebrate.png',
    night: 'assets/naiwa/mascot/night.png'
  });

  const OUTFIT_SIDE_ASSETS = Object.freeze({
    home: 'assets/naiwa/mascot/home_side.png',
    cloud: 'assets/naiwa/mascot/cloud_side.png',
    screen: 'assets/naiwa/mascot/screen_side.png',
    alerts: 'assets/naiwa/mascot/alerts_side.png',
    settings: 'assets/naiwa/mascot/settings_side.png',
    celebrate: 'assets/naiwa/mascot/celebrate_side.png',
    night: 'assets/naiwa/mascot/night_side.png'
  });

  function mapPageToOutfit(page) {
    switch (String(page || 'home')) {
      case 'cloud': return 'cloud';
      case 'screen': return 'screen';
      case 'alerts': return 'alerts';
      case 'settings': return 'settings';
      case 'home':
      case 'dispatch':
      case 'running':
      default:
        return 'home';
    }
  }

  function isNightClock() {
    const h = new Date().getHours();
    return h >= 22 || h < 6;
  }

  function isEffectiveDark() {
    const force = document.documentElement && document.documentElement.dataset
      ? document.documentElement.dataset.force : '';
    if (force === 'dark') return true;
    if (force === 'light') return false;
    return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      if (!raw || typeof raw !== 'object') return Object.assign({}, DEFAULT_PREFS);
      return {
        enabled: raw.enabled !== false,
        size: SIZE_PX[raw.size] ? raw.size : 'md',
        autoNightRobe: raw.autoNightRobe !== false
      };
    } catch (e) {
      return Object.assign({}, DEFAULT_PREFS);
    }
  }

  function savePrefs(p) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(p));
    } catch (e) { /* ignore storage quota */ }
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ---- 控制器 ----

  const state = {
    prefs: loadPrefs(),
    page: 'home',
    activeOutfit: 'home',
    activeView: 'front', // front | side
    status: { tone: 'idle', label: '待机', count: 0, page: 'home' },
    lastStatusKey: '',
    celebrating: false,
    napping: false,
    mounted: false
  };

  let rootEl = null;
  let imgEl = null;
  let capsuleEl = null;
  let napBadgeEl = null;
  let preloadCache = [];
  let turnSideTimer = null;
  let turnFrontTimer = null;
  let turnEndTimer = null;
  let celebrateTimer = null;
  let actionTimer = null;
  let capsuleTimer = null;
  let idleTimer = null;
  let boundActivity = false;

  function assetFor(outfit, view) {
    const key = OUTFIT_ASSETS[outfit] ? outfit : 'home';
    return view === 'side' ? OUTFIT_SIDE_ASSETS[key] : OUTFIT_ASSETS[key];
  }

  function preloadAssets() {
    if (preloadCache.length > 0) return;
    const urls = Object.values(OUTFIT_ASSETS).concat(Object.values(OUTFIT_SIDE_ASSETS));
    preloadCache = urls.map(src => {
      const img = new Image();
      img.decoding = 'async';
      img.src = src;
      return img;
    });
  }

  function resolveDesiredOutfit() {
    if (state.celebrating) return 'celebrate';
    if (state.prefs.autoNightRobe && (isEffectiveDark() || isNightClock())) return 'night';
    return mapPageToOutfit(state.page);
  }

  function applyOutfitInstant(outfit, view) {
    const key = OUTFIT_ASSETS[outfit] ? outfit : 'home';
    const v = view === 'side' ? 'side' : 'front';
    state.activeOutfit = key;
    state.activeView = v;
    if (imgEl) {
      imgEl.src = assetFor(key, v);
      imgEl.dataset.outfit = key;
      imgEl.dataset.view = v;
    }
    if (rootEl) {
      rootEl.dataset.outfit = key;
      rootEl.dataset.view = v;
      rootEl.setAttribute('aria-label', `奶蛙小伙伴 · ${OUTFIT_LABELS[key] || key}`);
    }
  }

  function setView(view) {
    const v = view === 'side' ? 'side' : 'front';
    applyOutfitInstant(state.activeOutfit, v);
  }

  function clearTurnTimers() {
    [turnSideTimer, turnFrontTimer, turnEndTimer].forEach(t => { if (t) clearTimeout(t); });
    turnSideTimer = turnFrontTimer = turnEndTimer = null;
  }

  function swapOutfitWithTurn(nextOutfit) {
    if (!rootEl || !imgEl) return;
    const key = OUTFIT_ASSETS[nextOutfit] ? nextOutfit : 'home';
    if (state.activeOutfit === key && state.activeView === 'front') return;
    clearTurnTimers();
    rootEl.classList.remove('mascot-turning');
    void rootEl.offsetWidth;
    rootEl.classList.add('mascot-turning');
    turnSideTimer = setTimeout(() => {
      turnSideTimer = null;
      applyOutfitInstant(key, 'side');
    }, TURN_SIDE_MS);
    turnFrontTimer = setTimeout(() => {
      turnFrontTimer = null;
      applyOutfitInstant(key, 'front');
    }, TURN_FRONT_MS);
    turnEndTimer = setTimeout(() => {
      turnEndTimer = null;
      if (rootEl) rootEl.classList.remove('mascot-turning');
    }, TURN_TOTAL_MS);
  }

  function triggerOneShot(cls, durationMs) {
    if (!rootEl) return;
    if (actionTimer) clearTimeout(actionTimer);
    rootEl.classList.remove('mascot-act-celebrate', 'mascot-act-alert');
    void rootEl.offsetWidth;
    rootEl.classList.add(cls);
    actionTimer = setTimeout(() => {
      actionTimer = null;
      if (rootEl) rootEl.classList.remove(cls);
    }, Math.min(1000, Number(durationMs) || ALERT_ACTION_MS));
  }

  function renderCapsule(expanded) {
    if (!capsuleEl) return;
    const tone = state.status.tone || 'idle';
    capsuleEl.dataset.tone = tone;
    capsuleEl.classList.toggle('expanded', Boolean(expanded));
    const dotColor = tone === 'alert' ? '#FF3B30'
      : (tone === 'pending' ? '#FF9F0A'
        : (tone === 'running' ? '#0A84FF'
          : (tone === 'done' ? '#34C759' : '#7A8450')));
    const shortLabel = state.status.label || '待机';
    const countTxt = state.status.count > 0 ? ` ${state.status.count}` : '';
    capsuleEl.innerHTML = `<span class="mc-dot" style="background:${dotColor}" aria-hidden="true"></span><span class="mc-text">${escapeHtml(shortLabel + countTxt)}</span>`;
  }

  function expandCapsuleBriefly() {
    if (!capsuleEl) return;
    if (capsuleTimer) clearTimeout(capsuleTimer);
    renderCapsule(true);
    capsuleTimer = setTimeout(() => {
      capsuleTimer = null;
      renderCapsule(false);
    }, CAPSULE_EXPAND_MS);
  }

  function clearAllTimers() {
    clearTurnTimers();
    [celebrateTimer, actionTimer, capsuleTimer, idleTimer].forEach(t => {
      if (t) clearTimeout(t);
    });
    celebrateTimer = actionTimer = capsuleTimer = idleTimer = null;
  }

  function onUserActivity() {
    if (!state.prefs.enabled) return;
    if (state.napping) {
      state.napping = false;
      if (rootEl) rootEl.classList.remove('mascot-state-nap');
      if (napBadgeEl) napBadgeEl.style.display = 'none';
    }
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      triggerIdle();
    }, IDLE_NAP_MS);
  }

  function bindActivityListeners() {
    if (boundActivity) return;
    boundActivity = true;
    window.addEventListener('pointerdown', onUserActivity, { passive: true });
    window.addEventListener('keydown', onUserActivity, { passive: true });
  }

  function unbindActivityListeners() {
    if (!boundActivity) return;
    boundActivity = false;
    window.removeEventListener('pointerdown', onUserActivity);
    window.removeEventListener('keydown', onUserActivity);
  }

  function mount() {
    if (!state.prefs.enabled) return;
    if (rootEl && document.body.contains(rootEl)) {
      rootEl.dataset.size = state.prefs.size;
      return;
    }
    preloadAssets();

    const wrap = document.createElement('div');
    wrap.id = 'naiwaMascot';
    wrap.className = 'naiwa-mascot';
    wrap.dataset.size = state.prefs.size;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', '奶蛙小伙伴');

    const cap = document.createElement('button');
    cap.type = 'button';
    cap.id = 'mascotCapsule';
    cap.className = 'mascot-capsule';
    cap.setAttribute('aria-live', 'polite');
    cap.addEventListener('click', () => {
      const target = state.status.page || state.page || 'home';
      const nav = document.querySelector(`.nav-item[data-page="${target}"]`);
      if (nav) nav.click();
    });

    const nap = document.createElement('span');
    nap.className = 'mascot-nap-badge';
    nap.textContent = 'zZ';
    nap.style.display = 'none';
    nap.setAttribute('aria-hidden', 'true');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mascot-figure-btn';
    btn.setAttribute('aria-label', '查看当前状态');
    btn.addEventListener('click', () => {
      onUserActivity();
      expandCapsuleBriefly();
    });

    const img = document.createElement('img');
    img.className = 'mascot-img';
    img.draggable = false;
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    btn.appendChild(img);

    wrap.appendChild(cap);
    wrap.appendChild(nap);
    wrap.appendChild(btn);
    document.body.appendChild(wrap);

    rootEl = wrap;
    imgEl = img;
    capsuleEl = cap;
    napBadgeEl = nap;
    state.mounted = true;

    applyOutfitInstant(resolveDesiredOutfit(), 'front');
    renderCapsule(false);
    bindActivityListeners();
    onUserActivity();
  }

  function unmount() {
    clearAllTimers();
    unbindActivityListeners();
    preloadCache = [];
    if (rootEl && rootEl.parentNode) {
      rootEl.parentNode.removeChild(rootEl);
    }
    rootEl = null;
    imgEl = null;
    capsuleEl = null;
    napBadgeEl = null;
    state.mounted = false;
    state.celebrating = false;
    state.napping = false;
  }

  function setPage(pageName) {
    state.page = String(pageName || 'home');
    if (!state.prefs.enabled) return;
    if (!state.mounted) mount();
    const desired = resolveDesiredOutfit();
    swapOutfitWithTurn(desired);
  }

  function syncThemeOutfit() {
    if (!state.prefs.enabled || !state.mounted) return;
    const desired = resolveDesiredOutfit();
    swapOutfitWithTurn(desired);
  }

  function updateStatus(info) {
    const d = info || {};
    const next = {
      tone: String(d.tone || 'idle'),
      label: String(d.label || '待机').slice(0, 16),
      count: Number.isFinite(Number(d.count)) ? Math.max(0, Number(d.count)) : 0,
      page: String(d.page || state.page || 'home')
    };
    const key = `${next.tone}:${next.label}:${next.count}`;
    const changed = Boolean(state.lastStatusKey && state.lastStatusKey !== key);
    state.status = next;
    state.lastStatusKey = key;
    if (!state.prefs.enabled || !state.mounted) return;
    if (changed) {
      expandCapsuleBriefly();
      if (next.tone === 'alert') {
        triggerOneShot('mascot-act-alert', ALERT_ACTION_MS);
      }
    } else {
      renderCapsule(false);
    }
  }

  function celebrate() {
    if (!state.prefs.enabled) return;
    if (!state.mounted) mount();
    onUserActivity();
    state.celebrating = true;
    swapOutfitWithTurn('celebrate');
    triggerOneShot('mascot-act-celebrate', CELEBRATE_ACTION_MS);
    state.status = { tone: 'done', label: '任务完成', count: 0, page: 'home' };
    expandCapsuleBriefly();
    if (celebrateTimer) clearTimeout(celebrateTimer);
    celebrateTimer = setTimeout(() => {
      celebrateTimer = null;
      state.celebrating = false;
      swapOutfitWithTurn(resolveDesiredOutfit());
    }, CELEBRATE_HOLD_MS);
  }

  function triggerAlert(label) {
    if (!state.prefs.enabled) return;
    if (!state.mounted) mount();
    onUserActivity();
    state.status = { tone: 'alert', label: String(label || '新告警').slice(0, 16), count: Math.max(1, state.status.count || 1), page: 'alerts' };
    triggerOneShot('mascot-act-alert', ALERT_ACTION_MS);
    expandCapsuleBriefly();
  }

  function triggerIdle() {
    if (!state.prefs.enabled || !state.mounted) return;
    state.napping = true;
    if (rootEl) rootEl.classList.add('mascot-state-nap');
    if (napBadgeEl) napBadgeEl.style.display = 'inline-block';
  }

  function setPrefs(patch) {
    const p = patch || {};
    const next = Object.assign({}, state.prefs);
    if (p.enabled !== undefined) next.enabled = p.enabled === true;
    if (p.size !== undefined && SIZE_PX[p.size]) next.size = p.size;
    if (p.autoNightRobe !== undefined) next.autoNightRobe = p.autoNightRobe === true;
    state.prefs = next;
    savePrefs(next);
    if (!next.enabled) {
      unmount();
    } else {
      mount();
      swapOutfitWithTurn(resolveDesiredOutfit());
    }
    return getPrefs();
  }

  function getPrefs() {
    return Object.assign({}, state.prefs);
  }

  function getState() {
    return {
      mounted: state.mounted,
      enabled: state.prefs.enabled,
      size: state.prefs.size,
      autoNightRobe: state.prefs.autoNightRobe,
      outfit: state.activeOutfit,
      view: state.activeView,
      celebrating: state.celebrating,
      napping: state.napping,
      status: Object.assign({}, state.status)
    };
  }

  function init() {
    state.prefs = loadPrefs();
    if (state.prefs.enabled) mount();
  }

  global.NaiwaMascot = {
    OUTFIT_LABELS,
    OUTFIT_ASSETS,
    OUTFIT_SIDE_ASSETS,
    SIZE_PX,
    init,
    mount,
    unmount,
    setPage,
    setView,
    syncThemeOutfit,
    updateStatus,
    celebrate,
    triggerAlert,
    triggerIdle,
    setPrefs,
    getPrefs,
    getState
  };
})(window);

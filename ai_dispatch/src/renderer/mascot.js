// 奶蛙吉祥物系统 · 原材料包透明底抠图素材（无表情系统，CSS transform/opacity 事件触发动画）
//
// 设计原则：
//   1. 直接采用 docs/mascot/ 生成图抠出透明底 WebP（base 待机 + 7 套敞口服装 + melancholic 忧郁云端 + base_side 侧面）；
//   2. 平时默认静止托肚子（animationName === 'none'），无表情系统、无持续晃动；
//   3. 动画仅使用 CSS transform / opacity（参考 idle.mp4 轻柔呼吸节奏），包裹于 prefers-reduced-motion；
//   4. 事件触发才动：换装 420ms 转身、点击轻呼吸一次、告警轻颤、完成穿西装庆祝 2s、空闲切忧郁云端场景；
//   5. 关闭开关后彻底销毁 DOM、清除全部计时器、解绑监听并释放预加载缓存，零资源占用。
'use strict';

(function (global) {
  const PREFS_KEY = 'aifarm-mascot-prefs';
  const IDLE_NAP_MS = 10 * 60 * 1000; // 10 分钟无操作进入忧郁云端待机场景
  const TURN_SIDE_MS = 120;           // 转身前段闪切真实侧面图
  const TURN_FRONT_MS = 240;          // 转身中段切新服装正面图
  const TURN_TOTAL_MS = 420;          // 转身总时长 420ms（<= 0.5s）
  const CELEBRATE_HOLD_MS = 2000;
  const CAPSULE_EXPAND_MS = 2000;
  const ALERT_ACTION_MS = 720;
  const CELEBRATE_ACTION_MS = 850;
  const BREATH_ACTION_MS = 3200;      // 参考 idle.mp4 轻柔单次呼吸

  const DEFAULT_PREFS = Object.freeze({
    enabled: true,
    size: 'md', // sm | md | lg
    autoNightRobe: true
  });

  const SIZE_PX = Object.freeze({ sm: 72, md: 96, lg: 120 });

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
    melancholic: '放空·云端'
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

  const OUTFIT_SIDE_ASSETS = Object.freeze({
    base: BASE_ASSETS.side,
    home: BASE_ASSETS.side,
    cloud: BASE_ASSETS.side,
    screen: BASE_ASSETS.side,
    alerts: BASE_ASSETS.side,
    settings: BASE_ASSETS.side,
    celebrate: BASE_ASSETS.side,
    night: BASE_ASSETS.side,
    melancholic: BASE_ASSETS.side
  });

  function mapPageToOutfit(page) {
    switch (String(page || 'home')) {
      case 'home':
      case 'dispatch':
      case 'running':
      case 'review':
        return 'home';
      case 'cloud': return 'cloud';
      case 'screen': return 'screen';
      case 'alerts': return 'alerts';
      case 'settings': return 'settings';
      case 'members':
      case 'workbench':
      case 'history':
      case 'mcp':
      case 'models':
      case 'library':
      case 'base':
      default:
        return 'base';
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
    const key = OUTFIT_ASSETS[outfit] ? outfit : 'base';
    return view === 'side' ? OUTFIT_SIDE_ASSETS[key] : OUTFIT_ASSETS[key];
  }

  function preloadAssets() {
    if (preloadCache.length > 0) return;
    const urls = Object.values(OUTFIT_ASSETS).concat([BASE_ASSETS.side]);
    preloadCache = urls.map(src => {
      const img = new Image();
      img.decoding = 'async';
      img.src = src;
      return img;
    });
  }

  function resolveDesiredOutfit() {
    if (state.celebrating) return 'celebrate';
    if (state.napping) return 'melancholic';
    if (state.prefs.autoNightRobe && (isEffectiveDark() || isNightClock())) return 'night';
    return mapPageToOutfit(state.page);
  }

  function syncAriaLabel() {
    if (!rootEl) return;
    const oLabel = OUTFIT_LABELS[state.activeOutfit] || state.activeOutfit;
    rootEl.setAttribute('aria-label', `奶蛙小伙伴 · ${oLabel}`);
  }

  function applySrc(src, datasetPatch) {
    if (imgEl) {
      imgEl.src = src;
      if (datasetPatch) {
        Object.keys(datasetPatch).forEach(k => { imgEl.dataset[k] = datasetPatch[k]; });
      }
    }
    if (rootEl && datasetPatch) {
      Object.keys(datasetPatch).forEach(k => { rootEl.dataset[k] = datasetPatch[k]; });
    }
  }

  function applyOutfitInstant(outfit, view) {
    const key = OUTFIT_ASSETS[outfit] ? outfit : 'base';
    const v = view === 'side' ? 'side' : 'front';
    state.activeOutfit = key;
    state.activeView = v;
    applySrc(assetFor(key, v), { outfit: key, view: v });
    syncAriaLabel();
  }

  function setView(view) {
    const v = view === 'side' ? 'side' : 'front';
    applyOutfitInstant(state.activeOutfit, v);
  }

  function clearTurnTimers() {
    [turnSideTimer, turnFrontTimer, turnEndTimer].forEach(t => { if (t) clearTimeout(t); });
    turnSideTimer = turnFrontTimer = turnEndTimer = null;
  }

  function clearActionClasses() {
    if (!rootEl) return;
    rootEl.classList.remove(
      'mascot-act-celebrate',
      'mascot-act-alert',
      'mascot-act-breath'
    );
  }

  function swapOutfitWithTurn(nextOutfit) {
    if (!rootEl || !imgEl) return;
    const key = OUTFIT_ASSETS[nextOutfit] ? nextOutfit : 'base';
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
    clearActionClasses();
    void rootEl.offsetWidth;
    rootEl.classList.add(cls);
    actionTimer = setTimeout(() => {
      actionTimer = null;
      if (rootEl) rootEl.classList.remove(cls);
    }, Math.min(4500, Number(durationMs) || ALERT_ACTION_MS));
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
      applyOutfitInstant(resolveDesiredOutfit(), 'front');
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
      triggerOneShot('mascot-act-breath', BREATH_ACTION_MS);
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
    if (state.napping) {
      state.napping = false;
      if (rootEl) rootEl.classList.remove('mascot-state-nap');
      if (napBadgeEl) napBadgeEl.style.display = 'none';
    }
    swapOutfitWithTurn(resolveDesiredOutfit());
  }

  function syncThemeOutfit() {
    if (!state.prefs.enabled || !state.mounted) return;
    swapOutfitWithTurn(resolveDesiredOutfit());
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
    applyOutfitInstant('melancholic', 'front');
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
    BASE_ASSETS,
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

// 奶蛙吉祥物系统 · 第一阶段基础 3D 模型预览（无表情系统，待确认后再做 7 套服装与眨眼/呼吸动画）
//
// 设计原则：
//   1. 严格按 docs/mascot/README.md、base-front.webp、three-view.webp 由 Blender 4.2 Python 脚本重建；
//   2. 奶白大肚子（#FFF3D6）为身份锚点，奶黄哑光身体（#F5C518），深绿圆眼（#2E7D32），橄榄绿手脚（#7A7A3A）；
//   3. 平时正面双手托肚子、看镜头、完全静止；无表情系统、无 T 字张臂、无长腿、无吐舌头；
//   4. 仅保留基础换面/告警/完成/打盹轻量反馈，动画仅使用 CSS transform / opacity 并尊重 prefers-reduced-motion；
//   5. 关闭开关后彻底销毁 DOM、清除全部计时器、解绑监听并释放预加载缓存，零资源占用。
'use strict';

(function (global) {
  const PREFS_KEY = 'aifarm-mascot-prefs';
  const IDLE_NAP_MS = 10 * 60 * 1000; // 10 分钟无操作进入待机提示
  const TURN_SIDE_MS = 120;           // 转身前段闪切真实 3D 侧面图
  const TURN_FRONT_MS = 240;          // 转身中段切回正面图
  const TURN_TOTAL_MS = 420;          // 转身总时长 420ms（<= 0.5s）
  const CELEBRATE_HOLD_MS = 2000;
  const CAPSULE_EXPAND_MS = 2000;
  const ALERT_ACTION_MS = 720;
  const CELEBRATE_ACTION_MS = 850;

  const DEFAULT_PREFS = Object.freeze({
    enabled: true,
    size: 'md', // sm | md | lg
    autoNightRobe: true
  });

  const SIZE_PX = Object.freeze({ sm: 72, md: 96, lg: 120 });

  const BASE_ASSETS = Object.freeze({
    front: 'assets/naiwa/mascot/base_front.webp',
    side: 'assets/naiwa/mascot/base_side.webp'
  });

  const OUTFIT_LABELS = Object.freeze({
    home: '基础·任务',
    cloud: '基础·云端',
    screen: '基础·画面',
    alerts: '基础·告警',
    settings: '基础·设置',
    celebrate: '基础·完成',
    night: '基础·夜间'
  });

  // 第一阶段统一使用确认前的基础 3D 模型正/侧面渲染图；第二阶段确认后再替换为 7 套服装
  const OUTFIT_ASSETS = Object.freeze({
    home: BASE_ASSETS.front,
    cloud: BASE_ASSETS.front,
    screen: BASE_ASSETS.front,
    alerts: BASE_ASSETS.front,
    settings: BASE_ASSETS.front,
    celebrate: BASE_ASSETS.front,
    night: BASE_ASSETS.front
  });

  const OUTFIT_SIDE_ASSETS = Object.freeze({
    home: BASE_ASSETS.side,
    cloud: BASE_ASSETS.side,
    screen: BASE_ASSETS.side,
    alerts: BASE_ASSETS.side,
    settings: BASE_ASSETS.side,
    celebrate: BASE_ASSETS.side,
    night: BASE_ASSETS.side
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
    const urls = [BASE_ASSETS.front, BASE_ASSETS.side];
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
    const key = OUTFIT_ASSETS[outfit] ? outfit : 'home';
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
    clearActionClasses();
    void rootEl.offsetWidth;
    rootEl.classList.add(cls);
    actionTimer = setTimeout(() => {
      actionTimer = null;
      if (rootEl) rootEl.classList.remove(cls);
    }, Math.min(4000, Number(durationMs) || ALERT_ACTION_MS));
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
    if (rootEl) rootEl.classList.add('mascot-state-nap');
    if (napBadgeEl) napBadgeEl.style.display = 'inline-block';
    syncAriaLabel();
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

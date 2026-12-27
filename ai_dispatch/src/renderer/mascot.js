// 奶蛙吉祥物系统 · Blender 4.2 3D 透明底 WebP（7 套正侧面服装 + 6 种表情 + 3 段骨骼动画，总量 < 0.4 MB）
//
// 设计原则：
//   1. 全部正/侧面服装、表情与骨骼动画均由 Blender 4.2 Python 脚本建模并 Cycles 透明底渲染（assets/naiwa/mascot/*.webp）；
//   2. 奶白大肚子为身份锚点，所有服装均为敞开式/侧围设计，绝不遮挡肚子；
//   3. 平时默认「呆萌（derp）」表情且身体完全静止，仅在事件触发（换装 / 挥手 / 跳 / 眨眼 / 告警 / 完成 / 休眠）时切换表情或播放 60fps 合成层动画；
//   4. 动画仅使用 CSS transform / opacity（GPU 合成层），自然 cubic-bezier 缓动，尊重 prefers-reduced-motion；
//   5. 关闭开关后彻底销毁 DOM、清除全部计时器、解绑监听并释放预加载缓存，零资源占用。
'use strict';

(function (global) {
  const PREFS_KEY = 'aifarm-mascot-prefs';
  const IDLE_NAP_MS = 10 * 60 * 1000; // 10 分钟无操作进入打盹（sleepy）
  const TURN_SIDE_MS = 120;           // 转身前段闪切真实 3D 侧面图
  const TURN_FRONT_MS = 240;          // 转身中段切新服装正面图
  const TURN_TOTAL_MS = 420;          // 转身换装总时长 420ms（<= 0.5s）
  const CELEBRATE_HOLD_MS = 2000;
  const CAPSULE_EXPAND_MS = 2000;
  const ALERT_ACTION_MS = 720;
  const CELEBRATE_ACTION_MS = 850;
  const WAVE_ACTION_MS = 820;
  const JUMP_ACTION_MS = 760;
  const BLINK_ACTION_MS = 540;
  const BREATH_ACTION_MS = 3800;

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

  const EXPR_LABELS = Object.freeze({
    derp: '呆萌',
    blink: '眨眼',
    happy: '开心',
    sleepy: '困',
    surprised: '惊讶',
    smug: '得意'
  });

  const OUTFIT_ASSETS = Object.freeze({
    home: 'assets/naiwa/mascot/home.webp',
    cloud: 'assets/naiwa/mascot/cloud.webp',
    screen: 'assets/naiwa/mascot/screen.webp',
    alerts: 'assets/naiwa/mascot/alerts.webp',
    settings: 'assets/naiwa/mascot/settings.webp',
    celebrate: 'assets/naiwa/mascot/celebrate.webp',
    night: 'assets/naiwa/mascot/night.webp'
  });

  const OUTFIT_SIDE_ASSETS = Object.freeze({
    home: 'assets/naiwa/mascot/home_side.webp',
    cloud: 'assets/naiwa/mascot/cloud_side.webp',
    screen: 'assets/naiwa/mascot/screen_side.webp',
    alerts: 'assets/naiwa/mascot/alerts_side.webp',
    settings: 'assets/naiwa/mascot/settings_side.webp',
    celebrate: 'assets/naiwa/mascot/celebrate_side.webp',
    night: 'assets/naiwa/mascot/night_side.webp'
  });

  const EXPR_ASSETS = Object.freeze({
    derp: 'assets/naiwa/mascot/expr_derp.webp',
    blink: 'assets/naiwa/mascot/expr_blink.webp',
    happy: 'assets/naiwa/mascot/expr_happy.webp',
    sleepy: 'assets/naiwa/mascot/expr_sleepy.webp',
    surprised: 'assets/naiwa/mascot/expr_surprised.webp',
    smug: 'assets/naiwa/mascot/expr_smug.webp'
  });

  const ANIM_ASSETS = Object.freeze({
    wave: 'assets/naiwa/mascot/anim_wave.webp',
    jump: 'assets/naiwa/mascot/anim_jump.webp',
    blink: 'assets/naiwa/mascot/anim_blink.webp'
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
    expression: 'derp',  // derp | blink | happy | sleepy | surprised | smug
    activeAnim: '',      // '' | wave | jump | blink | breath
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
  let exprTimer = null;
  let capsuleTimer = null;
  let idleTimer = null;
  let boundActivity = false;

  function assetFor(outfit, view) {
    const key = OUTFIT_ASSETS[outfit] ? outfit : 'home';
    return view === 'side' ? OUTFIT_SIDE_ASSETS[key] : OUTFIT_ASSETS[key];
  }

  function preloadAssets() {
    if (preloadCache.length > 0) return;
    const urls = Object.values(OUTFIT_ASSETS)
      .concat(Object.values(OUTFIT_SIDE_ASSETS))
      .concat(Object.values(EXPR_ASSETS))
      .concat(Object.values(ANIM_ASSETS));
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
    const eLabel = EXPR_LABELS[state.expression] || state.expression;
    rootEl.setAttribute('aria-label', `奶蛙小伙伴 · ${oLabel} · ${eLabel}`);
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
    applySrc(assetFor(key, v), { outfit: key, view: v, expr: state.expression });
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
      'mascot-act-wave',
      'mascot-act-jump',
      'mascot-act-breath'
    );
  }

  function swapOutfitWithTurn(nextOutfit) {
    if (!rootEl || !imgEl) return;
    const key = OUTFIT_ASSETS[nextOutfit] ? nextOutfit : 'home';
    if (state.activeOutfit === key && state.activeView === 'front' && !state.activeAnim) return;
    clearTurnTimers();
    if (exprTimer) { clearTimeout(exprTimer); exprTimer = null; }
    state.activeAnim = '';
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

  function triggerOneShot(cls, durationMs, animName) {
    if (!rootEl) return;
    if (actionTimer) clearTimeout(actionTimer);
    clearActionClasses();
    void rootEl.offsetWidth;
    rootEl.classList.add(cls);
    state.activeAnim = animName || cls;
    actionTimer = setTimeout(() => {
      actionTimer = null;
      state.activeAnim = '';
      if (rootEl) rootEl.classList.remove(cls);
    }, Math.min(4000, Number(durationMs) || ALERT_ACTION_MS));
  }

  function setExpression(expr, holdMs) {
    const key = EXPR_ASSETS[expr] ? expr : 'derp';
    if (!state.prefs.enabled) return key;
    if (!state.mounted) mount();
    if (exprTimer) { clearTimeout(exprTimer); exprTimer = null; }
    state.expression = key;
    applySrc(EXPR_ASSETS[key], { expr: key, outfit: state.activeOutfit, view: 'front' });
    syncAriaLabel();
    const dur = Number(holdMs) || 0;
    if (dur > 0 && key !== 'derp') {
      exprTimer = setTimeout(() => {
        exprTimer = null;
        state.expression = 'derp';
        applyOutfitInstant(resolveDesiredOutfit(), 'front');
      }, dur);
    }
    return key;
  }

  function playAnim(kind, durationMs) {
    if (!state.prefs.enabled) return false;
    if (!state.mounted) mount();
    onUserActivity();
    if (exprTimer) { clearTimeout(exprTimer); exprTimer = null; }
    if (kind === 'wave') {
      state.expression = 'happy';
      applySrc(ANIM_ASSETS.wave, { expr: 'happy', anim: 'wave' });
      triggerOneShot('mascot-act-wave', durationMs || WAVE_ACTION_MS, 'wave');
      exprTimer = setTimeout(() => {
        exprTimer = null;
        state.expression = 'derp';
        applyOutfitInstant(resolveDesiredOutfit(), 'front');
      }, durationMs || WAVE_ACTION_MS);
      return true;
    }
    if (kind === 'jump') {
      state.expression = 'happy';
      applySrc(ANIM_ASSETS.jump, { expr: 'happy', anim: 'jump' });
      triggerOneShot('mascot-act-jump', durationMs || JUMP_ACTION_MS, 'jump');
      exprTimer = setTimeout(() => {
        exprTimer = null;
        state.expression = 'derp';
        applyOutfitInstant(resolveDesiredOutfit(), 'front');
      }, durationMs || JUMP_ACTION_MS);
      return true;
    }
    if (kind === 'blink') {
      state.expression = 'blink';
      applySrc(ANIM_ASSETS.blink, { expr: 'blink', anim: 'blink' });
      exprTimer = setTimeout(() => {
        exprTimer = null;
        state.expression = 'derp';
        applyOutfitInstant(resolveDesiredOutfit(), 'front');
      }, durationMs || BLINK_ACTION_MS);
      return true;
    }
    if (kind === 'breath') {
      triggerOneShot('mascot-act-breath', durationMs || BREATH_ACTION_MS, 'breath');
      return true;
    }
    return false;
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
    [celebrateTimer, actionTimer, exprTimer, capsuleTimer, idleTimer].forEach(t => {
      if (t) clearTimeout(t);
    });
    celebrateTimer = actionTimer = exprTimer = capsuleTimer = idleTimer = null;
  }

  function onUserActivity() {
    if (!state.prefs.enabled) return;
    if (state.napping) {
      state.napping = false;
      state.expression = 'derp';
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
      playAnim('wave', WAVE_ACTION_MS);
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
    state.expression = 'derp';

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
    state.activeAnim = '';
  }

  function setPage(pageName) {
    state.page = String(pageName || 'home');
    if (!state.prefs.enabled) return;
    if (!state.mounted) mount();
    const desired = resolveDesiredOutfit();
    state.expression = desired === 'night' ? 'sleepy' : 'derp';
    swapOutfitWithTurn(desired);
  }

  function syncThemeOutfit() {
    if (!state.prefs.enabled || !state.mounted) return;
    const desired = resolveDesiredOutfit();
    state.expression = desired === 'night' ? 'sleepy' : 'derp';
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
        setExpression('surprised', 1500);
        triggerOneShot('mascot-act-alert', ALERT_ACTION_MS, 'alert');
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
    state.expression = 'smug';
    swapOutfitWithTurn('celebrate');
    triggerOneShot('mascot-act-celebrate', CELEBRATE_ACTION_MS, 'celebrate');
    state.status = { tone: 'done', label: '任务完成', count: 0, page: 'home' };
    expandCapsuleBriefly();
    if (celebrateTimer) clearTimeout(celebrateTimer);
    celebrateTimer = setTimeout(() => {
      celebrateTimer = null;
      state.celebrating = false;
      state.expression = 'derp';
      swapOutfitWithTurn(resolveDesiredOutfit());
    }, CELEBRATE_HOLD_MS);
  }

  function triggerAlert(label) {
    if (!state.prefs.enabled) return;
    if (!state.mounted) mount();
    onUserActivity();
    state.status = { tone: 'alert', label: String(label || '新告警').slice(0, 16), count: Math.max(1, state.status.count || 1), page: 'alerts' };
    setExpression('surprised', 1600);
    triggerOneShot('mascot-act-alert', ALERT_ACTION_MS, 'alert');
    expandCapsuleBriefly();
  }

  function triggerIdle() {
    if (!state.prefs.enabled || !state.mounted) return;
    state.napping = true;
    state.expression = 'sleepy';
    applySrc(EXPR_ASSETS.sleepy, { expr: 'sleepy', outfit: state.activeOutfit, view: 'front' });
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
      expression: state.expression,
      activeAnim: state.activeAnim,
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
    EXPR_LABELS,
    OUTFIT_ASSETS,
    OUTFIT_SIDE_ASSETS,
    EXPR_ASSETS,
    ANIM_ASSETS,
    SIZE_PX,
    init,
    mount,
    unmount,
    setPage,
    setView,
    setExpression,
    playAnim,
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

// 奶蛙吉祥物系统 · 原创自绘分层 SVG（黄梨形身体 / 奶油圆肚子身份锚点 / 绿色眼睛）
//
// 设计原则：
//   1. 100% 原创分层 SVG，不复制任何外部原图或 MV 造型；
//   2. 圆肚子（#mascotBelly）为身份锚点，所有服装均为开襟/肩帽/配饰结构，绝不遮挡肚子；
//   3. 平时静止或 6s 极慢呼吸，仅在事件触发时执行单次 <= 1s 动作，禁止循环蹦跳与全屏乱跑；
//   4. 动画仅使用 CSS transform / opacity（合成层），尊重 prefers-reduced-motion；
//   5. 关闭开关后彻底销毁 DOM、清除全部计时器并解绑监听，零资源占用。
'use strict';

(function (global) {
  const PREFS_KEY = 'aifarm-mascot-prefs';
  const IDLE_NAP_MS = 10 * 60 * 1000; // 10 分钟无操作进入打盹
  const TURN_HALF_MS = 210; // 转身换装总时长 420ms（<= 0.5s）
  const CELEBRATE_HOLD_MS = 2000;
  const CAPSULE_EXPAND_MS = 2000;
  const ACTION_MS = 850;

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

  // ---- 分层原创 SVG 部件（统一 viewBox="0 0 120 120"，圆肚子中心 (60, 74) r=21 永不遮挡） ----

  function backLayerSvg(outfit) {
    if (outfit === 'night') {
      return `<g class="m-cloud-seat">
        <ellipse cx="60" cy="104" rx="40" ry="11" fill="#DDE6F5" stroke="#9BAECA" stroke-width="1.5"/>
        <circle cx="34" cy="101" r="10" fill="#DDE6F5" stroke="#9BAECA" stroke-width="1.2"/>
        <circle cx="86" cy="101" r="10" fill="#DDE6F5" stroke="#9BAECA" stroke-width="1.2"/>
        <circle cx="24" cy="22" r="2" fill="#FFE07D"/>
        <circle cx="96" cy="26" r="1.8" fill="#FFE07D"/>
        <path d="M98 14a7 7 0 1 0 6 10 5.5 5.5 0 1 1-6-10z" fill="#FFE07D"/>
      </g>`;
    }
    if (outfit === 'cloud') {
      return `<g class="m-mini-server">
        <rect x="8" y="64" width="20" height="30" rx="4" fill="#3B4559" stroke="#232B3A" stroke-width="1.5"/>
        <rect x="12" y="70" width="12" height="3" rx="1.5" fill="#7CE0A3"/>
        <rect x="12" y="77" width="12" height="3" rx="1.5" fill="#6FB4FF"/>
        <rect x="12" y="84" width="8" height="3" rx="1.5" fill="#F4C84A"/>
      </g>`;
    }
    return '';
  }

  function feetLayerSvg(outfit) {
    if (outfit === 'night') {
      // 坐云端垂腿
      return `<ellipse cx="46" cy="110" rx="8" ry="5" fill="#E8B93A" stroke="#C09128" stroke-width="1.5"/>
        <ellipse cx="74" cy="110" rx="8" ry="5" fill="#E8B93A" stroke="#C09128" stroke-width="1.5"/>`;
    }
    if (outfit === 'settings') {
      // 软萌拖鞋
      return `<ellipse cx="44" cy="104" rx="11" ry="6" fill="#9CB3D9" stroke="#6881AB" stroke-width="1.5"/>
        <ellipse cx="76" cy="104" rx="11" ry="6" fill="#9CB3D9" stroke="#6881AB" stroke-width="1.5"/>
        <path d="M36 102c4-3 12-3 16 0" stroke="#FFF" stroke-width="1.5" fill="none"/>
        <path d="M68 102c4-3 12-3 16 0" stroke="#FFF" stroke-width="1.5" fill="none"/>`;
    }
    return `<ellipse cx="45" cy="103" rx="10" ry="5.5" fill="#E8B93A" stroke="#C09128" stroke-width="1.5"/>
      <ellipse cx="75" cy="103" rx="10" ry="5.5" fill="#E8B93A" stroke="#C09128" stroke-width="1.5"/>`;
  }

  function bodyLayerSvg() {
    // 黄梨形身体轮廓（原创几何路径）
    return `<path d="M60 18 C75 18 85 31 86 48 C96 58 98 78 90 92 C83 102 72 104 60 104 C48 104 37 102 30 92 C22 78 24 58 34 48 C35 31 45 18 60 18 Z"
      fill="#F4C84A" stroke="#C29124" stroke-width="2" stroke-linejoin="round"/>`;
  }

  function bellyLayerSvg() {
    // 身份锚点：奶油色圆肚子（任何服装绝不遮挡）
    return `<ellipse id="mascotBelly" cx="60" cy="75" rx="22" ry="20" fill="#FFF5DC" stroke="#E5D09D" stroke-width="1.2"/>`;
  }

  function outfitLayerSvg(outfit) {
    switch (outfit) {
      case 'home':
        // 工装背带裤（仅两侧肩带与腰边）+ 安全帽
        return `<path d="M35 28 C37 13 83 13 85 28 Z" fill="#F2B705" stroke="#B58300" stroke-width="1.8"/>
          <rect x="31" y="26" width="58" height="6" rx="3" fill="#FFD13B" stroke="#B58300" stroke-width="1.5"/>
          <rect x="57" y="13" width="6" height="14" rx="2" fill="#FFE27A"/>
          <path d="M34 55 L42 55 L41 96 L31 91 Z" fill="#3B6FB6" stroke="#274B7D" stroke-width="1.5"/>
          <path d="M86 55 L78 55 L79 96 L89 91 Z" fill="#3B6FB6" stroke="#274B7D" stroke-width="1.5"/>
          <circle cx="38" cy="64" r="2.6" fill="#F4C84A" stroke="#274B7D" stroke-width="1"/>
          <circle cx="82" cy="64" r="2.6" fill="#F4C84A" stroke="#274B7D" stroke-width="1"/>`;
      case 'cloud':
        // 宇航服肩章与头盔光环（正面全开不遮肚子）
        return `<circle cx="60" cy="40" r="30" fill="none" stroke="#DCE5F2" stroke-width="3.5" opacity="0.88"/>
          <path d="M27 59 C33 54 39 58 39 67 L35 90 L26 84 Z" fill="#EDF1F7" stroke="#9AA8BD" stroke-width="1.5"/>
          <path d="M93 59 C87 54 81 58 81 67 L85 90 L94 84 Z" fill="#EDF1F7" stroke="#9AA8BD" stroke-width="1.5"/>
          <rect x="29" y="68" width="6" height="4" rx="1.5" fill="#0A84FF"/>
          <rect x="85" y="68" width="6" height="4" rx="1.5" fill="#34C759"/>`;
      case 'screen':
        // 侦探风衣（敞开翻领）+ 猎鹿帽
        return `<path d="M36 27 Q60 11 84 27 Z" fill="#9E7E57" stroke="#685035" stroke-width="1.6"/>
          <rect x="31" y="25" width="58" height="5" rx="2.5" fill="#B59369" stroke="#685035" stroke-width="1.4"/>
          <path d="M34 55 L45 58 L39 74 L43 96 L28 90 Z" fill="#C2A378" stroke="#685035" stroke-width="1.5"/>
          <path d="M86 55 L75 58 L81 74 L77 96 L92 90 Z" fill="#C2A378" stroke="#685035" stroke-width="1.5"/>`;
      case 'alerts':
        // 消防服（敞开反光衣襟）+ 消防头盔
        return `<path d="M34 27 C38 11 82 11 86 27 L91 31 L29 31 Z" fill="#D93B30" stroke="#8C1E17" stroke-width="1.6"/>
          <rect x="52" y="16" width="16" height="10" rx="3" fill="#FFD13B" stroke="#8C1E17" stroke-width="1.2"/>
          <path d="M33 55 L43 56 L40 96 L28 90 Z" fill="#C9382E" stroke="#7A1C16" stroke-width="1.5"/>
          <path d="M87 55 L77 56 L80 96 L92 90 Z" fill="#C9382E" stroke="#7A1C16" stroke-width="1.5"/>
          <rect x="30" y="76" width="10" height="4" rx="1" fill="#F8E24B"/>
          <rect x="80" y="76" width="10" height="4" rx="1" fill="#F8E24B"/>`;
      case 'settings':
        // 睡衣翻领与袖边（敞开不遮肚子）
        return `<path d="M36 53 L46 58 L41 96 L29 90 Z" fill="#8FB0D9" stroke="#57749C" stroke-width="1.5"/>
          <path d="M84 53 L74 58 L79 96 L91 90 Z" fill="#8FB0D9" stroke="#57749C" stroke-width="1.5"/>
          <line x1="33" y1="68" x2="41" y2="68" stroke="#EAF2FF" stroke-width="2"/>
          <line x1="79" y1="68" x2="87" y2="68" stroke="#EAF2FF" stroke-width="2"/>`;
      case 'celebrate':
        // 西装（敞开不遮肚子）+ 墨镜 + 金链子
        return `<path d="M32 54 L44 57 L40 97 L27 91 Z" fill="#2A2D36" stroke="#14161B" stroke-width="1.5"/>
          <path d="M88 54 L76 57 L80 97 L93 91 Z" fill="#2A2D36" stroke="#14161B" stroke-width="1.5"/>
          <path d="M46 53 Q60 66 74 53" fill="none" stroke="#F4C22C" stroke-width="3" stroke-linecap="round"/>
          <rect x="39" y="34" width="18" height="10" rx="3" fill="#171A21" stroke="#000" stroke-width="1.2"/>
          <rect x="63" y="34" width="18" height="10" rx="3" fill="#171A21" stroke="#000" stroke-width="1.2"/>
          <line x1="57" y1="38" x2="63" y2="38" stroke="#171A21" stroke-width="2"/>
          <line x1="42" y1="36" x2="48" y2="41" stroke="#FFF" stroke-width="1.2" opacity="0.55"/>
          <line x1="66" y1="36" x2="72" y2="41" stroke="#FFF" stroke-width="1.2" opacity="0.55"/>`;
      case 'night':
        // 星星睡袍（敞开不遮肚子）+ 尖睡帽
        return `<path d="M38 26 C44 10 68 8 83 24 L95 16 L84 29 Z" fill="#323F6E" stroke="#1D2647" stroke-width="1.5"/>
          <circle cx="95" cy="16" r="4" fill="#FFE07D"/>
          <path d="M31 54 L43 58 L39 97 L26 91 Z" fill="#323F6E" stroke="#1D2647" stroke-width="1.5"/>
          <path d="M89 54 L77 58 L81 97 L94 91 Z" fill="#323F6E" stroke="#1D2647" stroke-width="1.5"/>
          <circle cx="35" cy="70" r="1.8" fill="#FFE07D"/>
          <circle cx="85" cy="75" r="1.8" fill="#FFE07D"/>
          <circle cx="34" cy="84" r="1.5" fill="#FFE07D"/>`;
      default:
        return '';
    }
  }

  function eyesLayerSvg(outfit) {
    // 标志性绿色眼睛 + 轻柔微笑
    const smile = `<path d="M54 47 Q60 51 66 47" fill="none" stroke="#8C6214" stroke-width="1.8" stroke-linecap="round"/>`;
    if (outfit === 'celebrate') {
      return smile; // 墨镜已覆盖眼眶
    }
    return `<g class="mascot-eyes">
      <circle cx="48" cy="39" r="5.2" fill="#4E9F50" stroke="#2D662F" stroke-width="1.4"/>
      <circle cx="72" cy="39" r="5.2" fill="#4E9F50" stroke="#2D662F" stroke-width="1.4"/>
      <circle cx="46.4" cy="37.4" r="1.7" fill="#FFFFFF"/>
      <circle cx="70.4" cy="37.4" r="1.7" fill="#FFFFFF"/>
    </g>${smile}`;
  }

  function handsLayerSvg() {
    return `<ellipse class="mascot-hand-l" cx="24" cy="70" rx="7" ry="5.5" fill="#F4C84A" stroke="#C29124" stroke-width="1.6"/>
      <ellipse class="mascot-hand-r" cx="96" cy="70" rx="7" ry="5.5" fill="#F4C84A" stroke="#C29124" stroke-width="1.6"/>`;
  }

  function propLayerSvg(outfit) {
    switch (outfit) {
      case 'home':
        // 手拿清单
        return `<g transform="translate(88,58)">
          <rect x="0" y="0" width="20" height="26" rx="3" fill="#FFFDF7" stroke="#8A7650" stroke-width="1.4"/>
          <rect x="5" y="-3" width="10" height="5" rx="1.5" fill="#7A8450"/>
          <line x1="4" y1="8" x2="15" y2="8" stroke="#5E6E46" stroke-width="1.8"/>
          <line x1="4" y1="14" x2="16" y2="14" stroke="#B8A98A" stroke-width="1.6"/>
          <line x1="4" y1="20" x2="13" y2="20" stroke="#B8A98A" stroke-width="1.6"/>
        </g>`;
      case 'screen':
        // 放大镜 + 小屏幕
        return `<g class="mascot-prop-screen">
          <rect x="6" y="64" width="22" height="16" rx="2.5" fill="#1F2937" stroke="#64748B" stroke-width="1.4"/>
          <rect x="9" y="67" width="16" height="10" rx="1" fill="#38BDF8" opacity="0.65"/>
          <circle cx="97" cy="64" r="8" fill="#E0F2FE" fill-opacity="0.7" stroke="#6B4F35" stroke-width="2.4"/>
          <line x1="103" y1="70" x2="110" y2="79" stroke="#6B4F35" stroke-width="3" stroke-linecap="round"/>
        </g>`;
      case 'alerts':
        // 小喇叭（告警时抖一下）
        return `<g class="mascot-megaphone" transform="translate(88,56)">
          <path d="M2 12 L16 4 L16 22 L2 14 Z" fill="#FF9F0A" stroke="#9C5700" stroke-width="1.5" stroke-linejoin="round"/>
          <rect x="-1" y="10" width="4" height="6" rx="1" fill="#D93B30"/>
          <rect x="16" y="3" width="4" height="20" rx="2" fill="#FFD13B" stroke="#9C5700" stroke-width="1.2"/>
        </g>`;
      case 'settings':
        // 抱小枕头
        return `<g transform="translate(84,64)">
          <rect x="0" y="0" width="24" height="18" rx="6" fill="#F2E9FF" stroke="#A18EC4" stroke-width="1.5"/>
          <line x1="6" y1="9" x2="18" y2="9" stroke="#C6B5E3" stroke-width="1.5" stroke-linecap="round"/>
        </g>`;
      case 'celebrate':
        // 金色闪光
        return `<g fill="#FFD13B">
          <path d="M18 22 l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/>
          <path d="M102 28 l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5z"/>
        </g>`;
      default:
        return '';
    }
  }

  function renderSvgLayers(outfit) {
    return `
      <g id="mascotLayerBack">${backLayerSvg(outfit)}</g>
      <g id="mascotLayerFeet">${feetLayerSvg(outfit)}</g>
      <g id="mascotLayerBody">${bodyLayerSvg()}</g>
      <g id="mascotLayerBelly">${bellyLayerSvg()}</g>
      <g id="mascotLayerOutfit">${outfitLayerSvg(outfit)}</g>
      <g id="mascotLayerEyes">${eyesLayerSvg(outfit)}</g>
      <g id="mascotLayerHands">${handsLayerSvg()}</g>
      <g id="mascotLayerProp">${propLayerSvg(outfit)}</g>
    `;
  }

  // ---- 控制器 ----

  const state = {
    prefs: loadPrefs(),
    page: 'home',
    currentOutfit: 'home',
    activeOutfit: 'home',
    status: { tone: 'idle', label: '待机', count: 0, page: 'home' },
    lastStatusKey: '',
    celebrating: false,
    napping: false,
    mounted: false
  };

  let rootEl = null;
  let svgEl = null;
  let capsuleEl = null;
  let napBadgeEl = null;
  let turnTimer = null;
  let celebrateTimer = null;
  let actionTimer = null;
  let capsuleTimer = null;
  let idleTimer = null;
  let boundActivity = false;

  function resolveDesiredOutfit() {
    if (state.celebrating) return 'celebrate';
    if (state.prefs.autoNightRobe && (isEffectiveDark() || isNightClock())) return 'night';
    return mapPageToOutfit(state.page);
  }

  function applyOutfitInstant(outfit) {
    state.activeOutfit = outfit;
    if (svgEl) {
      svgEl.innerHTML = renderSvgLayers(outfit);
      svgEl.dataset.outfit = outfit;
    }
    if (rootEl) {
      rootEl.dataset.outfit = outfit;
      rootEl.setAttribute('aria-label', `奶蛙小伙伴 · ${OUTFIT_LABELS[outfit] || outfit}`);
    }
  }

  function swapOutfitWithTurn(nextOutfit) {
    if (!rootEl || !svgEl) return;
    if (state.activeOutfit === nextOutfit) return;
    if (turnTimer) clearTimeout(turnTimer);
    rootEl.classList.remove('mascot-turning');
    void rootEl.offsetWidth;
    rootEl.classList.add('mascot-turning');
    turnTimer = setTimeout(() => {
      turnTimer = null;
      applyOutfitInstant(nextOutfit);
    }, TURN_HALF_MS);
  }

  function triggerOneShot(cls, durationMs) {
    if (!rootEl) return;
    if (actionTimer) clearTimeout(actionTimer);
    rootEl.classList.remove('mascot-act-glance', 'mascot-act-celebrate', 'mascot-act-alert');
    void rootEl.offsetWidth;
    rootEl.classList.add(cls);
    actionTimer = setTimeout(() => {
      actionTimer = null;
      if (rootEl) rootEl.classList.remove(cls);
    }, Math.min(1000, Number(durationMs) || ACTION_MS));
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

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
    [turnTimer, celebrateTimer, actionTimer, capsuleTimer, idleTimer].forEach(t => {
      if (t) clearTimeout(t);
    });
    turnTimer = celebrateTimer = actionTimer = capsuleTimer = idleTimer = null;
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
      triggerOneShot('mascot-act-glance', 700);
    });

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 120 120');
    svg.setAttribute('class', 'mascot-svg');
    svg.setAttribute('aria-hidden', 'true');
    btn.appendChild(svg);

    wrap.appendChild(cap);
    wrap.appendChild(nap);
    wrap.appendChild(btn);
    document.body.appendChild(wrap);

    rootEl = wrap;
    svgEl = svg;
    capsuleEl = cap;
    napBadgeEl = nap;
    state.mounted = true;

    applyOutfitInstant(resolveDesiredOutfit());
    renderCapsule(false);
    bindActivityListeners();
    onUserActivity();
  }

  function unmount() {
    clearAllTimers();
    unbindActivityListeners();
    if (rootEl && rootEl.parentNode) {
      rootEl.parentNode.removeChild(rootEl);
    }
    rootEl = null;
    svgEl = null;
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
        triggerOneShot('mascot-act-alert', 850);
      } else {
        triggerOneShot('mascot-act-glance', 650);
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
    triggerOneShot('mascot-act-celebrate', 900);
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
    triggerOneShot('mascot-act-alert', 850);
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
    SIZE_PX,
    init,
    mount,
    unmount,
    setPage,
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

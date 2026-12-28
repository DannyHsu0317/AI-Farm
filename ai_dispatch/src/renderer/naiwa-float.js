// 奶蛙桌面悬浮窗渲染逻辑（无表情系统，平时静止托肚子，事件才动）
'use strict';

(function () {
  const root = document.getElementById('floatRoot');
  const stage = document.getElementById('floatStage');
  const img = document.getElementById('naiwaImg');
  const bubble = document.getElementById('floatBubble');

  let curSrc = '';
  let bubbleTimer = null;
  let actTimer = null;
  let turnSwapTimer = null;
  let dragging = false;

  const SIZE_FIG = { sm: 92, md: 116, lg: 140 };
  const SIDE_ASSET = 'assets/naiwa/mascot/base_side.webp';

  function showBubble(text, tone, holdMs) {
    if (bubbleTimer) { clearTimeout(bubbleTimer); bubbleTimer = null; }
    const msg = String(text || '').trim();
    if (!msg) {
      bubble.classList.add('hidden');
      return;
    }
    bubble.textContent = msg;
    bubble.dataset.tone = tone || 'idle';
    bubble.classList.remove('hidden');
    if (holdMs && holdMs > 0) {
      bubbleTimer = setTimeout(() => {
        bubble.classList.add('hidden');
        bubbleTimer = null;
      }, holdMs);
    }
  }

  function playAction(cls, durationMs) {
    if (actTimer) { clearTimeout(actTimer); actTimer = null; }
    root.classList.remove('act-alert', 'act-celebrate', 'act-turn');
    void root.offsetWidth;
    root.classList.add(cls);
    actTimer = setTimeout(() => {
      root.classList.remove(cls);
      actTimer = null;
    }, durationMs);
  }

  function applyState(st) {
    if (!st || typeof st !== 'object') return;
    document.body.classList.toggle('dark', st.dark === true);
    root.classList.toggle('is-hovered', st.hovered === true);

    const fig = SIZE_FIG[st.size] || SIZE_FIG.md;
    root.style.setProperty('--fig', fig + 'px');
    img.style.width = fig + 'px';
    img.style.height = fig + 'px';

    const pres = st.presentation || {};
    root.classList.remove('edge-open', 'edge-left-peek', 'edge-right-peek', 'edge-top-hang', 'edge-bottom-peek');
    root.classList.add(pres.className || 'edge-open');

    const desiredSrc = pres.overrideSrc || st.src || 'assets/naiwa/mascot/base.webp';
    if (desiredSrc && desiredSrc !== curSrc) {
      if (turnSwapTimer) { clearTimeout(turnSwapTimer); turnSwapTimer = null; }
      const shouldTurnFlash = st.animateTurn === true && !pres.retracted && curSrc !== '';
      curSrc = desiredSrc;
      if (shouldTurnFlash) {
        img.setAttribute('src', SIDE_ASSET);
        playAction('act-turn', 380);
        turnSwapTimer = setTimeout(() => {
          turnSwapTimer = null;
          if (curSrc === desiredSrc) img.setAttribute('src', desiredSrc);
        }, 180);
      } else {
        img.setAttribute('src', desiredSrc);
      }
    }

    if (st.action === 'alert') {
      playAction('act-alert', 680);
    } else if (st.action === 'celebrate') {
      playAction('act-celebrate', 840);
    }

    if (pres.retracted) {
      showBubble('', 'idle', 0);
    } else if (st.bubbleText) {
      showBubble(st.bubbleText, st.bubbleTone || st.tone || 'idle', st.bubbleHoldMs || 0);
    } else if (st.tone && st.tone !== 'idle') {
      showBubble(st.statusLabel || st.poseLabel || '', st.tone, 0);
    } else {
      showBubble('', 'idle', 0);
    }
  }

  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    dragging = true;
    try { stage.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    window.naiwaFloat.pointerDown(e.screenX, e.screenY);
  });

  window.addEventListener('pointermove', e => {
    if (!dragging) return;
    window.naiwaFloat.pointerMove(e.screenX, e.screenY);
  });

  window.addEventListener('pointerup', e => {
    if (!dragging) return;
    dragging = false;
    window.naiwaFloat.pointerUp(e.screenX, e.screenY);
  });

  stage.addEventListener('contextmenu', e => {
    e.preventDefault();
    window.naiwaFloat.contextMenu();
  });

  document.addEventListener('mouseenter', () => window.naiwaFloat.hover(true));
  document.addEventListener('mouseleave', () => window.naiwaFloat.hover(false));

  window.naiwaFloat.onState(applyState);
  window.naiwaFloat.getState().then(res => {
    if (res && res.ok && res.state) applyState(res.state);
  }).catch(() => {});
})();

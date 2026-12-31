'use strict';

// AI Farm V2.1 PR #86 桌面弹窗焦点管理与键盘交互回归测试（Electron CDP 19230）
// 使用真实 CDP Input.dispatchKeyEvent 验证：
//   1. 弹窗打开后焦点进入内部，背景容器置为 inert
//   2. Tab 循环不跳出弹窗（末项 -> 首项）
//   3. Shift+Tab 循环不跳出弹窗（首项 -> 末项）
//   4. Escape 关闭非阻塞弹窗并恢复触发元素焦点
//   5. 高风险弹窗（含 deleteProviderConfirm）默认聚焦「取消」，Enter 不误触发删除
//   6. 阻塞弹窗忽略 Escape，仅显式关闭

const { getTargets } = require('./cdp.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(JSON.stringify(m.error)));
        else resolve(m.result);
      }
    };
  }
  async connect() { await this.ready; }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evalJS(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (r.exceptionDetails) {
      throw new Error(JSON.stringify(r.exceptionDetails));
    }
    return r.result ? r.result.value : undefined;
  }
  async pressKey({ key, code, keyCode, shift = false, text }) {
    const modifiers = shift ? 8 : 0;
    const base = {
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers
    };
    await this.send('Input.dispatchKeyEvent', Object.assign({
      type: text ? 'keyDown' : 'rawKeyDown'
    }, base, text ? { text, unmodifiedText: text } : {}));
    await sleep(30);
    await this.send('Input.dispatchKeyEvent', Object.assign({
      type: 'keyUp'
    }, base));
    await sleep(80);
  }
  close() {
    try { this.ws.close(); } catch (_) {}
  }
}

async function main() {
  let pass = 0;
  let fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) {
      pass += 1;
      console.log('  [PASS] ' + name);
    } else {
      fail += 1;
      console.error('  [FAIL] ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''));
    }
  };

  const targets = await getTargets();
  const page = targets.find(t => t.type === 'page' && t.url.includes('index.html')) || targets.find(t => t.type === 'page');
  if (!page) throw new Error('No Electron page target found on CDP 19230');

  const cdp = new CdpSession(page.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.bringToFront').catch(() => {});

  // 回到首页并关闭任何残留弹窗
  await cdp.evalJS(`(function(){
    if (typeof closeModal === 'function' && document.getElementById('modalMask').classList.contains('show')) closeModal();
    var home = document.querySelector('.nav-item[data-page="home"]');
    if (home) home.click();
  })()`);
  await sleep(350);

  console.log('\n--- 1. 普通弹窗（#btnNewTask）：焦点进入、inert、ARIA 属性 ---');
  await cdp.evalJS(`(function(){
    var b = document.getElementById('btnNewTask');
    b.focus();
    b.click();
  })()`);
  await sleep(250);

  const openInfo = await cdp.evalJS(`(function(){
    var mask = document.getElementById('modalMask');
    var dlg = document.getElementById('modalDialog');
    var app = document.querySelector('.app');
    var topbar = document.getElementById('appTopbar');
    var active = document.activeElement;
    var fList = getModalFocusables(dlg).map(function(el){ return el.id || el.tagName + ':' + (el.textContent||'').trim().slice(0,12); });
    return {
      isOpen: mask.classList.contains('show'),
      role: dlg.getAttribute('role'),
      ariaModal: dlg.getAttribute('aria-modal'),
      ariaHiddenMask: mask.getAttribute('aria-hidden'),
      appInert: Boolean(app && app.inert),
      topbarInert: Boolean(topbar && topbar.inert),
      activeId: active ? active.id : '',
      activeInDialog: dlg.contains(active),
      focusCount: fList.length,
      firstId: fList[0] || '',
      lastId: fList[fList.length - 1] || '',
      fList: fList
    };
  })()`);
  ok('弹窗打开且具备 role="dialog" / aria-modal="true" / aria-hidden="false"',
    openInfo.isOpen && openInfo.role === 'dialog' && openInfo.ariaModal === 'true' && openInfo.ariaHiddenMask === 'false', openInfo);
  ok('弹窗打开后背景 .app 与 #appTopbar 置为 inert',
    openInfo.appInert && openInfo.topbarInert, openInfo);
  ok('弹窗打开后焦点进入 #modalDialog 内部（首表单控件）',
    openInfo.activeInDialog && openInfo.focusCount >= 3, openInfo);

  console.log('\n--- 2. Tab / Shift+Tab 焦点陷阱 ---');
  let escaped = false;
  const visited = [];
  for (let i = 0; i < openInfo.focusCount + 3; i++) {
    await cdp.pressKey({ key: 'Tab', code: 'Tab', keyCode: 9 });
    const st = await cdp.evalJS(`(function(){
      var dlg = document.getElementById('modalDialog');
      var a = document.activeElement;
      return { inDialog: dlg.contains(a), id: a ? (a.id || a.tagName) : '' };
    })()`);
    visited.push(st.id);
    if (!st.inDialog) escaped = true;
  }
  ok('连续 Tab (' + (openInfo.focusCount + 3) + ' 次) 始终留在弹窗内部且完成循环',
    !escaped && visited.includes(openInfo.lastId) && visited.includes(openInfo.firstId), { visited, openInfo });

  // 显式聚焦首项后按 Shift+Tab，验证绕回末项
  await cdp.evalJS(`(function(){
    var f = getModalFocusables(document.getElementById('modalDialog'));
    if (f.length) f[0].focus();
  })()`);
  await cdp.pressKey({ key: 'Tab', code: 'Tab', keyCode: 9, shift: true });
  const shiftBack = await cdp.evalJS(`(function(){
    var dlg = document.getElementById('modalDialog');
    var a = document.activeElement;
    var f = getModalFocusables(dlg);
    return {
      inDialog: dlg.contains(a),
      wrappedToLast: a === f[f.length - 1],
      activeId: a ? a.id : '',
      lastId: f[f.length - 1] ? f[f.length - 1].id : ''
    };
  })()`);
  ok('首项按 Shift+Tab 循环跳至弹窗末项（不跳出至背景）',
    shiftBack.inDialog && shiftBack.wrappedToLast, shiftBack);

  console.log('\n--- 3. Escape 关闭非阻塞弹窗并恢复触发焦点 ---');
  await cdp.pressKey({ key: 'Escape', code: 'Escape', keyCode: 27 });
  await sleep(180);
  const afterEsc = await cdp.evalJS(`(function(){
    var mask = document.getElementById('modalMask');
    var app = document.querySelector('.app');
    return {
      isOpen: mask.classList.contains('show'),
      ariaHiddenMask: mask.getAttribute('aria-hidden'),
      appInert: Boolean(app && app.inert),
      activeId: document.activeElement ? document.activeElement.id : ''
    };
  })()`);
  ok('Escape 关闭非阻塞弹窗、解除 inert 并恢复焦点到 #btnNewTask',
    !afterEsc.isOpen && afterEsc.ariaHiddenMask === 'true' && !afterEsc.appInert && afterEsc.activeId === 'btnNewTask',
    afterEsc);

  console.log('\n--- 4. 高风险操作弹窗：默认聚焦取消且 Enter 不误触发危险操作 ---');
  await cdp.evalJS(`(function(){
    window.__hrFired = false;
    var trig = document.getElementById('btnNewTask');
    trig.focus();
    showModal(
      '删除测试服务商 · Mock',
      '<div class="note">高风险确认测试</div><label class="field">确认备注</label><input type="text" id="hrInput" value="abc">',
      '确认删除',
      function(){ window.__hrFired = true; return true; },
      null,
      { highRisk: true }
    );
  })()`);
  await sleep(180);
  const hrOpen = await cdp.evalJS(`(function(){
    var dlg = document.getElementById('modalDialog');
    return {
      highRiskAttr: dlg.getAttribute('data-high-risk'),
      activeId: document.activeElement ? document.activeElement.id : ''
    };
  })()`);
  ok('高风险弹窗标记 data-high-risk="true" 且默认聚焦 #mCancel（绝不聚焦 #mOk）',
    hrOpen.highRiskAttr === 'true' && hrOpen.activeId === 'mCancel', hrOpen);

  // 将焦点移到输入框并按 Enter，验证被拦截，未触发删除且弹窗仍开启
  await cdp.evalJS(`document.getElementById('hrInput').focus()`);
  await cdp.pressKey({ key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' });
  await sleep(180);
  const hrInputEnter = await cdp.evalJS(`({
    fired: Boolean(window.__hrFired),
    isOpen: document.getElementById('modalMask').classList.contains('show')
  })`);
  ok('高风险弹窗输入框内按 Enter 被拦截（未执行删除、未自动关闭）',
    hrInputEnter.fired === false && hrInputEnter.isOpen === true, hrInputEnter);

  // 聚焦 #mCancel（默认打开位置）并按 Enter，验证安全取消并恢复焦点
  await cdp.evalJS(`document.getElementById('mCancel').focus()`);
  await cdp.pressKey({ key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' });
  await sleep(180);
  const hrCancelEnter = await cdp.evalJS(`({
    fired: Boolean(window.__hrFired),
    isOpen: document.getElementById('modalMask').classList.contains('show'),
    activeId: document.activeElement ? document.activeElement.id : ''
  })`);
  ok('高风险弹窗默认位置按 Enter 安全取消、未触发危险动作并恢复焦点',
    hrCancelEnter.fired === false && hrCancelEnter.isOpen === false && hrCancelEnter.activeId === 'btnNewTask',
    hrCancelEnter);

  // 生产 deleteProviderConfirm 路径检查（不触发 IPC）
  await cdp.evalJS(`(function(){
    var trig = document.getElementById('btnToggleRightPanel');
    trig.focus();
    deleteProviderConfirm('__modal_test_only__', '仅聚焦测试');
  })()`);
  await sleep(160);
  const delProvState = await cdp.evalJS(`({
    highRiskAttr: document.getElementById('modalDialog').getAttribute('data-high-risk'),
    activeId: document.activeElement ? document.activeElement.id : ''
  })`);
  ok('生产 deleteProviderConfirm 弹窗默认聚焦 #mCancel',
    delProvState.highRiskAttr === 'true' && delProvState.activeId === 'mCancel', delProvState);
  await cdp.pressKey({ key: 'Escape', code: 'Escape', keyCode: 27 });
  await sleep(150);
  const afterDelEsc = await cdp.evalJS(`({
    isOpen: document.getElementById('modalMask').classList.contains('show'),
    activeId: document.activeElement ? document.activeElement.id : ''
  })`);
  ok('生产 deleteProviderConfirm 按 Escape 安全关闭并恢复焦点到触发按钮',
    !afterDelEsc.isOpen && afterDelEsc.activeId === 'btnToggleRightPanel', afterDelEsc);

  console.log('\n--- 5. 阻塞弹窗忽略 Escape，仅显式关闭 ---');
  await cdp.evalJS(`(function(){
    document.getElementById('btnNewTask').focus();
    showModal('阻塞测试弹窗', '<div class="hint">不可用 Esc 关闭</div>', '知道了', null, null, { blocking: true });
  })()`);
  await sleep(160);
  await cdp.pressKey({ key: 'Escape', code: 'Escape', keyCode: 27 });
  await sleep(160);
  const blkEsc = await cdp.evalJS(`({
    isOpen: document.getElementById('modalMask').classList.contains('show'),
    blockingAttr: document.getElementById('modalDialog').getAttribute('data-blocking')
  })`);
  ok('阻塞弹窗忽略 Escape 保持开启', blkEsc.isOpen && blkEsc.blockingAttr === 'true', blkEsc);

  await cdp.evalJS(`document.getElementById('mCancel').click()`);
  await sleep(150);
  const blkClosed = await cdp.evalJS(`({
    isOpen: document.getElementById('modalMask').classList.contains('show'),
    activeId: document.activeElement ? document.activeElement.id : ''
  })`);
  ok('阻塞弹窗点击取消后关闭并恢复焦点', !blkClosed.isOpen && blkClosed.activeId === 'btnNewTask', blkClosed);

  cdp.close();
  console.log(`\n弹窗焦点与键盘交互: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('ERR', err && err.message ? err.message : err);
  process.exit(1);
});

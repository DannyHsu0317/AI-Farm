// 渲染进程主逻辑：状态管理、页面调度、事件绑定、主题与计时
'use strict';

let DATA = {
  members: [], adapters: [], models: null, modelsLoaded: false,
  cloudConfig: null, cloudStatus: null, cloudScreen: null, cloudExecutor: null, cloudLoaded: false,
  projects: { projects: [] }, history: [], agents: {}, workflow: [],
  mcp: { capabilities: [] }, currentProjectId: null
};
let cloudAutoTimer = null;
let page = 'home';
const openDetails = new Set();
window.wbMember = '';
const $ = id => document.getElementById(id);

// ---------- 轻提示 ----------
let toastTimer = null;
function toast(msg) {
  const el = $('sideStatus');
  if (!el) return;
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = '就绪 · 本地运行'; }, 2800);
}

function isCloudLikePage(p) {
  return p === 'cloud' || p === 'screen' || p === 'alerts';
}

function isCloudTaskDialogOpen() {
  return $('cloudTaskDetailDialog')?.open || $('cloudConfirmDialog')?.open;
}

let lastAlertCountForMascot = 0;
let lastTopbarSnapshot = null;

function applyTopbarSnapshot(snap) {
  if (!snap) return;
  lastTopbarSnapshot = snap;
  // 本地执行器独立信号
  const gsExec = $('gsExecutor');
  if (gsExec && snap.localSignal) {
    gsExec.innerHTML = `<span class="status-dot ${escAttr(snap.localSignal.tone)}" aria-hidden="true"></span><span>${esc(snap.localSignal.label)}</span>`;
    gsExec.classList.toggle('pill-elevated', snap.localSignal.tone === 'yellow' || snap.localSignal.tone === 'red');
  }
  // 云端独立信号
  const gsCloud = $('gsCloud');
  if (gsCloud && snap.cloudSignal) {
    gsCloud.innerHTML = `<span class="status-dot ${escAttr(snap.cloudSignal.tone)}" aria-hidden="true"></span><span>${esc(snap.cloudSignal.label)}</span>`;
    gsCloud.classList.toggle('pill-elevated', snap.cloudSignal.tone === 'yellow' || snap.cloudSignal.tone === 'red');
  }
  // 顶栏异常优先摘要按钮 & 抽屉
  const excBtn = $('topbarExceptionBtn');
  if (excBtn) {
    const btnTone = snap.mode === 'healthy' ? 'green' : (snap.topItem && snap.topItem.priority <= 30 ? 'red' : 'yellow');
    excBtn.innerHTML = `<span class="status-dot ${btnTone}" aria-hidden="true"></span><span>${esc(snap.summaryText)}</span>`;
    excBtn.classList.toggle('pill-elevated', snap.mode === 'alert');
    excBtn.classList.toggle('exc-has-alert', snap.mode === 'alert');
    renderExceptionDrawer(snap);
  }
}

const topbarEngine = (typeof window !== 'undefined' && window.TopbarEngine && typeof window.TopbarEngine.createTopbarExceptionEngine === 'function')
  ? window.TopbarEngine.createTopbarExceptionEngine({ debounceMs: 6000, onFlush: snap => applyTopbarSnapshot(snap) })
  : null;

function escAttr(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderExceptionDrawer(snap) {
  const listEl = $('topbarExceptionList');
  if (!listEl) return;
  const items = (snap && Array.isArray(snap.items)) ? snap.items : [];
  if (!items.length) {
    listEl.innerHTML = '<div class="hint">当前无未处理异常。</div>';
    return;
  }
  const sourceLabel = {
    'local-executor': '本地执行器',
    'cloud': '云端',
    'model': '模型通道',
    'member': '成员'
  };
  const prioLabel = p => p <= 10 ? 'P0 崩溃/断连' : (p <= 20 ? 'P1 画面/待确认' : (p <= 30 ? 'P2 FAIL' : 'P3 阻断'));
  listEl.innerHTML = items.map(it => {
    const tone = it.priority <= 10 ? 'red' : (it.priority <= 20 ? 'orange' : (it.priority <= 30 ? 'red' : 'yellow'));
    const countTag = it.count > 1 ? `<span class="tag gray">×${esc(it.count)}</span>` : '';
    const disKey = it.fingerprint || it.id;
    return `<div class="exc-row" data-exc-id="${escAttr(it.id)}" data-exc-fp="${escAttr(disKey)}">` +
      `<span class="tag ${tone} exc-prio">${esc(prioLabel(it.priority))}</span>` +
      `<span class="tag gray">${esc(sourceLabel[it.source] || it.source || '系统')}</span>` +
      countTag +
      `<div class="exc-row-main"><div class="exc-row-title">${esc(it.title)}</div><div class="hint">${esc(it.detail || '')}</div></div>` +
      `<div class="exc-row-ops">` +
      `<button type="button" class="btn sm ghost" data-exc-locate="${escAttr(it.locatePage || 'home')}">定位</button>` +
      `<button type="button" class="btn sm" data-exc-retry="${escAttr(it.retryAction || '')}" data-exc-id-ref="${escAttr(it.id)}">重试</button>` +
      (it.dismissible !== false ? `<button type="button" class="btn sm ghost" data-exc-dismiss="${escAttr(disKey)}" data-exc-alert="${escAttr(it.alertId || '')}" data-exc-alerts="${escAttr((it.alertIds || []).join(','))}">忽略</button>` : '') +
      `</div></div>`;
  }).join('');
}

function updateGlobalStatusBarAndBadges(opts) {
  const ts = tasks();
  const localRunning = ts.filter(t => t.status === '运行中').length;
  const localPending = ts.filter(t => t.status === '等待人工确认' || t.status === '等待交接').length;
  const localAwaitingReview = ts.filter(task => task.status === '等待人工确认').length;
  const st = DATA.cloudStatus || null;
  const ex = DATA.cloudExecutor || null;
  const cloudTasks = (st && st.tasks && Array.isArray(st.tasks.items)) ? st.tasks.items : [];
  const cloudApprovals = cloudTasks.filter(t => t && t.status === 'pending' && t.routing && t.routing.status === 'pending_approval').length;
  const cloudRunning = cloudTasks.filter(t => t && t.status === 'running').length;
  const totalRunning = localRunning + cloudRunning;
  const cloudReviews = cloudTasks.filter(t => t && t.status === 'done_unverified').length;
  const cloudPending = cloudApprovals + cloudReviews;
  const totalPending = localPending + cloudPending;

  const ignoredSet = typeof getAlertIgnoredSet === 'function' ? getAlertIgnoredSet() : new Set();
  const openAlertsAll = (st && st.alerts && Array.isArray(st.alerts.items)) ? st.alerts.items : [];
  const openAlerts = openAlertsAll.filter(a => a && !ignoredSet.has(a.id));
  const alertCount = openAlerts.length;
  const hasScreenAlert = openAlerts.some(a => a.kind === 'screen_stalled' || a.kind === 'screen_waiting_confirm');

  const pendBadge = $('navPendingBadge');
  if (pendBadge) {
    pendBadge.textContent = String(localAwaitingReview);
    pendBadge.style.display = localAwaitingReview > 0 ? 'inline-block' : 'none';
    pendBadge.setAttribute('aria-label', localAwaitingReview + ' 项本地待审核');
  }
  const cloudPendingBadge = $('navCloudPendingBadge');
  if (cloudPendingBadge) {
    cloudPendingBadge.textContent = String(cloudPending);
    cloudPendingBadge.style.display = cloudPending > 0 ? 'inline-block' : 'none';
    cloudPendingBadge.setAttribute('aria-label', cloudPending + ' 项可见云端任务待处理');
  }
  const alertBadge = $('navAlertBadge');
  if (alertBadge) {
    alertBadge.textContent = String(alertCount);
    alertBadge.style.display = alertCount > 0 ? 'inline-block' : 'none';
  }
  const cloudDot = $('navCloudDot');
  if (cloudDot) {
    const online = Boolean(st && st.health && st.health.ok);
    cloudDot.style.display = st ? 'inline-block' : 'none';
    cloudDot.classList.toggle('offline', !online);
  }
  const screenDot = $('navScreenDot');
  if (screenDot) {
    screenDot.style.display = hasScreenAlert ? 'inline-block' : 'none';
  }

  const snap = topbarEngine ? topbarEngine.evaluate({
    executor: ex,
    cloudConfig: DATA.cloudConfig || null,
    cloudStatus: st ? Object.assign({}, st, { alerts: Object.assign({}, st.alerts || {}, { items: openAlerts }) }) : null,
    providers: (DATA.providerPanel && Array.isArray(DATA.providerPanel.cards)) ? DATA.providerPanel.cards : [],
    members: Array.isArray(DATA.members) ? DATA.members : []
  }, { forceImmediate: Boolean(opts && opts.forceImmediate) }) : null;
  if (snap) applyTopbarSnapshot(snap);

  // 健康态收敛：计数为 0 时隐藏运行中/待确认胶囊，非 0 时自动显现
  const gsRun = $('gsRunning');
  if (gsRun) {
    gsRun.innerHTML = `<span class="status-dot ${localRunning > 0 ? 'blue' : 'gray'}" aria-hidden="true"></span><span>本地执行中：${localRunning}</span>`;
    gsRun.classList.toggle('pill-zero', localRunning === 0);
  }
  const gsPend = $('gsPending');
  if (gsPend) {
    gsPend.innerHTML = `<span class="status-dot ${localAwaitingReview > 0 ? 'amber' : 'gray'}" aria-hidden="true"></span><span>本地待审核：${localAwaitingReview}</span>`;
    gsPend.classList.toggle('pill-zero', localAwaitingReview === 0);
  }

  if (window.NaiwaMascot) {
    if (alertCount > 0 && alertCount > lastAlertCountForMascot) {
      window.NaiwaMascot.triggerAlert(openAlerts[0].kind === 'screen_stalled' ? '画面疑似卡死' : '新告警');
    } else if (alertCount > 0) {
      window.NaiwaMascot.updateStatus({ tone: 'alert', label: '告警', count: alertCount, page: 'alerts' });
    } else if (totalPending > 0) {
      window.NaiwaMascot.updateStatus({ tone: 'pending', label: '待确认', count: totalPending, page: 'home' });
    } else if (totalRunning > 0) {
      window.NaiwaMascot.updateStatus({ tone: 'running', label: '运行中', count: totalRunning, page: 'home' });
    } else {
      window.NaiwaMascot.updateStatus({ tone: 'idle', label: '待机', count: 0, page });
    }
  }
  lastAlertCountForMascot = alertCount;
}

// ---------- 渲染 ----------
function render() {
  const parentPage = NAV_PARENT[page];
  document.querySelectorAll('.nav-item').forEach(el => {
    const current = el.dataset.page === page;
    el.classList.toggle('active', current);
    el.classList.toggle('parent-active', el.dataset.page === parentPage);
    if (current) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-nav-section]').forEach(el => {
    el.hidden = el.dataset.navSection !== (parentPage || page);
  });
  $('crumb').textContent = parentPage ? TITLES[parentPage] + ' / ' + TITLES[page] : TITLES[page];
  const content = $('content');
  content.querySelectorAll('[data-remember-details]').forEach(details => {
    if (details.open) openDetails.add(details.id);
    else openDetails.delete(details.id);
  });
  content.innerHTML = (PAGES[page] || renderHome)();
  content.querySelectorAll('[data-remember-details]').forEach(details => {
    details.open = openDetails.has(details.id);
  });
  $('navTaskCount').textContent = tasks().length;
  $('navMemberCount').textContent = (DATA.members || []).length;
  const p = proj();
  $('sideProject').textContent = p ? p.name : '未选择项目';
  const metaEl = $('sideProjectMeta');
  if (metaEl) metaEl.textContent = p ? `${tasks().length} 项任务${p.archived ? ' · 已归档' : ''} ▾` : '点击新建/选择 ▾';
  const ct = $('cTitle');
  if (ct) ct.textContent = p ? p.name : 'AI 调度台';
  renderProjectDropdown();
  bindPage();
  renderCompact();
  updateGlobalStatusBarAndBadges();
  if (window.NaiwaMascot) window.NaiwaMascot.setPage(page);
  if (typeof renderRightInspector === 'function') renderRightInspector();
  // 设置页的外观分段按钮与实际主题保持一致
  document.querySelectorAll('[data-theme]').forEach(x =>
    x.classList.toggle('active', x.dataset.theme === themeOrder[themeIdx]));
  if (page === 'settings') loadSystemInfo();
}

/** 旧折叠小框已并入独立奶蛙悬浮窗（保留空函数兼容既有调用） */
function renderCompact() {
  const el = $('cList');
  if (!el) return;
  el.innerHTML = '';
}

// ---------- 事件绑定 ----------
function bindPage() {
  document.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    const n = b.dataset.mem, a = b.dataset.act;
    if (a === 'config') editMember(n);
    if (a === 'tasks') { page = 'dispatch'; render(); }
    if (a === 'openweb') openMemberWeb(n);
    if (a === 'toggle') toggleMember(n);
    if (a === 'delete') removeMember(n);
    if (a === 'result') showModal('结果 · ' + n, '<div class="workspace">' + esc(member(n).result || '—') + '</div>', '', null);
    if (a === 'log') showModal('日志 · ' + n, '<div class="workspace">' + esc(member(n).log || '—') + '</div>', '', null);
    if (a === 'history') showMemberHistory(n);
  }));

  document.querySelectorAll('[data-config]').forEach(b =>
    b.addEventListener('click', () => editMember(b.dataset.config)));

  document.querySelectorAll('[data-jump-page]').forEach(b =>
    b.addEventListener('click', () => {
      const target = b.dataset.jumpPage;
      if (target) { page = target; render(); }
    }));

  const homeView = $('homeTaskView');
  if (homeView) homeView.addEventListener('change', () => {
    window.homeTaskView = homeView.value;
    render();
    $('homeTaskView').focus();
  });

  document.querySelectorAll('[data-cloud-view]').forEach(button => {
    button.addEventListener('click', () => {
      window.cloudTaskView = button.dataset.cloudView;
      render();
      document.querySelector('[data-cloud-view][aria-pressed="true"]').focus();
    });
  });

  const btnAddMember = $('btnAddMember');
  if (btnAddMember) btnAddMember.addEventListener('click', () => editMember(''));

  const btnDispatchNew = $('btnDispatchNewTask');
  if (btnDispatchNew) btnDispatchNew.addEventListener('click', () => $('btnNewTask').click());
  const wsFilterSel = $('dispatchWorkspaceFilter');
  if (wsFilterSel) wsFilterSel.addEventListener('change', () => {
    window.dispatchWorkspaceFilter = wsFilterSel.value || 'all';
    render();
  });
  const btnAggregate = $('btnAggregateProject');
  if (btnAggregate) btnAggregate.addEventListener('click', aggregateProject);
  const btnRecommendAll = $('btnRecommendAll');
  if (btnRecommendAll) btnRecommendAll.addEventListener('click', () => wbAction('alloc', window.wbMember || ''));

  document.querySelectorAll('[data-split]').forEach(b =>
    b.addEventListener('click', () => splitTask(b.dataset.split)));
  document.querySelectorAll('[data-transfer]').forEach(b =>
    b.addEventListener('click', () => transferTask(b.dataset.transfer)));
  document.querySelectorAll('[data-retry]').forEach(b =>
    b.addEventListener('click', () => retryTask(b.dataset.retry)));
  document.querySelectorAll('[data-race]').forEach(b =>
    b.addEventListener('click', () => openRaceModal(b.dataset.race)));
  document.querySelectorAll('[data-annotate]').forEach(b =>
    b.addEventListener('click', () => openAnnotateModal(b.dataset.annotate)));

  const btnSaveScheduler = $('btnSaveScheduler');
  if (btnSaveScheduler) btnSaveScheduler.addEventListener('click', async () => {
    const r = await window.api.schedulerSave({
      coordinator: $('schCoordinator').value,
      parallelLimit: Number($('schParallelLimit').value) || 2,
      autoRecommend: $('schAutoRecommend').value === '1'
    });
    if (!r.ok) { toast(r.error || '保存失败'); return; }
    DATA.scheduler = r.settings;
    await reload();
    toast('调度配置已保存');
  });

  document.querySelectorAll('[data-dispatch]').forEach(b =>
    b.addEventListener('click', () => doHandoff(b.dataset.dispatch)));

  document.querySelectorAll('[data-dispatch-api]').forEach(b =>
    b.addEventListener('click', () => doApiDispatch(b.dataset.dispatchApi)));

  document.querySelectorAll('[data-review]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.v === '退回') {
      showModal('退回返工 · ' + b.dataset.review,
        '<div class="hint">退回原因会写入任务记录，并随下一轮交接提示词一起带给负责人。</div>' +
        '<label class="field">退回原因（验收缺口 / 返工要求）</label>' +
        '<textarea id="rvReason" rows="3" placeholder="例如：缺少依据版本与页码，需补充对应条款">请按验收标准补充依据后重新提交</textarea>',
        '确认退回', async () => {
          const r = await window.api.review(proj().id, b.dataset.review, '退回', $('rvReason').value.trim());
          if (!r.ok) { toast(r.error || '退回失败'); return false; }
          await reload();
          toast('已退回，等待返工');
          return true;
        }, null, { highRisk: true });
      return;
    }
    (async () => {
      const r = await window.api.review(proj().id, b.dataset.review, b.dataset.v);
      if (r.ok) {
        if (b.dataset.v === '已确认' && window.NaiwaMascot) window.NaiwaMascot.celebrate();
        await reload();
        toast('审核状态已更新：' + b.dataset.v);
      }
      else toast(r.error || '审核失败');
    })();
  }));

  document.querySelectorAll('[data-wf-action]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.task;
    const act = b.dataset.wfAction;
    if (act === 'handoff' || act === 'local' || act === 'api') {
      if (act === 'api') doApiDispatch(id);
      else doHandoff(id, act === 'local' ? '本地客户端执行' : '手动交接');
    } else if (act === 'review') {
      const nav = document.querySelector('.nav-item[data-page="review"]');
      if (nav) nav.click();
    } else if (act === 'retry') retryTask(id);
    else if (act === 'transfer') transferTask(id);
    else if (act === 'aggregate') aggregateProject();
  }));

  document.querySelectorAll('[data-folder]').forEach(b => b.addEventListener('click', async () => {
    const r = await window.api.openFolder(proj().id, b.dataset.folder);
    if (r.ok) toast('已打开 ' + r.dir);
    else toast(r.error || '打开失败');
  }));

  document.querySelectorAll('[data-select-project]').forEach(b => b.addEventListener('click', async () => {
    const r = await window.api.selectProject(b.dataset.selectProject);
    if (r.ok) { await reload(); toast('已切换到 ' + proj().name); }
  }));

  document.querySelectorAll('[data-theme]').forEach(b => b.addEventListener('click', () => {
    setTheme(b.dataset.theme);
  }));

  document.querySelectorAll('tbody tr[data-task]').forEach(tr => tr.addEventListener('click', () => {
    const t = findTask(tr.dataset.task);
    if (t) showModal(t.id + ' · ' + t.title, taskDetail(t), '', null);
  }));

  const btnMcpAdd = $('btnMcpAdd');
  if (btnMcpAdd) btnMcpAdd.addEventListener('click', showMcpRegister);
  const btnMcpReset = $('btnMcpReset');
  if (btnMcpReset) btnMcpReset.addEventListener('click', async () => {
    await window.api.resetMcp();
    await reload();
    toast('MCP 能力清单已恢复默认');
  });

  const btnExport = $('btnExportConfig');
  if (btnExport) btnExport.addEventListener('click', doExportConfig);
  const btnImport = $('btnImportConfig');
  if (btnImport) btnImport.addEventListener('click', doImportConfig);
  const btnBackup = $('btnBackup');
  if (btnBackup) btnBackup.addEventListener('click', doBackup);
  const btnResetM = $('btnResetMembers');
  if (btnResetM) btnResetM.addEventListener('click', async () => {
    const r = await window.api.resetMembers();
    await reload();
    toast('已恢复默认成员配置（' + (r.count || 0) + ' 名）');
  });
  const btnResetP = $('btnResetProjects');
  if (btnResetP) btnResetP.addEventListener('click', async () => {
    await window.api.resetProjects();
    await reload();
    toast('已恢复默认项目配置');
  });

  const btnProbe = $('btnProbe');
  if (btnProbe) btnProbe.addEventListener('click', async () => {
    toast('正在探测接入通道…');
    await window.api.probe();
    await reload();
    toast('探测完成');
  });

  const btnDetect = $('btnDetectClients');
  if (btnDetect) btnDetect.addEventListener('click', showDetectedClients);

  bindWorkbench();
  bindModels();
  bindCloud();
  const emptyNewBtn = $('btnEmptyNewProject');
  if (emptyNewBtn) emptyNewBtn.addEventListener('click', () => promptCreateProject());
  document.querySelectorAll('[data-proj-restore]').forEach(b => b.addEventListener('click', async () => {
    const r = await window.api.archiveProject({ projectId: b.dataset.projRestore, archived: false });
    if (!r.ok) { toast(r.error || '恢复失败'); return; }
    await reload();
    toast('已恢复项目');
  }));
  document.querySelectorAll('[data-proj-member-toggle]').forEach(b => b.addEventListener('click', async () => {
    const p = proj();
    if (!p) return;
    const en = b.dataset.enabled === '1';
    const r = await window.api.setProjectMemberEnabled({ projectId: p.id, member: b.dataset.projMemberToggle, enabled: en });
    if (!r.ok) { toast(r.error || '操作失败'); return; }
    await reload();
    toast((en ? '已在本项目启用 ' : '已在本项目停用 ') + b.dataset.projMemberToggle);
  }));
}

// ---------- 项目文件夹切换器 ----------

let showArchivedProjects = false;

function renderProjectDropdown() {
  const dd = $('projectDropdown');
  if (!dd) return;
  const all = (DATA.projects && Array.isArray(DATA.projects.projects)) ? DATA.projects.projects : [];
  const activeId = (proj() && proj().id) || null;
  const visible = showArchivedProjects ? all : all.filter(p => !p.archived);
  const archCount = all.filter(p => p.archived).length;
  const rows = visible.map(p => {
    const isCur = p.id === activeId;
    const cnt = Array.isArray(p.tasks) ? p.tasks.length : 0;
    const lastTs = p.updatedAt || (Array.isArray(p.tasks) ? p.tasks.reduce((m, t) => Math.max(m, t.updatedAt || 0), 0) : 0);
    return `<div class="proj-dd-row" style="padding:6px 8px;border-radius:7px;margin-bottom:4px;background:${isCur ? 'var(--accent-soft)' : 'transparent'}">
      <div class="row" style="align-items:center;justify-content:space-between;gap:6px">
        <div style="flex:1;min-width:0;cursor:pointer" data-dd-select="${esc(p.id)}">
          <div style="font-weight:${isCur ? '700' : '500'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.name)}${p.archived ? ' <span class="tag gray">已归档</span>' : ''}</div>
          <div class="hint" style="font-size:11px">${cnt} 项任务${lastTs ? ' · ' + fmtTime(lastTs) : ''}</div>
        </div>
        <div class="row" style="gap:4px">
          <button class="btn sm ghost" data-dd-rename="${esc(p.id)}" data-name="${esc(p.name)}" style="padding:2px 6px;font-size:11px">改名</button>
          ${p.archived
            ? `<button class="btn sm primary" data-dd-archive="${esc(p.id)}" data-arch="0" style="padding:2px 6px;font-size:11px">恢复</button>`
            : `<button class="btn sm ghost" data-dd-archive="${esc(p.id)}" data-arch="1" style="padding:2px 6px;font-size:11px">归档</button>`}
        </div>
      </div>
    </div>`;
  }).join('');
  dd.innerHTML = (rows || '<div class="hint" style="padding:6px">暂无活跃项目</div>') +
    `<div style="border-top:1px solid var(--line,#e2e5ea);margin-top:6px;padding-top:6px;display:flex;flex-direction:column;gap:4px">
      ${archCount > 0 ? `<button class="btn sm ghost" id="btnToggleArchived" style="justify-content:flex-start">${showArchivedProjects ? '隐藏已归档' : '显示已归档'}（${archCount}）</button>` : ''}
      <button class="btn sm primary" id="btnDdNewProject">+ 新建项目</button>
    </div>`;

  dd.querySelectorAll('[data-dd-select]').forEach(el => el.addEventListener('click', async ev => {
    ev.stopPropagation();
    const r = await window.api.selectProject(el.dataset.ddSelect);
    if (!r.ok) { toast(r.error || '切换失败'); return; }
    dd.style.display = 'none';
    await reload();
    toast('已切换项目');
  }));
  dd.querySelectorAll('[data-dd-rename]').forEach(el => el.addEventListener('click', ev => {
    ev.stopPropagation();
    dd.style.display = 'none';
    promptRenameProject(el.dataset.ddRename, el.dataset.name);
  }));
  dd.querySelectorAll('[data-dd-archive]').forEach(el => el.addEventListener('click', async ev => {
    ev.stopPropagation();
    const arch = el.dataset.arch === '1';
    const r = await window.api.archiveProject({ projectId: el.dataset.ddArchive, archived: arch });
    if (!r.ok) { toast(r.error || '操作失败'); return; }
    await reload();
    toast(arch ? '已归档项目（数据已保留，可随时恢复）' : '已恢复项目');
  }));
  const tgl = dd.querySelector('#btnToggleArchived');
  if (tgl) tgl.addEventListener('click', ev => {
    ev.stopPropagation();
    showArchivedProjects = !showArchivedProjects;
    renderProjectDropdown();
  });
  const np = dd.querySelector('#btnDdNewProject');
  if (np) np.addEventListener('click', ev => {
    ev.stopPropagation();
    dd.style.display = 'none';
    promptCreateProject();
  });
}

function promptCreateProject() {
  showModal('新建项目',
    '<div class="hint" style="margin-bottom:8px">新建项目拥有独立任务清单、独立编号与独立派发台账；成员与模型配置全局共享。</div>' +
    '<label class="field">项目名称</label><input type="text" id="npName" placeholder="例如：第二季度文档整理">' +
    '<label class="field">描述（可选）</label><input type="text" id="npDesc" placeholder="简要说明工作范围">',
    '创建', async () => {
      const name = $('npName').value.trim();
      if (!name) { toast('项目名称不能为空'); return false; }
      const r = await window.api.createProject({ name, description: $('npDesc').value.trim() });
      if (!r.ok) { toast(r.error || '创建失败'); return false; }
      await reload();
      toast('已创建并切换至项目：' + name);
      return true;
    });
}

function promptRenameProject(projectId, oldName) {
  showModal('重命名项目',
    '<label class="field">新项目名称</label><input type="text" id="rnName" value="' + esc(oldName || '') + '">',
    '保存', async () => {
      const name = $('rnName').value.trim();
      if (!name) { toast('项目名称不能为空'); return false; }
      const r = await window.api.renameProject({ projectId, name });
      if (!r.ok) { toast(r.error || '重命名失败'); return false; }
      await reload();
      toast('已重命名项目为：' + name);
      return true;
    });
}

// ---------- 云端队列面板与执行器启停 ----------

function stopCloudAutoRefresh() {
  if (cloudAutoTimer) {
    clearInterval(cloudAutoTimer);
    cloudAutoTimer = null;
  }
}

function syncCloudAutoRefresh() {
  stopCloudAutoRefresh();
  const cfg = DATA.cloudConfig || {};
  if (page !== 'cloud' || !cfg.autoRefresh || !cfg.serverUrl || !cfg.adminTokenConfigured) return;
  const sec = Math.max(15, Math.min(300, Number(cfg.refreshIntervalSec) || 30));
  cloudAutoTimer = setInterval(() => {
    if (isCloudLikePage(page)) refreshCloudStatus(true);
    else stopCloudAutoRefresh();
  }, sec * 1000);
}

async function refreshCloudStatus(silent) {
  if (!window.api || typeof window.api.cloudStatus !== 'function') return;
  if (!silent) toast('正在拉取云端队列状态…');
  try {
    const r = await window.api.cloudStatus();
    DATA.cloudStatus = r;
    if (r && r.config) DATA.cloudConfig = r.config;
    if (r && r.statusDimensions) DATA.cloudStatusDimensions = r.statusDimensions;
    if (!silent) toast(r && r.ok ? '云端状态已刷新' : ((r && r.error) || '云端查询失败'));
  } catch (e) {
    DATA.cloudStatus = { ok: false, error: String((e && e.message) || e) };
    if (!silent) toast('云端查询失败');
  }
  updateGlobalStatusBarAndBadges();
  if (isCloudLikePage(page) && !isCloudTaskDialogOpen()) render();
}

function updateSettingsExecBadge(st) {
  const tag = $('cloudExecStateTag');
  if (tag && st) {
    const label = st.state === 'running'
      ? (st.connected ? '运行中（已连云端）' : '启动中')
      : (st.state === 'reconnecting' ? `重连中（${st.reconnectAttempt || 0}/${st.maxReconnectAttempts || 5}）`
        : (st.state === 'crashed' ? '异常退出'
          : (st.state === 'stopping' ? '停止中' : '未启动')));
    const cls = (st.state === 'running' && st.connected) ? 'green'
      : (st.state === 'crashed' ? 'red'
        : (st.state === 'reconnecting' || st.state === 'starting' || st.state === 'running' ? 'yellow' : 'gray'));
    tag.className = 'tag ' + cls;
    tag.textContent = label;
  }
  const hint = $('cloudConnHint');
  if (hint && st) {
    hint.innerHTML = `${st.lastTaskId ? `最近领取回传：<code>${esc(st.lastTaskId)}</code> · ` : ''}${st.lastError ? esc(st.lastError) : '令牌经系统 safeStorage 加密落盘，绝不进入仓库、日志或截图。'}`;
  }
  const s3d = $('settingsCloud3DWrap');
  if (s3d && typeof status3DStrip === 'function' && typeof resolveCloud3DStatus === 'function') {
    s3d.innerHTML = status3DStrip(resolveCloud3DStatus(DATA.cloudConfig, DATA.cloudStatus, st));
  }
  const c3d = $('cloudStatus3DWrap');
  if (c3d && typeof status3DStrip === 'function' && typeof resolveCloud3DStatus === 'function') {
    c3d.innerHTML = status3DStrip(resolveCloud3DStatus(DATA.cloudConfig, DATA.cloudStatus, st));
  }
}

function syncExecutorStatusState(st, explicitStatusDimensions) {
  if (st) DATA.cloudExecutor = st;
  if (DATA.cloudStatus && DATA.cloudStatus.statusDimensions) {
    delete DATA.cloudStatus.statusDimensions;
  }
  if (explicitStatusDimensions) {
    DATA.cloudStatusDimensions = explicitStatusDimensions;
  }
}

function bindCloud() {
  const btnSaveCloud = $('btnSaveCloudConfig');
  if (btnSaveCloud) {
    btnSaveCloud.addEventListener('click', async () => {
      const autoClaimEl = $('cloudAutoClaim');
      const payload = {
        serverUrl: $('cloudServerUrl').value.trim(),
        handlerMode: $('cloudHandlerMode') ? $('cloudHandlerMode').value : 'default',
        autoClaim: !!(autoClaimEl && autoClaimEl.checked),
        autoRefresh: $('cloudAutoRefresh') ? $('cloudAutoRefresh').value === '1' : false,
        refreshIntervalSec: Math.max(15, Math.min(300, Number(($('cloudRefreshSec') && $('cloudRefreshSec').value) || 30))),
        clearAdminToken: !!($('cloudClearAdmin') && $('cloudClearAdmin').checked),
        clearExecutorToken: !!($('cloudClearExecutor') && $('cloudClearExecutor').checked),
        syncExecutor: true
      };
      const adm = $('cloudAdminToken') ? $('cloudAdminToken').value.trim() : '';
      const exe = $('cloudExecutorToken') ? $('cloudExecutorToken').value.trim() : '';
      if (adm) payload.adminToken = adm;
      if (exe) payload.executorToken = exe;
      const r = await window.api.cloudConfigSave(payload);
      if (!r.ok) { toast(r.error || '保存失败'); return; }
      DATA.cloudConfig = r.config;
      if (r.executorStatus) DATA.cloudExecutor = r.executorStatus;
      if (r.statusDimensions) DATA.cloudStatusDimensions = r.statusDimensions;
      DATA.cloudLoaded = true;
      toast(payload.autoClaim ? '云端配置已加密保存，自动领活已同步' : '云端队列配置已加密保存');
      render();
    });
  }

  const btnTestConn = $('btnCloudTestConn');
  if (btnTestConn && window.api && typeof window.api.cloudTestConnection === 'function') {
    btnTestConn.addEventListener('click', async () => {
      btnTestConn.disabled = true;
      const tag = $('cloudConnStatusTag');
      const hint = $('cloudConnHint');
      if (tag) { tag.className = 'tag yellow'; tag.textContent = '探测中…'; }
      try {
        const inputUrl = $('cloudServerUrl') ? $('cloudServerUrl').value.trim() : '';
        const inputTok = $('cloudExecutorToken') ? $('cloudExecutorToken').value.trim() : '';
        const r = await window.api.cloudTestConnection({
          serverUrl: inputUrl || undefined,
          token: inputTok || undefined
        });
        DATA.cloudConnProbe = r;
        if (r && r.statusDimensions) DATA.cloudStatusDimensions = r.statusDimensions;
        if (tag) {
          tag.className = 'tag ' + (r.gateStatus === 'PASS' ? 'green' : (r.gateStatus === 'FAIL' ? 'red' : 'yellow'));
          tag.textContent = r.gateStatus === 'PASS' ? `已连通 ${r.latencyMs || 0}ms` : (r.gateStatus === 'FAIL' ? '连接失败' : 'UNMEASURED');
        }
        if (hint) {
          hint.textContent = r.ok
            ? `连接成功（角色=${r.role || '—'} · 模式=${r.dispatchMode || '—'} · 待领=${(r.queue && r.queue.pending) || 0}）`
            : `探测未通过（${r.gateStatus || 'UNMEASURED'}）：${r.error || '未知原因'}`;
        }
        toast(r.ok ? '云端连接测试通过' : (r.error || '连接测试失败'));
      } finally {
        btnTestConn.disabled = false;
      }
    });
  }

  const btnSettingsStart = $('btnSettingsExecStart');
  if (btnSettingsStart && window.api && typeof window.api.cloudExecutorStart === 'function') {
    btnSettingsStart.addEventListener('click', async () => {
      btnSettingsStart.disabled = true;
      try {
        const r = await window.api.cloudExecutorStart({ autoReconnect: !!($('cloudAutoClaim') && $('cloudAutoClaim').checked) });
        if (!r || !r.ok) { toast((r && r.error) || '启动失败'); return; }
        syncExecutorStatusState(r.status, r.statusDimensions);
        updateSettingsExecBadge(r.status);
        updateGlobalStatusBarAndBadges({ forceImmediate: true });
        toast('执行器已启动，正在连接云端队列');
      } finally {
        btnSettingsStart.disabled = false;
      }
    });
  }

  const btnSettingsStop = $('btnSettingsExecStop');
  if (btnSettingsStop && window.api && typeof window.api.cloudExecutorStop === 'function') {
    btnSettingsStop.addEventListener('click', async () => {
      btnSettingsStop.disabled = true;
      try {
        const r = await window.api.cloudExecutorStop();
        if (r && r.status) {
          syncExecutorStatusState(r.status, r.statusDimensions);
          updateSettingsExecBadge(r.status);
          updateGlobalStatusBarAndBadges({ forceImmediate: true });
        }
        toast('已停止执行器');
      } finally {
        btnSettingsStop.disabled = false;
      }
    });
  }

  if (page === 'settings') {
    if (!DATA.cloudConfig && window.api && typeof window.api.cloudConfigGet === 'function') {
      Promise.all([
        window.api.cloudConfigGet(),
        typeof window.api.cloudExecutorStatus === 'function' ? window.api.cloudExecutorStatus() : Promise.resolve(null)
      ]).then(([cg, es]) => {
        if (cg && cg.ok) {
          DATA.cloudConfig = cg.config;
          if (cg.statusDimensions) DATA.cloudStatusDimensions = cg.statusDimensions;
        }
        if (es && es.ok) {
          DATA.cloudExecutor = es.status;
          if (es.statusDimensions) DATA.cloudStatusDimensions = es.statusDimensions;
        }
        if (page === 'settings') render();
      }).catch(() => {});
    }
    if (!DATA.providerPanel && window.api && typeof window.api.providerPanelGet === 'function') {
      window.api.providerPanelGet().then(r => {
        if (r && r.ok && r.snapshot) {
          DATA.providerPanel = r.snapshot;
          if (page === 'settings') render();
        }
      }).catch(() => {});
    }
  }

  // 奶蛙吉祥物设置绑定
  if (page === 'settings' && window.NaiwaMascot) {
    const mEn = $('mascotEnabled');
    const mSz = $('mascotSize');
    const mNt = $('mascotAutoNight');
    if (mEn) mEn.addEventListener('change', () => window.NaiwaMascot.setPrefs({ enabled: mEn.checked }));
    if (mSz) mSz.addEventListener('change', () => window.NaiwaMascot.setPrefs({ size: mSz.value }));
    if (mNt) mNt.addEventListener('change', () => window.NaiwaMascot.setPrefs({ autoNightRobe: mNt.checked }));
  }

  if (page === 'settings') bindTierRoutingCard();
  if (page === 'settings') bindExecutorGeminiCard();

  if (isCloudLikePage(page)) {
    if (!DATA.cloudLoaded && window.api && typeof window.api.cloudConfigGet === 'function') {
      DATA.cloudLoaded = true;
      Promise.all([
        window.api.cloudConfigGet(),
        window.api.cloudExecutorStatus()
      ]).then(([cg, es]) => {
        if (cg && cg.ok) {
          DATA.cloudConfig = cg.config;
          if (cg.statusDimensions) DATA.cloudStatusDimensions = cg.statusDimensions;
        }
        if (es && es.ok) {
          DATA.cloudExecutor = es.status;
          if (es.statusDimensions) DATA.cloudStatusDimensions = es.statusDimensions;
        }
        if (isCloudLikePage(page)) {
          render();
          syncCloudAutoRefresh();
        }
      }).catch(() => { DATA.cloudLoaded = false; });
    } else {
      syncCloudAutoRefresh();
    }

    const btnRef = $('btnCloudRefresh');
    if (btnRef) btnRef.addEventListener('click', () => refreshCloudStatus(false));
    const btnGo = $('btnCloudGoSettings');
    if (btnGo) btnGo.addEventListener('click', () => { stopCloudAutoRefresh(); page = 'settings'; render(); });

    const ensureScreenState = () => {
      if (!DATA.cloudScreen) {
        DATA.cloudScreen = { meta: null, localState: null, executorId: '', imageId: '', imageUrl: '', loadedFor: '', imageError: '' };
      }
      return DATA.cloudScreen;
    };

    const loadScreenFrame = async (executorId, imageId, openLightbox) => {
      if (!window.api || typeof window.api.cloudScreenshotImage !== 'function' || !executorId) return;
      const sc = ensureScreenState();
      sc.executorId = executorId;
      sc.imageId = imageId || 'latest';
      sc.imageError = '';
      try {
        const r = await window.api.cloudScreenshotImage({ executorId: sc.executorId, imageId: sc.imageId });
        if (!r || !r.ok) {
          sc.imageUrl = '';
          sc.loadedFor = '';
          sc.imageError = (r && r.error) || '加载画面失败';
          toast(sc.imageError);
        } else {
          sc.imageUrl = r.dataUrl;
          sc.imageId = r.imageId || sc.imageId;
          sc.loadedFor = `${sc.executorId}:${sc.imageId}`;
          sc.imageError = '';
        }
      } catch (e) {
        sc.imageUrl = '';
        sc.loadedFor = '';
        sc.imageError = String((e && e.message) || e);
      }
      if (isCloudLikePage(page)) {
        render();
        if (openLightbox && sc.imageUrl) {
          const lb = $('cloudScreenLightbox');
          if (lb && typeof lb.showModal === 'function') lb.showModal();
        }
      }
    };

    const refreshScreenList = async (silent) => {
      if (!window.api || typeof window.api.cloudScreenshots !== 'function') return;
      const sc = ensureScreenState();
      if (!silent) toast('正在刷新画面监测…');
      try {
        const r = await window.api.cloudScreenshots({});
        sc.meta = r;
        if (r && r.localState) sc.localState = r.localState;
        const execs = (r && Array.isArray(r.executors)) ? r.executors : [];
        if (execs.length && !execs.some(x => x.executorId === sc.executorId)) {
          sc.executorId = execs[0].executorId;
          sc.imageId = execs[0].latest ? execs[0].latest.id : 'latest';
        }
        const cur = execs.find(x => x.executorId === sc.executorId) || execs[0];
        if (cur && cur.latest) {
          await loadScreenFrame(cur.executorId, sc.imageId && cur.history.some(h => h.id === sc.imageId) ? sc.imageId : cur.latest.id, false);
          return;
        }
        sc.imageUrl = '';
        sc.loadedFor = '';
        sc.imageError = r && !r.ok ? (r.error || '查询画面失败') : '';
      } catch (e) {
        sc.imageError = String((e && e.message) || e);
      }
      if (isCloudLikePage(page)) render();
    };

    const btnScreenRef = $('btnCloudScreenRefresh');
    if (btnScreenRef) btnScreenRef.addEventListener('click', () => refreshScreenList(false));

    const selScreenExec = $('cloudScreenExecSel');
    if (selScreenExec) {
      selScreenExec.addEventListener('change', () => {
        const execId = selScreenExec.value;
        const sc = ensureScreenState();
        const execs = (sc.meta && Array.isArray(sc.meta.executors)) ? sc.meta.executors
          : ((DATA.cloudStatus && DATA.cloudStatus.screenshots && Array.isArray(DATA.cloudStatus.screenshots.executors)) ? DATA.cloudStatus.screenshots.executors : []);
        const target = execs.find(x => x.executorId === execId);
        loadScreenFrame(execId, target && target.latest ? target.latest.id : 'latest', false);
      });
    }

    document.querySelectorAll('[data-screen-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        loadScreenFrame(btn.dataset.screenExec, btn.dataset.screenId, false);
      });
    });

    const btnScreenZoom = $('btnCloudScreenZoom');
    const screenLightbox = $('cloudScreenLightbox');
    if (btnScreenZoom && screenLightbox) {
      btnScreenZoom.addEventListener('click', () => {
        if (typeof screenLightbox.showModal === 'function') screenLightbox.showModal();
      });
    }
    if (screenLightbox) {
      screenLightbox.addEventListener('close', () => {
        screenLightbox.returnValue = '';
      });
      if (!('closedBy' in HTMLDialogElement.prototype)) {
        screenLightbox.addEventListener('click', event => {
          if (event.target !== screenLightbox) return;
          const rect = screenLightbox.getBoundingClientRect();
          const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height &&
            rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
          if (!inside) screenLightbox.close();
        });
      }
    }

    const btnStart = $('btnExecutorStart');
    if (btnStart) btnStart.addEventListener('click', async () => {
      const sel = $('cloudExecHandlerSel');
      const r = await window.api.cloudExecutorStart({ handlerMode: sel ? sel.value : undefined });
      if (r && (r.status || r.statusDimensions)) syncExecutorStatusState(r.status, r.statusDimensions);
      updateGlobalStatusBarAndBadges({ forceImmediate: true });
      toast(r && r.ok ? '执行器已启动' : ((r && r.error) || '启动失败'));
      if (isCloudLikePage(page)) render();
    });
    const btnStop = $('btnExecutorStop');
    if (btnStop) btnStop.addEventListener('click', async () => {
      const r = await window.api.cloudExecutorStop();
      if (r && (r.status || r.statusDimensions)) syncExecutorStatusState(r.status, r.statusDimensions);
      updateGlobalStatusBarAndBadges({ forceImmediate: true });
      toast('执行器已停止');
      if (isCloudLikePage(page)) render();
    });

    const announceCloud = msg => {
      const lr = $('cloudLiveRegion');
      if (lr) lr.textContent = String(msg || '');
    };
    const dialog = $('cloudConfirmDialog');
    let pendingDialogAction = null;
    if (dialog) {
      dialog.addEventListener('close', async () => {
        const verdict = dialog.returnValue;
        dialog.returnValue = ''; // Modern Web Guidance: reset returnValue to avoid stale state
        const action = pendingDialogAction;
        pendingDialogAction = null;
        if (verdict !== 'confirm' || !action) {
          if (action && action.type === 'dispatchMode') {
            const sw = $('cloudDispatchSwitch');
            if (sw) sw.checked = action.prevChecked;
          }
          return;
        }
        if (action.type === 'dispatchMode') {
          const relCb = $('cloudConfirmRelease');
          const r = await window.api.cloudSetDispatchMode({
            mode: action.targetMode,
            releaseObserved: action.targetMode === 'auto' && !!(relCb && relCb.checked)
          });
          const msg = r && r.ok ? `已切换为 ${r.mode} 模式` : ((r && r.error) || '切换调度模式失败');
          toast(msg);
          announceCloud(msg);
          await refreshCloudStatus(true);
        } else if (action.type === 'rejectTask') {
          const reasonEl = $('cloudConfirmReason');
          const r = await window.api.cloudTaskReject({
            taskId: action.taskId,
            reason: reasonEl ? reasonEl.value.trim() : ''
          });
          const msg = r && r.ok ? `已拒绝任务 ${action.taskId}` : ((r && r.error) || '拒绝任务失败');
          toast(msg);
          announceCloud(msg);
          await refreshCloudStatus(true);
        } else if (action.type === 'verifyTask') {
          const note = $('cloudConfirmReason')?.value.trim() || '';
          const result = await window.api.cloudTaskVerify({ taskId: action.taskId, verdict: action.verdict, note });
          const success = action.verdict === 'approve' ? '已复核通过 ' : '已退回队列 ';
          const msg = result?.ok ? success + action.taskId : (result?.error || '复核失败');
          toast(msg);
          announceCloud(msg);
          await refreshCloudStatus(true);
        }
      });
    }

    const openCloudDialog = ({ title, desc, showRelease, showReason, okLabel, action }) => {
      if (!dialog || typeof dialog.showModal !== 'function') return;
      $('cloudConfirmTitle').textContent = title;
      $('cloudConfirmDesc').textContent = desc;
      $('cloudConfirmReleaseWrap').style.display = showRelease ? 'block' : 'none';
      $('cloudConfirmReasonWrap').style.display = showReason ? 'block' : 'none';
      if (showReason && $('cloudConfirmReason')) $('cloudConfirmReason').value = '';
      if ($('cloudConfirmOk')) $('cloudConfirmOk').textContent = okLabel || '确认';
      pendingDialogAction = action;
      dialog.showModal();
      const cancelBtn = dialog.querySelector('button[value="cancel"]');
      if (cancelBtn && typeof cancelBtn.focus === 'function') cancelBtn.focus();
    };

    const swMode = $('cloudDispatchSwitch');
    if (swMode) {
      swMode.addEventListener('change', () => {
        const wantAuto = swMode.checked;
        const targetMode = wantAuto ? 'auto' : 'observe';
        openCloudDialog({
          title: wantAuto ? '切换为自动派发（auto）' : '切回观察模式（observe）',
          desc: wantAuto
            ? '切换后，白名单成员创建的可执行任务将直接生成工单并允许执行器领取。'
            : '切回后，新任务只记录路由判定，不再自动派发给执行器。',
          showRelease: wantAuto,
          showReason: false,
          okLabel: wantAuto ? '确认切换 auto' : '确认切回 observe',
          action: { type: 'dispatchMode', targetMode, prevChecked: !wantAuto }
        });
      });
    }

    document.querySelectorAll('[data-alert-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        window.alertCenterTab = btn.dataset.alertTab || 'open';
        render();
      });
    });

    document.querySelectorAll('[data-alert-ignore]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.alertIgnore;
        if (!id) return;
        const set = getAlertIgnoredSet();
        set.add(id);
        try { localStorage.setItem('aifarm-ignored-alerts', JSON.stringify(Array.from(set))); } catch (e) { /* ignore */ }
        toast(`已忽略告警 ${id}`);
        render();
      });
    });

    document.querySelectorAll('[data-alert-restore]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.alertRestore;
        if (!id) return;
        const set = getAlertIgnoredSet();
        set.delete(id);
        try { localStorage.setItem('aifarm-ignored-alerts', JSON.stringify(Array.from(set))); } catch (e) { /* ignore */ }
        toast(`已恢复告警 ${id}`);
        render();
      });
    });

    document.querySelectorAll('[data-alert-ack]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const alertId = btn.dataset.alertAck;
        if (!alertId) return;
        btn.disabled = true;
        const curList = (DATA.cloudStatus && DATA.cloudStatus.alerts && Array.isArray(DATA.cloudStatus.alerts.items)) ? DATA.cloudStatus.alerts.items : [];
        const target = curList.find(a => a && a.id === alertId) || null;
        const r = await window.api.cloudAlertAck({ alertId });
        if (r && r.ok && target) {
          const hist = getAlertHistoryList();
          hist.unshift(Object.assign({}, target, { status: 'acknowledged', acknowledgedAt: Date.now() }));
          try { localStorage.setItem('aifarm-ack-history', JSON.stringify(hist.slice(0, 100))); } catch (e) { /* ignore */ }
        }
        const msg = r && r.ok ? `已确认告警 ${alertId}` : ((r && r.error) || '确认告警失败');
        toast(msg);
        announceCloud(msg);
        await refreshCloudStatus(true);
      });
    });

    document.querySelectorAll('[data-approve-task]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const taskId = btn.dataset.approveTask;
        if (!taskId) return;
        btn.disabled = true;
        const r = await window.api.cloudTaskApprove({ taskId });
        const msg = r && r.ok ? `已批准任务 ${taskId} 派发` : ((r && r.error) || '批准任务失败');
        toast(msg);
        announceCloud(msg);
        await refreshCloudStatus(true);
      });
    });

    document.querySelectorAll('[data-reject-task]').forEach(btn => {
      btn.addEventListener('click', () => {
        const taskId = btn.dataset.rejectTask;
        if (!taskId) return;
        openCloudDialog({
          title: `拒绝任务 ${taskId}`,
          desc: '拒绝后将取消该云端任务，不会派发给执行器。',
          showRelease: false,
          showReason: true,
          okLabel: '确认拒绝',
          action: { type: 'rejectTask', taskId }
        });
      });
    });

    const taskDetail = $('cloudTaskDetailDialog');
    if (taskDetail) {
      let loadedTask = null;
      let detailRequest = 0;
      document.querySelectorAll('[data-cloud-task-detail]').forEach(button => {
        button.addEventListener('click', async () => {
          const taskId = button.dataset.cloudTaskDetail;
          const request = ++detailRequest;
          loadedTask = null;
          $('cloudTaskDetailTitle').textContent = taskId;
          $('cloudTaskDetailStatus').textContent = '正在读取云端任务…';
          ['cloudTaskDetailDescription', 'cloudTaskDetailResultHeading', 'cloudTaskDetailResult',
            'cloudDetailReject', 'cloudDetailApprove'].forEach(id => { $(id).hidden = true; });
          taskDetail.returnValue = '';
          taskDetail.showModal();
          try {
            const response = await window.api.cloudTaskDetail({ taskId });
            if (request !== detailRequest || !taskDetail.open || taskDetail !== $('cloudTaskDetailDialog')) return;
            if (!response?.ok) {
              $('cloudTaskDetailStatus').textContent = response?.error || '读取云端任务失败';
              return;
            }
            loadedTask = response.task;
            $('cloudTaskDetailTitle').textContent = loadedTask.title ? taskId + ' · ' + loadedTask.title : taskId;
            $('cloudTaskDetailStatus').textContent = [loadedTask.workspace, cloudTaskStatusLabel(loadedTask), loadedTask.error].filter(Boolean).join(' · ');
            const description = $('cloudTaskDetailDescription');
            description.textContent = loadedTask.description;
            description.hidden = !loadedTask.description;
            $('cloudTaskDetailResultHeading').hidden = false;
            $('cloudTaskDetailResult').hidden = false;
            $('cloudTaskDetailResult').textContent = loadedTask.result || '当前任务尚无结果正文';
            const reviewable = loadedTask.status === 'done_unverified';
            $('cloudDetailReject').hidden = !reviewable;
            $('cloudDetailApprove').hidden = !reviewable;
          } catch (error) {
            if (request === detailRequest && taskDetail.open && taskDetail === $('cloudTaskDetailDialog')) {
              $('cloudTaskDetailStatus').textContent = '读取云端任务失败';
            }
          }
        });
      });
      taskDetail.addEventListener('close', () => {
        detailRequest += 1;
        const verdict = taskDetail.returnValue;
        const taskId = loadedTask?.id;
        if (!taskId || loadedTask.status !== 'done_unverified' || !['approve', 'reject'].includes(verdict)) return;
        const approve = verdict === 'approve';
        openCloudDialog({
          title: approve ? '复核通过 ' + taskId : '退回队列 ' + taskId,
          desc: approve ? '确认已检查执行结果及相关证据。' : '任务退回后可被执行器重新领取。',
          showRelease: false,
          showReason: true,
          okLabel: approve ? '确认通过' : '确认退回',
          action: { type: 'verifyTask', taskId, verdict }
        });
      });
    }

    const wdBtn = $('btnWatchdogSelfTest');
    if (wdBtn) {
      wdBtn.addEventListener('click', async () => {
        wdBtn.disabled = true;
        const r = await window.api.cloudWatchdogSelfTestRun({});
        const msg = r && r.ok ? 'Watchdog 守卫自测通过，已启用' : ((r && r.error) || 'Watchdog 守卫自测未通过，保持禁用');
        toast(msg);
        announceCloud(msg);
        await refreshCloudStatus(true);
      });
    }
  } else {
    stopCloudAutoRefresh();
  }
}

// ---------- 成员工作台（AI Farm 2.0） ----------

function bindWorkbench() {
  // 成员卡片点击 → 进入该成员工作台
  document.querySelectorAll('.mcard[data-mem]').forEach(card => {
    card.addEventListener('click', () => {
      window.wbMember = card.dataset.mem;
      page = 'workbench';
      render();
    });
  });

  // 工作台成员切换
  document.querySelectorAll('[data-wb]').forEach(b =>
    b.addEventListener('click', () => {
      window.wbMember = b.dataset.wb;
      render();
    }));

  // 未接入按钮：如实说明原因
  document.querySelectorAll('[data-na]').forEach(b =>
    b.addEventListener('click', () => {
      showModal('未接入 · ' + b.dataset.na,
        '<div class="note">' + esc(b.dataset.why) + '</div>' +
        '<div class="hint">本项目原则：所有未实现的功能都明确标记，绝不伪装可用。</div>',
        '知道了', null);
    }));

  // 真实功能按钮
  document.querySelectorAll('[data-wba]').forEach(b =>
    b.addEventListener('click', () => wbAction(b.dataset.wba, b.dataset.wbmem)));
}

async function wbAction(act, memberName) {
  const name = memberName || window.wbMember || (DATA.adapters[0] && DATA.adapters[0].displayName) || '';
  const av = (DATA.adapters || []).find(a => a.displayName === name) || {};
  const my = wbTasksOf(name);

  switch (act) {
    case 'newtask':
      wbNewTask(name);
      break;

    case 'assign':
      page = 'dispatch';
      render();
      break;

    case 'gotoreview':
      page = 'review';
      render();
      break;

    case 'library':
      page = 'library';
      render();
      break;

    case 'alloc': {
      // 智能调度中心（规则引擎）：按任务类型/专业领域/能力标签/优先级/并发/成本限制打分，不调用外部模型
      const cands = tasks().filter(t => t.status === '空闲');
      if (!cands.length) { showModal('智能分配', '<div class="hint">当前没有「空闲」任务可分配。</div>', '知道了', null); break; }
      const recs = await Promise.all(cands.map(t => window.api.schedulerRecommend({ taskId: t.id })));
      const rows = cands.map((t, i) => {
        const data = recs[i] || {};
        const results = (data.results || []);
        const best = results.find(r => r.eligible && r.score > 0) || null;
        const topBlocked = results.slice(0, 3);
        const altText = topBlocked.map(r => r.name + (r.eligible ? ' (' + r.score + ')' : ' [不可用：' + r.reasons.join('；') + ']')).join('；');
        return { t: t, best: best, altText: altText, settings: data.settings || {} };
      });
      const coord = (rows[0] && rows[0].settings.coordinator) || (DATA.scheduler && DATA.scheduler.coordinator) || '—';
      showModal('智能分配成员（调度中心 · 规则推荐）',
        '<div class="hint">总调度官：<b>' + esc(coord) + '</b>。按任务内容与 Agent 专业领域、能力标签、任务类型、调度优先级、并发负载和 Token 成本限制打分；已停用、命中不适合规则、满载或超额度的 Agent 会被排除。最终由你确认后才写入负责人。</div>' +
        '<div class="tablewrap"><table><thead><tr><th>任务</th><th>推荐 Agent</th><th>打分依据</th><th>候选（含不可用原因）</th><th>操作</th></tr></thead><tbody>' +
        rows.map(r => `<tr><td class="wrap">${esc(r.t.id)} ${esc(r.t.title)}</td>
          <td>${r.best ? esc(r.best.name) : '—'}</td>
          <td class="wrap">${r.best ? esc(r.best.reasons.join('；')) + ' · 总分 ' + r.best.score : '无可用推荐，请手动指定或检查规则'}</td>
          <td class="wrap hint">${esc(r.altText)}</td>
          <td>${r.best ? `<button class="btn sm primary" data-wbassign="${esc(r.t.id)}|${esc(r.best.name)}">指派</button>` : ''}</td></tr>`).join('') +
        '</tbody></table></div>', '关闭', null);
      break;
    }

    case 'parallel': {
      const running = tasks().filter(t => t.status === '运行中');
      showModal('并行任务管理',
        running.length ? '<div class="tablewrap"><table><thead><tr><th>成员</th><th>任务</th><th>开始时间</th><th>已用时</th></tr></thead><tbody>' +
          running.map(t => {
            const m = member(t.owner) || {};
            return `<tr><td>${esc(t.owner)}</td><td class="wrap">${esc(t.id)} ${esc(t.title)}</td>
              <td>${fmtTime(t.startedAt)}</td><td id="wbEl-${esc(t.id)}">${fmtDur(m.elapsed)}</td></tr>`;
          }).join('') + '</tbody></table></div>'
        : '<div class="hint">当前没有运行中的任务。</div>', '关闭', null);
      break;
    }

    case 'relations': {
      const evs = (DATA.history || []).filter(h => /派发|交接|回收|审核|退回/.test(h.type || '')).slice(-40).reverse();
      showModal('协作关系（事件流）',
        evs.length ? '<div class="tablewrap"><table><thead><tr><th>时间</th><th>类型</th><th>成员</th><th>任务</th><th>内容</th></tr></thead><tbody>' +
          evs.map(h => `<tr><td style="white-space:nowrap">${fmtTime(h.at)}</td><td>${esc(h.type)}</td><td>${esc(h.member || '—')}</td>
            <td class="mono">${esc(h.taskId || '—')}</td><td class="wrap">${esc(h.content || '')}</td></tr>`).join('') + '</tbody></table></div>'
        : '<div class="hint">还没有派发 / 交接 / 回收 / 审核事件。</div>', '关闭', null);
      break;
    }

    case 'rework': {
      const pending = my.filter(t => t.status === '等待人工确认');
      if (!pending.length) { toast('该成员当前没有「等待人工确认」的可退回任务（终态任务请先显式重开）'); break; }
      showModal('要求返工 · ' + name,
        '<div class="hint">选择待审核任务并填写返工原因；任务将被标记为「退回」并回到等待交接，可重新派发。</div>' +
        '<label class="field">任务</label><select id="wbReworkTask">' +
        pending.map(t => `<option value="${esc(t.id)}">${esc(t.id)} ${esc(t.title)}</option>`).join('') +
        '</select><label class="field">返工原因</label><input type="text" id="wbReworkWhy" placeholder="请说明需要返工的原因">',
        '确认退回', async () => {
          const tid = $('wbReworkTask').value;
          const why = $('wbReworkWhy').value.trim();
          if (!why) { toast('请填写返工原因'); return false; }
          const r = await window.api.review(proj().id, tid, '退回', why);
          if (!r.ok) { toast(r.error || '退回失败'); return false; }
          await reload();
          toast('已退回：' + tid);
          return true;
        }, null, { highRisk: true });
      break;
    }

    case 'report': {
      const p = proj();
      if (!p) { toast('没有当前项目'); break; }
      const us = av.usageStatistics || {};
      const lines = [];
      lines.push('# 执行报告 · ' + name);
      lines.push('');
      lines.push('- 项目：' + p.name);
      lines.push('- 生成时间：' + fmtTime(Date.now()));
      lines.push('- 岗位：' + (av.role || '') + ' · Provider：' + (av.provider || '未直连'));
      lines.push('- 任务总数：' + (us.total || 0) + '（完成 ' + (us.completed || 0) + ' / 失败 ' + (us.failed || 0) + '）');
      lines.push('');
      lines.push('## 任务明细');
      lines.push('');
      lines.push('| 编号 | 任务 | 状态 | 审核 | 授权记录 |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const t of my) {
        lines.push('| ' + t.id + ' | ' + (t.title || '') + ' | ' + t.status + ' | ' + (t.review || '待确认') + ' | ' + (t.authRecord || '—') + ' |');
      }
      lines.push('');
      if (av.lastError) lines.push('## 最近失败\n\n- ' + av.lastError.taskId + '：' + (av.lastError.failReason || ''));
      lines.push('');
      lines.push('> 本报告由调度台按任务记录自动汇总，只读生成，写入输出目录。');
      const rel = '报告_' + name + '_' + Date.now() + '.md';
      const r = await window.api.writeOutput(proj().id, rel, lines.join('\n'));
      if (r && r.ok) {
        await window.api.openFolder(proj().id, 'output');
        toast('报告已生成：' + rel);
      } else {
        toast((r && r.error) || '报告生成失败');
      }
      break;
    }

    case 'decisions': {
      const evs = (DATA.history || []).filter(h => h.member === name || /审核|派发|创建任务|保存/.test(h.type || '')).slice(-40).reverse();
      showModal('决策与操作记录 · ' + name,
        evs.length ? '<div class="tablewrap"><table><thead><tr><th>时间</th><th>类型</th><th>内容</th></tr></thead><tbody>' +
          evs.map(h => `<tr><td style="white-space:nowrap">${fmtTime(h.at)}</td><td>${esc(h.type)}</td><td class="wrap">${esc(h.content || '')}</td></tr>`).join('') + '</tbody></table></div>'
        : '<div class="hint">暂无记录</div>', '关闭', null);
      break;
    }

    case 'dispatchlog': {
      const evs = (DATA.history || []).slice(-80).reverse();
      showModal('调度日志（全部事件）',
        '<div class="tablewrap"><table><thead><tr><th>时间</th><th>级别</th><th>类型</th><th>内容</th></tr></thead><tbody>' +
        evs.map(h => `<tr><td style="white-space:nowrap">${fmtTime(h.at)}</td><td>${esc(h.level || '')}</td><td>${esc(h.type)}</td><td class="wrap">${esc(h.content || '')}</td></tr>`).join('') +
        '</tbody></table></div>', '关闭', null);
      break;
    }

    case 'fileinfo': {
      const r = await window.api.listDir(proj() ? proj().id : '', 'output');
      showModal('输出目录文件信息',
        (r && r.ok && r.items && r.items.length)
          ? '<div class="tablewrap"><table><thead><tr><th>文件</th><th>大小</th><th>修改时间</th></tr></thead><tbody>' +
            r.items.map(f => `<tr><td class="wrap mono">${esc(f.name || f)}</td><td>${f.size != null ? f.size + ' B' : '—'}</td><td>${f.mtime ? fmtTime(f.mtime) : '—'}</td></tr>`).join('') +
            '</tbody></table></div>'
          : '<div class="hint">输出目录为空或读取失败：' + esc((r && r.error) || '') + '</div>', '关闭', null);
      break;
    }

    case 'devenv':
    case 'bridge': {
      const r = await window.api.systemInfo();
      showModal(act === 'devenv' ? '开发环境' : 'Native Bridge 状态',
        '<div class="kv">' +
        Object.keys(r || {}).map(k => `<span class="k">${esc(k)}</span><span class="v mono">${esc(JSON.stringify(r[k]) === '""' ? '' : String(Array.isArray(r[k]) || typeof r[k] === 'object' ? JSON.stringify(r[k]) : r[k]))}</span>`).join('') +
        '</div>', '关闭', null);
      break;
    }

    case 'exelog': {
      const m = member(name);
      showModal('执行日志 · ' + name, '<div class="workspace">' + esc((m && m.log) || '暂无运行日志') + '</div>', '关闭', null);
      break;
    }

    case 'projstruct': {
      const p = proj();
      showModal('项目结构 · ' + (p ? p.name : '—'),
        p ? `<div class="kv">
          <span class="k">原件只读</span><span class="v mono">${esc(p.sourceDir)}</span>
          <span class="k">输出可写</span><span class="v mono">${esc(p.outputDir)}</span>
          <span class="k">交接记录</span><span class="v mono">${esc(p.handoffDir)}</span>
          <span class="k">待确认</span><span class="v mono">${esc(p.pendingDir)}</span>
          <span class="k">任务数</span><span class="v">${(p.tasks || []).length}</span>
          <span class="k">标准</span><span class="v">${(p.standards || []).map(esc).join('、') || '—'}</span>
        </div>` : '<div class="hint">没有当前项目</div>', '关闭', null);
      break;
    }

    case 'openweb': {
      const m = member(name);
      if (!m || !m.webUrl) { toast('该成员没有配置网页入口'); break; }
      const r = await window.api.openWeb(m.webUrl);
      toast(r.ok ? '已打开网页入口（调度台无法验证登录状态）' : (r.error || '打开失败'));
      break;
    }

    case 'follow': {
      const open = my.filter(t => t.status === '等待交接' || t.status === '运行中' || t.status === '等待人工确认');
      showModal('待跟进事项 · ' + name,
        open.length ? '<div class="tablewrap"><table><thead><tr><th>编号</th><th>任务</th><th>状态</th><th>更新</th></tr></thead><tbody>' +
          open.map(t => `<tr><td class="mono">${esc(t.id)}</td><td class="wrap">${esc(t.title)}</td><td>${statusTag(t.status)}</td><td>${fmtTime(t.updatedAt)}</td></tr>`).join('') + '</tbody></table></div>'
        : '<div class="hint">暂无待跟进任务</div>', '关闭', null);
      break;
    }

    case 'trace': {
      const evs = (DATA.history || []).filter(h => h.member === name).slice(-50).reverse();
      showModal('执行轨迹 · ' + name,
        evs.length ? '<div class="tablewrap"><table><thead><tr><th>时间</th><th>类型</th><th>任务</th><th>内容</th></tr></thead><tbody>' +
          evs.map(h => `<tr><td style="white-space:nowrap">${fmtTime(h.at)}</td><td>${esc(h.type)}</td><td class="mono">${esc(h.taskId || '—')}</td><td class="wrap">${esc(h.content || '')}</td></tr>`).join('') + '</tbody></table></div>'
        : '<div class="hint">暂无执行轨迹（事件流中还没有该成员的记录）</div>', '关闭', null);
      break;
    }

    case 'approval': {
      const wait = my.filter(t => t.status === '等待人工确认');
      page = 'review';
      render();
      toast(wait.length ? '有 ' + wait.length + ' 个任务等待人工确认' : '该成员暂无待确认任务（已打开审核区）');
      break;
    }

    case 'authlog': {
      const withAuth = my.filter(t => t.authRecord);
      showModal('授权记录 · ' + name,
        withAuth.length ? '<div class="tablewrap"><table><thead><tr><th>任务</th><th>授权记录</th></tr></thead><tbody>' +
          withAuth.map(t => `<tr><td class="mono">${esc(t.id)}</td><td class="wrap">${esc(t.authRecord)}</td></tr>`).join('') + '</tbody></table></div>'
        : '<div class="hint">暂无授权记录（未涉及敏感操作的任务不登记）</div>', '关闭', null);
      break;
    }

    case 'organize': {
      const r = await window.api.listDir(proj() ? proj().id : '', 'output');
      showModal('资料整理 · 输出目录',
        (r && r.ok && r.items && r.items.length)
          ? '<div class="tablewrap"><table><thead><tr><th>文件</th><th>大小</th><th>修改时间</th></tr></thead><tbody>' +
            r.items.map(f => `<tr><td class="wrap mono">${esc(f.name || f)}</td><td>${f.size != null ? f.size + ' B' : '—'}</td><td>${f.mtime ? fmtTime(f.mtime) : '—'}</td></tr>`).join('') + '</tbody></table></div>'
          : '<div class="hint">输出目录为空</div>', '关闭', null);
      break;
    }

    case 'exportdoc': {
      wbAction('report', name);
      break;
    }

    default:
      toast('未知操作：' + act);
  }
}

/** 新建任务（预填负责人） */
function wbNewTask(owner) {
  const pool = (DATA.members || []).filter(m => m.enabled !== false);
  if (!pool.length) { toast('没有可用 Agent，请先新增或启用 Agent'); return; }
  showModal('新建任务' + (owner ? ' · 指派 ' + owner : ''),
    '<label class="field">任务标题</label><input type="text" id="wbTaskTitle" placeholder="例如：整理设备资料">' +
    '<label class="field">负责人</label><select id="wbTaskOwner">' +
    pool.map(m => `<option ${m.name === owner ? 'selected' : ''}>${esc(m.name)}</option>`).join('') +
    '</select><div id="wbTaskRuleHint" class="hint" style="margin:-2px 0 8px"></div>' +
    '<label class="field">设备编号</label><input type="text" id="wbTaskDevice" placeholder="设备编号待补">' +
    '<label class="field">预期交付物</label><input type="text" id="wbTaskExpect">' +
    '<label class="field">依据（标准条款 / 资料页码）</label><input type="text" id="wbTaskBasis">' +
    '<label class="field">任务类型（可选：analyze / execute / write / develop）</label><input type="text" id="wbTaskType">' +
    '<label class="field">工作区</label><select id="wbTaskWorkspace"><option value="shared">shared</option><option value="engineering">engineering</option><option value="accounting">accounting</option></select>' +
    '<label class="field">模型档位</label><select id="wbTaskTier"><option value="cheap">cheap（缺省）</option><option value="main">main（主力）</option><option value="review">review（终审）</option></select>' +
    '<label class="field"><input type="checkbox" id="wbTaskImportant"> 标记 important（允许使用 review 档位）</label>',
    '创建', async () => {
      const ownerName = $('wbTaskOwner').value;
      const spec = {
        owner: ownerName,
        title: $('wbTaskTitle').value.trim(),
        device: $('wbTaskDevice').value.trim(),
        expect: $('wbTaskExpect').value.trim(),
        basis: $('wbTaskBasis').value.trim(),
        taskType: $('wbTaskType').value.trim(),
        workspace: $('wbTaskWorkspace') ? $('wbTaskWorkspace').value : 'shared',
        modelTier: $('wbTaskTier') ? $('wbTaskTier').value : 'cheap',
        important: !!($('wbTaskImportant') && $('wbTaskImportant').checked)
      };
      if (!spec.title || !spec.owner) { toast('标题与负责人必填'); return false; }
      const om = member(spec.owner);
      const hit = ruleHit(om, [spec.title, spec.device, spec.expect, spec.basis].join(' '));
      if (hit) { toast('任务分配规则拦截：涉及「' + hit + '」，请改派其他 Agent'); return false; }
      const r = await window.api.createTask(spec);
      if (!r.ok) { toast(r.error || '创建失败'); return false; }
      await reload();
      toast('已创建 ' + r.task.id);
      return true;
    }, modal => {
      const sel = modal.querySelector('#wbTaskOwner');
      const hint = modal.querySelector('#wbTaskRuleHint');
      if (!sel || !hint) return;
      const upd = () => { const rt = ruleText(member(sel.value)); hint.textContent = rt ? ('任务分配规则 · ' + rt) : ''; };
      sel.addEventListener('change', upd);
      upd();
    });
}

// ---------- 模型服务页（AI Farm 2.0） ----------

function bindModels() {
  if (page === 'models' && !DATA.modelsLoaded) {
    DATA.modelsLoaded = true;
    Promise.all([
      window.api.modelsList(),
      (window.api.providerPanelGet ? window.api.providerPanelGet() : Promise.resolve(null))
    ]).then(([md, pp]) => {
      DATA.models = md;
      if (pp && pp.ok) DATA.providerPanel = pp.snapshot;
      if (page === 'models') render();
    }).catch(() => { DATA.modelsLoaded = false; });
  }
  if (page === 'models') bindProviderPanel();

  document.querySelectorAll('[data-mp]').forEach(b => b.addEventListener('click', async () => {
    const act = b.dataset.mp;
    const id = b.dataset.id;
    if (act === 'probe') {
      b.disabled = true;
      toast('正在探测模型服务商与成员接口…');
      const r = await window.api.modelsProbe();
      b.disabled = false;
      const md = await window.api.modelsList();
      DATA.models = md;
      if (r && r.ok) {
        const pv = Object.entries(r.providers || {}).map(([k, v]) => k + '=' + v.status).join('，');
        toast('探测完成：' + pv);
      } else {
        toast('探测完成（详见各服务商状态）');
      }
      render();
    } else if (act === 'refresh') {
      DATA.modelsLoaded = false;
      DATA.models = null;
      render();
    } else if (act === 'savemodel') {
      const input = $('mpModel-' + id);
      if (!input) return;
      const r = await window.api.modelsSave({ id: id, defaultModel: input.value.trim() });
      toast(r.ok ? '已保存默认模型' : (r.error || '保存失败'));
      const md = await window.api.modelsList();
      DATA.models = md;
      render();
    } else if (act === 'toggle') {
      const enable = b.dataset.v === '1';
      const r = await window.api.modelsSave({ id: id, enabled: enable });
      toast(r.ok ? (enable ? '已启用' : '已停用') : (r.error || '操作失败'));
      const md = await window.api.modelsList();
      DATA.models = md;
      render();
    } else if (act === 'add') {
      editProviderModal('');
    } else if (act === 'edit') {
      editProviderModal(id);
    } else if (act === 'delete') {
      deleteProviderConfirm(id, b.dataset.name || id);
    } else if (act === 'test') {
      const prov = ((DATA.models && DATA.models.providers) || []).find(x => x.id === id) || {};
      showModal('调用测试 · ' + (b.dataset.name || id),
        '<div class="hint">发送一条最小请求验证连通性；产生的 Token 用量会记入调用日志。密钥只从环境变量读取，本页不显示也不保存密钥。</div>' +
        '<label class="field">提示词</label><textarea id="mpTestPrompt" rows="3">用一句话介绍你自己</textarea>',
        '发送', async () => {
          const prompt = $('mpTestPrompt').value.trim() || 'ping';
          toast('调用中…');
          const r = await window.api.modelsCall({ providerId: id, prompt: prompt, maxTokens: 200 });
          if (!r.ok) {
            showModal('调用失败 · ' + id,
              '<div class="note">状态：' + esc(r.status || '') + '<br>原因：' + esc(r.error || '') + '</div>' +
              '<div class="hint">密钥通过环境变量 ' + esc(prov.apiKeyEnv || '（未配置环境变量名）') + ' 配置；本页绝不显示或存储密钥。</div>', '知道了', null);
            return true;
          }
          const usage = r.usage || {};
          showModal('调用成功 · ' + id,
            '<div class="workspace">' + esc(r.content || '（空响应）') + '</div>' +
            '<div class="hint">模型：' + esc(r.model) + ' · 耗时 ' + r.latencyMs + 'ms · tokens：' +
            (usage.totalTokens != null ? usage.totalTokens : '—') +
            (r.toolCalls && r.toolCalls.length ? ' · 工具请求（待审批）：' + r.toolCalls.map(t => esc(t.name)).join(', ') : '') + '</div>',
            '知道了', null);
          const md = await window.api.modelsList();
          DATA.models = md;
          return true;
        });
    }
  }));
}

/** 新增 / 编辑模型服务商（密钥只填环境变量名，绝不保存密钥值） */
function editProviderModal(id) {
  const isNew = !id;
  const p = isNew ? {
    id: '', name: '', baseUrl: '', apiKeyEnv: '', defaultModel: '',
    allowLocalHttp: false, allowCustomHost: false,
    models: [], capabilities: ['chat'], timeoutMs: 60000,
    retry: { maxAttempts: 1, backoffMs: 500 }, usageTracking: true, enabled: false, note: ''
  } : (((DATA.models && DATA.models.providers) || []).find(x => x.id === id) || {});
  if (!isNew && !p.id) { toast('未找到模型服务商：' + id); return; }
  const splitList = s => String(s || '').split(/[,，、\n]/).map(x => x.trim()).filter(Boolean);
  showModal(isNew ? '新增模型服务商' : '编辑模型服务商 · ' + p.name,
    '<div class="hint" style="margin-bottom:6px">使用 OpenAI Chat Completions 兼容协议。密钥只允许填写「环境变量名」（如 MY_LLM_API_KEY），密钥值请设置到系统环境变量中，调度台不会保存或显示密钥本身。</div>' +
    '<label class="field">服务商 ID（小写字母开头，仅字母/数字/_/-，创建后不可改）</label>' +
    '<input type="text" id="mpfId" value="' + esc(p.id || '') + '" ' + (isNew ? '' : 'disabled') + ' placeholder="例如 my_llm">' +
    '<label class="field">显示名称</label><input type="text" id="mpfName" value="' + esc(p.name || '') + '" placeholder="例如 我的自建模型网关">' +
    '<label class="field">接口地址（https；仅本机 localhost / 127.0.0.1 可在勾选下方选项后使用 http）</label>' +
    '<input type="text" id="mpfBaseUrl" class="mono" value="' + esc(p.baseUrl || '') + '" placeholder="https://api.example.com/v1/chat/completions">' +
    '<label class="field"><input type="checkbox" id="mpfAllowLocalHttp" ' + (p.allowLocalHttp ? 'checked' : '') + '> 允许本机回环 HTTP（仅限 localhost / 127.0.0.1 / ::1，用于本地模型）</label>' +
    '<label class="field"><input type="checkbox" id="mpfAllowCustomHost" ' + (p.allowCustomHost ? 'checked' : '') + '> 允许自定义域名（官方服务商/密钥使用自建网关或反代时需显式确认）</label>' +
    '<label class="field">密钥环境变量名（只填变量名，不要填密钥）</label>' +
    '<input type="text" id="mpfApiKeyEnv" class="mono" value="' + esc(p.apiKeyEnv || '') + '" placeholder="MY_LLM_API_KEY">' +
    '<label class="field">默认模型</label><input type="text" id="mpfDefaultModel" class="mono" value="' + esc(p.defaultModel || '') + '" placeholder="model-name">' +
    '<label class="field">可选模型（逗号分隔，仅展示/选择用）</label><input type="text" id="mpfModels" value="' + esc((p.models || []).join(',')) + '">' +
    '<label class="field">能力（逗号分隔，如 chat,function-calling）</label><input type="text" id="mpfCaps" value="' + esc((p.capabilities || []).join(',')) + '">' +
    '<label class="field">超时（毫秒）</label><input type="number" id="mpfTimeout" value="' + esc(p.timeoutMs || 60000) + '">' +
    '<label class="field">最大重试次数 / 重试间隔（毫秒）</label>' +
    '<input type="number" id="mpfMaxAttempts" value="' + esc((p.retry && p.retry.maxAttempts) || 1) + '" style="width:100px"> ' +
    '<input type="number" id="mpfBackoff" value="' + esc((p.retry && p.retry.backoffMs) || 500) + '" style="width:120px">' +
    '<label class="field">启用状态</label><select id="mpfEnabled"><option value="1" ' + (p.enabled ? 'selected' : '') + '>启用</option><option value="0" ' + (!p.enabled ? 'selected' : '') + '>停用</option></select>' +
    '<label class="field">备注（可选）</label><input type="text" id="mpfNote" value="' + esc(p.note || '') + '">',
    isNew ? '创建' : '保存',
    async () => {
      const payload = {
        id: isNew ? $('mpfId').value.trim() : p.id,
        create: isNew,
        name: $('mpfName').value.trim(),
        baseUrl: $('mpfBaseUrl').value.trim(),
        allowLocalHttp: !!($('mpfAllowLocalHttp') && $('mpfAllowLocalHttp').checked),
        allowCustomHost: !!($('mpfAllowCustomHost') && $('mpfAllowCustomHost').checked),
        apiKeyEnv: $('mpfApiKeyEnv').value.trim(),
        defaultModel: $('mpfDefaultModel').value.trim(),
        models: splitList($('mpfModels').value),
        capabilities: splitList($('mpfCaps').value),
        timeoutMs: Number($('mpfTimeout').value) || 60000,
        retry: { maxAttempts: Number($('mpfMaxAttempts').value) || 1, backoffMs: Number($('mpfBackoff').value) || 500 },
        enabled: $('mpfEnabled').value === '1',
        note: $('mpfNote').value.trim()
      };
      const r = await window.api.modelsSave(payload);
      if (!r.ok) { toast(r.error || '保存失败'); return false; }
      DATA.models = await window.api.modelsList();
      render();
      toast(isNew ? '已新增模型服务商 ' + payload.id : '已保存模型服务商 ' + payload.id);
      return true;
    });
}

/** 删除模型服务商（被 Agent 引用时会由主进程拒绝） */
function deleteProviderConfirm(id, name) {
  showModal('删除模型服务商 · ' + name,
    '<div class="note">将删除自定义/默认服务商配置 <b>' + esc(id) + '</b>（仅影响本机用户数据目录的 models.json，不改源码默认配置）。<br>' +
    '如果仍有 Agent 选用该服务商，删除会被拒绝，请先在这些 Agent 的编辑页改换连接方式。</div>',
    '确认删除', async () => {
      const r = await window.api.modelsSave({ id: id, delete: true });
      if (!r.ok) { toast(r.error || '删除失败'); return false; }
      DATA.models = await window.api.modelsList();
      render();
      toast('已删除模型服务商 ' + id);
      return true;
    }, null, { highRisk: true });
}

/** 工作台任务快捷过滤 */
function wbTasksOf(name) {
  return tasks().filter(t => t.owner === name);
}

// 工作台指派（智能分配弹窗内）：统一走 task:transfer，确保同步关闭在途台账并校验规则
document.addEventListener('click', async ev => {
  const el = ev.target.closest('[data-wbassign]');
  if (!el) return;
  const parts = String(el.dataset.wbassign).split('|');
  if (parts.length !== 2) return;
  const t = findTask(parts[0]);
  if (t && t.owner === parts[1]) {
    toast('当前已是该负责人');
    return;
  }
  const r = await window.api.transferTask({ taskId: parts[0], to: parts[1], reason: '智能推荐指派' });
  if (r.ok) {
    await reload();
    toast('已转交 ' + parts[0] + ' → ' + parts[1] + (r.resetStatus ? '（状态重置为空闲）' : ''));
  } else {
    toast(r.error || '指派失败');
  }
});

/** 探测本机已安装的 AI 客户端（只展示真实存在的路径，可一键复制） */
async function showDetectedClients() {
  const r = await window.api.detectClients();
  const found = (r && r.found) || {};
  const names = Object.keys(found);
  const body = names.length
    ? '<div class="hint" style="margin-bottom:8px">以下是本机真实存在的客户端路径，可复制后填入成员的「客户端可执行文件」。</div>' +
      '<div class="tablewrap"><table><thead><tr><th>客户端</th><th>实际路径</th></tr></thead><tbody>' +
      names.map(n => `<tr><td>${esc(n)}</td><td class="mono wrap">${esc(found[n])}</td></tr>`).join('') +
      '</tbody></table></div>'
    : '<div class="hint">未在本机常见安装位置发现已知客户端（WorkBuddy / Antigravity / Gemini / 豆包）。<br>' +
      '如果客户端装在自定义目录，请在成员「接入设置」里直接填写完整路径（支持 ${HOME} 占位符）。</div>';
  showModal('本机客户端探测', body, '知道了', null);
}

/** 打开成员网页入口（仅 https；打开网页不等于已连接，也不代表已登录） */
async function openMemberWeb(name) {
  const m = member(name);
  if (!m || !m.webUrl) { toast('该成员没有配置网页入口'); return; }
  const r = await window.api.openWeb(m.webUrl);
  toast(r.ok ? '已打开网页入口（调度台无法验证登录状态）' : (r.error || '打开失败'));
}

/** 启用 / 停用 Agent（只影响调度台展示与派单，不影响对方账号；连接状态不变） */
async function toggleMember(name) {
  const a = (DATA.agents || {})[name];
  if (!a) return;
  const enable = a.enabled === false;
  const r = await window.api.updateMember(name, { enabled: enable });
  if (!r.ok) { toast(r.error || '操作失败'); return; }
  await window.api.probe();
  await reload();
  toast((enable ? '已启用 ' : '已停用 ') + name);
}

/** 删除 Agent（含二次确认；有进行中任务的会被主进程拒绝） */
function removeMember(name) {
  const m = member(name);
  if (!m) return;
  showModal('删除 Agent · ' + name,
    '<div class="note">将删除 Agent <b>' + esc(name) + '</b> 的配置（角色、能力、连接方式、分配规则）。<br>' +
    '已产生的历史任务记录会保留，便于追溯；工作台入口随配置移除。<br>' +
    '如果该 Agent 仍有「等待交接 / 运行中 / 等待人工确认」任务，删除会被拒绝，请先完成、取消或改派。</div>',
    '确认删除', async () => {
      const r = await window.api.deleteMember(name);
      if (!r.ok) { toast(r.error || '删除失败'); return false; }
      await window.api.probe();
      await reload();
      if (window.wbMember === name) {
        window.wbMember = (DATA.adapters[0] && DATA.adapters[0].displayName) || '';
        render();
      }
      toast('已删除 Agent：' + name);
      return true;
    }, null, { highRisk: true });
}

/**
 * 任务分配规则命中检查：任务文本命中成员的「不适合」关键词时返回命中的条目。
 * 例如外部网页端成员不承接 Windows 本机操作 / 底层硬件控制 / 本地源码修改。
 */
function ruleHit(m, text) {
  const t = String(text || '').toLowerCase().replace(/\s+/g, '');
  const list = (m && m.notSuitableFor) || [];
  for (const p of list) {
    const tokens = String(p).toLowerCase().split(/[\s,，、/]+/).filter(Boolean);
    const cands = [];
    for (const tok of tokens) {
      cands.push(tok);
      const core = tok.replace(/(操作|设计|访问|修改|处理)$/, '');
      if (core.length >= 2) cands.push(core);
    }
    if (cands.some(c => c.length >= 2 && t.indexOf(c) >= 0)) return p;
  }
  return '';
}

/** 成员任务分配规则文本 */
function ruleText(m) {
  if (!m) return '';
  const s = (m.suitableFor || []), n = (m.notSuitableFor || []);
  if (!s.length && !n.length) return '';
  return '适合：' + (s.join('、') || '—') + '　不适合：' + (n.join('、') || '—');
}

/** 任务详情文本 */
function taskDetail(t) {
  return [
    '设备编号：' + (t.device || '待补'),
    '负责人：' + t.owner,
    '输入文件：' + ((t.input || []).join('、') || '—'),
    '预期交付物：' + (t.expect || '—'),
    '验收标准：' + (t.acceptance || '—'),
    '执行方式：' + (t.execMode || '—'),
    '依据：' + (t.basis || '—'),
    '退回原因：' + (t.returnReason || '—'),
    '结果路径：' + (t.output || '—'),
    '审核状态：' + (t.review || '待确认'),
    '任务状态：' + (t.status || '空闲'),
    '派发时间：' + fmtTime(t.assignedAt),
    '开始时间：' + fmtTime(t.startedAt),
    '结束时间：' + fmtTime(t.finishedAt),
    '失败原因：' + (t.failReason || '—'),
    '授权记录：' + (t.authRecord || '—'),
    '最近更新：' + fmtTime(t.updatedAt),
    '',
    '说明：涉及标准规范的技术结论须注明版本及条款，或原始资料的文件名与页码；没有依据的标为「待确认」。'
  ].join('\n');
}

// ---------- 手动交接 ----------
async function doHandoff(taskId, preferredMode) {
  const t = findTask(taskId);
  if (!t) return;
  const m = member(t.owner);
  // 真实执行方式：本地客户端路径存在时可选「本地客户端执行」，否则为「手动交接」
  const execMode = preferredMode || (!t.execMode
    ? (m && m.client ? '本地客户端执行' : '手动交接')
    : t.execMode);
  const r = await window.api.handoffPrompt(proj().id, taskId, t.owner, execMode);
  if (!r.ok) { toast(r.error || '生成失败'); return; }
  const pv = $('promptView');
  if (pv) pv.textContent = r.prompt;
  // 派工默认 dry-run：先预览任务/执行者/预计额度，确认后才传 confirm:true 真实派发
  const previewRes = await window.api.dispatchPreview(proj().id, taskId, t.owner, 'handoff', r.prompt);
  if (!previewRes || !previewRes.ok) { toast((previewRes && previewRes.error) || '预览失败'); return; }
  const pvData = previewRes.preview || {};
  const qData = pvData.quota || {};
  const warnHtml = Array.isArray(pvData.warnings) && pvData.warnings.length
    ? `<div class="note" style="margin:8px 0">${pvData.warnings.map(w => esc(w)).join('<br>')}</div>`
    : '';
  const openHandoffModal = async () => {
    const mh = await window.api.markHandoff(proj().id, taskId, t.owner, execMode, undefined, { confirm: true });
    if (!mh.ok) { toast(mh.error || '派发失败'); return false; }
    if (mh.alreadyDispatched) {
      toast('该任务已有未回收的派发记录，已复用原交接（不重复派发）');
    }
    const ext = !!(m && m.type === '外部 AI Agent');
    const webOnly = !!(m && !m.client && m.webUrl);
    const extHint = ext
      ? '<div class="note" style="margin-bottom:8px">' + esc(t.owner) +
        ' 是外部 AI Agent（' + esc(webOnly ? '网页端 / 客户端' : '手动交接') +
        '）：调度台无法自动派单或验证登录状态，连接状态以实际探测为准。' +
        '请复制提示词，打开入口后在对方应用内粘贴执行，再把结果带回导入。<br>' +
        '敏感操作（发送邮件、下单、提交重要表单、付款等）必须由本人在 ' + esc(t.owner) + ' 端逐次批准，并在此登记授权记录。</div>'
      : '';
    showModal(execMode + ' · ' + t.id,
      extHint +
      '<div class="hint" style="margin-bottom:8px">执行方式：<b>' + esc(execMode) +
      '</b>。提示词（含任务目标、上下文、已有成果、验收标准）仅落盘到本机交接记录目录，不会自动外发敏感文件。' +
      '复制后粘贴到 ' + esc(t.owner) + '，把结果带回导入并等待人工审核。</div>' +
      '<textarea id="mPrompt" rows="10" class="mono">' + esc(r.prompt) + '</textarea>' +
      '<label class="field">导入结果（粘贴 ' + esc(t.owner) + ' 的回复）</label>' +
      '<textarea id="mResult" rows="6"></textarea>' +
      '<label class="field">结果文件路径（可选，写入输出目录）</label>' +
      '<input type="text" id="mOutput" placeholder="02_输出_可写/xxx.pdf">' +
      '<label class="field">授权记录（可选：敏感操作的确认情况，如「已确认在 Muse 端发送邮件」「未涉及敏感操作」）</label>' +
      '<input type="text" id="mAuth" placeholder="未涉及敏感操作">',
      '复制提示词 · 打开 ' + esc(t.owner) + ' · 导入结果',
      async () => {
        const prompt = $('mPrompt').value;
        const content = $('mResult').value;
        const output = $('mOutput').value.trim();
        const auth = $('mAuth') ? $('mAuth').value.trim() : '';
        const imp = await window.api.importResult(proj().id, taskId, t.owner, content, output, auth);
        if (!imp.ok) { toast(imp.error || '导入失败'); return false; }
        await reload();
        toast('结果已导入，任务进入等待人工确认');
        return true;
      },
      modal => {
        const copyBtn = modal.querySelector('.mcopy');
        if (copyBtn) copyBtn.addEventListener('click', () => {
          const txt = modal.querySelector('#mPrompt').value;
          navigator.clipboard.writeText(txt)
            .then(() => toast('提示词已复制'))
            .catch(() => {
              const ta = modal.querySelector('#mPrompt');
              ta.select();
              document.execCommand('copy');
              toast('提示词已复制');
            });
        });
        const openBtn = modal.querySelector('.mopen');
        if (openBtn) {
          if (m && m.client) {
            openBtn.addEventListener('click', async () => {
              const res = await window.api.openClient(m.client);
              toast(res.ok ? '已启动客户端（连接状态需另行验证）' : (res.error || '启动失败'));
            });
          } else if (m && m.webUrl) {
            openBtn.textContent = '打开网页入口';
            openBtn.addEventListener('click', async () => {
              const res = await window.api.openWeb(m.webUrl);
              toast(res.ok ? '已打开网页入口（调度台无法验证登录状态）' : (res.error || '打开失败'));
            });
          } else {
            openBtn.style.display = 'none';
          }
        }
      });
    return true;
  };
  const trData = pvData.tierRouting || null;
  const availModels = (trData && Array.isArray(trData.availableModels)) ? trData.availableModels : [];
  const modelOvHtml = availModels.length
    ? ` <select id="dryModelOverride" style="width:auto;max-width:220px;margin-left:6px">` +
      `<option value="">模型：自动推荐</option>` +
      availModels.map(m => `<option value="${esc(m.id)}">${esc((m.displayName || m.id) + (m.purpose ? ' — ' + m.purpose.slice(0, 14) : ''))}</option>`).join('') +
      `</select>`
    : '';
  const tierHtml = trData
    ? `<span class="k">分档路由建议</span><span class="v"><span id="dryTierText">${esc(trData.label || '—')} · 建议 ${esc(trData.recommendedMember || '—')}</span> ` +
      `<select id="dryTierOverride" style="width:auto;min-width:160px;margin-left:6px">` +
      `<option value="">自动建议</option>` +
      `<option value="light">强制轻活（豆包 / 方舟）</option>` +
      `<option value="review">强制设计审查（Gemini）</option>` +
      `<option value="heavy">强制重活（Antigravity）</option>` +
      `</select>${modelOvHtml}</span>` +
      `<span class="k">模型 / 思考强度</span><span class="v" id="dryTierModelEffort">${esc(trData.modelDisplayName || trData.model || '未指定（UNMEASURED）')} · 思考强度：<b>${esc(trData.thinkingEffort || 'auto')}</b>${trData.modelPurpose ? ` · <span class="hint">${esc(trData.modelPurpose)}</span>` : ''}</span>`
    : '';
  showModal('派工 dry-run 预览 · ' + t.id,
    `<div class="hint" style="margin-bottom:8px">默认处于 <b>dry-run</b> 预览模式：确认前不会写入台账、不会修改任务状态。</div>` +
    `<div class="kv">` +
    `<span class="k">任务</span><span class="v">${esc(t.id)} · ${esc(t.title)}</span>` +
    `<span class="k">执行者</span><span class="v">${esc(t.owner)}（${esc(execMode)}）</span>` +
    `<span class="k">档位 / 预计额度</span><span class="v">${esc(qData.tier || 'cheap')} · ${qData.estimatedTokens != null ? esc(qData.estimatedTokens + ' tok（粗估）') : '—'} ${honestGateTag(qData.gateStatus || 'UNMEASURED', qData.reason || '')}</span>` +
    tierHtml +
    `</div>${warnHtml}`,
    '确认派发',
    async () => !(await openHandoffModal()),
    modal => {
      const sel = modal.querySelector('#dryTierOverride');
      const modelSel = modal.querySelector('#dryModelOverride');
      const refreshDryTier = async () => {
        const ov = sel ? (sel.value || '') : '';
        const mm = modelSel ? (modelSel.value || '') : '';
        const r2 = await window.api.tierRoutingClassify({ task: t, override: ov, manualModel: mm });
        if (r2 && r2.ok && r2.result) {
          const el = modal.querySelector('#dryTierText');
          if (el) el.textContent = `${r2.result.label} · 建议 ${r2.result.recommendedMember}${r2.result.overridden ? '（已手动覆盖）' : ''}`;
          const meEl = modal.querySelector('#dryTierModelEffort');
          if (meEl) {
            meEl.innerHTML = `${esc(r2.result.modelDisplayName || r2.result.model || '未指定（UNMEASURED）')} · 思考强度：<b>${esc(r2.result.thinkingEffort || 'auto')}</b>${r2.result.modelPurpose ? ` · <span class="hint">${esc(r2.result.modelPurpose)}</span>` : ''}`;
          }
        }
      };
      if (sel) sel.addEventListener('change', refreshDryTier);
      if (modelSel) modelSel.addEventListener('change', refreshDryTier);
    }, { highRisk: true });
}

// ---------- 官方接口派发 ----------
async function doApiDispatch(taskId) {
  const t = findTask(taskId);
  if (!t) return;
  const m = member(t.owner);
  if (!m || m.conn !== '可用') {
    if (m && m.type === '外部 AI Agent') {
      showModal('外部 Agent 无官方接口',
        '<div class="hint">' + esc(t.owner) + ' 是外部 AI Agent，连接状态 = <b>' + esc(m.agentState || '未连接') + '</b>。<br><br>' +
        (t.owner === 'Meta Muse'
          ? 'Meta 未提供可被调度台调用的公开 API / OAuth / 官方 MCP Server，调度台无法自动派单或回传结果，'
          : '该 Agent 当前未配置可用的官方接口（或接口尚未通过授权探测），调度台无法自动派单或回传结果，') +
        '因此不提供「官方接口派发」。<br><br>' +
        '请使用「手动交接」：复制提示词 → 打开网页入口或客户端 → 在 ' + esc(t.owner) +
        ' 内粘贴执行 → 把结果带回导入；敏感操作须由本人确认并在授权记录中登记。</div>', '知道了', null);
      return;
    }
    showModal('官方接口当前不可用',
      '<div class="hint">检测结果：连接状态 = <b>' + esc(m ? m.conn : '未验证') + '</b>（' +
      esc(m ? (m.connDetail || '') : '') + '）。<br><br>' +
      '官方接口派发需要该成员的 CLI 已完成独立授权。WorkBuddy 桌面端自带 <span class="mono">codebuddy</span> CLI，' +
      '但该 CLI 需要独立登录，桌面端登录态不共享。<br><br>' +
      '如需启用，请在终端执行：<br><span class="mono">codebuddy /login</span><br>' +
      '或配置 API Key：<span class="mono">CODEBUDDY_API_KEY=...</span>' +
      '（中国版另需 <span class="mono">CODEBUDDY_INTERNET_ENVIRONMENT=internal</span>）。<br><br>' +
      '在此之前请使用「手动交接」。</div>', '知道了', null);
    return;
  }
  const dry = await window.api.dispatch(proj().id, taskId, t.owner, '', undefined, undefined, { confirm: false });
  if (!dry || !dry.ok) { toast((dry && dry.error) || '预览失败'); return; }
  const pv = dry.preview || {};
  const qData = pv.quota || {};
  const trDataApi = pv.tierRouting || null;
  const tierHtmlApi = trDataApi
    ? `<span class="k">模型 / 思考强度</span><span class="v" id="dryTierModelEffort">${esc(trDataApi.model || '未指定（UNMEASURED）')} · 思考强度：<b>${esc(trDataApi.thinkingEffort || 'auto')}</b></span>`
    : '';
  showModal('派工 dry-run 预览 · ' + t.id,
    `<div class="hint" style="margin-bottom:8px">默认处于 <b>dry-run</b> 预览模式：确认后才会调用官方接口并记录台账。</div>` +
    `<div class="kv">` +
    `<span class="k">任务</span><span class="v">${esc(t.id)} · ${esc(t.title)}</span>` +
    `<span class="k">执行者</span><span class="v">${esc(t.owner)}（官方接口）</span>` +
    `<span class="k">档位 / 预计额度</span><span class="v">${esc(qData.tier || 'cheap')} · ${qData.estimatedTokens != null ? esc(qData.estimatedTokens + ' tok（粗估）') : '—'} ${honestGateTag(qData.gateStatus || 'UNMEASURED', qData.reason || '')}</span>` +
    tierHtmlApi +
    `</div>`,
    '确认派发',
    async () => {
      toast('正在派发给 ' + t.owner + '…');
      const r = await window.api.dispatch(proj().id, taskId, t.owner, '', undefined, undefined, { confirm: true });
      await reload();
      if (r.ok) toast(t.owner + ' 已返回结果，需人工审核后才能标记完成');
      else toast(r.error || '派发失败');
      return true;
    }, null, { highRisk: true });
}

// ---------- 任务拆解 / 转交 / 重试 / 结果汇总 ----------

/** 拆解任务：串行（链式依赖）/ 并行（独立子任务），可自动推荐负责人并生成汇总子任务 */
function splitTask(parentId) {
  const p = findTask(parentId);
  if (!p) { toast('任务不存在：' + parentId); return; }
  const enabled = (DATA.members || []).filter(m => m.enabled !== false);
  const coord = (DATA.scheduler && DATA.scheduler.coordinator) || '';
  showModal('拆解任务 · ' + parentId + ' ' + p.title,
    '<div class="hint">每行一个子任务，格式：<span class="mono">标题 | 负责人(留空自动推荐) | 任务类型(可选) | 验收标准(可选)</span>。<br>' +
    '串行 = 后一个依赖前一个；并行 = 子任务互不依赖。汇总子任务会指派给总调度官（' + esc(coord || '未指定，回退父任务负责人') + '）并依赖全部子任务。</div>' +
    '<label class="field">执行方式</label><select id="spMode"><option value="serial">串行执行（链式依赖）</option><option value="parallel">并行执行（互不依赖）</option></select>' +
    '<label class="field">子任务列表</label>' +
    '<textarea id="spSteps" rows="6" placeholder="资料检索与分析 | | analyze&#10;标准条款核对 | Gemini | review&#10;报告撰写 | 豆包 | write">' + esc(p.title || '') + ' | | analyze</textarea>' +
    '<label class="field">汇总</label><select id="spAggregate"><option value="1">生成汇总子任务（依赖全部子任务，指派总调度官）</option><option value="0">不生成汇总子任务</option></select>' +
    '<div class="hint">可用 Agent：' + esc(enabled.map(m => m.name).join('、') || '无（请先创建/启用 Agent）') + '</div>',
    '创建子任务', async () => {
      const raw = $('spSteps').value.split('\n').map(x => x.trim()).filter(Boolean);
      if (!raw.length) { toast('请至少填写一个子任务'); return false; }
      const steps = raw.map(line => {
        const parts = line.split('|').map(x => x.trim());
        return { title: parts[0] || '', owner: parts[1] || '', taskType: parts[2] || '', acceptance: parts[3] || '' };
      });
      const r = await window.api.splitTask({
        parentTaskId: parentId,
        mode: $('spMode').value,
        aggregate: $('spAggregate').value === '1',
        steps: steps
      });
      if (!r.ok) { toast(r.error || '拆解失败'); return false; }
      await reload();
      toast('已创建 ' + r.tasks.length + ' 个子任务' + (r.aggregate ? ' + 汇总任务 ' + r.aggregate.id : ''));
      return true;
    });
}

/** 转交任务给另一个可用 Agent */
function transferTask(taskId) {
  const t = findTask(taskId);
  if (!t) { toast('任务不存在：' + taskId); return; }
  const candidates = (DATA.members || []).filter(m => m.enabled !== false && m.name !== t.owner);
  if (!candidates.length) { toast('没有其他可用 Agent 可转交'); return; }
  showModal('转交任务 · ' + taskId + ' ' + t.title,
    '<div class="hint">当前负责人：<b>' + esc(t.owner) + '</b>。转交后任务负责人改为目标 Agent；如果任务处于等待交接/运行中/等待人工确认，会重置为「空闲」以便重新派发。已产生的记录保留。</div>' +
    '<label class="field">转交给</label><select id="trTo">' + candidates.map(m =>
      `<option value="${esc(m.name)}">${esc(m.name)} · ${esc(m.role || m.duty || '')}</option>`).join('') + '</select>' +
    '<label class="field">转交说明（可选）</label><input type="text" id="trReason" placeholder="例如：原负责人并发已满 / 专业更匹配">',
    '确认转交', async () => {
      const r = await window.api.transferTask({ taskId: taskId, to: $('trTo').value, reason: $('trReason').value.trim() });
      if (!r.ok) { toast(r.error || '转交失败'); return false; }
      await reload();
      toast('已转交给 ' + r.to + (r.resetStatus ? '（状态重置为空闲）' : ''));
      return true;
    }, null, { highRisk: true });
}

/** 重试失败/已取消任务：回到空闲并累加 retryCount，可重新交接 */
async function retryTask(taskId) {
  const r = await window.api.retryTask({ taskId: taskId });
  if (!r.ok) { toast(r.error || '重试失败'); return; }
  await reload();
  toast('任务 ' + taskId + ' 已重置为空闲（第 ' + (r.task.retryCount || 1) + ' 次重试）');
}

/** 汇总当前项目全部任务与待确认事项，写入 02_输出_可写 */
async function aggregateProject() {
  const r = await window.api.aggregateProject();
  if (!r.ok) { toast(r.error || '汇总失败'); return; }
  await reload();
  toast('已生成项目结果汇总：' + r.file);
}

// ---------- 双模型赛马与段落批注 UI ----------

function openRaceModal(taskId) {
  const t = findTask(taskId);
  if (!t) { toast('任务不存在：' + taskId); return; }
  (async () => {
    const md = await ensureModelsForForm();
    const enabled = ((md && md.providers) || []).filter(p => p && p.enabled);
    const hasEnough = enabled.length >= 2;
    const provOpts = enabled.map(p => `<option value="${esc(p.id)}">${esc(p.name)}（${esc(p.defaultModel || p.id)}）</option>`).join('');
    const guide = !hasEnough
      ? `<div class="note" style="margin-bottom:8px">当前仅检测到 ${enabled.length} 个已启用的模型服务商（至少需要 2 个）。请先前往「模型服务」页启用服务商并配置对应环境变量密钥后再发起赛马。</div>`
      : '';
    showModal('双模型赛马 · ' + t.id + ' ' + (t.title || ''),
      guide +
      '<div class="hint" style="margin-bottom:8px">对同一任务并行调用两个候选模型，并排展示结果、耗时与费用估算。系统绝不自动选胜，须由人工点击「选为胜者」后写入任务结果并记入台账。</div>' +
      '<div class="row wrap" style="gap:10px;align-items:flex-end">' +
      '<div><label class="field">选择方式</label><select id="raceModeSel"><option value="provider">按服务商选择</option><option value="tier">按档位选择</option></select></div>' +
      '<div id="raceProvWrap" class="row wrap" style="gap:10px">' +
      `<div><label class="field">候选 A</label><select id="raceCandA">${provOpts || '<option value="">（无已启用服务商）</option>'}</select></div>` +
      `<div><label class="field">候选 B</label><select id="raceCandB">${provOpts || '<option value="">（无已启用服务商）</option>'}</select></div>` +
      '</div>' +
      '<div id="raceTierWrap" class="row wrap" style="gap:10px;display:none">' +
      '<div><label class="field">档位 A</label><select id="raceTierA"><option value="cheap">cheap</option><option value="main" selected>main</option><option value="review">review</option></select></div>' +
      '<div><label class="field">档位 B</label><select id="raceTierB"><option value="cheap">cheap</option><option value="main">main</option><option value="review" selected>review</option></select></div>' +
      '</div>' +
      '<button class="btn sm primary" id="btnRunRace" ' + (hasEnough ? '' : 'disabled') + '>开始并行赛马</button>' +
      '</div>' +
      '<div id="raceResultsArea" style="margin-top:12px"><div class="hint">点击「开始并行赛马」查看并排对比结果</div></div>',
      '关闭', null,
      modal => {
        const modeSel = modal.querySelector('#raceModeSel');
        const pw = modal.querySelector('#raceProvWrap');
        const tw = modal.querySelector('#raceTierWrap');
        const cb = modal.querySelector('#raceCandB');
        if (cb && cb.options.length >= 2) cb.selectedIndex = 1;
        if (modeSel) {
          modeSel.addEventListener('change', () => {
            const isTier = modeSel.value === 'tier';
            pw.style.display = isTier ? 'none' : 'flex';
            tw.style.display = isTier ? 'flex' : 'none';
          });
        }
        const runBtn = modal.querySelector('#btnRunRace');
        const area = modal.querySelector('#raceResultsArea');
        if (!runBtn || !area) return;
        runBtn.addEventListener('click', async () => {
          runBtn.disabled = true;
          area.innerHTML = '<div class="hint">正在并行调用两个模型，请稍候…</div>';
          const isTier = modeSel && modeSel.value === 'tier';
          const payload = { taskId: t.id };
          if (isTier) {
            payload.tiers = [modal.querySelector('#raceTierA').value, modal.querySelector('#raceTierB').value];
          } else {
            payload.candidates = [
              { providerId: modal.querySelector('#raceCandA').value },
              { providerId: modal.querySelector('#raceCandB').value }
            ];
          }
          const res = await window.api.modelsRace(payload);
          runBtn.disabled = false;
          if (!res || (!res.ok && !Array.isArray(res.results))) {
            area.innerHTML = `<div class="note">${esc((res && res.error) || '赛马调用失败，请检查模型配置')}</div>`;
            return;
          }
          const entries = Array.isArray(res.results) ? res.results : [];
          area.innerHTML = '<div class="grid g2" style="gap:10px">' + entries.map((e, idx) => `
            <div class="mcard" style="padding:10px">
              <div class="row" style="justify-content:space-between;margin-bottom:6px">
                <b>候选 ${idx === 0 ? 'A' : 'B'}：${esc(e.providerId)} / ${esc(e.model || '—')}</b>
                <span class="tag ${e.ok ? 'green' : 'red'}">${e.ok ? '成功' : '失败'}</span>
              </div>
              <div class="hint" style="margin-bottom:6px">耗时：${esc(e.latencyMs != null ? e.latencyMs + 'ms' : '—')} · Token：${esc((e.usage && e.usage.totalTokens) != null ? e.usage.totalTokens : '—')} · 估算费用：$${esc(Number(e.estimatedCostUsd || 0).toFixed(5))}</div>
              <div class="workspace mono" style="max-height:180px;overflow:auto;white-space:pre-wrap">${esc(e.ok ? (e.content || '（空响应）') : (e.error || '调用失败'))}</div>
              ${e.ok ? `<div style="margin-top:8px"><button class="btn sm primary" data-pick-race="${idx}">选为胜者并写入结果</button></div>` : ''}
            </div>`).join('') + '</div>';
          area.querySelectorAll('[data-pick-race]').forEach(btn => {
            btn.addEventListener('click', async () => {
              const cand = entries[Number(btn.dataset.pickRace)];
              if (!cand || !cand.ok) return;
              const sr = await window.api.taskRaceSelect({
                taskId: t.id,
                candidate: cand,
                raceSummary: res.comparisonMarkdown || ''
              });
              if (!sr.ok) { toast(sr.error || '写入失败'); return; }
              await reload();
              toast('已选定胜者并写入「等待人工确认」');
              closeModal();
            });
          });
        });
      });
  })();
}

function openAnnotateModal(taskId) {
  const t = findTask(taskId);
  if (!t) { toast('任务不存在：' + taskId); return; }
  const roundNum = (Array.isArray(t.annotationRounds) ? t.annotationRounds.length : 0) + 1;
  const seedText = t.returnReason || t.log || '';
  showModal('段落批注打回 · ' + t.id + '（第 ' + roundNum + ' 轮）',
    '<div class="hint" style="margin-bottom:6px">粘贴或编辑上轮结果文本（空行分段），点击「按段落拆分」后可逐段标记「同意 / 质疑 / 改写要求」并填写批注；提交后走现有退回流并持久化批注记录。</div>' +
    '<textarea id="annSourceText" rows="5" placeholder="粘贴需要逐段批注的结果正文（段与段之间留一个空行）">' + esc(seedText) + '</textarea>' +
    '<div class="row" style="margin:6px 0"><button class="btn sm" id="btnSplitParas">按段落拆分</button></div>' +
    '<div id="annParaList"></div>' +
    '<label class="field">总体意见（可选）</label><input type="text" id="annSummaryNote" placeholder="例如：整体框架可用，请重点补充第 2 段来源">',
    '汇总批注并打回重派',
    async () => {
      const src = $('annSourceText').value;
      const rows = Array.from(document.querySelectorAll('#annParaList [data-pidx]'));
      const annotations = rows.map(row => ({
        paragraphIndex: Number(row.dataset.pidx),
        kind: row.querySelector('select').value,
        comment: row.querySelector('input').value.trim()
      })).filter(a => a.comment);
      const summaryNote = $('annSummaryNote').value.trim();
      if (!annotations.length && !summaryNote) {
        toast('请至少填写一条段落批注或总体意见');
        return false;
      }
      const r = await window.api.taskAnnotateReturn({
        taskId: t.id,
        previousResult: src,
        annotations,
        summaryNote
      });
      if (!r.ok) { toast(r.error || '批注提交失败'); return false; }
      await reload();
      toast(r.returned ? '已保存批注并退回至等待交接' : '已保存批注并生成修订提示词');
      return true;
    },
    modal => {
      const renderParas = () => {
        const raw = (modal.querySelector('#annSourceText').value || '').replace(/\r\n/g, '\n').trim();
        const paras = raw ? raw.split(/\n{2,}/).map(s => s.trim()).filter(Boolean) : [];
        const box = modal.querySelector('#annParaList');
        if (!box) return;
        box.innerHTML = paras.length
          ? paras.map((p, i) => `
            <div class="mcard" data-pidx="${i + 1}" style="padding:8px;margin-bottom:6px">
              <div class="hint"><b>P${i + 1}</b> · ${esc(p.slice(0, 180))}</div>
              <div class="row" style="gap:8px;margin-top:6px">
                <select style="width:120px">
                  <option value="rewrite">改写要求</option>
                  <option value="question">质疑</option>
                  <option value="agree">同意</option>
                </select>
                <input type="text" style="flex:1" placeholder="填写该段批注">
              </div>
            </div>`).join('')
          : '<div class="hint">请先输入正文后点击「按段落拆分」</div>';
      };
      const btn = modal.querySelector('#btnSplitParas');
      if (btn) btn.addEventListener('click', renderParas);
      renderParas();
    }, { highRisk: true });
}

// ---------- 成员配置 / 新增 / 编辑 ----------
// 历史兼容路径值保留，仅展示中性图标标签（绝不加载 assets/naiwa/ 图片）
const BUILTIN_AVATARS = [
  ['members/gpt.png', 'GPT · 中性图标（兼容旧路径）'], ['members/workbuddy.png', 'WorkBuddy · 中性图标（兼容旧路径）'],
  ['members/gemini.png', 'Gemini · 中性图标（兼容旧路径）'], ['members/antigravity.png', 'Antigravity · 中性图标（兼容旧路径）'],
  ['members/doubao.png', '豆包 · 中性图标（兼容旧路径）'], ['members/meta_muse.png', 'Meta Muse · 中性图标（兼容旧路径）'],
  ['status/idle.png', '默认 · 中性图标'], ['status/working.png', '执行中 · 兼容旧值'],
  ['status/waiting.png', '等待交接 · 兼容旧值'], ['status/approval.png', '等待确认 · 兼容旧值']
];

async function ensureModelsForForm() {
  if (!DATA.models) {
    try { DATA.models = await window.api.modelsList(); }
    catch (e) { DATA.models = { providers: [] }; }
  }
  return DATA.models;
}

/** 新增（name 为空）或编辑成员（name 为现有成员名）；支持改名、头像、连接方式、模型服务商与分配规则 */
async function editMember(name) {
  const isNew = !name;
  const a = isNew ? {} : ((DATA.agents || {})[name] || null);
  if (!isNew && !a) { toast('成员不存在：' + name); return; }
  const md = await ensureModelsForForm();
  const providers = (md && md.providers) || [];
  const conn = a.connection || {};
  const curProvider = conn.providerId || '';
  const typeOpts = (DATA.memberType ? Object.values(DATA.memberType) : ['总指挥', '执行', '审查', '文案', '外部 AI Agent'])
    .map(x => `<option ${a.type === x ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const permOpts = (DATA.permission ? Object.values(DATA.permission) : ['只读', '可编辑', '管理员'])
    .map(x => `<option ${a.permission === x ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const curMode = conn.mode === 'api' ? 'api' : 'manual';
  const providerOpts = '<option value="">不使用（自定义接口 / 手动交接）</option>' +
    providers.map(p => `<option value="${esc(p.id)}" ${curProvider === p.id ? 'selected' : ''}>${esc(p.name)}（${esc(p.id)}）</option>`).join('');
  const curAvatar = String(a.avatar || '').trim();
  const isDataAvatar = /^data:image\//.test(curAvatar);
  const builtinValues = BUILTIN_AVATARS.map(x => x[0]);
  const avatarOpts = (isDataAvatar ? `<option value="${esc(curAvatar)}" selected>当前自定义头像（已上传）</option>` : '') +
    (curAvatar && !isDataAvatar && !builtinValues.includes(curAvatar) ? `<option value="${esc(curAvatar)}" selected>当前头像：${esc(curAvatar)}</option>` : '') +
    BUILTIN_AVATARS.map(([v, label]) => `<option value="${esc(v)}" ${curAvatar === v ? 'selected' : ''}>${esc(label)}（${esc(v)}）</option>`).join('') +
    (!curAvatar ? `<option value="" selected>使用默认头像</option>` : `<option value="">使用默认头像</option>`);
  const splitList = s => String(s || '').split(/[,，、\n]/).map(x => x.trim()).filter(Boolean);
  const safePreview = avatarOf({ avatar: curAvatar || 'status/idle.png' });

  showModal(isNew ? '新增 Agent' : '编辑 Agent · ' + name,
    '<div class="hint" style="margin-bottom:6px">接入方式（官方接口 / 手动交接 / 未配置）与连接状态由程序按下方配置自动判定，不手工指定。' +
    '接口模式需同时填写接口地址与模型名称；手动交接可填客户端路径或 https 网页入口（网页端连接状态恒为未验证）。</div>' +
    '<label class="field">Agent 名称（必填，唯一）</label><input type="text" id="fName" value="' + esc(isNew ? '' : name) + '" placeholder="例如 资料核查助手">' +
    '<label class="field">Agent ID（可选，唯一；留空自动生成）</label><input type="text" id="fId" value="' + esc(a.id || '') + '" placeholder="例如 researcher_01">' +
    '<label class="field">头像</label>' +
    '<div class="row" style="align-items:center;gap:8px">' +
      '<img id="fAvatarPreview" src="' + safePreview + '" alt="" style="width:44px;height:44px;border-radius:10px;object-fit:cover;background:var(--hover)">' +
      '<select id="fAvatarPick" style="flex:1">' + avatarOpts + '</select>' +
      '<button class="btn sm" id="fAvatarUpload" type="button">上传图片</button>' +
      '<button class="btn sm" id="fAvatarClear" type="button">默认</button>' +
    '</div>' +
    '<input type="hidden" id="fAvatar" value="' + esc(curAvatar) + '">' +
    '<div class="hint" style="margin-top:4px">支持内置头像或上传 PNG/JPG/WEBP/GIF（≤300 KB）；自定义头像保存在本机用户配置中，不写入源码目录。</div>' +
    '<label class="field">成员类型</label><select id="fType">' + typeOpts + '</select>' +
    '<label class="field">职责 / 角色描述</label><input type="text" id="fDuty" value="' + esc(a.duty || a.role || '') + '" placeholder="例如 网页资料调研与汇总">' +
    '<label class="field">平台 / 渠道说明（如 OpenAI 兼容 API、WorkBuddy 桌面客户端、网页端）</label>' +
    '<input type="text" id="fPlatform" value="' + esc(a.platform || '') + '" placeholder="自定义平台说明">' +
    '<label class="field">权限等级</label><select id="fPerm">' + permOpts + '</select>' +
    '<label class="field">能力标签（逗号分隔，如 浏览器,事务管理,资料整理）</label>' +
    '<input type="text" id="fCaps" value="' + esc((a.capabilities || []).join(',')) + '">' +
    '<label class="field">专业领域（逗号分隔，如 标准合规,专用工程设计,技术审查；调度打分用）</label>' +
    '<input type="text" id="fSpecialties" value="' + esc((a.specialties || []).join(',')) + '">' +
    '<label class="field">可承接任务类型（逗号分隔：analyze,execute,write,develop,review,research,approve）</label>' +
    '<input type="text" id="fTaskTypes" value="' + esc((a.taskTypes || []).join(',')) + '">' +
    '<label class="field">调度优先级（1-10，越高越优先） / 最大并发任务数（1-20）</label>' +
    '<input type="number" id="fPriority" min="1" max="10" value="' + esc(a.schedulingPriority || 5) + '" style="width:100px"> ' +
    '<input type="number" id="fConcurrency" min="1" max="20" value="' + esc(a.maxConcurrency || 1) + '" style="width:110px">' +
    '<label class="field">成本与用量限制：月度 Token 上限（0=不限） / 单次调用 maxTokens 上限（0=默认）</label>' +
    '<input type="number" id="fMonthlyTokens" min="0" value="' + esc((a.costLimit && a.costLimit.monthlyTokens) || 0) + '" style="width:150px"> ' +
    '<input type="number" id="fMaxTokens" min="0" value="' + esc((a.costLimit && a.costLimit.maxTokensPerCall) || 0) + '" style="width:150px">' +
    '<label class="field">任务分配规则 · 适合派发的任务（逗号分隔，用于智能分配与提示）</label>' +
    '<input type="text" id="fSuit" value="' + esc((a.suitableFor || []).join(',')) + '">' +
    '<label class="field">任务分配规则 · 不适合派发的任务（逗号分隔，命中关键词时服务端会拦截创建/改派）</label>' +
    '<input type="text" id="fNoSuit" value="' + esc((a.notSuitableFor || []).join(',')) + '">' +
    '<label class="field">可用工具（逗号分隔，对应 MCP 能力 id）</label>' +
    '<input type="text" id="fTools" value="' + esc((a.tools || []).join(',')) + '">' +
    '<label class="field">交付物（逗号分隔，可选）</label>' +
    '<input type="text" id="fDeliverables" value="' + esc((a.deliverables || []).join(',')) + '">' +
    '<label class="field">连接方式</label><select id="fMode">' +
      `<option value="manual" ${curMode === 'manual' ? 'selected' : ''}>手动交接（本机客户端 / 网页入口 / 人工）</option>` +
      `<option value="api" ${curMode === 'api' ? 'selected' : ''}>官方接口 / 模型接口（OpenAI 兼容）</option>` +
    '</select>' +
    '<label class="field">模型服务商（可选；选择后自动填入接口地址、默认模型与密钥环境变量名，可再手动调整）</label>' +
    '<select id="fProvider">' + providerOpts + '</select>' +
    '<label class="field">客户端可执行文件（手动交接用，支持 ${HOME} 占位符）</label>' +
    '<input type="text" id="fClient" value="' + esc(conn.client || a.client || '') + '">' +
    '<label class="field">接口地址 / 网页入口地址（https 网址；只填 https 且为手动模式视为网页入口）</label>' +
    '<input type="text" id="fUrl" value="' + esc(conn.url || a.url || '') + '">' +
    '<label class="field"><input type="checkbox" id="fAllowLocalHttp" ' + ((conn.allowLocalHttp || a.allowLocalHttp) ? 'checked' : '') + '> 允许本机回环 HTTP（仅限 localhost / 127.0.0.1 / ::1，用于本地无鉴权或本地模型）</label>' +
    '<label class="field"><input type="checkbox" id="fAllowCustomHost" ' + ((conn.allowCustomHost || a.allowCustomHost) ? 'checked' : '') + '> 允许自定义域名（官方服务商/密钥使用自建网关或反代时需显式确认）</label>' +
    '<label class="field">模型名称（接口模式必填）</label>' +
    '<input type="text" id="fModel" value="' + esc(conn.model || a.model || '') + '">' +
    '<label class="field">密钥环境变量名（可选，只填变量名，不要填密钥）</label>' +
    '<input type="text" id="fEnv" value="' + esc(conn.env || a.env || '') + '">',
    isNew ? '创建 Agent' : '保存',
    async () => {
      const newName = $('fName').value.trim();
      if (!newName) { toast('Agent 名称不能为空'); return false; }
      const spec = {
        name: newName,
        id: $('fId').value.trim(),
        avatar: $('fAvatar').value.trim(),
        type: $('fType').value,
        duty: $('fDuty').value.trim(),
        role: $('fDuty').value.trim(),
        platform: $('fPlatform').value.trim(),
        permission: $('fPerm').value,
        capabilities: splitList($('fCaps').value),
        specialties: splitList($('fSpecialties').value),
        taskTypes: splitList($('fTaskTypes').value),
        schedulingPriority: Number($('fPriority').value) || 5,
        maxConcurrency: Number($('fConcurrency').value) || 1,
        costLimit: {
          monthlyTokens: Number($('fMonthlyTokens').value) || 0,
          maxTokensPerCall: Number($('fMaxTokens').value) || 0
        },
        suitableFor: splitList($('fSuit').value),
        notSuitableFor: splitList($('fNoSuit').value),
        tools: splitList($('fTools').value),
        deliverables: splitList($('fDeliverables').value),
        connection: {
          mode: $('fMode').value,
          providerId: $('fProvider').value,
          client: $('fClient').value.trim(),
          url: $('fUrl').value.trim(),
          allowLocalHttp: !!($('fAllowLocalHttp') && $('fAllowLocalHttp').checked),
          allowCustomHost: !!($('fAllowCustomHost') && $('fAllowCustomHost').checked),
          model: $('fModel').value.trim(),
          env: $('fEnv').value.trim()
        }
      };
      const r = isNew
        ? await window.api.createMember(spec)
        : await window.api.updateMember(name, spec);
      if (!r.ok) { toast(r.error || '保存失败'); return false; }
      // 保存后立即重新判定接入方式与连接状态，界面不保留过期判定
      await window.api.probe();
      await reload();
      if (isNew) window.wbMember = r.name;
      toast(isNew ? '已新增 Agent：' + r.name : ('已保存 ' + r.name + (r.renamed ? '（已改名）' : '')));
      return true;
    },
    modal => {
      const hidden = modal.querySelector('#fAvatar');
      const preview = modal.querySelector('#fAvatarPreview');
      const pick = modal.querySelector('#fAvatarPick');
      const updPreview = () => { preview.src = avatarOf({ avatar: hidden.value || 'status/idle.png' }); };
      pick.addEventListener('change', () => { hidden.value = pick.value; updPreview(); });
      modal.querySelector('#fAvatarClear').addEventListener('click', () => {
        hidden.value = ''; pick.value = ''; updPreview();
      });
      modal.querySelector('#fAvatarUpload').addEventListener('click', async () => {
        const r = await window.api.pickAvatar();
        if (!r || r.canceled) return;
        if (!r.ok) { toast(r.error || '选择头像失败'); return; }
        hidden.value = r.dataUrl;
        // 插入临时选项以反映当前上传状态
        const opt = document.createElement('option');
        opt.value = r.dataUrl; opt.textContent = '已上传：' + (r.name || '自定义头像'); opt.selected = true;
        pick.appendChild(opt);
        updPreview();
      });
      const provSel = modal.querySelector('#fProvider');
      provSel.addEventListener('change', () => {
        const p = providers.find(x => x.id === provSel.value);
        if (!p) return;
        if (p.baseUrl) modal.querySelector('#fUrl').value = p.baseUrl;
        if (p.defaultModel) modal.querySelector('#fModel').value = p.defaultModel;
        if (p.apiKeyEnv) modal.querySelector('#fEnv').value = p.apiKeyEnv;
        modal.querySelector('#fMode').value = 'api';
      });
    });
}

/** 成员任务历史 */
function showMemberHistory(name) {
  const m = member(name);
  const list = (m && m.taskHistory) || [];
  const rows = list.length ? list.map(h => `
    <tr><td class="mono">${esc(h.taskId || '—')}</td>
    <td>${esc(h.type)}</td>
    <td class="wrap">${esc(h.content)}</td>
    <td class="mono">${fmtTime(h.at)}</td></tr>`).join('')
    : '<tr><td colspan="4" class="hint">暂无该成员的历史事件</td></tr>';
  showModal(name + ' · 任务历史',
    '<div class="tablewrap"><table><thead><tr><th>任务</th><th>类型</th><th>内容</th><th>时间</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table></div>', '', null);
}

// ---------- MCP 登记 ----------
function showMcpRegister() {
  showModal('登记 MCP 能力',
    '<label class="field">能力 ID（唯一）</label><input type="text" id="mcpId" placeholder="如 pdf">' +
    '<label class="field">能力名称</label><input type="text" id="mcpName">' +
    '<label class="field">实现方式</label><input type="text" id="mcpImpl">' +
    '<label class="field">来源</label><input type="text" id="mcpSource" placeholder="MCP 连接器 / 内置">' +
    '<label class="field">作用范围</label><input type="text" id="mcpScope">' +
    '<label class="field">状态</label><select id="mcpState">' +
    ['可用', '已连接', '待验证', '未安装', '未连接', '未接入'].map(x => `<option>${esc(x)}</option>`).join('') +
    '</select>',
    '登记',
    async () => {
      const r = await window.api.registerMcp({
        id: $('mcpId').value.trim(),
        name: $('mcpName').value.trim() || $('mcpId').value.trim(),
        impl: $('mcpImpl').value.trim(),
        source: $('mcpSource').value.trim(),
        scope: $('mcpScope').value.trim(),
        state: $('mcpState').value
      });
      if (!r.ok) { toast(r.error || '登记失败'); return false; }
      await reload();
      toast('能力已登记');
      return true;
    });
}

// ---------- 配置导入导出 ----------
function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function doExportConfig() {
  const r = await window.api.exportConfig({});
  if (!r.ok) { toast(r.error || '导出失败'); return; }
  downloadJson('ai-dispatch-config-' + Date.now() + '.json', r.bundle);
  toast('配置包已导出（不含任何密钥）');
}

function doImportConfig() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    try {
      const bundle = JSON.parse(await f.text());
      const prev = await window.api.importConfig(bundle, 'merge', { previewOnly: true });
      if (!prev.ok) { toast(prev.error || '导入校验失败'); return; }
      const diffs = Array.isArray(prev.sensitiveDiff) ? prev.sensitiveDiff : [];
      if (!diffs.length) {
        const r = await window.api.importConfig(bundle, 'merge', { confirmedFields: [] });
        if (!r.ok) { toast(r.error || '导入失败'); return; }
        await reload();
        toast('配置已导入' + (r.warnings && r.warnings.length ? '（有 ' + r.warnings.length + ' 条提醒）' : ''));
        return;
      }
      const rowsHtml = diffs.map((d, idx) => {
        const rejected = d.action === 'rejected_cleared';
        const hostTag = d.hostChanged ? ' <b style="color:var(--red-text)">[域名变更]</b>' : '';
        const adminTag = (d.kind === 'member.accessRole' || d.kind === 'member.permission') ? ' <b style="color:var(--red-text)">[高权限]</b>' : '';
        return '<label class="field" style="display:block;margin:4px 0">' +
          '<input type="checkbox" class="impDiffChk" data-key="' + esc(d.key) + '" ' + (rejected ? 'disabled' : '') + '> ' +
          esc(d.name || '') + ' · <code>' + esc(d.kind) + '</code>' + hostTag + adminTag +
          ' → <span class="mono">' + esc(d.value) + '</span>' +
          (rejected ? ' <span class="hint">（不安全，已强制清空）</span>' : '') +
          '</label>';
      }).join('');
      showModal('确认导入敏感字段变更',
        '<div class="hint" style="margin-bottom:8px">以下新增或变更字段默认保持清空/禁用/降级。请仅勾选你信任并确认要导入的项（换机回导入可按需勾选）：</div>' +
        '<div style="max-height:280px;overflow:auto">' + rowsHtml + '</div>',
        '确认导入',
        async () => {
          const confirmedFields = Array.from(document.querySelectorAll('.impDiffChk:checked'))
            .map(el => el.getAttribute('data-key'))
            .filter(Boolean);
          const r = await window.api.importConfig(bundle, 'merge', { confirmedFields });
          if (!r.ok) { toast(r.error || '导入失败'); return false; }
          await reload();
          toast('配置已导入（已确认 ' + confirmedFields.length + ' 项敏感字段）');
          return true;
        }, null, { highRisk: true });
    } catch (e) {
      toast('配置文件解析失败');
    }
  };
  inp.click();
}

async function doBackup() {
  const r = await window.api.backup({});
  if (r.ok) toast('备份已创建：' + r.name);
  else toast(r.error || '备份失败');
}

// ---------- 运行环境信息 ----------
async function loadSystemInfo() {
  const r = await window.api.systemInfo();
  if (!r.ok) return;
  const i = r.info;
  const el = $('sysInfo');
  if (!el) return;
  const rows = [
    ['产品名称', i.productName || 'AI Farm · AI 调度台'],
    ['软件版本', 'v' + i.version + (i.isPackaged ? '（安装版）' : '（开发版）')],
    ['运行时', [i.electronVersion ? 'Electron ' + i.electronVersion : '', i.nodeVersion ? 'Node ' + i.nodeVersion : '', i.chromeVersion ? 'Chromium ' + i.chromeVersion : ''].filter(Boolean).join(' · ') || '—'],
    ['操作系统', i.platform + ' ' + i.arch + ' / ' + i.release],
    ['主机名', i.hostname],
    ['内存', i.freeMemMB + ' MB 可用 / ' + i.totalMemMB + ' MB'],
    ['CPU 核心', i.cpus + ' 核'],
    ['数据目录', i.paths.dataDir],
    ['程序目录', i.paths.appDir]
  ];
  el.innerHTML = rows.map(([k, v]) =>
    '<span class="k">' + esc(k) + '</span><span class="v mono">' + esc(v) + '</span>').join('');
}

// ---------- 弹窗（焦点进入、Tab 陷阱、Escape 关闭、焦点恢复、高风险防误触） ----------
const HIGH_RISK_MODAL_RE = /删除|重置|恢复默认|清空|退回|返工|打回|拒绝|取消任务|确认导入|确认派发|确认转交|移除|销毁|覆写/;
let modalState = { open: false, triggerEl: null, highRisk: false, blocking: false };

function getModalFocusables(container) {
  if (!container) return [];
  const selector = 'button, [href], input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll(selector)).filter(el => {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    if (el.hidden || el.closest('[hidden]')) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    return el.getClientRects().length > 0;
  });
}

function setModalBackgroundInert(isInert) {
  ['#appTopbar', '#topbarExceptionDrawer', '.compact', '.app'].forEach(sel => {
    const el = document.querySelector(sel);
    if (!el) return;
    try { el.inert = isInert; } catch (_) {}
    if (isInert) {
      el.setAttribute('aria-hidden', 'true');
    } else {
      el.removeAttribute('aria-hidden');
    }
  });
}

function focusInitialModalElement(dialog, opts, onOk) {
  if (!dialog) return;
  if (opts && opts.initialFocus) {
    const target = typeof opts.initialFocus === 'string'
      ? dialog.querySelector(opts.initialFocus)
      : opts.initialFocus;
    if (target && dialog.contains(target) && typeof target.focus === 'function') {
      target.focus();
      return;
    }
  }
  if (modalState.highRisk) {
    const cancelBtn = $('mCancel');
    if (cancelBtn && typeof cancelBtn.focus === 'function') {
      cancelBtn.focus();
      return;
    }
  }
  if (onOk) {
    const body = $('mBody');
    const firstField = body
      ? getModalFocusables(body).find(el => /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName))
      : null;
    if (firstField && typeof firstField.focus === 'function') {
      firstField.focus();
      return;
    }
  } else {
    const okBtn = $('mOk');
    if (okBtn && typeof okBtn.focus === 'function') {
      okBtn.focus();
      return;
    }
  }
  const focusables = getModalFocusables(dialog);
  if (focusables.length) focusables[0].focus();
  else dialog.focus();
}

function showModal(title, bodyHtml, okText, onOk, afterShow, opts) {
  const mask = $('modalMask');
  const dialog = $('modalDialog') || mask.querySelector('.modal');
  if (!modalState.open) {
    modalState.triggerEl = document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : null;
  }
  const highRisk = opts && typeof opts.highRisk === 'boolean'
    ? opts.highRisk
    : Boolean(onOk && (HIGH_RISK_MODAL_RE.test(String(title || '')) || HIGH_RISK_MODAL_RE.test(String(okText || ''))));
  const blocking = Boolean(opts && opts.blocking);
  modalState.open = true;
  modalState.highRisk = highRisk;
  modalState.blocking = blocking;

  $('mTitle').textContent = title;
  $('mSub').textContent = (opts && opts.subtitle) ? String(opts.subtitle) : '';
  $('mBody').innerHTML = bodyHtml;
  $('mOk').textContent = okText || '确定';
  mask.classList.add('show');
  mask.setAttribute('aria-hidden', 'false');
  if (dialog) {
    dialog.setAttribute('data-high-risk', highRisk ? 'true' : 'false');
    dialog.setAttribute('data-blocking', blocking ? 'true' : 'false');
  }
  setModalBackgroundInert(true);

  // 交接弹窗额外加「复制 / 打开客户端」按钮
  const oldCopy = $('mBody').querySelector('.mcopy');
  if (oldCopy) oldCopy.remove();
  const oldOpen = $('mBody').querySelector('.mopen');
  if (oldOpen) oldOpen.remove();
  if (onOk && bodyHtml.indexOf('mPrompt') >= 0) {
    const bar = document.createElement('div');
    bar.className = 'row';
    bar.style.marginTop = '10px';
    bar.innerHTML = '<button type="button" class="btn mcopy">复制提示词</button>' +
      '<button type="button" class="btn mopen">打开客户端</button>';
    $('mBody').appendChild(bar);
  }
  $('mOk').onclick = async () => {
    if (!onOk) { closeModal(); return; }
    const res = await onOk();
    if (res !== false) closeModal();
  };
  $('mCancel').onclick = closeModal;
  if (afterShow) afterShow($('mBody'));
  focusInitialModalElement(dialog, opts, onOk);
}
function closeModal() {
  const mask = $('modalMask');
  const dialog = $('modalDialog') || mask.querySelector('.modal');
  const trigger = modalState.triggerEl;
  modalState = { open: false, triggerEl: null, highRisk: false, blocking: false };
  mask.classList.remove('show');
  mask.setAttribute('aria-hidden', 'true');
  if (dialog) {
    dialog.removeAttribute('data-high-risk');
    dialog.removeAttribute('data-blocking');
  }
  setModalBackgroundInert(false);
  if (trigger && trigger.isConnected && typeof trigger.focus === 'function') {
    trigger.focus();
  }
}
$('modalMask').onclick = e => {
  if (e.target === $('modalMask') && !modalState.blocking) closeModal();
};
document.addEventListener('focusin', e => {
  if (!modalState.open) return;
  const mask = $('modalMask');
  const dialog = $('modalDialog') || (mask && mask.querySelector('.modal'));
  if (!dialog || !mask || !mask.classList.contains('show')) return;
  if (dialog.contains(e.target)) return;
  if (modalState.highRisk && $('mCancel')) {
    $('mCancel').focus();
  } else {
    const focusables = getModalFocusables(dialog);
    (focusables[0] || dialog).focus();
  }
});

// ---------- 窗口与主题 ----------
if ($('winClose')) $('winClose').onclick = () => window.api.hide();
if ($('winMin')) $('winMin').onclick = () => window.api.fold();
if ($('winMax')) $('winMax').onclick = () => window.api.maximize();
if ($('cExpand')) $('cExpand').onclick = () => window.api.expand();
if ($('cPin')) $('cPin').onclick = async () => {
  const r = await window.api.pin();
  $('cPin').textContent = (r && r.pinned) ? '置顶' : '取消置顶';
};

let themeIdx = 0;
const themeOrder = ['system', 'light', 'dark'];

function isEffectiveDark(t) {
  const mode = t || themeOrder[themeIdx] || 'system';
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}
function syncNativeTitleBarTheme(t) {
  if (window.api && typeof window.api.setTitleBarTheme === 'function') {
    window.api.setTitleBarTheme(isEffectiveDark(t)).catch(() => {});
  }
}

function setTheme(t) {
  if (themeOrder.indexOf(t) < 0) t = 'system';
  if (t === 'system') delete document.documentElement.dataset.force;
  else document.documentElement.dataset.force = t;
  const metaCs = document.querySelector('meta[name="color-scheme"]');
  if (metaCs) metaCs.setAttribute('content', t === 'system' ? 'light dark' : t);
  localStorage.setItem('nb-theme', t);
  themeIdx = themeOrder.indexOf(t);
  document.querySelectorAll('[data-theme]').forEach(x =>
    x.classList.toggle('active', x.dataset.theme === t));
  syncNativeTitleBarTheme(t);
  if (window.NaiwaMascot) window.NaiwaMascot.syncThemeOutfit();
}
if (window.matchMedia) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', () => {
      if (themeOrder[themeIdx] === 'system') syncNativeTitleBarTheme('system');
    });
  }
}


// ---------- 顶栏异常优先抽屉交互 ----------
function setExceptionDrawerOpen(open) {
  const drawer = $('topbarExceptionDrawer');
  const btn = $('topbarExceptionBtn');
  if (!drawer || !btn) return;
  drawer.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open && lastTopbarSnapshot) renderExceptionDrawer(lastTopbarSnapshot);
}
if ($('topbarExceptionBtn')) {
  $('topbarExceptionBtn').addEventListener('click', e => {
    e.stopPropagation();
    const drawer = $('topbarExceptionDrawer');
    setExceptionDrawerOpen(Boolean(drawer && drawer.hidden));
  });
}
if ($('btnExcClose')) $('btnExcClose').addEventListener('click', () => setExceptionDrawerOpen(false));
if ($('btnExcClearIgnored')) {
  $('btnExcClearIgnored').addEventListener('click', () => {
    if (topbarEngine) topbarEngine.clearDismissed();
    updateGlobalStatusBarAndBadges({ forceImmediate: true });
    toast('已清空顶栏忽略项');
  });
}
if ($('topbarExceptionList')) {
  $('topbarExceptionList').addEventListener('click', async e => {
    const target = e.target;
    if (!target || !target.closest) return;
    const locBtn = target.closest('[data-exc-locate]');
    if (locBtn) {
      const dest = locBtn.getAttribute('data-exc-locate') || 'home';
      setExceptionDrawerOpen(false);
      page = dest;
      render();
      return;
    }
    const disBtn = target.closest('[data-exc-dismiss]');
    if (disBtn) {
      const excId = disBtn.getAttribute('data-exc-dismiss');
      if (topbarEngine && excId) topbarEngine.dismiss(excId);
      updateGlobalStatusBarAndBadges({ forceImmediate: true });
      return;
    }
    const retryBtn = target.closest('[data-exc-retry]');
    if (retryBtn) {
      const act = retryBtn.getAttribute('data-exc-retry');
      toast('正在执行重试…');
      try {
        if (act === 'executor-start' && window.api.cloudExecutorStart) {
          const r = await window.api.cloudExecutorStart();
          if (r && (r.status || r.executor || r.statusDimensions)) {
            syncExecutorStatusState(r.status || r.executor, r.statusDimensions);
          }
        } else if (act === 'cloud-refresh' && window.api.cloudStatus) {
          const r = await window.api.cloudStatus();
          if (r) {
            DATA.cloudStatus = r;
            if (r.statusDimensions) DATA.cloudStatusDimensions = r.statusDimensions;
          }
        } else if (act === 'models-probe' && window.api.providerPanelRefresh) {
          const r = await window.api.providerPanelRefresh({});
          if (r && r.ok && r.snapshot) DATA.providerPanel = r.snapshot;
        } else if (window.api.probe) {
          await window.api.probe();
          await reload();
        }
        updateGlobalStatusBarAndBadges({ forceImmediate: true });
        toast('重试完成');
      } catch (err) {
        toast('重试失败：' + (err && err.message ? err.message : '未知错误'));
      }
    }
  });
}
document.addEventListener('keydown', e => {
  const mask = $('modalMask');
  const modalOpen = Boolean(mask && mask.classList.contains('show'));
  if (modalOpen) {
    const dialog = $('modalDialog') || mask.querySelector('.modal');
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!modalState.blocking) closeModal();
      return;
    }
    if (e.key === 'Tab' && dialog) {
      const focusables = getModalFocusables(dialog);
      if (!focusables.length) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
        return;
      }
      if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
        return;
      }
    }
    if (e.key === 'Enter' && modalState.highRisk) {
      const active = document.activeElement;
      if (active && active.tagName !== 'TEXTAREA' && active !== $('mCancel') && active !== $('mOk')) {
        e.preventDefault();
        return;
      }
    }
    return;
  }
  if (e.key === 'Escape') {
    const drawer = $('topbarExceptionDrawer');
    if (drawer && !drawer.hidden) setExceptionDrawerOpen(false);
  }
});
document.addEventListener('click', e => {
  const drawer = $('topbarExceptionDrawer');
  const btn = $('topbarExceptionBtn');
  if (!drawer || drawer.hidden) return;
  if (drawer.contains(e.target) || (btn && btn.contains(e.target))) return;
  setExceptionDrawerOpen(false);
});

// 一级导航下仅显示当前工作区的操作。
const NAV_PARENT = {
  dispatch: 'home', running: 'home', review: 'home', library: 'home', history: 'home',
  workbench: 'members', alerts: 'cloud', models: 'settings', mcp: 'settings'
};
let selectedInspectorTaskId = '';

function setRightInspectorCollapsed(collapsed) {
  const panel = $('rightInspector');
  if (!panel) return;
  panel.classList.toggle('collapsed', collapsed);
  $('btnToggleRightPanel').setAttribute('aria-expanded', String(!collapsed));
  try { localStorage.setItem('aifarm-task-inspector', collapsed ? '0' : '1'); } catch (e) { /* ignore */ }
}
function initRightInspector() {
  let saved = null;
  try { saved = localStorage.getItem('aifarm-task-inspector'); } catch (e) { /* ignore */ }
  const collapsed = saved !== '1';
  setRightInspectorCollapsed(collapsed);
}
function renderRightInspector() {
  const body = $('rightInspectorBody');
  if (!body) return;
  const ts = tasks();
  const s = stats();
  const t = selectedInspectorTaskId ? ts.find(x => x.id === selectedInspectorTaskId) : ts[0];
  const st = DATA.cloudStatus || null;
  const openAlerts = (st && st.alerts && Array.isArray(st.alerts.items)) ? st.alerts.items.length : 0;
  body.innerHTML =
    `<div class="ri-block"><div class="ri-title">当前状态摘要</div>` +
    `<div class="kv"><span class="k">任务总数</span><span class="v">${esc(s.total)}</span>` +
    `<span class="k">运行中</span><span class="v">${esc(s.running)}</span>` +
    `<span class="k">待确认/交接</span><span class="v">${esc(s.handoff)}</span>` +
    `<span class="k">未确认告警</span><span class="v">${esc(openAlerts)}</span></div></div>` +
    (t ? `<div class="ri-block"><div class="ri-title">任务详情 · ${esc(t.id)}</div>` +
      `<div style="font-weight:600;color:var(--title);margin-bottom:6px">${esc(t.title || '')}</div>` +
      `<div class="kv"><span class="k">负责人</span><span class="v">${esc(t.owner || '—')}</span>` +
      `<span class="k">状态</span><span class="v">${statusTag(t.status || '空闲')}</span>` +
      `<span class="k">工作区</span><span class="v">${esc(t.workspace || 'shared')}</span>` +
      `<span class="k">依据</span><span class="v">${esc(t.basis || '—')}</span></div></div>`
      : `<div class="ri-block"><div class="hint">暂无任务详情</div></div>`);
}
document.addEventListener('click', e => {
  const card = e.target && e.target.closest ? e.target.closest('.task-qcard[data-task], tr[data-task]') : null;
  if (!card) return;
  selectedInspectorTaskId = card.dataset.task || '';
  renderRightInspector();
});
if ($('btnToggleRightPanel')) $('btnToggleRightPanel').onclick = () => {
  const panel = $('rightInspector');
  if (panel) setRightInspectorCollapsed(!panel.classList.contains('collapsed'));
};
$('btnNewTask').onclick = async () => {
  const all = DATA.members || [];
  const members = all.filter(m => m.enabled !== false);
  const pool = members.length ? members : all;
  let tplList = [];
  if (window.api && typeof window.api.templatesList === 'function') {
    try {
      const tr = await window.api.templatesList({ accessRole: 'admin', workspace: 'shared' });
      if (tr && Array.isArray(tr.templates)) tplList = tr.templates;
    } catch (e) { /* 模板加载失败不阻塞建任务 */ }
  }
  showModal('新建任务',
    '<label class="field">模板（可选）</label><select id="nTemplate"><option value="">不使用模板</option>' +
    tplList.map(t => `<option value="${esc(t.id)}" data-ws="${esc(t.workspace)}" data-tier="${esc(t.defaultTier || 'cheap')}">${esc(t.name)}（${esc(t.workspace)}）</option>`).join('') +
    '</select>' +
    '<label class="field">任务标题</label><input type="text" id="nTitle">' +
    '<label class="field">条目编号</label><input type="text" id="nDevice" placeholder="如 ITEM-2024-001">' +
    '<label class="field">负责人</label><select id="nOwner">' +
    pool.map(m => `<option>${esc(m.name)}</option>`).join('') + '</select>' +
    '<div id="nOwnerHint" class="hint" style="margin:-2px 0 8px"></div>' +
    '<label class="field">工作区</label><select id="nWorkspace"><option value="shared">shared</option><option value="engineering">engineering</option><option value="accounting">accounting</option></select>' +
    '<label class="field">模型档位</label><select id="nTier"><option value="cheap">cheap（翻译/整理/初稿，缺省）</option><option value="main">main（日常主力）</option><option value="review">review（终审/疑难）</option></select>' +
    '<label class="field"><input type="checkbox" id="nImportant"> 标记 important（允许直接或升级使用 review 档位）</label>' +
    '<label class="field">预期交付物</label><input type="text" id="nExpect">' +
    '<label class="field">依据（标准版本与条款，或文件名与页码）</label><input type="text" id="nBasis">',
    '创建',
    async () => {
      const owner = $('nOwner').value;
      const om = member(owner);
      const title = $('nTitle').value.trim();
      const expect = $('nExpect').value.trim();
      const basis = $('nBasis').value.trim();
      // 任务分配规则：命中「不适合」关键词时拦截，要求改派其他成员
      const hit = ruleHit(om, [title, $('nDevice').value.trim(), expect, basis].join(' '));
      if (hit) {
        toast('该任务涉及「' + hit + '」，不适合派给 ' + owner + '，请改派其他成员');
        return false;
      }
      const r = await window.api.createTask({
        title: title,
        device: $('nDevice').value.trim(),
        owner: owner,
        expect: expect,
        basis: basis,
        templateId: $('nTemplate') ? $('nTemplate').value : '',
        workspace: $('nWorkspace') ? $('nWorkspace').value : 'shared',
        modelTier: $('nTier') ? $('nTier').value : 'cheap',
        important: !!($('nImportant') && $('nImportant').checked)
      });
      if (!r.ok) { toast(r.error || '创建失败'); return false; }
      await reload();
      toast('任务已创建 ' + r.task.id);
      return true;
    },
    modal => {
      const sel = modal.querySelector('#nOwner');
      const hint = modal.querySelector('#nOwnerHint');
      if (sel && hint) {
        const upd = () => {
          const m = member(sel.value);
          const rt = ruleText(m);
          hint.textContent = rt ? ('任务分配规则 · ' + rt) : '';
        };
        sel.addEventListener('change', upd);
        upd();
      }
      const tplSel = modal.querySelector('#nTemplate');
      if (tplSel) {
        tplSel.addEventListener('change', () => {
          const opt = tplSel.options[tplSel.selectedIndex];
          if (!opt || !opt.value) return;
          const ws = modal.querySelector('#nWorkspace');
          const tr = modal.querySelector('#nTier');
          if (ws && opt.dataset.ws) ws.value = opt.dataset.ws;
          if (tr && opt.dataset.tier) tr.value = opt.dataset.tier;
        });
      }
    });
};

// ---------- 主进程事件 ----------
window.api.onFolded(v => {
  document.body.classList.toggle('folded', v);
  renderCompact();
});
window.api.onMemberUpdate(m => {
  const i = (DATA.members || []).findIndex(x => x.name === m.name);
  if (i >= 0) DATA.members[i] = m;
  renderCompact();
  const el = document.getElementById('el-' + m.name);
  if (el) el.textContent = fmtDur(m.elapsed);
});
window.api.onProbeDone(() => { reload(); });
if (window.api.onExecutorStatus) {
  window.api.onExecutorStatus(st => {
    const prevState = DATA.cloudExecutor && DATA.cloudExecutor.state;
    syncExecutorStatusState(st, st && st.statusDimensions);
    if (st && st.state === 'crashed' && prevState !== 'crashed') {
      toast('执行器进程异常退出');
      if (window.NaiwaMascot) window.NaiwaMascot.triggerAlert('执行器异常退出');
    }
    updateGlobalStatusBarAndBadges();
    updateSettingsExecBadge(st);
    if (isCloudLikePage(page)) {
      if (prevState !== (st && st.state) && !isCloudTaskDialogOpen()) render();
      else {
        const pre = $('cloudExecutorLogs');
        if (pre) {
          pre.textContent = (st && st.logs && st.logs.length)
            ? st.logs.slice(-40).map(l => `[${fmtTime(l.ts)}] [${l.stream}] ${l.text}`).join('\n')
            : '暂无执行器日志';
        }
      }
    }
  });
}

// ---------- 模型供应商实时管理面板 ----------
function bindProviderPanel() {
  if (!window.api || typeof window.api.providerPanelGet !== 'function') return;
  const refreshAllBtn = $('btnPpRefreshAll');
  if (refreshAllBtn) {
    refreshAllBtn.onclick = async () => {
      refreshAllBtn.disabled = true;
      toast('正在刷新 Gemini 模型列表与 Antigravity 状态…');
      const r = await window.api.providerPanelRefresh({});
      refreshAllBtn.disabled = false;
      if (r && r.snapshot) DATA.providerPanel = r.snapshot;
      toast('模型供应商实时状态已刷新');
      render();
    };
  }
  document.querySelectorAll('[data-pp]').forEach(btn => {
    btn.onclick = async () => {
      const act = btn.dataset.pp;
      const id = btn.dataset.id;
      if (!id) return;
      if (act === 'save') {
        const modelEl = $('ppModel-' + id);
        const modeEl = $('ppMode-' + id);
        const epEl = $('ppEndpoint-' + id);
        const ctxEl = $('ppCtx-' + id);
        const effEl = $('ppEffort-' + id);
        const capEl = $('ppCap-' + id);
        const keyEl = $('ppKey-' + id);
        const clrEl = $('ppClearKey-' + id);
        const noteEl = $('ppNote-' + id);
        const patch = {
          id,
          model: modelEl ? modelEl.value.trim() : undefined,
          thinkingEffort: effEl ? effEl.value : undefined,
          monthlyCapHkd: capEl && capEl.value !== '' ? Number(capEl.value) : (id === 'gemini' ? 78 : null),
          note: noteEl ? noteEl.value.trim() : undefined,
          clearKey: Boolean(clrEl && clrEl.checked)
        };
        if (modeEl) patch.selectionMode = modeEl.value;
        if (epEl) patch.endpointId = epEl.value.trim();
        if (ctxEl && ctxEl.value !== '') patch.contextLength = Number(ctxEl.value);
        const rawKey = keyEl ? keyEl.value.trim() : '';
        if (rawKey) patch.apiKey = rawKey;
        const r = await window.api.providerPanelSave(patch);
        if (!r || !r.ok) {
          toast((r && r.error) || '保存失败');
          return;
        }
        if (keyEl) keyEl.value = '';
        if (clrEl) clrEl.checked = false;
        DATA.providerPanel = r.snapshot;
        toast('已保存 ' + (r.card ? r.card.name : id) + '（Key 仅加密存储）');
        render();
      } else if (act === 'refresh') {
        btn.disabled = true;
        const r = await window.api.providerPanelRefresh({ id });
        btn.disabled = false;
        if (r && r.snapshot) DATA.providerPanel = r.snapshot;
        toast((r && r.results && r.results[id] && r.results[id].status) || '刷新完成');
        render();
      } else if (act === 'ping') {
        const stEl = $('ppStatus-' + id);
        if (stEl) stEl.textContent = '正在执行 Ping 测试…';
        btn.disabled = true;
        const modelEl = $('ppModel-' + id);
        const r = await window.api.providerPanelPing({
          id,
          model: modelEl ? modelEl.value.trim() || undefined : undefined
        });
        btn.disabled = false;
        if (r && r.snapshot) DATA.providerPanel = r.snapshot;
        if (r && r.ok) toast(`${r.card ? r.card.name : id} Ping 成功（${r.latencyMs || 0}ms${r.model ? ' · ' + r.model : ''}）`);
        else toast((r && r.error) || (r && r.status) || '未通过 / UNMEASURED');
        render();
      }
    };
  });
  document.querySelectorAll('[data-pp-pick-model]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.id;
      const mid = btn.dataset.ppPickModel;
      if (!id || !mid) return;
      const r = await window.api.providerPanelSave({ id, model: mid, selectionMode: 'manual' });
      if (r && r.ok) {
        DATA.providerPanel = r.snapshot;
        toast(`已手动选用模型：${mid}`);
        render();
      } else {
        toast((r && r.error) || '切换失败');
      }
    };
  });
  document.querySelectorAll('[data-pp-add-model]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.ppAddModel;
      const idEl = $('ppAddModelId-' + id);
      const purEl = $('ppAddModelPurpose-' + id);
      const newId = idEl ? idEl.value.trim() : '';
      const newPurpose = purEl ? purEl.value.trim() : '';
      if (!newId) { toast('请输入模型或推理接入点 ID'); return; }
      const snap = DATA.providerPanel;
      const card = snap && Array.isArray(snap.cards) ? snap.cards.find(c => c.id === id) : null;
      const list = card && Array.isArray(card.models) ? card.models.slice() : [];
      if (list.some(m => m.id === newId)) { toast('该模型已在列表中'); return; }
      list.push({ id: newId, displayName: newId, purpose: newPurpose || '自定义模型', freeQuotaTokens: 500000, enabled: true });
      const r = await window.api.providerPanelSave({ id, model: newId, customModels: list });
      if (r && r.ok) {
        DATA.providerPanel = r.snapshot;
        toast(`已添加模型：${newId}`);
        render();
      } else {
        toast((r && r.error) || '添加失败');
      }
    };
  });
}

// ---------- 三路分工分档路由设置卡片 ----------
function applyTierRuleCard(rules) {
  const tag = $('tierRuleStatusTag');
  const en = $('tierRuleEnabled');
  const lm = $('tierLightMember');
  const rm = $('tierReviewMember');
  const hm = $('tierHeavyMember');
  const le = $('tierLightEffort');
  const re = $('tierReviewEffort');
  const he = $('tierHeavyEffort');
  const lk = $('tierLightKw');
  const rk = $('tierReviewKw');
  const hk = $('tierHeavyKw');
  if (!rules) return;
  if (tag) {
    tag.className = 'tag ' + (rules.enabled ? 'green' : 'gray');
    tag.textContent = rules.enabled ? '已启用' : '已关闭';
  }
  if (en) en.checked = rules.enabled !== false;
  if (lm) lm.value = (rules.lightTarget && rules.lightTarget.member) || '豆包';
  if (rm) rm.value = (rules.reviewTarget && rules.reviewTarget.member) || 'Gemini';
  if (hm) hm.value = (rules.heavyTarget && rules.heavyTarget.member) || 'Antigravity';
  if (le) le.value = (rules.lightTarget && rules.lightTarget.thinkingEffort) || 'low';
  if (re) re.value = (rules.reviewTarget && rules.reviewTarget.thinkingEffort) || 'medium';
  if (he) he.value = (rules.heavyTarget && rules.heavyTarget.thinkingEffort) || 'high';
  if (lk) lk.value = (rules.lightKeywords || []).join(', ');
  if (rk) rk.value = (rules.reviewKeywords || []).join(', ');
  if (hk) hk.value = (rules.heavyKeywords || []).join(', ');
}
function bindTierRoutingCard() {
  if (!window.api || typeof window.api.tierRoutingGet !== 'function') return;
  window.api.tierRoutingGet().then(r => { if (r && r.ok) applyTierRuleCard(r.rules); }).catch(() => {});
  const btn = $('btnTierRuleSave');
  if (btn) {
    btn.onclick = async () => {
      const r = await window.api.tierRoutingSave({
        enabled: Boolean($('tierRuleEnabled') && $('tierRuleEnabled').checked),
        lightMember: ($('tierLightMember') && $('tierLightMember').value.trim()) || '豆包',
        reviewMember: ($('tierReviewMember') && $('tierReviewMember').value.trim()) || 'Gemini',
        heavyMember: ($('tierHeavyMember') && $('tierHeavyMember').value.trim()) || 'Antigravity',
        lightEffort: ($('tierLightEffort') && $('tierLightEffort').value) || 'low',
        reviewEffort: ($('tierReviewEffort') && $('tierReviewEffort').value) || 'medium',
        heavyEffort: ($('tierHeavyEffort') && $('tierHeavyEffort').value) || 'high',
        lightKeywords: ($('tierLightKw') && $('tierLightKw').value) || '',
        reviewKeywords: ($('tierReviewKw') && $('tierReviewKw').value) || '',
        heavyKeywords: ($('tierHeavyKw') && $('tierHeavyKw').value) || ''
      });
      if (r && r.ok) {
        applyTierRuleCard(r.rules);
        toast('已保存三路分工分档路由规则');
      } else {
        toast((r && r.error) || '保存失败');
      }
    };
  }
}

// ---------- 执行器 Gemini API 配置卡片 ----------
function applyExecutorGeminiCard(cfg, cachedModels) {
  if (!cfg) return;
  const keyTag = $('geminiKeyStatusTag');
  const budgetTag = $('geminiBudgetTag');
  const modelSel = $('geminiModelSel');
  const capInput = $('geminiMonthlyCapHkd');
  const enChk = $('geminiExecEnabled');
  const hasKey = Boolean(cfg.keyConfigured || cfg.envKeyPresent);
  if (keyTag) {
    keyTag.className = 'tag ' + (hasKey ? 'green' : 'gray');
    keyTag.textContent = cfg.keyConfigured ? '已配置（加密）' : (cfg.envKeyPresent ? '环境变量已配置' : '未配置');
  }
  const b = cfg.budget || {};
  const spent = Number(b.monthlySpentHkd || 0).toFixed(2);
  const cap = Number(cfg.monthlyCapHkd || 78).toFixed(2);
  if (budgetTag) {
    budgetTag.className = 'tag ' + (b.capReached ? 'red' : 'yellow');
    budgetTag.textContent = `本月 HK$${spent} / HK$${cap}${b.capReached ? '（已达上限）' : ''}`;
  }
  if (modelSel) {
    const list = Array.isArray(cachedModels) ? cachedModels : [];
    if (list.length) {
      modelSel.innerHTML = list.map(m => {
        const label = m.deprecated ? `${m.displayName || m.id} [已下线]` : (m.displayName || m.id);
        return `<option value="${esc(m.id)}" ${m.id === cfg.model ? 'selected' : ''} class="${m.deprecated ? 'pp-deprecated' : ''}">${esc(label)}</option>`;
      }).join('');
    } else if (cfg.model) {
      modelSel.innerHTML = `<option value="${esc(cfg.model)}" selected>${esc(cfg.model)}</option>`;
    } else {
      modelSel.innerHTML = '<option value="">待实时拉取（Flash）</option>';
    }
  }
  if (capInput && cfg.monthlyCapHkd !== undefined) capInput.value = cfg.monthlyCapHkd;
  if (enChk && cfg.enabled !== undefined) enChk.checked = cfg.enabled !== false;
}
function bindExecutorGeminiCard() {
  if (!window.api || typeof window.api.executorGeminiGet !== 'function') return;
  Promise.all([
    window.api.executorGeminiGet(),
    (window.api.providerPanelGet ? window.api.providerPanelGet() : Promise.resolve(null))
  ]).then(([r, pp]) => {
    const gemCard = (pp && pp.ok && pp.snapshot && Array.isArray(pp.snapshot.cards))
      ? pp.snapshot.cards.find(c => c.id === 'gemini') : null;
    if (r && r.ok) applyExecutorGeminiCard(r.config, gemCard && gemCard.models);
  }).catch(() => {});
  const saveBtn = $('btnSaveGeminiConfig');
  const testBtn = $('btnTestGeminiMinimal');
  const resEl = $('geminiTestResult');
  if (saveBtn) {
    saveBtn.onclick = async () => {
      const keyInput = $('geminiApiKeyInput');
      const clearChk = $('geminiClearKey');
      const patch = {
        enabled: Boolean($('geminiExecEnabled') && $('geminiExecEnabled').checked),
        model: ($('geminiModelSel') && $('geminiModelSel').value) || '',
        monthlyCapHkd: Number(($('geminiMonthlyCapHkd') && $('geminiMonthlyCapHkd').value) || 78),
        clearKey: Boolean(clearChk && clearChk.checked)
      };
      const rawKey = keyInput ? keyInput.value.trim() : '';
      if (rawKey) patch.apiKey = rawKey;
      const r = await window.api.executorGeminiSave(patch);
      if (!r || !r.ok) {
        toast((r && r.error) || '保存 Gemini 配置失败');
        if (resEl) resEl.textContent = '保存失败：' + ((r && r.error) || '未知错误');
        return;
      }
      if (keyInput) keyInput.value = '';
      if (clearChk) clearChk.checked = false;
      applyExecutorGeminiCard(r.config);
      toast('已保存执行器 Gemini 配置（Key 加密落盘）');
      if (resEl) resEl.textContent = r.config.keyConfigured
        ? `已保存（月上限 HK$${r.config.monthlyCapHkd}），可点击「最小连通测试（1 token）」。`
        : '已保存配置（当前未存储 Key）。';
    };
  }
  if (testBtn) {
    testBtn.onclick = async () => {
      if (resEl) resEl.textContent = '正在执行最小连通测试（1 token ping）…';
      const r = await window.api.executorGeminiTest({
        model: ($('geminiModelSel') && $('geminiModelSel').value) || undefined
      });
      if (r && r.budget) {
        const curTag = $('geminiBudgetTag');
        if (curTag) {
          curTag.className = 'tag ' + (r.budget.capReached ? 'red' : 'yellow');
          curTag.textContent = `本月 HK$${Number(r.budget.monthlySpentHkd || 0).toFixed(2)} / HK$${Number(r.budget.monthlyCapHkd || 78).toFixed(2)}`;
        }
      }
      if (r && r.ok) {
        toast(`Gemini 连通成功（${r.latencyMs}ms）`);
        if (resEl) resEl.textContent = `连通成功 · ${r.model} · ${r.latencyMs}ms · tokens=${(r.usage && r.usage.totalTokens) || 0} · 估算 US$${Number(r.estimatedCostUsd || 0).toFixed(6)}`;
      } else {
        toast((r && r.error) || '连通测试失败');
        if (resEl) resEl.textContent = `未通过（${(r && r.status) || '失败'}）：${(r && r.error) || '未知错误'}`;
      }
    };
  }
}

// ---------- 主题覆盖（变量定义统一在 styles.css） ----------
// 选择「浅色」时即使系统是深色也强制使用浅色变量，反之亦然；由 styles.css 的
// html[data-force="light"] / html[data-force="dark"] 规则负责。

// ---------- 载入与计时 ----------
async function reload() {
  const d = await window.api.load();
  DATA.members = d.members;
  DATA.adapters = d.adapters || [];
  DATA.projects = d.projects;
  DATA.workflow = d.workflow || [];
  DATA.history = d.history;
  DATA.agents = d.agents || {};
  DATA.mcp = d.mcp || { capabilities: [] };
  DATA.access = d.access;
  DATA.conn = d.conn;
  DATA.connSource = d.connSource;
  DATA.task = d.task;
  DATA.memberType = d.memberType;
  DATA.agentState = d.agentState;
  DATA.permission = d.permission;
  DATA.permissionScope = d.permissionScope;
  DATA.currentProjectId = d.currentProjectId;
  if (!window.wbMember && DATA.adapters.length) window.wbMember = DATA.adapters[0].displayName;
  memberMap = DATA.agents;
  render();
}

(async function init() {
  document.documentElement.dataset.platform = /win/i.test((navigator && navigator.platform) || '') ? 'win32' : 'other';
  const saved = localStorage.getItem('nb-theme');
  if (saved) setTheme(saved);
  // 导航一次性绑定
  document.querySelectorAll('.nav-item').forEach(el => el.addEventListener('click', () => {
    page = el.dataset.page;
    render();
  }));
  // 顶部全局状态栏点击跳转
  document.querySelectorAll('.status-pill[data-jump]').forEach(btn => btn.addEventListener('click', () => {
    const target = btn.dataset.jump;
    if (target) { page = target; render(); }
  }));
  if (window.NaiwaMascot) window.NaiwaMascot.init();
  await reload();
  // 项目切换器点击展开/收起
  const sw = $('projectSwitcherWrap');
  const dd = $('projectDropdown');
  if (sw && dd) {
    sw.addEventListener('click', ev => {
      if (dd.contains(ev.target)) return;
      const open = dd.style.display !== 'none';
      if (!open) renderProjectDropdown();
      dd.style.display = open ? 'none' : 'block';
    });
    document.addEventListener('click', ev => {
      if (!sw.contains(ev.target)) dd.style.display = 'none';
    });
  }
  // 每秒刷新计时
  setInterval(() => {
    (DATA.members || []).forEach(m => {
      if (m.startedAt) m.elapsed = Date.now() - m.startedAt;
      const e1 = document.getElementById('el-' + m.name);
      const e2 = document.getElementById('el2-' + m.name);
      const e3 = document.getElementById('cel-' + m.name);
      if (e1) e1.textContent = fmtDur(m.elapsed);
      if (e2) e2.textContent = fmtDur(m.elapsed);
      if (e3) e3.textContent = fmtDur(m.elapsed);
    });
  }, 1000);
})();

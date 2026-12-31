// 页面渲染：每个分区一个函数，结构统一
//
// 分区：首页 / 成员 / 派发 / 运行 / 审核 / 历史 / MCP / 资料库 / 设置
'use strict';

/** 当前项目（不再强行回退到已归档项目） */
function proj() {
  const ps = DATA.projects && DATA.projects.projects ? DATA.projects.projects : [];
  const id = DATA.currentProjectId;
  if (id) {
    const hit = ps.find(p => p.id === id);
    if (hit) return hit;
  }
  return ps.find(p => !p.archived) || null;
}

function noProjectBanner() {
  return `<div class="card">${emptyBlock('library.png', '还没有可用项目', '点击左上角项目切换器 → 「新建项目」，或展开已归档项目后恢复')}
    <div style="text-align:center;margin-top:10px"><button class="btn sm primary" id="btnEmptyNewProject">新建项目</button></div></div>`;
}

function archivedProjectBanner(p) {
  if (!p || !p.archived) return '';
  return `<div class="note" style="margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;gap:10px">
    <span>当前项目「<b>${esc(p.name)}</b>」已归档（只读，不可新建/派发/写入结果）。</span>
    <button class="btn sm primary" data-proj-restore="${esc(p.id)}">恢复项目</button>
  </div>`;
}

/** 当前项目任务 */
function tasks() {
  const p = proj();
  return p && Array.isArray(p.tasks) ? p.tasks : [];
}

/** 查找任务 */
function findTask(id) {
  return tasks().find(t => t.id === id);
}

/** 查找成员 */
function member(name) {
  return (DATA.members || []).find(m => m.name === name);
}

/** 当前任务的协作闭环视图（由主进程推导并持久化台账） */
function workflowOf(taskId) {
  return (DATA.workflow || []).find(w => w.taskId === taskId) || null;
}

/** 根据闭环下一步生成可点击按钮（无法自动推进时不伪造按钮） */
function workflowAction(w) {
  if (!w || !w.nextAction || w.nextAction === '—') return '';
  const id = esc(w.taskId);
  const map = {
    '官方接口派发': ['api', '官方接口派发'],
    '本地客户端执行': ['local', '本地客户端执行'],
    '手动交接': ['handoff', '手动交接'],
    '回收结果': ['handoff', '回收结果'],
    '审核结果': ['review', '去审核'],
    '重试': ['retry', '重试'],
    '改派负责人': ['transfer', '改派'],
    '项目汇总': ['aggregate', '汇总项目结果']
  };
  const hit = map[w.nextAction];
  if (!hit || (w.nextAction === '官方接口派发' && !w.execReady)) return '';
  return `<button class="btn sm" data-wf-action="${hit[0]}" data-task="${id}">${hit[1]}</button>`;
}

/** 统计 */
function stats() {
  const ts = tasks();
  return {
    total: ts.length,
    running: ts.filter(t => t.status === '运行中').length,
    handoff: ts.filter(t => t.status === '等待交接' || t.status === '等待人工确认').length,
    done: ts.filter(t => t.status === '已完成').length,
    failed: ts.filter(t => t.status === '失败').length
  };
}

// ============ 首页 ============

function renderHome() {
  const p = proj();
  if (!p) {
    return `<div class="page-head"><img src="${A}dashboard.png" alt=""><div><h1>项目工作台</h1><div class="desc">请选择或新建一个项目开始协作</div></div></div>` + noProjectBanner();
  }
  const ts = tasks();
  const s = stats();
  const memberCount = (DATA.members || []).length;
  const qClassOf = t => {
    if (t.status === '运行中') return 'st-running';
    if (t.status === '已完成') return 'st-done';
    if (t.status === '失败' || t.status === '已取消') return 'st-failed';
    if (t.status === '等待人工确认' || t.status === '等待交接') return 'st-pending';
    return 'st-idle';
  };
  const homeView = window.homeTaskView === 'phases' ? 'phases' : 'cards';
  const phaseGroups = [
    { key: 'idle', title: '待派发', cls: 'st-idle', items: ts.filter(t => !t.status || t.status === '空闲') },
    { key: 'running', title: '执行中', cls: 'st-running', items: ts.filter(t => t.status === '运行中') },
    { key: 'review', title: '交接与验收', cls: 'st-pending', items: ts.filter(t => t.status === '等待交接' || t.status === '等待人工确认') },
    { key: 'closed', title: '已完结 / 异常', cls: 'st-done', items: ts.filter(t => t.status === '已完成' || t.status === '失败' || t.status === '已取消') }
  ];
  const queueBody = homeView === 'phases'
    ? `<div class="phase-board" id="homePhaseBoard">${phaseGroups.map(g => `
        <div class="phase-col ${g.cls}" data-phase="${g.key}">
          <div class="phase-col-head"><span>${esc(g.title)}</span><span class="phase-count">${g.items.length}</span></div>
          <div class="phase-col-body">${g.items.length ? g.items.map(t => `<div class="phase-card" data-task="${esc(t.id)}">
            <div class="tq-head"><span class="mono">${esc(t.id)}</span>${statusTag(t.status || '空闲')}</div>
            <div class="tq-title">${esc(t.title || '未命名任务')}</div>
            <div class="tq-meta"><span>${esc(t.owner || '—')}</span><span>${esc(t.workspace || 'shared')}</span></div>
          </div>`).join('') : '<div class="phase-empty">暂无任务</div>'}</div>
        </div>`).join('')}</div>`
    : `<div class="task-queue-grid">${ts.slice(0, 12).map(t => `<div class="task-qcard ${qClassOf(t)}" data-task="${esc(t.id)}">
      <div class="tq-head"><span class="mono">${esc(t.id)}</span>${statusTag(t.status || '空闲')}</div>
      <div class="tq-title">${esc(t.title || '未命名任务')}</div>
      <div class="tq-meta"><span>负责人：${esc(t.owner || '—')}</span><span>${esc(t.workspace || 'shared')}</span></div>
    </div>`).join('')}</div>`;
  const queueCards = ts.length ? `<div class="card">
    <div class="sec-title"><img src="${A}dispatch.png" alt=""><h2>任务视图</h2>
      <div class="seg" style="margin-left:10px" role="tablist" aria-label="任务视图切换">
        <button type="button" data-home-view="cards" class="${homeView === 'cards' ? 'active' : ''}">队列卡片</button>
        <button type="button" data-home-view="phases" class="${homeView === 'phases' ? 'active' : ''}">阶段视图</button>
      </div>
      <span class="hint" style="margin-left:auto">${homeView === 'phases' ? '按生命周期阶段分组展示' : '边框色：运行蓝 · 待确认橙 · 完成绿 · 失败红'}</span></div>
    ${queueBody}
  </div>` : '';
  return `
  <div class="page-head">
    <img src="${A}dashboard.png" alt="">
    <div><h1>${esc(p.name)}${p.archived ? ' <span class="tag gray">已归档</span>' : ''} <span class="tag blue domain-tag">本地 · T-xxx</span></h1>
      <div class="desc">${s.total} 项本地任务 · ${memberCount} 名成员 · 原件只读，产物写入输出目录（远端 Q-xxx 见云端域）</div></div>
    <img class="hero-mini" src="${A}hero.png" alt="">
  </div>
  ${archivedProjectBanner(p)}
  <div class="stat-strip" role="region" aria-label="任务统计">
    <div class="ss-item"><span class="ss-lbl">任务总数</span><strong class="ss-val">${s.total}</strong></div>
    <div class="ss-sep"></div>
    <div class="ss-item"><span class="ss-lbl">运行中</span><strong class="ss-val" style="color:var(--accent)">${s.running}</strong></div>
    <div class="ss-sep"></div>
    <div class="ss-item"><span class="ss-lbl">等待交接/确认</span><strong class="ss-val" style="color:var(--orange)">${s.handoff}</strong></div>
    <div class="ss-sep"></div>
    <div class="ss-item"><span class="ss-lbl">已完成</span><strong class="ss-val" style="color:var(--green)">${s.done}</strong></div>
  </div>
  ${queueCards}
  <div class="card">
    <div class="sec-title"><img src="${A}dashboard.png" alt=""><h2>任务清单</h2></div>
    ${ts.length ? `<div class="tablewrap"><table>
      <thead><tr><th>编号</th><th>设备编号</th><th>任务</th><th>负责人</th>
        <th>预期交付物</th><th>依据</th><th>审核状态</th><th>任务状态</th></tr></thead>
      <tbody>${ts.map(t => `
        <tr data-task="${esc(t.id)}">
          <td class="mono">${esc(t.id)}</td>
          <td>${esc(t.device || '待补')}</td>
          <td class="wrap">${esc(t.title)}${t.acceptance ? `<div class="hint">验收：${esc(t.acceptance.slice(0, 80))}</div>` : ''}${t.returnReason ? `<div class="hint">退回：${esc(t.returnReason.slice(0, 80))}</div>` : ''}</td>
          <td>${esc(t.owner)}</td>
          <td class="wrap">${esc(t.expect || '—')}</td>
          <td class="wrap">${esc(t.basis || '—')}</td>
          <td>${statusTag(t.review || '待确认')}</td>
          <td>${statusTag(t.status || '空闲')}</td>
        </tr>`).join('')}</tbody></table></div>`
      : emptyBlock('dashboard.png', '还没有任务', '点右上角「新建任务」开始，或在派发区领取')}
  </div>`;
}

// ============ 成员管理 ============

function renderMembers() {
  const list = DATA.members || [];
  return `
  <div class="page-head"><img src="${A}members.png" alt=""><div><h1>成员管理</h1>
    <div class="desc">共 ${list.length} 个 Agent（数量不固定）· 支持新增 / 编辑 / 删除 / 启停 · 自定义名称、头像、角色、能力、连接方式与任务分配规则</div></div>
    <button class="btn primary sm" id="btnAddMember" style="margin-left:auto">新增 Agent</button></div>
  <div class="grid g3">${list.length ? list.map(m => memberCard(m)).join('') : emptyBlock('members.png', '还没有 Agent', '点击右上角「新增 Agent」创建第一个 Agent')}</div>`;
}

// ============ 派发区 ============

function renderDispatch() {
  const p = proj();
  if (!p) return `<div class="page-head"><img src="${A}dispatch.png" alt=""><div><h1>派发区</h1></div></div>` + noProjectBanner();
  const wsFilter = window.dispatchWorkspaceFilter || 'all';
  const ts = tasks().filter(t => wsFilter === 'all' || (t.workspace || 'shared') === wsFilter);
  const sc = DATA.scheduler || {};
  return `
  <div class="page-head"><img src="${A}dispatch.png" alt=""><div><h1>派发与赛马 <span class="tag blue domain-tag">本地 · 成员域发起</span></h1>
    <div class="desc">生成交接提示词 → 复制 → 打开客户端/网页入口 → 导入结果。双模型赛马在此发起（调用模型域真实 Provider），结果在审核区人工选胜。总调度官：${esc(sc.coordinator || '—')} · 全局并行上限：${esc(sc.parallelLimit || 2)}</div></div></div>
  <div class="card">
    <div class="sec-title"><img src="${A}dispatch.png" alt=""><h2>任务与调度</h2>
      <div class="spacer"></div>
      <select id="dispatchWorkspaceFilter" style="width:auto;min-width:120px">
        <option value="all"${wsFilter === 'all' ? ' selected' : ''}>全部工作区</option>
        <option value="engineering"${wsFilter === 'engineering' ? ' selected' : ''}>engineering</option>
        <option value="accounting"${wsFilter === 'accounting' ? ' selected' : ''}>accounting</option>
        <option value="shared"${wsFilter === 'shared' ? ' selected' : ''}>shared</option>
      </select>
      <button class="btn sm" id="btnAggregateProject">汇总项目结果</button>
      <button class="btn sm" id="btnRecommendAll">智能分配（调度中心）</button>
      <button class="btn sm primary" id="btnDispatchNewTask">新建任务</button>
    </div>
    <div class="tablewrap"><table>
      <thead><tr><th>编号</th><th>任务</th><th>负责人</th><th>类型 / 工作区 / 档位</th>
        <th>预期交付物</th><th>依据</th><th>操作</th></tr></thead>
      <tbody>${ts.map(t => {
        const m = member(t.owner);
        const canDispatch = m && m.conn === '可用';
        const canRetry = ['失败', '已取消'].includes(t.status);
        return `<tr>
          <td class="mono">${esc(t.id)}${t.parentTaskId ? `<div class="hint">父 ${esc(t.parentTaskId)}</div>` : ''}</td>
          <td class="wrap">${esc(t.title)}${t.important ? ' <span class="hint">[重要]</span>' : ''}${(t.dependsOn || []).length ? `<div class="hint">依赖 ${esc(t.dependsOn.join('、'))}</div>` : ''}</td>
          <td>${esc(t.owner)}</td>
          <td>${esc(t.taskType || '—')}<div class="hint">${esc(t.workspace || 'shared')} · ${esc(t.modelTier || 'cheap')}</div><div>${statusTag(t.status)}</div>${
            (function(){ const w = workflowOf(t.id); return w && w.execMode
              ? `<div class="hint">${esc(w.execMode)}${w.blocker ? ' · 阻塞：' + esc(w.blocker.slice(0, 40)) : ''}</div>` : ''; })()
          }</td>
          <td class="wrap">${esc(t.expect || '—')}</td>
          <td class="wrap">${esc(t.basis || '—')}</td>
          <td style="white-space:nowrap">
            <button class="btn sm" data-dispatch="${esc(t.id)}">手动交接</button>
            ${canDispatch ? `<button class="btn sm primary" data-dispatch-api="${esc(t.id)}">官方接口派发</button>` : ''}
            <button class="btn sm" data-race="${esc(t.id)}">双模型赛马</button>
            <button class="btn sm" data-split="${esc(t.id)}">拆解</button>
            <button class="btn sm" data-transfer="${esc(t.id)}">转交</button>
            ${canRetry ? `<button class="btn sm" data-retry="${esc(t.id)}">重试</button>` : ''}
          </td></tr>`;
      }).join('')}</tbody></table></div>
  </div>
  <div class="card">
    <div class="sec-title"><img src="${A}running.png" alt=""><h2>交接提示词预览</h2></div>
    <div class="workspace" id="promptView">派工默认 dry-run 预览（展示任务、执行者与预计额度），确认后才会正式派发并记录台账</div>
  </div>`;
}

// ============ 运行区 ============

function renderRunning() {
  const ts = tasks().filter(t =>
    ['运行中', '等待交接', '等待人工确认', '失败', '已取消'].includes(t.status) ||
    !!(workflowOf(t.id) && workflowOf(t.id).blocker));
  const active = (DATA.members || []).filter(m => m.status !== '空闲' || m.taskId);
  const wfList = DATA.workflow || [];
  const activeDispatches = wfList.filter(w => w.duplicateDispatchBlocked).length;

  const taskCards = ts.map(t => {
    const m = member(t.owner);
    const w = workflowOf(t.id);
    const el = m && m.startedAt ? fmtDur(Date.now() - m.startedAt)
      : (t.updatedAt ? fmtDur(Date.now() - t.updatedAt) : '—');
    const blocker = w && w.blocker ? w.blocker : '';
    const next = w && w.nextAction && w.nextAction !== '—' ? w.nextAction : '';
    const ret = t.returnReason ? '退回原因：' + t.returnReason : '';
    return `<div class="mcard">
      <div class="mh">
        <img class="mimg" src="${avatarOf(m || { name: t.owner })}" alt="">
        <div style="flex:1;min-width:0">
          <div class="mn">${esc(t.owner)}</div>
          <div class="mr">${esc(t.id)} · ${esc(t.title)}</div>
        </div>
        ${statusTag(t.status)}
      </div>
      <div class="mrow">
        <span class="hint">设备</span><span class="hint">${esc(t.device || '待补')}</span>
        <span class="hint">已用时</span><b>${el}</b>
      </div>
      <div class="kv">
        <span class="k">当前负责人</span><span class="v">${esc(t.owner || '未分配')}</span>
        <span class="k">执行方式</span><span class="v">${esc(w ? w.execMode : '手动交接')}</span>
        <span class="k">闭环进度</span><span class="v">${w ? w.progress + '%' : '—'} · 下一步：${esc(next || '—')}</span>
        <span class="k">开始时间</span><span class="v">${fmtTime(t.startedAt || (m && m.startedAt))}</span>
        <span class="k">最近更新</span><span class="v">${fmtTime(t.updatedAt || (m && m.updatedAt))}</span>
        <span class="k">结果路径</span><span class="v">${esc(t.output || '—')}</span>
      </div>
      ${(blocker || ret) ? `<div class="note" style="margin-top:7px">${blocker ? '阻塞：' + esc(blocker) : ''}${blocker && ret ? '<br>' : ''}${ret ? esc(ret) : ''}</div>` : ''}
      ${workflowAction(w) ? `<div class="row" style="margin-top:8px;gap:6px;flex-wrap:wrap">${workflowAction(w)}</div>` : ''}
    </div>`;
  }).join('');

  const memberCards = active.map(m => `
    <div class="mcard">
      <div class="mh">
        <img class="mimg" src="${avatarOf(m)}" alt="">
        <div style="flex:1;min-width:0">
          <div class="mn">${esc(m.name)}</div>
          <div class="mr">${esc(m.taskTitle || '无进行中任务')}</div>
        </div>
        ${statusTag(m.status)}
      </div>
      <div class="mrow"><span class="hint">已用时</span>
        <b id="el2-${esc(m.name)}">${fmtDur(m.elapsed)}</b></div>
      ${m.log ? `<div class="note">${esc(m.log)}</div>` : ''}
    </div>`).join('');

  const all = taskCards + memberCards;
  return `
  <div class="page-head"><img src="${A}running.png" alt=""><div><h1>运行区</h1>
    <div class="desc">展示当前负责人、执行方式、闭环进度、阻塞原因与下一步操作；未回收的派发 ${activeDispatches} 项（不重复派发）。只有收到实际执行反馈才显示运行中。</div></div></div>
  ${all ? `<div class="grid g3">${all}</div>`
    : `<div class="card">${emptyBlock('status/idle.png', '当前没有进行中的任务', '在「派发区」选择任务开始交接')}</div>`}`;
}

// ============ 审核区 ============

function renderReview() {
  const p = proj();
  if (!p) return `<div class="page-head"><img src="${A}review.png" alt=""><div><h1>审核区</h1></div></div>` + noProjectBanner();
  const ts = tasks().filter(t => t.output || (t.review && t.review !== '已确认'));
  return `
  <div class="page-head"><img src="${A}review.png" alt=""><div><h1>审核区</h1>
    <div class="desc">无依据的结论标为「待确认」，由你最终审核</div></div></div>
  <div class="card">
    <div class="sec-title"><img src="${A}review.png" alt=""><h2>待审核产物</h2></div>
    ${ts.length ? `<div class="tablewrap"><table>
      <thead><tr><th>编号</th><th>任务</th><th>负责人</th><th>结果路径</th>
        <th>依据</th><th>审核状态</th><th>操作</th></tr></thead>
      <tbody>${ts.map(t => `<tr>
        <td class="mono">${esc(t.id)}</td>
        <td class="wrap">${esc(t.title)}${t.acceptance ? `<div class="hint">验收：${esc(t.acceptance.slice(0, 80))}</div>` : ''}${t.returnReason ? `<div class="hint">退回：${esc(t.returnReason.slice(0, 80))}</div>` : ''}</td>
        <td>${esc(t.owner)}</td>
        <td class="mono wrap">${esc(t.output || '—')}</td>
        <td class="wrap">${esc(t.basis || '—')}</td>
        <td>${statusTag(t.review || '待确认')}</td>
        <td style="white-space:nowrap">
          <button class="btn sm" data-race="${esc(t.id)}">双模型赛马</button>
          <button class="btn sm" data-annotate="${esc(t.id)}">段落批注</button>
          <button class="btn sm" data-review="${esc(t.id)}" data-v="已确认">通过</button>
          <button class="btn sm" data-review="${esc(t.id)}" data-v="退回">退回</button>
        </td></tr>`).join('')}</tbody></table></div>`
      : emptyBlock('review.png', '暂无待审核产物', '导入结果后会在此出现')}
  </div>`;
}

// ============ 历史记录 ============

function renderHistory() {
  const h = DATA.history || [];
  return `
  <div class="page-head"><img src="${A}history.png" alt=""><div><h1>历史记录</h1>
    <div class="desc">任务拆解、执行与验收的完整事件流</div></div></div>
  <div class="card">
    <div class="sec-title"><img src="${A}history.png" alt=""><h2>事件流</h2>
      <div class="spacer"></div>
      <span class="hint">共 ${h.length} 条</span></div>
    ${h.length ? `<div class="tablewrap"><table>
      <thead><tr><th style="width:150px">类型</th><th style="width:150px">时间</th><th>内容</th></tr></thead>
      <tbody>${h.map(x => `<tr>
        <td>${statusTag(x.type)}</td>
        <td class="mono">${fmtTime(x.at)}</td>
        <td class="wrap">${esc(String(x.content || '').slice(0, 240))}</td>
      </tr>`).join('')}</tbody></table></div>`
      : emptyBlock('history.png', '暂无历史记录')}
  </div>`;
}

// ============ MCP 工具 ============

function renderMcp() {
  const caps = (DATA.mcp && DATA.mcp.capabilities) || [];
  const colorFor = s => (s === '可用' || s === '已连接') ? 'green'
    : (s === '未接入' ? 'red' : (s === '待验证' ? 'orange' : 'gray'));
  return `
  <div class="page-head"><img src="${A}mcp.png" alt=""><div><h1>MCP 工具</h1>
    <div class="desc">先查各客户端已有工具，缺什么再接什么，不要求五个成员重复安装</div></div></div>
  <div class="card">
    <div class="sec-title"><img src="${A}mcp.png" alt=""><h2>能力清单</h2>
      <div class="spacer"></div>
      <button class="btn sm" id="btnMcpAdd">登记能力</button>
      <button class="btn sm" id="btnMcpReset">恢复默认</button>
    </div>
    <div class="tablewrap"><table>
      <thead><tr><th>能力</th><th>实现</th><th>来源</th><th>作用范围</th><th>状态</th><th>备注</th></tr></thead>
      <tbody>${caps.map(c => `<tr>
        <td>${esc(c.name)}</td>
        <td class="wrap">${esc(c.impl || '—')}</td>
        <td>${esc(c.source || '—')}</td>
        <td class="wrap">${esc(c.scope || '—')}</td>
        <td><span class="tag ${colorFor(c.state)}">${esc(c.state)}</span></td>
        <td class="wrap hint">${esc(c.note || '')}</td>
      </tr>`).join('')}</tbody></table></div>
  </div>`;
}

// ============ 项目资料库 ============

function renderLibrary() {
  const p = proj();
  return `
  <div class="page-head"><img src="${A}library.png" alt=""><div><h1>项目资料库</h1>
    <div class="desc">原件只读，产物写入输出目录</div></div></div>
  <div class="card">
    <div class="sec-title"><img src="${A}library.png" alt=""><h2>目录</h2></div>
    <table><tbody>${dirRows(p)}</tbody></table>
  </div>
  <div class="card">
    <div class="sec-title"><img src="${A}library.png" alt=""><h2>项目列表</h2></div>
    <table><thead><tr><th>ID</th><th>名称</th><th>任务数</th><th>涉及标准</th><th>操作</th></tr></thead>
    <tbody>${((DATA.projects && DATA.projects.projects) || []).map(x => `<tr>
      <td class="mono">${esc(x.id)}</td>
      <td>${esc(x.name)}</td>
      <td>${(x.tasks || []).length}</td>
      <td class="wrap">${(x.standards || []).map(esc).join('、') || '—'}</td>
      <td><button class="btn sm" data-select-project="${esc(x.id)}">切换</button></td>
    </tr>`).join('')}</tbody></table>
  </div>`;
}

// ============ 设置 ============

function renderSettings() {
  const p = proj();
  const curProj = proj();
  const disSet = new Set((curProj && Array.isArray(curProj.disabledMembers)) ? curProj.disabledMembers : []);
  const memList = DATA.members || [];
  const enabledMemCount = memList.filter(m => m.enabled !== false).length;
  const runningMemCount = memList.filter(m => m.status === '运行中').length;
  const memberPills = memList.slice(0, 8).map(m => {
    const dotCls = m.enabled === false ? 'gray' : (m.status === '运行中' ? 'blue' : (m.conn === '可用' ? 'green' : 'yellow'));
    return `<span class="hig-pill"><span class="status-dot ${dotCls}"></span>${esc(m.name)}</span>`;
  }).join('');

  const memberRows = memList.map(m => {
    const inProjOn = !disSet.has(m.name);
    return `<tr>
    <td>${esc(m.name)}${m.enabled === false ? ' <span class="tag gray">全局停用</span>' : (!inProjOn ? ' <span class="tag amber">本项目停用</span>' : '')}</td>
    <td>${esc(m.type || '—')}</td>
    <td class="wrap">${esc(m.duty)}</td>
    <td>${statusTag(m.access)}</td>
    <td>${statusTag(m.conn, m.connSource)}</td>
    <td class="hint">${esc(m.connDetail || '')}</td>
    <td style="white-space:nowrap">
      ${curProj ? `<button class="btn sm" data-proj-member-toggle="${esc(m.name)}" data-enabled="${inProjOn ? '0' : '1'}">${inProjOn ? '本项目停用' : '本项目启用'}</button>` : ''}
      <button class="btn sm" data-config="${esc(m.name)}">编辑</button>
      <button class="btn sm" data-act="delete" data-mem="${esc(m.name)}">删除</button></td>
  </tr>`;
  }).join('');

  const sc = DATA.scheduler || {};
  const cc = DATA.cloudConfig || {};
  const execSt = DATA.cloudExecutor || { state: 'idle', running: false, connected: false };
  const isRemoteCloudUrl = (() => {
    const raw = String(cc.serverUrl || 'https://farm.dannyhsu.top').trim();
    if (!raw) return false;
    try {
      const h = new URL(raw).hostname.toLowerCase();
      return !(h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]');
    } catch (e) { return true; }
  })();
  const effHandlerMode = (isRemoteCloudUrl && cc.handlerMode === 'echo') ? 'default' : (cc.handlerMode || 'default');
  const connProbe = DATA.cloudConnProbe || null;
  const connBadge = connProbe
    ? `<span class="tag ${connProbe.gateStatus === 'PASS' ? 'green' : (connProbe.gateStatus === 'FAIL' ? 'red' : 'yellow')}" id="cloudConnStatusTag">${connProbe.gateStatus === 'PASS' ? `已连通 ${connProbe.latencyMs || 0}ms` : (connProbe.gateStatus === 'FAIL' ? '连接失败' : 'UNMEASURED')}</span>`
    : `<span class="tag ${cc.serverUrl && cc.executorTokenConfigured ? 'yellow' : 'gray'}" id="cloudConnStatusTag">${cc.serverUrl && cc.executorTokenConfigured ? '待探测' : '未配置'}</span>`;
  const execStateLabel = execSt.state === 'running'
    ? (execSt.connected ? '运行中（已连云端）' : '启动中')
    : (execSt.state === 'reconnecting' ? `重连中（${execSt.reconnectAttempt || 0}/${execSt.maxReconnectAttempts || 5}）`
      : (execSt.state === 'crashed' ? '异常退出'
        : (execSt.state === 'stopping' ? '停止中' : '未启动')));
  const execStateCls = (execSt.state === 'running' && execSt.connected) ? 'green'
    : (execSt.state === 'crashed' ? 'red'
      : (execSt.state === 'reconnecting' || execSt.state === 'starting' || execSt.state === 'running' ? 'yellow' : 'gray'));

  const ppCards = (DATA.providerPanel && Array.isArray(DATA.providerPanel.cards)) ? DATA.providerPanel.cards : [];
  const cardById = id => ppCards.find(c => c && c.id === id) || null;
  const doubaoCard = cardById('doubao');
  const geminiCard = cardById('gemini');
  const agyCard = cardById('antigravity');
  const modelRow = (label, roleNote, card) => {
    const keyOk = card && (card.keyConfigured || card.envKeyPresent || card.id === 'antigravity');
    const gate = (card && card.quotaGateStatus) || 'UNMEASURED';
    const cls = gate === 'PASS' ? 'green' : (gate === 'FAIL' ? 'red' : (keyOk ? 'yellow' : 'gray'));
    const txt = gate === 'PASS' ? 'PASS' : (gate === 'FAIL' ? 'FAIL' : (card && card.keyConfigured ? 'Key已存' : 'UNMEASURED'));
    return `<div class="hig-summary-row">
      <div class="hig-summary-main"><b>${esc(label)}</b><span class="hint">${esc(roleNote)}</span>${card && card.statusDimensions ? status3DStrip(card.statusDimensions) : ''}</div>
      <span class="tag ${cls}">${esc(txt)}</span>
    </div>`;
  };

  const coordOpts = '<option value="">（未指定）</option>' + memList.map(m =>
    `<option value="${esc(m.name)}" ${sc.coordinator === m.name ? 'selected' : ''}>${esc(m.name)}${m.enabled === false ? '（已停用）' : ''}</option>`).join('');
  return `
  <div class="page-head"><img src="${A}settings.png" alt=""><div><h1>设置</h1>
    <div class="desc">聚焦三项核心配置：成员、模型服务、云端队列；低频选项已收纳到下方「更多设置」</div></div></div>

  <div class="settings-primary-grid" id="settingsPrimaryGrid">
    <section class="card hig-block" id="settingsBlockMembers" aria-labelledby="sbMembersTitle">
      <div class="hig-block-head">
        <img src="${A}members.png" alt="">
        <h2 id="sbMembersTitle">成员</h2>
        <span class="tag ${runningMemCount > 0 ? 'blue' : 'gray'}" style="margin-left:auto">${memList.length} 名 · ${enabledMemCount} 启用</span>
      </div>
      <div class="hig-metric-row">
        <div class="hig-metric"><span class="hig-metric-val">${memList.length}</span><span class="hig-metric-lbl">总数</span></div>
        <div class="hig-metric"><span class="hig-metric-val">${enabledMemCount}</span><span class="hig-metric-lbl">已启用</span></div>
        <div class="hig-metric"><span class="hig-metric-val">${runningMemCount}</span><span class="hig-metric-lbl">运行中</span></div>
      </div>
      <div class="hig-pill-wrap">${memberPills || '<span class="hint">暂无成员</span>'}</div>
      <div class="hig-block-foot">
        <button type="button" class="btn sm primary" data-jump-page="members">管理成员</button>
        <button type="button" class="btn sm" id="btnAddMember">新增 Agent</button>
        <button type="button" class="btn sm" id="btnDetectClients">探测客户端</button>
      </div>
    </section>

    <section class="card hig-block" id="settingsBlockModels" aria-labelledby="sbModelsTitle">
      <div class="hig-block-head">
        <img src="${A}mcp.png" alt="">
        <h2 id="sbModelsTitle">模型服务</h2>
        <span class="tag blue" style="margin-left:auto">三路分工</span>
      </div>
      <div class="hig-summary-list">
        ${modelRow('豆包（火山方舟）', '轻活 · 20模型自动选 / 优先 Doubao-Seed-Evolving', doubaoCard)}
        ${modelRow('Gemini API', '设计审查 · Flash Latest / 月限 HK$78', geminiCard)}
        ${modelRow('Antigravity', '重活 · 高强度代码与架构', agyCard)}
      </div>
      <div class="hig-block-foot">
        <button type="button" class="btn sm primary" data-jump-page="models">配置模型与 Key</button>
        <button type="button" class="btn sm" id="btnSettingsOpenTier">调整分工规则</button>
      </div>
    </section>

    <section class="card hig-block hig-block-wide" id="settingsBlockCloud" aria-labelledby="sbCloudTitle">
      <div class="hig-block-head">
        <img src="${A}dispatch.png" alt="">
        <h2 id="sbCloudTitle">云端队列</h2>
        <div class="row" style="margin-left:auto;gap:6px;flex-wrap:wrap">
          ${connBadge}
          <span class="tag ${execStateCls}" id="cloudExecStateTag">${esc(execStateLabel)}</span>
        </div>
      </div>
      <div id="settingsCloud3DWrap">${status3DStrip(resolveCloud3DStatus(cc, DATA.cloudStatus, execSt))}</div>
      ${cc.encryptionAvailable === false ? '<div class="note" style="margin-bottom:8px">当前环境 safeStorage 不可用，无法保存新令牌（禁止明文落盘）。</div>' : ''}
      <div class="cloud-compact-grid">
        <div class="hig-field">
          <label class="field" for="cloudServerUrl">服务器地址</label>
          <input type="text" id="cloudServerUrl" class="mono" placeholder="https://farm.dannyhsu.top" value="${esc(cc.serverUrl || 'https://farm.dannyhsu.top')}">
        </div>
        <div class="hig-field">
          <label class="field" for="cloudExecutorToken">执行器令牌（safeStorage 加密） ${cc.executorTokenConfigured ? '<span class="tag green">已配置</span>' : '<span class="tag gray">未配置</span>'}</label>
          <input type="password" id="cloudExecutorToken" class="mono" placeholder="粘贴令牌以更新，留空保持不变" autocomplete="off">
        </div>
      </div>
      <div class="cloud-auto-row">
        <label class="cloud-switch-label" for="cloudAutoClaim">
          <input id="cloudAutoClaim" type="checkbox" ${cc.autoClaim ? 'checked' : ''}>
          <span><b>自动领活</b>（连上后自动轮询 pending 任务、心跳保活、断线退避重连，回写 done_unverified）</span>
        </label>
        <label class="hint" style="white-space:nowrap"><input type="checkbox" id="cloudClearExecutor"> 清除执行器令牌</label>
      </div>
      <div class="hint" id="cloudConnHint" style="margin-top:6px">${execSt.lastTaskId ? `最近领取回传：<code>${esc(execSt.lastTaskId)}</code> · ` : ''}${execSt.lastError ? esc(execSt.lastError) : '令牌经系统 safeStorage 加密落盘，绝不进入仓库、日志或截图。'}</div>
      <div class="hig-block-foot">
        <button type="button" class="btn sm primary" id="btnSaveCloudConfig">保存并应用</button>
        <button type="button" class="btn sm" id="btnCloudTestConn">测试连接</button>
        <button type="button" class="btn sm" id="btnSettingsExecStart">启动执行器</button>
        <button type="button" class="btn sm danger" id="btnSettingsExecStop">停止</button>
        <button type="button" class="btn sm ghost" data-jump-page="cloud" style="margin-left:auto">查看云端队列 →</button>
      </div>
      <details class="hig-sub-disclosure">
        <summary><span class="hig-disc-title">高级选项</span><span class="hig-disc-meta">管理员只读令牌 · handler 模式 · 自动刷新间隔</span></summary>
        <div class="hig-sub-body">
          <div class="row wrap" style="align-items:flex-end;gap:12px">
            <div style="min-width:240px;flex:1"><label class="field" for="cloudAdminToken">管理员令牌 ${cc.adminTokenConfigured ? '<span class="tag green">已配置</span>' : '<span class="tag gray">未配置</span>'}</label><input type="password" id="cloudAdminToken" class="mono" style="width:100%" placeholder="输入新令牌以更新，留空不修改" autocomplete="off"></div>
            <label class="field" style="margin-bottom:6px"><input type="checkbox" id="cloudClearAdmin"> 清除管理员令牌</label>
            <div><label class="field" for="cloudHandlerMode">默认 handler</label><select id="cloudHandlerMode"><option value="default" ${effHandlerMode !== 'echo' ? 'selected' : ''}>default（真执行：agy / 模型路由）</option><option value="echo" ${effHandlerMode === 'echo' ? 'selected' : ''} ${isRemoteCloudUrl ? 'disabled' : ''}>${isRemoteCloudUrl ? 'echo（仅限本机 127.0.0.1 联调，远端禁用）' : 'echo（联调回显）'}</option></select></div>
            <div><label class="field" for="cloudAutoRefresh">自动刷新状态</label><select id="cloudAutoRefresh"><option value="0" ${cc.autoRefresh ? '' : 'selected'}>关闭（推荐）</option><option value="1" ${cc.autoRefresh ? 'selected' : ''}>开启</option></select></div>
            <div><label class="field" for="cloudRefreshSec">间隔（秒，≥15）</label><input type="number" id="cloudRefreshSec" min="15" max="300" value="${esc(cc.refreshIntervalSec || 30)}" style="width:100px"></div>
          </div>
        </div>
      </details>
    </section>
  </div>

  <details class="hig-disclosure" id="settingsMoreDetails">
    <summary><span class="hig-disc-title">更多设置</span><span class="hig-disc-meta">主题外观 · 三路分工规则 · Gemini 预算 · 调度中心 · 奶蛙悬浮窗 · 成员明细 · 备份与关于</span></summary>
    <div class="hig-disclosure-body">

  <div class="card"><div class="sec-title"><img src="${A}settings.png" alt=""><h2>外观与主题</h2></div>
    <div class="hint" style="margin-bottom:8px">浅色为主、深色可选，切换即时生效并自动记住选择。</div>
    <div class="seg">
      <button data-theme="system" class="active">跟随系统</button>
      <button data-theme="light">浅色</button>
      <button data-theme="dark">深色</button>
    </div>
  </div>

  <div class="card" id="mascotSettingsCard"><div class="sec-title"><img src="${A}dashboard.png" alt=""><h2>奶蛙悬浮窗设置</h2></div>
    <div class="hint" style="margin-bottom:8px">独立置顶透明底奶蛙悬浮窗（主窗口内不再驻留）：支持拖动、四边贴边隐藏（靠近探出，移开 1 秒缩回）、单击呼出或隐藏主界面、右键菜单；平时静止托肚子，事件触发才动，无表情系统。</div>
    <div class="row wrap" style="align-items:center;gap:16px">
      <label class="cloud-switch-label" for="mascotEnabled">
        <input id="mascotEnabled" type="checkbox" ${(!window.Naiwa || window.Naiwa.getPrefs().enabled) ? 'checked' : ''}>
        <span>启用奶蛙悬浮窗</span>
      </label>
      <div style="display:flex;align-items:center;gap:8px"><label class="hint" for="mascotSize" style="white-space:nowrap">大小三档</label>
        <select id="mascotSize" style="width:auto;min-width:128px">
          <option value="sm" ${window.Naiwa && window.Naiwa.getPrefs().size === 'sm' ? 'selected' : ''}>小（92px）</option>
          <option value="md" ${(!window.Naiwa || window.Naiwa.getPrefs().size === 'md') ? 'selected' : ''}>中（116px）</option>
          <option value="lg" ${window.Naiwa && window.Naiwa.getPrefs().size === 'lg' ? 'selected' : ''}>大（140px）</option>
        </select>
      </div>
      <label class="cloud-switch-label" for="mascotAutoNight">
        <input id="mascotAutoNight" type="checkbox" ${(!window.Naiwa || window.Naiwa.getPrefs().autoNightRobe) ? 'checked' : ''}>
        <span>夜间/深色自动换星星袍</span>
      </label>
    </div>
  </div>

  <div class="card" id="tierRoutingCard"><div class="sec-title"><img src="${A}dispatch.png" alt=""><h2>三路分工分档路由</h2>
      <span class="tag gray" id="tierRuleStatusTag" style="margin-left:6px">加载中</span>
    </div>
    <div class="hint" style="margin-bottom:8px">默认规则：轻活走豆包（火山方舟 20 语言模型自动选，日常优先 Doubao-Seed-Evolving），设计审查走 Gemini（gemini-flash-latest），重活走 Antigravity。支持自定义成员、关键词、开关及人工手动覆盖。</div>
    <div class="row wrap" style="align-items:center;gap:12px;margin-bottom:8px">
      <label class="cloud-switch-label" for="tierRuleEnabled">
        <input id="tierRuleEnabled" type="checkbox" checked>
        <span>启用自动分档建议</span>
      </label>
      <label class="hint" for="tierLightMember">轻活成员</label>
      <input id="tierLightMember" type="text" style="width:110px" value="豆包">
      <label class="hint" for="tierLightEffort">强度</label>
      <select id="tierLightEffort" style="width:auto;min-width:84px">
        <option value="auto">auto</option><option value="none">none</option><option value="low" selected>low</option>
        <option value="medium">medium</option><option value="high">high</option><option value="xhigh">xhigh</option><option value="max">max</option>
      </select>
      <label class="hint" for="tierReviewMember">设计审查</label>
      <input id="tierReviewMember" type="text" style="width:110px" value="Gemini">
      <label class="hint" for="tierReviewEffort">强度</label>
      <select id="tierReviewEffort" style="width:auto;min-width:84px">
        <option value="auto">auto</option><option value="none">none</option><option value="low">low</option>
        <option value="medium" selected>medium</option><option value="high">high</option><option value="xhigh">xhigh</option><option value="max">max</option>
      </select>
      <label class="hint" for="tierHeavyMember">重活成员</label>
      <input id="tierHeavyMember" type="text" style="width:115px" value="Antigravity">
      <label class="hint" for="tierHeavyEffort">强度</label>
      <select id="tierHeavyEffort" style="width:auto;min-width:84px">
        <option value="auto">auto</option><option value="none">none</option><option value="low">low</option>
        <option value="medium">medium</option><option value="high" selected>high</option><option value="xhigh">xhigh</option><option value="max">max</option>
      </select>
    </div>
    <div class="row wrap" style="align-items:center;gap:8px;margin-bottom:8px">
      <label class="hint" for="tierLightKw" style="min-width:84px">轻活关键词</label>
      <input id="tierLightKw" type="text" style="flex:1;min-width:220px" placeholder="逗号分隔">
    </div>
    <div class="row wrap" style="align-items:center;gap:8px;margin-bottom:8px">
      <label class="hint" for="tierReviewKw" style="min-width:84px">设计审查关键词</label>
      <input id="tierReviewKw" type="text" style="flex:1;min-width:220px" placeholder="逗号分隔">
    </div>
    <div class="row wrap" style="align-items:center;gap:8px">
      <label class="hint" for="tierHeavyKw" style="min-width:84px">重活关键词</label>
      <input id="tierHeavyKw" type="text" style="flex:1;min-width:220px" placeholder="逗号分隔">
      <button type="button" class="btn sm primary" id="btnTierRuleSave">保存分档规则</button>
    </div>
  </div>

  <div class="card" id="executorGeminiCard"><div class="sec-title"><img src="${A}mcp.png" alt=""><h2>执行器 Gemini API 配置</h2>
      <span class="tag gray" id="geminiKeyStatusTag" style="margin-left:6px">未配置</span>
      <span class="tag yellow" id="geminiBudgetTag" style="margin-left:6px">本月 HK$0.00 / HK$78.00</span>
    </div>
    <div class="hint" style="margin-bottom:8px">API Key 仅经系统 <code>safeStorage</code> 加密落盘（<code>executor-gemini.json</code>，mode 0600），绝不写入 <code>models.json</code>、日志或回传渲染层；留空表示保持原有已保存 Key。月上限默认 <b>HK$78</b>（≈ US$10.00），超额自动阻止调用。</div>
    <div class="row wrap" style="align-items:flex-end;gap:12px">
      <div style="min-width:280px;flex:1">
        <label class="field" for="geminiApiKeyInput">Gemini API Key（OpenAI 兼容端点）</label>
        <input type="password" id="geminiApiKeyInput" class="mono" style="width:100%" placeholder="粘贴 Gemini API Key（AIza...），留空不修改" autocomplete="off">
      </div>
      <label class="field" style="margin-bottom:6px"><input type="checkbox" id="geminiClearKey"> 清除已存 Key</label>
    </div>
    <div class="row wrap" style="align-items:flex-end;gap:12px;margin-top:8px">
      <div>
        <label class="field" for="geminiModelSel">模型</label>
        <select id="geminiModelSel" style="min-width:190px">
          <option value="">待实时拉取（Flash）</option>
        </select>
      </div>
      <div>
        <label class="field" for="geminiMonthlyCapHkd">月上限（HK$）</label>
        <input type="number" id="geminiMonthlyCapHkd" min="1" max="5000" step="1" value="78" style="width:110px">
      </div>
      <label class="field" style="margin-bottom:6px"><input type="checkbox" id="geminiExecEnabled" checked> 启用执行器 Gemini 通道</label>
      <button type="button" class="btn sm primary" id="btnSaveGeminiConfig">保存 Gemini 配置</button>
      <button type="button" class="btn sm" id="btnTestGeminiMinimal">最小连通测试（1 token）</button>
    </div>
    <div class="hint" id="geminiTestResult" style="margin-top:8px">尚未运行连通测试。填入 Key 并保存后可点击「最小连通测试（1 token）」。</div>
  </div>

  <div class="card"><div class="sec-title"><img src="${A}members.png" alt=""><h2>调度中心</h2></div>
    <div class="hint" style="margin-bottom:8px">规则调度引擎（本地计算，不调用外部模型）：按任务类型、专业领域、能力标签、优先级、并发负载与 Token 成本限制推荐 Agent，推荐结果需你确认后才写入负责人。</div>
    <div class="row wrap" style="align-items:flex-end;gap:12px">
      <div><label class="field">总调度官</label><select id="schCoordinator" style="min-width:180px">${coordOpts}</select></div>
      <div><label class="field">全局并行上限（1-20）</label><input type="number" id="schParallelLimit" min="1" max="20" value="${esc(sc.parallelLimit || 2)}" style="width:110px"></div>
      <div><label class="field">自动推荐</label><select id="schAutoRecommend"><option value="1" ${sc.autoRecommend !== false ? 'selected' : ''}>开启</option><option value="0" ${sc.autoRecommend === false ? 'selected' : ''}>关闭</option></select></div>
      <button type="button" class="btn sm primary" id="btnSaveScheduler">保存调度配置</button>
    </div>
    <div class="note" style="margin-top:8px">${esc(sc.rulesDoc || '')}</div>
  </div>

  <div class="card"><div class="sec-title"><img src="${A}members.png" alt=""><h2>成员接入明细</h2></div>
    <div class="tablewrap"><table>
      <thead><tr><th>成员</th><th>类型</th><th>职责</th><th>接入方式</th>
        <th>连接状态</th><th>说明</th><th>操作</th></tr></thead>
      <tbody>${memberRows}</tbody></table></div>
  </div>

  <div class="card"><div class="sec-title"><img src="${A}library.png" alt=""><h2>配置备份与迁移</h2>
      <div class="spacer"></div>
      <details class="more-menu">
        <summary class="btn sm">更多 ▾</summary>
        <div class="more-menu-panel">
          <button class="btn sm" id="btnExportConfig">导出配置包</button>
          <button class="btn sm" id="btnImportConfig">导入配置包</button>
          <button class="btn sm" id="btnBackup">创建完整备份</button>
          <hr class="menu-sep">
          <button class="btn sm danger" id="btnResetMembers">恢复默认成员</button>
          <button class="btn sm danger" id="btnResetProjects">恢复默认项目</button>
        </div>
      </details>
    </div>
    <div class="hint">导出的配置包不含任何密钥（只保存环境变量名）。导出/导入/备份与危险恢复操作已收进右上「更多」菜单。</div>
  </div>

  <div class="card"><div class="sec-title"><img src="${A}review.png" alt=""><h2>项目目录与权限</h2></div>
    <div class="hint" style="margin-bottom:9px">
      仅开放本项目目录：原件只读，输出目录可写。暂不接入外部生产系统、控制网络与公司邮箱。</div>
    <table><tbody>${dirRows(p)}</tbody></table>
  </div>

  <div class="card" id="aboutCard"><div class="sec-title"><img src="${A}settings.png" alt=""><h2>关于与运行环境</h2></div>
    <div class="hint" style="margin-bottom:8px">版本号以 <code>package.json</code> 为唯一真值源；本地仓库目录建议统一命名为无版本号的 <code>AI-Farm</code>，用户数据独立存放在 <code>%APPDATA%\AI 调度台\</code>，改名或重装不会影响业务数据。</div>
    <div class="kv" id="sysInfo"><span class="k">加载中</span><span class="v">—</span></div>
  </div>

    </div>
  </details>`;
}

// ============ 成员工作台（AI Farm 2.0） ============

/** 当前工作台成员（由 app.js 维护，缺省取第一个 adapter） */
function wbAdapter() {
  const list = DATA.adapters || [];
  const name = window.wbMember;
  return list.find(a => a.displayName === name) || list[0] || null;
}

/** 成员任务（当前项目内，按 owner 过滤） */
function wbTasks(name) {
  return tasks().filter(t => t.owner === name);
}

/**
 * 工作台专属按钮表。
 * kind: 'real' = 连接真实功能；'na' = 未接入（点击弹出原因，绝不装饰、绝不伪装）。
 */
const WB_BUTTONS = {
  'GPT': [
    { act: 'newtask', label: '新建调度任务', kind: 'real' },
    { act: 'autosplit', label: '自动拆解任务', kind: 'na', why: '需要模型服务密钥（GLM 等）。请在「模型服务」页配置并启用服务商后使用；当前不会伪造拆解结果。' },
    { act: 'alloc', label: '智能分配成员', kind: 'real' },
    { act: 'assign', label: '指定成员执行', kind: 'real' },
    { act: 'parallel', label: '并行任务管理', kind: 'real' },
    { act: 'relations', label: '查看协作关系', kind: 'real' },
    { act: 'gotoreview', label: '审核执行结果', kind: 'real' },
    { act: 'crossval', label: '交叉验证', kind: 'na', why: '交叉验证需要至少 2 个可用的模型接口。请在「模型服务」页完成密钥配置并通过探测后再使用。' },
    { act: 'rework', label: '要求返工', kind: 'real' },
    { act: 'report', label: '生成最终报告', kind: 'real' },
    { act: 'decisions', label: '查看决策记录', kind: 'real' },
    { act: 'dispatchlog', label: '查看调度日志', kind: 'real' }
  ],
  'WorkBuddy': [
    { act: 'desktop', label: '桌面状态', kind: 'na', why: 'Native Bridge 尚未提供桌面/窗口读取能力，未接入。' },
    { act: 'winlist', label: '窗口列表', kind: 'na', why: 'Native Bridge 尚未提供窗口枚举能力，未接入。' },
    { act: 'fgwin', label: '前台窗口', kind: 'na', why: 'Native Bridge 尚未提供前台窗口识别，未接入。' },
    { act: 'taskbar', label: '任务栏', kind: 'na', why: 'Native Bridge 尚未提供任务栏状态读取，未接入。' },
    { act: 'trayinfo', label: '系统托盘', kind: 'na', why: 'Native Bridge 尚未提供托盘信息读取，未接入。' },
    { act: 'shot', label: '屏幕截图', kind: 'na', why: '屏幕截图涉及隐私边界，需要专项授权与实现，当前未接入。' },
    { act: 'library', label: '文件浏览器', kind: 'real' },
    { act: 'fileinfo', label: '文件信息', kind: 'real' },
    { act: 'devenv', label: '开发环境', kind: 'real' },
    { act: 'script', label: '脚本执行', kind: 'na', why: '脚本执行属高风险操作，需要授权检查 + 白名单 + 审计的完整实现后才开放，当前未接入。' },
    { act: 'service', label: '服务状态', kind: 'na', why: 'Windows 服务状态查询未接入。' },
    { act: 'bridge', label: 'Native Bridge 状态', kind: 'real' },
    { act: 'exelog', label: '执行日志', kind: 'real' }
  ],
  'Gemini': [
    { act: 'img', label: '上传图片分析', kind: 'na', why: '需要 Gemini 平台 API 授权（密钥与配额），当前未接入，不伪造识别结果。' },
    { act: 'batchimg', label: '批量图片对比', kind: 'na', why: '需要 Gemini 平台 API 授权，未接入。' },
    { act: 'video', label: '视频分析', kind: 'na', why: '需要 Gemini 平台 API 授权，未接入。' },
    { act: 'pdf', label: 'PDF 解析', kind: 'na', why: 'PDF 解析依赖模型多模态能力，等待模型服务接入。' },
    { act: 'ocr', label: 'OCR 识别', kind: 'na', why: 'OCR 依赖模型多模态能力，等待模型服务接入。' },
    { act: 'draw', label: '图纸识别', kind: 'na', why: '依赖模型多模态能力，等待模型服务接入。' },
    { act: 'defect', label: '缺陷分析', kind: 'na', why: '依赖模型多模态能力，等待模型服务接入。' },
    { act: 'imgdiff', label: '版本差异比较', kind: 'na', why: '依赖模型多模态能力，等待模型服务接入。' },
    { act: 'genimg', label: '图片生成', kind: 'na', why: '图片生成接口未接入。' },
    { act: 'report', label: '导出分析报告', kind: 'real' }
  ],
  'Antigravity': [
    { act: 'newtask', label: '创建开发任务', kind: 'real' },
    { act: 'projstruct', label: '分析项目结构', kind: 'real' },
    { act: 'design', label: '技术方案设计', kind: 'na', why: '方案设计依赖模型服务（Antigravity 平台 API 未开放授权），未接入。' },
    { act: 'module', label: '创建代码模块', kind: 'na', why: '代码生成依赖平台 API 授权，未接入。' },
    { act: 'modify', label: '修改代码', kind: 'na', why: '代码修改依赖平台 API 授权，未接入。' },
    { act: 'test', label: '执行测试', kind: 'na', why: '测试执行器未接入（避免未授权执行任意命令）。' },
    { act: 'bug', label: 'Bug 调试', kind: 'na', why: '依赖平台 API 授权，未接入。' },
    { act: 'codereview', label: '代码审查', kind: 'na', why: '依赖平台 API 授权，未接入。' },
    { act: 'gitdiff', label: 'Git 差异', kind: 'na', why: 'Git 集成未接入。' },
    { act: 'gitcommit', label: '创建提交', kind: 'na', why: 'Git 集成未接入。' },
    { act: 'build', label: '构建程序', kind: 'na', why: '构建流水线未接入。' },
    { act: 'report', label: '生成开发报告', kind: 'real' }
  ],
  '豆包': [
    { act: 'write', label: '中文写作', kind: 'na', why: '需要模型服务密钥（豆包/GLM 等）。配置后自动可用；当前不伪造生成内容。' },
    { act: 'polish', label: '内容润色', kind: 'na', why: '需要模型服务密钥，未接入。' },
    { act: 'translate', label: '中英翻译', kind: 'na', why: '需要模型服务密钥，未接入。' },
    { act: 'minutes', label: '会议纪要', kind: 'na', why: '需要模型服务密钥，未接入。' },
    { act: 'docsum', label: '文档总结', kind: 'na', why: '需要模型服务密钥，未接入。' },
    { act: 'actions', label: '提取行动事项', kind: 'na', why: '需要模型服务密钥，未接入。' },
    { act: 'organize', label: '资料整理', kind: 'real' },
    { act: 'report', label: '工作报告', kind: 'real' },
    { act: 't2s', label: '繁简转换', kind: 'na', why: '需要模型服务密钥，未接入。' },
    { act: 'terms', label: '术语统一', kind: 'na', why: '需要模型服务密钥，未接入。' },
    { act: 'manual', label: '生成说明书', kind: 'na', why: '需要模型服务密钥，未接入。' },
    { act: 'exportdoc', label: '导出文档', kind: 'real' }
  ],
  'Meta Muse': [
    { act: 'openweb', label: '打开浏览器', kind: 'real' },
    { act: 'webtask', label: '新建网页任务', kind: 'na', why: 'Meta Muse 平台未提供可调用的官方 API / OAuth / MCP，无法由调度台代执行网页操作。请手动交接并在平台内逐次批准敏感操作。' },
    { act: 'research', label: '网页资料搜集', kind: 'na', why: '平台 API 未授权，未接入。' },
    { act: 'session', label: '浏览器会话', kind: 'na', why: '平台 API 未授权，未接入。' },
    { act: 'apps', label: '已授权应用', kind: 'na', why: '尚未获得任何平台授权记录，如实显示未接入。' },
    { act: 'mail', label: '邮箱连接', kind: 'na', why: '邮箱连接需要平台授权，未接入。' },
    { act: 'inbox', label: '收件箱摘要', kind: 'na', why: '邮箱连接未建立，未接入。' },
    { act: 'draftmail', label: '草拟邮件', kind: 'na', why: '邮箱连接未建立，未接入。' },
    { act: 'calendar', label: '日历连接', kind: 'na', why: '日历连接需要平台授权，未接入。' },
    { act: 'schedule', label: '查看日程', kind: 'na', why: '日历连接未建立，未接入。' },
    { act: 'draftcal', label: '创建日程草案', kind: 'na', why: '日历连接未建立，未接入。' },
    { act: 'newtask', label: '新建长期任务', kind: 'real' },
    { act: 'cycle', label: '设置周期检查', kind: 'na', why: '周期调度器未接入（避免无人在场时执行不可控操作）。' },
    { act: 'follow', label: '待跟进事项', kind: 'real' },
    { act: 'trace', label: '执行轨迹', kind: 'real' },
    { act: 'watch', label: '监测任务', kind: 'na', why: '网页变化监测依赖平台 API，未接入。' },
    { act: 'changereport', label: '变化报告', kind: 'na', why: '监测能力未接入。' },
    { act: 'approval', label: '待人工审批', kind: 'real' },
    { act: 'authlog', label: '授权记录', kind: 'real' }
  ]
};

function wbBtnRow(name) {
  const isCustom = !Object.prototype.hasOwnProperty.call(WB_BUTTONS, name);
  const btns = isCustom ? [
    { act: 'newtask', label: '新建任务', kind: 'real' },
    { act: 'assign', label: '派人执行', kind: 'real' },
    { act: 'follow', label: '待跟进事项', kind: 'real' },
    { act: 'report', label: '生成执行报告', kind: 'real' },
    { act: 'trace', label: '执行轨迹', kind: 'real' }
  ] : WB_BUTTONS[name];
  return btns.map(b => {
    if (b.kind === 'real') {
      return `<button class="btn sm" data-wba="${esc(b.act)}" data-wbmem="${esc(name)}">${esc(b.label)}</button>`;
    }
    return `<button class="btn sm na" data-na="${esc(b.label)}" data-why="${esc(b.why)}" title="未接入">${esc(b.label)}<span class="nabadge">未接入</span></button>`;
  }).join('');
}

function renderWorkbench() {
  const av = wbAdapter();
  if (!av) return emptyBlock('members.png', '暂无成员', '请先在成员管理添加成员');
  const name = av.displayName;
  const myTasks = wbTasks(name);
  const running = myTasks.filter(t => t.status === '运行中');
  const queued = myTasks.filter(t => t.status === '等待交接');
  const confirming = myTasks.filter(t => t.status === '等待人工确认');
  const done = myTasks.filter(t => t.status === '已完成');
  const failed = myTasks.filter(t => t.status === '失败');
  const cancelled = myTasks.filter(t => t.status === '已取消');
  const us = av.usageStatistics || {};
  const logs = (DATA.history || []).filter(h => !h.member || h.member === name).slice(-60).reverse();

  const taskRows = list => list.length ? `<div class="tablewrap"><table>
    <thead><tr><th>编号</th><th>任务</th><th>类型</th><th>依赖</th><th>状态</th><th>审核</th><th>更新时间</th></tr></thead>
    <tbody>${list.map(t => `<tr>
      <td class="mono">${esc(t.id)}</td>
      <td class="wrap">${esc(t.title)}</td>
      <td>${esc(t.taskType || '—')}</td>
      <td class="mono">${esc((t.dependsOn || []).join('、') || '—')}</td>
      <td>${statusTag(t.status)}</td>
      <td>${statusTag(t.review || '待确认')}</td>
      <td>${fmtTime(t.updatedAt)}</td></tr>`).join('')}</tbody></table></div>`
    : '<div class="hint">暂无</div>';

  return `
  <div class="page-head"><img src="${avatarOf(av)}" alt="" style="width:56px;height:56px"><div><h1>${esc(name)} · 工作台</h1>
    <div class="desc">${esc(av.role || '')} · ${esc(av.description || av.type || '')} · Provider：${esc(av.provider || '未识别（未直连平台 API）')}</div></div></div>

  <div class="ops" style="margin-bottom:12px;flex-wrap:wrap;gap:8px">${(DATA.adapters || []).map(a =>
    `<button class="btn sm ${a.displayName === name ? 'primary' : ''}" data-wb="${esc(a.displayName)}">
      <img src="${avatarOf(a)}" style="width:20px;height:20px;vertical-align:-4px;border-radius:50%" alt=""> ${esc(a.displayName)}</button>`).join('')}</div>

  <div class="grid g4" style="margin-bottom:12px">
    <div class="stat"><div class="lbl">模型服务状态</div><div class="val" style="font-size:15px">${statusTag(av.modelStatus || '未探测')}</div></div>
    <div class="stat"><div class="lbl">平台连接</div><div class="val" style="font-size:15px">${statusTag(av.connectionStatus || '未验证')}</div></div>
    <div class="stat"><div class="lbl">执行环境</div><div class="val" style="font-size:15px">${statusTag(av.executionEnvironmentStatus || '未接入')}</div></div>
    <div class="stat"><div class="lbl">权限范围</div><div class="val" style="font-size:15px">${(av.permissionScope || []).map(s => `<span class="tag blue">${esc(s)}</span>`).join(' ') || '—'}</div></div>
  </div>

  <div class="card">
    <div class="sec-title"><img src="${A}dispatch.png" alt=""><h2>专属操作</h2><span class="hint" style="margin-left:auto">灰色按钮 = 未接入（点击查看原因）</span></div>
    <div class="ops" style="flex-wrap:wrap;gap:8px">${wbBtnRow(name)}</div>
  </div>

  <div class="card">
    <div class="sec-title"><img src="${A}running.png" alt=""><h2>当前与排队</h2></div>
    ${taskRows(running.concat(queued, confirming))}
  </div>

  <div class="card">
    <div class="sec-title"><img src="${A}history.png" alt=""><h2>历史任务</h2>
      <span class="hint" style="margin-left:auto">完成 ${done.length} · 失败 ${failed.length} · 取消 ${cancelled.length}</span></div>
    ${taskRows(done.concat(failed, cancelled).slice(-20).reverse())}
  </div>

  <div class="card">
    <div class="sec-title"><img src="${A}running.png" alt=""><h2>实时执行日志</h2>
      <span class="hint" style="margin-left:auto">最近 ${logs.length} 条（事件流）</span></div>
    ${logs.length ? `<div class="tablewrap"><table><thead><tr><th>时间</th><th>类型</th><th>内容</th></tr></thead>
      <tbody>${logs.map(h => `<tr><td style="white-space:nowrap">${fmtTime(h.at)}</td><td>${esc(h.type || '')}</td>
        <td class="wrap">${esc(h.content || '')}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="hint">暂无日志</div>'}
  </div>

  <div class="card">
    <div class="sec-title"><img src="${A}members.png" alt=""><h2>使用统计与授权</h2></div>
    <div class="kv">
      <span class="k">任务总数</span><span class="v">${us.total || 0}</span>
      <span class="k">已完成</span><span class="v">${us.completed || 0}</span>
      <span class="k">失败</span><span class="v">${us.failed || 0}</span>
      <span class="k">最近执行</span><span class="v">${fmtTime(us.lastRunAt || av.heartbeatAt)}</span>
      <span class="k">最近心跳</span><span class="v">${fmtTime(av.heartbeatAt)}</span>
      <span class="k">最近失败</span><span class="v">${av.lastError ? `${esc(av.lastError.taskId)} · ${esc(av.lastError.failReason || '')}` : '—'}</span>
      <span class="k">权限等级</span><span class="v">${esc(av.permission || '—')}</span>
      <span class="k">能力模块</span><span class="v">${(av.capabilities || []).map(esc).join('、') || '—'}</span>
      <span class="k">已接入工具</span><span class="v">${(av.availableTools || []).map(esc).join('、') || '—'}</span>
      <span class="k">适合任务</span><span class="v">${(av.supportedTaskTypes || []).map(esc).join('、') || '—'}</span>
      <span class="k">平台 / 渠道</span><span class="v">${esc(av.platform || '—')}</span>
      <span class="k">专业领域</span><span class="v">${(av.specialties || []).map(esc).join('、') || '—'}</span>
      <span class="k">任务类型</span><span class="v">${(av.taskTypes || []).map(esc).join('、') || '—'}</span>
      <span class="k">调度优先级</span><span class="v">${esc(av.schedulingPriority || 5)} / 10 · 最大并发 ${esc(av.maxConcurrency || 1)}</span>
      <span class="k">成本限制</span><span class="v">月度 Token：${av.costLimit && av.costLimit.monthlyTokens ? esc(av.costLimit.monthlyTokens) : '不限'} · 单次上限：${av.costLimit && av.costLimit.maxTokensPerCall ? esc(av.costLimit.maxTokensPerCall) : '默认'}</span>
      <span class="k">最近成果</span><span class="v">${av.lastCompletedTask ? `${esc(av.lastCompletedTask.id)} ${esc(av.lastCompletedTask.title || '')}` : '—'}</span>
    </div>
  </div>`;
}

// ============ 模型服务（AI Farm 2.0） ============

function fmtTokenCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  if (v >= 1000000) return (v / 1000000).toFixed(v % 1000000 === 0 ? 0 : 1) + 'M';
  if (v >= 1000) return Math.round(v / 1000) + 'K';
  return String(Math.round(v));
}

function renderProviderQuotaHtml(c) {
  if (c.id === 'gemini') {
    const b = c.budget || {};
    const spent = Number(b.monthlySpentHkd || 0).toFixed(2);
    const cap = Number(c.monthlyCapHkd || 78).toFixed(2);
    return `<div class="pp-quota-line">${honestGateTag('UNMEASURED', 'Gemini API 无公开额度 API')} <span class="hint">本地记账：本月 HK$${esc(spent)} / HK$${esc(cap)}${b.capReached ? '（已超额硬阻止）' : ''}</span></div>`;
  }
  if (c.id === 'antigravity') {
    const buckets = (c.quota && Array.isArray(c.quota.buckets)) ? c.quota.buckets : [];
    if (!buckets.length) {
      return `<div class="pp-quota-line">${honestGateTag('UNMEASURED', c.quotaGateReason || '未读取或解析失败')}</div>`;
    }
    return `<div class="pp-quota-list">${buckets.map(b => {
      const pct = b.remainingPct != null ? b.remainingPct : null;
      const cls = pct != null && pct <= 15 ? 'low' : (pct != null && pct <= 40 ? 'mid' : 'ok');
      const rst = b.resetTime ? fmtTime(b.resetTime) : '—';
      return `<div class="pp-quota-item">
        <div class="pp-quota-meta"><span class="pp-quota-name">${esc(b.group)} · ${esc(b.window || b.name)}</span><span class="mono">${pct != null ? esc(pct + '%') : 'UNMEASURED'}</span></div>
        <div class="pp-quota-bar"><span class="pp-quota-fill ${cls}" style="width:${pct != null ? Math.max(2, Math.min(100, pct)) : 0}%"></span></div>
        <div class="hint">重置：${esc(rst)}</div>
      </div>`;
    }).join('')}</div>`;
  }
  return `<div class="pp-quota-line">${honestGateTag('UNMEASURED', '无公开额度 API（禁止猜额度）')}</div>`;
}

function renderProviderPanelSection() {
  const snap = DATA.providerPanel || null;
  if (!snap || !Array.isArray(snap.cards)) {
    return `<section class="card" id="providerPanelSection">
      <div class="sec-title"><img src="${A}mcp.png" alt=""><h2>模型供应商实时管理面板</h2></div>
      <div class="hint">正在加载实时模型与额度状态…</div>
    </section>`;
  }
  const efforts = Array.isArray(snap.thinkingEfforts) && snap.thinkingEfforts.length
    ? snap.thinkingEfforts : ['auto', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];
  const cardsHtml = snap.cards.map(c => {
    const id = esc(c.id);
    const gate = c.gate || { status: 'UNMEASURED', label: '未实测' };
    const isSelect = c.id === 'gemini' || c.id === 'antigravity' || c.id === 'doubao';
    const isArk = c.id === 'doubao';
    const models = Array.isArray(c.models) ? c.models : [];
    const hasCurrentInList = models.some(m => m && m.id === c.model);
    const modelControl = isSelect
      ? `<select id="ppModel-${id}" name="model-${id}" class="mono"${isArk && c.endpoint ? ` aria-describedby="ppModelHelp-${id}"` : ''}>
          ${!models.length ? `<option value="${esc(c.model || '')}">${esc(c.model || '尚未拉取（点击刷新）')}</option>` : ''}
          ${(isArk && c.model && !hasCurrentInList) ? `<option value="${esc(c.model)}" selected>${esc(c.model)}（自定义接入点）</option>` : ''}
          ${models.map(m => {
            const label = isArk
              ? `${m.displayName || m.id} [${m.family || 'Ark'}]${m.isDailyDefault ? ' ★日常首选' : ''}${m.endpointId ? ' · 已绑ep' : ''}`
              : (m.deprecated
                ? `${m.displayName || m.id} [已下线]`
                : `${m.displayName || m.id}${m.inputTokenLimit ? ` (${fmtTokenCount(m.inputTokenLimit)})` : ''}`);
            return `<option value="${esc(m.id)}" ${m.id === c.model ? 'selected' : ''} class="${m.deprecated ? 'pp-deprecated' : ''}">${esc(label)}</option>`;
          }).join('')}
        </select>${isArk && c.endpoint ? `<div class="hint mono" id="ppModelHelp-${id}" style="word-break:break-all">${esc(c.endpoint)}</div>` : ''}`
      : `<input type="text" id="ppModel-${id}" name="model-${id}" class="mono" value="${esc(c.model || '')}" placeholder="手动填写模型名" autocorrect="off" autocapitalize="none" spellcheck="false">`;

    const selectedModelObj = models.find(m => m && m.id === c.model) || null;
    const arkExtraHtml = isArk
      ? `<div class="pp-field pp-full">
          <label for="ppMode-${id}">模型选择策略（总控自动选 / 人工手动选）</label>
          <select id="ppMode-${id}" name="mode-${id}">
            <option value="auto" ${c.selectionMode !== 'manual' ? 'selected' : ''}>自动按任务选择（日常优先 Doubao-Seed-Evolving）</option>
            <option value="manual" ${c.selectionMode === 'manual' ? 'selected' : ''}>人工手动锁定当前所选模型</option>
          </select>
        </div>
        <div class="pp-field pp-full">
          <label for="ppEndpoint-${id}">当前模型绑定推理接入点 ID（可选，如 ep-...）</label>
          <input type="text" id="ppEndpoint-${id}" name="endpoint-${id}" class="mono" value="${esc((selectedModelObj && selectedModelObj.endpointId) || (String(c.model || '').startsWith('ep-') ? c.model : ''))}" placeholder="留空则直接传模型 ID；填 ep-... 后自动映射到该模型" autocorrect="off" autocapitalize="none" spellcheck="false">
        </div>
        <div class="pp-field pp-full">
          <details class="pp-catalog">
            <summary>${esc(c.freeQuotaSummary || `语言模型目录（${models.length} 个）`)}</summary>
            <div class="pp-catalog-list">
              ${models.map(m => `<div class="pp-catalog-row${m.id === c.model ? ' is-selected' : ''}">
                <div class="pp-catalog-main">
                  <span class="mono pp-catalog-name">${esc(m.displayName || m.id)}</span>
                  <span class="tag gray">${esc(m.family || 'Ark')}</span>
                  ${m.isDailyDefault ? '<span class="tag green">日常首选</span>' : ''}
                  <span class="tag yellow">标称 50万</span>
                  ${m.endpointId ? `<span class="tag blue mono">${esc(m.endpointId)}</span>` : ''}
                  <div class="hint">${esc(m.purpose || '')}</div>
                </div>
                <button type="button" class="btn sm" data-pp-pick-model="${esc(m.id)}" data-id="${id}">选用</button>
              </div>`).join('')}
            </div>
            <div class="pp-catalog-add">
              <input type="text" id="ppAddModelId-${id}" placeholder="新增模型或 ep-... ID" autocorrect="off" autocapitalize="none" spellcheck="false">
              <input type="text" id="ppAddModelPurpose-${id}" placeholder="用途说明（如：合同核对）">
              <button type="button" class="btn sm" data-pp-add-model="${id}">加入列表</button>
            </div>
          </details>
        </div>`
      : '';

    const ctxDisplay = (c.id === 'gemini' && c.contextLength)
      ? `<span class="mono">${esc(fmtTokenCount(c.contextLength))} 输入${c.outputTokenLimit ? ' / ' + esc(fmtTokenCount(c.outputTokenLimit)) + ' 输出' : ''}</span>`
      : `<input type="number" id="ppCtx-${id}" name="ctx-${id}" min="1000" step="1000" value="${c.contextLength ? esc(c.contextLength) : ''}" placeholder="未测（可手动填）" style="width:140px">`;

    const effortOpts = efforts.map(ef => `<option value="${esc(ef)}" ${c.thinkingEffort === ef ? 'selected' : ''}>${esc(ef)}</option>`).join('');
    const creditsHtml = c.id === 'gemini' && c.budget
      ? `<span class="mono">HK$${Number(c.budget.monthlySpentHkd || 0).toFixed(2)} · ${esc(c.budget.monthlyTokens || 0)} tok · ${esc(c.budget.monthlyCalls || 0)} 次</span>`
      : (c.id === 'doubao'
        ? `${honestGateTag('UNMEASURED', '官方剩余免费额度需在方舟控制台查看')}${c.localUsage && c.localUsage.monthlyCalls > 0 ? ` <span class="mono hint">本地 ${esc(c.localUsage.monthlyTokens || 0)} tok · ${esc(c.localUsage.monthlyCalls)} 次</span>` : ''}`
        : honestGateTag('UNMEASURED', '未实测'));

    const lastPing = c.lastPing;
    const pingText = lastPing
      ? `${lastPing.ok ? '成功' : (lastPing.status || '未通过')} · ${lastPing.latencyMs || 0}ms${lastPing.model ? ' · ' + lastPing.model : ''}${lastPing.error ? ' · ' + lastPing.error : ''}（${fmtTime(lastPing.at)}）`
      : (c.lastError || '尚未执行 ping 测试');

    const keyTag = c.keyConfigured
      ? '<span class="tag green">已配置（加密）</span>'
      : (c.envKeyPresent ? '<span class="tag blue">环境变量已配置</span>' : '<span class="tag gray">未配置</span>');

    const deprecatedHint = (c.id === 'gemini' && selectedModelObj && selectedModelObj.deprecated)
      ? `<div class="hint pp-deprecated">当前所选模型已下线，建议切换为在架 Flash 模型</div>`
      : '';
    return `<article class="card provider-card" data-provider-card="${id}" data-gate="${esc(gate.status)}">
      <header class="pp-head">
        <div>
          <h3>${esc(c.name)}</h3>
          <span class="tag gray">${esc(c.modeLabel || c.kind)}</span>
        </div>
        <div class="pp-badges">
          ${honestGateTag(gate.status, (gate.checks || []).map(x => `${x.label}:${x.status}`).join(' · '))}
        </div>
      </header>
      ${status3DStrip(c.statusDimensions)}
      <div class="pp-fields">
        <div class="pp-field">
          <label for="ppModel-${id}">模型</label>
          ${modelControl}${deprecatedHint}
        </div>
        <div class="pp-field">
          <label for="${c.id === 'gemini' && c.contextLength ? 'ppEffort-' + id : 'ppCtx-' + id}">上下文长度</label>
          <div>${ctxDisplay}</div>
        </div>
        <div class="pp-field">
          <label for="ppEffort-${id}">思考强度</label>
          <select id="ppEffort-${id}" name="effort-${id}">${effortOpts}</select>
        </div>
        ${arkExtraHtml}
        <div class="pp-field pp-full">
          <span class="pp-lbl">额度剩余 / 重置</span>
          ${renderProviderQuotaHtml(c)}
        </div>
        <div class="pp-field">
          <span class="pp-lbl">积分 / 本月已用</span>
          <div>${creditsHtml}</div>
        </div>
        <div class="pp-field">
          <label for="ppCap-${id}">月上限（HK$）</label>
          <input type="number" id="ppCap-${id}" name="cap-${id}" min="1" max="50000" step="1" value="${c.monthlyCapHkd != null ? esc(c.monthlyCapHkd) : ''}" placeholder="${c.id === 'gemini' ? '78' : '可选'}">
        </div>
        <div class="pp-field pp-full">
          <label for="ppKey-${id}">API Key（safeStorage 加密） ${keyTag}</label>
          <div class="row wrap" style="gap:8px;align-items:center">
            <input type="password" id="ppKey-${id}" name="key-${id}" class="mono" style="flex:1;min-width:180px" placeholder="留空保持不变" autocomplete="new-password" autocorrect="off" autocapitalize="none" spellcheck="false">
            <label class="pp-inline-chk"><input type="checkbox" id="ppClearKey-${id}"> 清除</label>
          </div>
        </div>
        <div class="pp-field pp-full">
          <label for="ppNote-${id}">备注</label>
          <input type="text" id="ppNote-${id}" name="note-${id}" value="${esc(c.note || '')}" placeholder="${esc(c.notePlaceholder || '')}">
        </div>
        <div class="pp-field pp-full">
          <span class="pp-lbl">最后刷新：${c.lastRefreshedAt ? fmtTime(c.lastRefreshedAt) : '尚未刷新'}</span>
          <div class="hint pp-status" id="ppStatus-${id}" role="status" aria-live="polite">${esc(pingText)}</div>
        </div>
      </div>
      <footer class="pp-footer">
        <button type="button" class="btn sm primary" data-pp="save" data-id="${id}">保存</button>
        <button type="button" class="btn sm" data-pp="ping" data-id="${id}">Ping 测试</button>
        ${c.supportsLiveRefresh ? `<button type="button" class="btn sm" data-pp="refresh" data-id="${id}">刷新</button>` : ''}
      </footer>
    </article>`;
  }).join('');

  return `<section id="providerPanelSection" style="margin-bottom:16px">
    <div class="card" style="margin-bottom:12px">
      <div class="sec-title"><img src="${A}mcp.png" alt=""><h2>模型供应商实时管理面板</h2>
        <span class="tag yellow" style="margin-left:6px">FAIL &gt; UNMEASURED &gt; PASS</span>
        <div class="spacer"></div>
        <span class="hint" style="margin-right:8px">每 6 小时自动刷新 · 最后刷新：${snap.lastRefreshedAt ? fmtTime(snap.lastRefreshedAt) : '尚未刷新'}</span>
        <button type="button" class="btn sm primary" id="btnPpRefreshAll">刷新全部实时状态</button>
      </div>
      <div class="hint">Gemini API 从 <code>/v1beta/models</code> 动态拉取（下线模型自动标灰，无公开额度 API 走本地记账 HK$78/月）；Antigravity 从 <code>agy models / agy usage</code> 实测；其余无公开额度 API 的程序一律标黄 <b>UNMEASURED</b>，严禁猜额度。</div>
      <div class="pp-redirect-note" id="strippedMembersRedirectNote">
        <span><b>成员域剥离说明：</b>WorkBuddy、GPT、Meta Muse 无公开直连凭据通道，已剥离并归还成员域；模型域仅管理真实 Provider（Gemini / Antigravity / 豆包）。</span>
        <button type="button" class="btn sm ghost" data-jump-page="members">前往成员域 →</button>
      </div>
    </div>
    <div class="provider-panel-grid">${cardsHtml}</div>
  </section>`;
}

function renderModels() {
  const md = DATA.models;
  if (!md) {
    return `<div class="page-head"><img src="${A}mcp.png" alt=""><div><h1>模型服务</h1>
      <div class="desc">Model Provider 适配层</div></div></div>
      ${renderProviderPanelSection()}
      <div class="card"><div class="hint">正在加载模型服务商配置…</div></div>`;
  }
  const usage = md.usage || {};
  const byProvider = usage.byProvider || {};
  return `
  <div class="page-head"><img src="${A}mcp.png" alt=""><div><h1>模型服务</h1>
    <div class="desc">实时管理各程序模型与额度（UNMEASURED 优先于绿灯） · 统一 Model Provider 适配层</div></div>
    <button class="btn primary sm" data-mp="add" style="margin-left:auto">新增模型服务商</button>
    <button class="btn sm" data-mp="probe" style="margin-left:8px">探测全部</button>
    <button class="btn sm" data-mp="refresh" style="margin-left:8px">刷新</button></div>

  ${renderProviderPanelSection()}

  ${(md.providers || []).length === 0 ? `<div class="card">${emptyBlock('mcp.png', '还没有模型服务商', '点击右上角「新增模型服务商」配置自定义 OpenAI 兼容接口')}</div>` : ''}
  ${(md.providers || []).map(p => {
    const key = p.apiKeyPresent;
    return `<div class="card">
      <div class="sec-title"><img src="${A}mcp.png" alt=""><h2>${esc(p.name)}（${esc(p.id)}）</h2>
        <span style="margin-left:auto">${statusTag(p.modelStatus || (key ? '未探测' : '未配置密钥'))} ${(!p.modelStatus || p.modelStatus === '未探测' || p.modelStatus === '未配置密钥') ? honestGateTag('UNMEASURED', '未完成真实探针测量') : ''}
        ${p.enabled ? statusTag('已启用') : statusTag('未启用')}</span></div>
      <div class="kv">
        <span class="k">接口地址</span><span class="v mono">${esc(p.baseUrl)}</span>
        <span class="k">密钥环境变量</span><span class="v">${esc(p.apiKeyEnv || '—')}（${key ? '已配置' : '未配置'}）</span>
        <span class="k">默认模型</span><span class="v"><input type="text" class="mono" id="mpModel-${esc(p.id)}" value="${esc(p.defaultModel)}" style="width:220px">
          <button class="btn sm" data-mp="savemodel" data-id="${esc(p.id)}">保存</button></span>
        <span class="k">可用模型</span><span class="v">${(p.models || []).map(esc).join('、') || '—'}</span>
        <span class="k">能力</span><span class="v">${(p.capabilities || []).map(esc).join('、') || '—'}</span>
        <span class="k">超时 / 重试</span><span class="v">${p.timeoutMs}ms · 最多 ${p.retry && p.retry.maxAttempts} 次</span>
        <span class="k">探测详情</span><span class="v">${esc((p.probeDetail || '—'))}${p.probeAt ? '（' + fmtTime(p.probeAt) + '）' : ''}</span>
        <span class="k">调用统计</span><span class="v">${byProvider[p.id] ? byProvider[p.id].calls + ' 次 / ' + byProvider[p.id].tokens + ' tokens / 失败 ' + byProvider[p.id].failures : '—'}</span>
      </div>
      <div class="ops">
        <button class="btn sm ${p.enabled ? '' : 'primary'}" data-mp="toggle" data-id="${esc(p.id)}" data-v="${p.enabled ? '0' : '1'}">${p.enabled ? '停用' : '启用'}</button>
        <button class="btn sm" data-mp="test" data-id="${esc(p.id)}" data-name="${esc(p.name)}">调用测试</button>
        <button class="btn sm" data-mp="edit" data-id="${esc(p.id)}">编辑</button>
        <button class="btn sm" data-mp="delete" data-id="${esc(p.id)}" data-name="${esc(p.name)}">删除</button>
      </div>
    </div>`;
  }).join('')}

  <div class="card">
    <div class="sec-title"><img src="${A}history.png" alt=""><h2>本月各通道用量</h2>
      <span class="hint" style="margin-left:auto">${esc(usage.month || '本月')} · ${usage.monthlyCalls || 0} 次 · ${usage.monthlyTotalTokens || 0} tokens · 估算 $${Number(usage.monthlyEstimatedCostUsd || 0).toFixed(4)}</span></div>
    ${Object.keys(usage.monthlyByProvider || {}).length ? `<div class="tablewrap"><table><thead><tr><th>通道（Provider）</th><th>本月调用</th><th>本月 Tokens</th><th>失败</th><th>估算成本 (USD)</th></tr></thead>
      <tbody>${Object.keys(usage.monthlyByProvider || {}).map(pid => {
        const row = usage.monthlyByProvider[pid];
        return `<tr><td class="mono">${esc(pid)}</td><td>${row.calls || 0}</td><td>${row.tokens || 0}</td><td>${row.failures || 0}</td><td>$${Number(row.estimatedCostUsd || 0).toFixed(4)}</td></tr>`;
      }).join('')}</tbody></table></div>` : '<div class="hint">本月暂无模型通道调用记录。</div>'}
    ${Object.keys(usage.monthlyByTier || {}).length ? `<div class="hint" style="margin-top:8px">按档位：${Object.keys(usage.monthlyByTier || {}).map(tr => `${esc(tr)} ${usage.monthlyByTier[tr].calls || 0} 次 / ${usage.monthlyByTier[tr].tokens || 0} tokens`).join(' · ')}</div>` : ''}
  </div>

  <div class="card">
    <div class="sec-title"><img src="${A}history.png" alt=""><h2>Token 用量与调用日志</h2>
      <span class="hint" style="margin-left:auto">累计 ${usage.calls || 0} 次调用 · ${usage.totalTokens || 0} tokens · 失败 ${usage.failures || 0}</span></div>
    ${(md.recent || []).length ? `<div class="tablewrap"><table><thead><tr><th>时间</th><th>服务商</th><th>模型</th><th>结果</th><th>耗时</th><th>Tokens</th><th>错误</th></tr></thead>
      <tbody>${md.recent.slice().reverse().map(u => `<tr>
        <td style="white-space:nowrap">${fmtTime(u.ts)}</td><td>${esc(u.providerId)}</td><td class="mono">${esc(u.model)}</td>
        <td>${u.ok ? statusTag('可用') : statusTag('失败')}</td><td>${u.latencyMs || 0}ms</td>
        <td>${(u.totalTokens != null ? u.totalTokens : '—')}</td><td class="wrap">${esc(u.error || '')}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="hint">还没有调用记录。配置密钥并启用后，点「探测全部」或「调用测试」会产生真实记录。</div>'}
  </div>

  <div class="card">
    <div class="sec-title"><img src="${A}members.png" alt=""><h2>成员接口状态（来自统一 Adapter）</h2></div>
    <div class="tablewrap"><table><thead><tr><th>成员</th><th>连接类型</th><th>连接状态</th><th>模型状态</th><th>执行环境</th><th>Provider</th></tr></thead>
    <tbody>${(DATA.adapters || []).map(a => `<tr>
      <td>${esc(a.displayName)}</td><td>${esc(a.connectionType)}</td><td>${statusTag(a.connectionStatus)}</td>
      <td>${statusTag(a.modelStatus)}</td><td>${statusTag(a.executionEnvironmentStatus)}</td>
      <td>${esc(a.provider || '—')}</td></tr>`).join('')}</tbody></table></div>
    <div class="note">说明：三态状态分离 —— 模型服务可用性 / 平台连接 / 执行环境各自独立判定；
      「未探测」表示配置了接口但还没有真实探测，「未接入」表示该成员没有任何直连通道。</div>
  </div>`;
}

// ============ 云端队列面板（只读状态 + 执行器启停） ============

function cloudExecTag(state) {
  const map = {
    idle: ['gray', '未启动'],
    starting: ['amber', '启动中'],
    running: ['green', '运行中'],
    stopping: ['amber', '停止中'],
    stopped: ['gray', '已停止'],
    crashed: ['red', '已崩溃（未自动重启）']
  };
  const pair = map[state] || ['gray', state || '未启动'];
  return `<span class="tag ${pair[0]}">${esc(pair[1])}</span>`;
}

function renderAlertKindBadge(kind, severity) {
  const k = String(kind || 'alert');
  if (k === 'screen_stalled') {
    return `<span class="tag red alert-kind-badge" data-alert-kind="screen_stalled"><svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13"><path fill="currentColor" d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm-.75 3.5h1.5v5h-1.5v-5zm0 6h1.5v1.5h-1.5v-1.5z"/></svg>画面疑似卡死</span>`;
  }
  if (k === 'screen_waiting_confirm') {
    return `<span class="tag orange alert-kind-badge" data-alert-kind="screen_waiting_confirm"><svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13"><path fill="currentColor" d="M8.5 1.5a1 1 0 0 1 1 1v4.2l.4-.2a1 1 0 0 1 1.4.4l.1.2c.2-.1.5-.1.7 0 .6.2.9.8.9 1.5V11a4 4 0 0 1-4 4H7.2a3.5 3.5 0 0 1-2.8-1.4L2.1 10.4a.9.9 0 0 1 1.3-1.2l1.6 1.3V4.5a1 1 0 0 1 2 0v2h.5v-4a1 1 0 0 1 1-1z"/></svg>疑似等待人工确认</span>`;
  }
  const labels = {
    heartbeat_timeout: '心跳超时',
    lease_expired: '租约过期',
    worker_abnormal_exit: '执行器异常退出',
    max_attempts_exceeded: '重试耗尽'
  };
  const cls = severity === 'warning' ? 'orange' : 'red';
  return `<span class="tag ${cls} alert-kind-badge" data-alert-kind="${esc(k)}">${esc(labels[k] || k)}</span>`;
}

function renderOcrModeBadge(ocrMode) {
  if (ocrMode === 'tesseract') return '<span class="tag green">OCR: tesseract</span>';
  if (ocrMode === 'winrt') return '<span class="tag green">OCR: WinRT</span>';
  if (ocrMode === 'custom') return '<span class="tag blue">OCR: custom</span>';
  if (ocrMode === 'degraded_hash_only') return '<span class="tag orange">仅哈希降级（无本地 OCR）</span>';
  return '<span class="tag gray">OCR: 未知</span>';
}

function getAlertIgnoredSet() {
  try {
    const arr = JSON.parse(localStorage.getItem('aifarm-ignored-alerts') || '[]');
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch (e) { return new Set(); }
}

function getAlertHistoryList() {
  try {
    const arr = JSON.parse(localStorage.getItem('aifarm-ack-history') || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function renderScreenMonitorCardHtml() {
  const st = DATA.cloudStatus || null;
  const screenMeta = (DATA.cloudScreen && DATA.cloudScreen.meta) || (st && st.screenshots) || null;
  const localScreen = (DATA.cloudScreen && DATA.cloudScreen.localState) || (st && st.localScreenState) || null;
  const screenExecs = (screenMeta && Array.isArray(screenMeta.executors)) ? screenMeta.executors : [];
  const chosenExecId = (DATA.cloudScreen && DATA.cloudScreen.executorId) || (screenExecs[0] && screenExecs[0].executorId) || '';
  const activeExec = screenExecs.find(x => x.executorId === chosenExecId) || screenExecs[0] || null;
  const activeHistory = (activeExec && Array.isArray(activeExec.history)) ? activeExec.history : [];
  const chosenImgId = (DATA.cloudScreen && DATA.cloudScreen.imageId) || (activeExec && activeExec.latest && activeExec.latest.id) || '';
  const activeShot = activeHistory.find(x => x.id === chosenImgId) || (activeExec && activeExec.latest) || null;
  const screenImgUrl = (DATA.cloudScreen && DATA.cloudScreen.imageUrl && DATA.cloudScreen.loadedFor === `${activeExec ? activeExec.executorId : ''}:${activeShot ? activeShot.id : ''}`)
    ? DATA.cloudScreen.imageUrl : '';
  const screenErr = (DATA.cloudScreen && DATA.cloudScreen.imageError) || (screenMeta && !screenMeta.ok ? screenMeta.error : '') || '';
  const execOpts = screenExecs.map(x => `<option value="${esc(x.executorId)}" ${activeExec && x.executorId === activeExec.executorId ? 'selected' : ''}>${esc(x.executorId)} (${esc(x.workspace)})</option>`).join('');
  const timelineHtml = activeHistory.map(item => {
    const isSel = activeShot && item.id === activeShot.id;
    return `<li><button type="button" class="screen-hist-item${isSel ? ' active' : ''}" data-screen-exec="${esc(item.executorId)}" data-screen-id="${esc(item.id)}" aria-pressed="${isSel ? 'true' : 'false'}">
      <span class="mono">${esc(fmtTime(item.uploadedAt || item.capturedAt))}</span>
      <span class="hint">${esc(String(item.sha256 || '').slice(0, 8))} · ${esc(Math.max(1, Math.round((Number(item.sizeBytes) || 0) / 1024)))}KB${item.taskId ? ' · ' + esc(item.taskId) : ''}</span>
    </button></li>`;
  }).join('');
  const localSt = (localScreen && localScreen.available && localScreen.state) ? localScreen.state : null;
  return `
  <div class="card" id="cloudScreenCard">
    <div class="sec-title"><img src="${A}running.png" alt=""><h2>画面监测</h2>
      <span style="margin-left:6px">${renderOcrModeBadge(screenMeta && screenMeta.ocrMode)}</span>
      <div class="spacer"></div>
      ${screenExecs.length ? `<select id="cloudScreenExecSel" aria-label="选择执行器" style="width:auto;min-width:160px">${execOpts}</select>` : ''}
      <button type="button" class="btn sm primary" id="btnCloudScreenRefresh">刷新画面</button>
    </div>
    ${screenErr ? `<div class="note" style="margin-bottom:8px">${esc(screenErr)}</div>` : ''}
    <div class="screen-monitor-grid">
      <div class="screen-preview-col">
        ${screenImgUrl
          ? `<button type="button" id="btnCloudScreenZoom" class="screen-thumb-btn" aria-label="点击查看大图">
              <img id="cloudScreenThumb" src="${esc(screenImgUrl)}" alt="执行器 ${esc(activeExec ? activeExec.executorId : '')} 最新画面缩略图">
              <span class="screen-zoom-hint">点击查看大图</span>
            </button>`
          : `<div class="screen-empty-box">${activeExec ? '点击「刷新画面」加载最新截图' : '暂无执行器上报的画面截图（执行器默认关闭截图，可通过环境变量开启）'}</div>`}
      </div>
      <div class="screen-meta-col">
        <div class="kv">
          <span class="k">当前执行器</span><span class="v mono">${esc(activeExec ? `${activeExec.executorId}（${activeExec.workspace}）` : '—')}</span>
          <span class="k">更新时间</span><span class="v">${activeShot ? fmtTime(activeShot.uploadedAt || activeShot.capturedAt) : '—'}</span>
          <span class="k">关联任务</span><span class="v mono">${esc((activeShot && activeShot.taskId) || '—')}</span>
          <span class="k">画面哈希 / 连续相同</span><span class="v mono">${activeShot ? `${esc(String(activeShot.sha256 || '').slice(0, 12))}… / ${esc(activeExec ? activeExec.consecutiveSameHash : 0)} 次` : '—'}</span>
          <span class="k">文件大小 / 历史数量</span><span class="v">${activeShot ? `${esc(Math.max(1, Math.round((Number(activeShot.sizeBytes) || 0) / 1024)))} KB / ${esc(activeExec ? activeExec.count : 0)} 张` : '—'}</span>
          <span class="k">本机截图状态</span><span class="v">${localSt ? `${localSt.enabled ? '<span class="tag green">已开启</span>' : '<span class="tag gray">已关闭</span>'} ${esc(localSt.lastStatus || 'idle')}${localSt.lastCapturedAt ? ' · ' + fmtTime(localSt.lastCapturedAt) : ''}` : '<span class="tag gray">暂无本机记录</span>'}</span>
        </div>
      </div>
    </div>
    ${timelineHtml ? `<div class="hint" style="margin:10px 0 6px">历史时间轴（最近 20 张，点击切换查看）</div><ul id="cloudScreenTimeline" class="screen-timeline">${timelineHtml}</ul>` : ''}
  </div>

  <dialog id="cloudScreenLightbox" class="cloud-dialog screen-lightbox" closedby="any" aria-labelledby="cloudScreenLightboxTitle">
    <h1 id="cloudScreenLightboxTitle">画面大图预览</h1>
    <figure class="screen-lightbox-fig">
      <img id="cloudScreenLightboxImg" src="${screenImgUrl ? esc(screenImgUrl) : ''}" alt="执行器画面大图">
      <figcaption id="cloudScreenLightboxMeta" class="hint" style="margin-top:8px">${activeShot ? esc(`${activeShot.executorId} · ${fmtTime(activeShot.uploadedAt || activeShot.capturedAt)} · ${String(activeShot.sha256 || '').slice(0, 12)}`) : ''}</figcaption>
    </figure>
    <form method="dialog">
      <div class="actions">
        <button type="submit" class="btn sm primary" value="close" autofocus>关闭</button>
      </div>
    </form>
  </dialog>`;
}

function renderScreenPage() {
  const st = DATA.cloudStatus || null;
  const alertsData = (st && st.alerts) || null;
  const openAlerts = (alertsData && Array.isArray(alertsData.items)) ? alertsData.items : [];
  const stalled = openAlerts.filter(a => a && a.kind === 'screen_stalled');
  const waiting = openAlerts.filter(a => a && a.kind === 'screen_waiting_confirm');
  return `
  <div class="page-head"><img src="${A}running.png" alt=""><div><h1>画面监测 <span class="tag gray domain-tag">云端只读监看</span></h1>
    <div class="desc">复用云端截图监测组件：大图预览、20 张历史时间轴、卡死与等待确认状态徽标（OCR 缺失恒标 UNMEASURED）</div></div>
    <button type="button" class="btn sm" id="btnCloudRefresh" style="margin-left:auto">同步云端状态</button></div>
  <div id="cloudLiveRegion" class="visually-hidden" aria-live="polite"></div>
  <div class="grid g4" style="margin-bottom:16px">
    <div class="stat"><div class="lbl">卡死告警</div><div class="val" style="color:${stalled.length ? 'var(--red)' : 'var(--title)'}">${stalled.length}</div></div>
    <div class="stat"><div class="lbl">等待人工确认</div><div class="val" style="color:${waiting.length ? 'var(--orange)' : 'var(--title)'}">${waiting.length}</div></div>
    <div class="stat"><div class="lbl">监测状态</div><div class="val" style="font-size:16px">${stalled.length ? renderAlertKindBadge('screen_stalled', 'high') : (waiting.length ? renderAlertKindBadge('screen_waiting_confirm', 'warning') : '<span class="tag green">正常</span>')}</div></div>
    <div class="stat"><div class="lbl">本机采集</div><div class="val" style="font-size:16px">${(st && st.localScreenState && st.localScreenState.state && st.localScreenState.state.enabled) ? '<span class="tag green">已开启</span>' : '<span class="tag gray">默认关闭</span>'}</div></div>
  </div>
  ${renderScreenMonitorCardHtml()}`;
}

function renderAlertsPage() {
  const st = DATA.cloudStatus || null;
  const alertsData = (st && st.alerts) || null;
  const allOpen = (alertsData && Array.isArray(alertsData.items)) ? alertsData.items : [];
  const ignoredSet = getAlertIgnoredSet();
  const historyList = getAlertHistoryList();
  const tab = window.alertCenterTab || 'open';
  const activeOpen = allOpen.filter(a => !ignoredSet.has(a.id));
  const ignoredOpen = allOpen.filter(a => ignoredSet.has(a.id));
  const list = tab === 'ignored' ? ignoredOpen : (tab === 'history' ? historyList : activeOpen);
  const rows = list.map(a => `<tr>
    <td class="mono">${esc(a.id)}</td>
    <td>${renderAlertKindBadge(a.kind, a.severity)}</td>
    <td class="mono">${esc(a.taskId || '—')}</td>
    <td>${esc(a.workspace || 'shared')}</td>
    <td class="wrap">${esc(a.message || a.reason || '—')}</td>
    <td>${fmtTime(a.acknowledgedAt || a.createdAt)}</td>
    <td style="white-space:nowrap">${tab === 'history' ? '<span class="tag gray">已确认</span>'
      : (tab === 'ignored'
        ? `<button type="button" class="btn sm" data-alert-restore="${esc(a.id)}">恢复</button>`
        : `<button type="button" class="btn sm primary" data-alert-ack="${esc(a.id)}">确认</button>
           <button type="button" class="btn sm" data-alert-ignore="${esc(a.id)}">忽略</button>`)}</td>
  </tr>`).join('');
  return `
  <div class="page-head"><img src="${A}review.png" alt=""><div><h1>告警中心</h1>
    <div class="desc">统一查看卡死、等待确认与普通 Watchdog 告警（忽略仅作用于本机视图，不改动云端 API）</div></div>
    <button type="button" class="btn sm primary" id="btnCloudRefresh" style="margin-left:auto">刷新告警</button></div>
  <div id="cloudLiveRegion" class="visually-hidden" aria-live="polite"></div>
  <div class="card">
    <div class="sec-title"><img src="${A}review.png" alt=""><h2>告警列表</h2>
      <div class="spacer"></div>
      <div class="seg">
        <button type="button" data-alert-tab="open" class="${tab === 'open' ? 'active' : ''}">未确认（${activeOpen.length}）</button>
        <button type="button" data-alert-tab="ignored" class="${tab === 'ignored' ? 'active' : ''}">已忽略（${ignoredOpen.length}）</button>
        <button type="button" data-alert-tab="history" class="${tab === 'history' ? 'active' : ''}">历史（${historyList.length}）</button>
      </div>
    </div>
    ${list.length ? `<div class="tablewrap"><table>
      <caption>按类型图标区分：画面卡死 / 等待人工确认 / 普通异常</caption>
      <thead><tr><th>ID</th><th>类型</th><th>任务</th><th>工作区</th><th>说明</th><th>时间</th><th>操作</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`
      : `<div class="hint">${tab === 'history' ? '暂无本地确认历史记录' : (tab === 'ignored' ? '暂无已忽略告警' : '当前无未确认告警')}</div>`}
  </div>`;
}

function renderCloud() {
  const cfg = DATA.cloudConfig || {};
  const st = DATA.cloudStatus || null;
  const ex = DATA.cloudExecutor || { state: 'idle', running: false, logs: [] };
  const isRemoteCloudUrl = (() => {
    const raw = String(cfg.serverUrl || '').trim();
    if (!raw) return false;
    try {
      const h = new URL(raw).hostname.toLowerCase();
      return !(h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]');
    } catch (e) { return true; }
  })();
  const effCloudExecHandler = (isRemoteCloudUrl && (ex.handlerMode || cfg.handlerMode) === 'echo') ? 'default' : (ex.handlerMode || cfg.handlerMode || 'default');
  const h = (st && st.health) || null;
  const tasksData = (st && st.tasks) || null;
  const usageData = (st && st.usage) || null;
  const alertsData = (st && st.alerts) || null;
  const modeData = (st && st.dispatchMode) || null;
  const currentMode = (modeData && modeData.mode) || (h && h.dispatchMode) || '';
  const isAuto = currentMode === 'auto';
  const canSwitchMode = Boolean(st && st.canSwitchDispatchMode);
  const items = (tasksData && Array.isArray(tasksData.items)) ? tasksData.items : [];
  const pendingApprovals = items.filter(t => t && t.status === 'pending' && t.routing && t.routing.status === 'pending_approval');
  const unverifiedTasks = items.filter(t => t && t.status === 'done_unverified');
  const wdSelf = (h && h.watchdog) || null;
  const gateInfo = (h && h.honestGate) || null;
  const overallGate = gateInfo && gateInfo.status ? gateInfo.status : (h && h.ok ? 'PASS' : 'UNMEASURED');
  const openAlerts = (alertsData && Array.isArray(alertsData.items)) ? alertsData.items : [];
  const openAlertCount = alertsData && alertsData.ok ? alertsData.openCount : 0;
  const byProv = (usageData && usageData.byProvider) || {};
  const byTier = (usageData && usageData.byTier) || {};
  const provRows = Object.keys(byProv).map(k => {
    const v = byProv[k] || {};
    return `<tr><td>${esc(k)}</td><td>${esc(v.calls != null ? v.calls : '—')}</td><td>${esc(v.totalTokens != null ? v.totalTokens : '—')}</td><td>${esc(v.estimatedCostUsd != null ? Number(v.estimatedCostUsd).toFixed(4) : '—')}</td></tr>`;
  }).join('');
  const tierRows = Object.keys(byTier).map(k => {
    const v = byTier[k] || {};
    return `<tr><td>${esc(k)}</td><td>${esc(v.calls != null ? v.calls : '—')}</td><td>${esc(v.totalTokens != null ? v.totalTokens : '—')}</td><td>${esc(v.estimatedCostUsd != null ? Number(v.estimatedCostUsd).toFixed(4) : '—')}</td></tr>`;
  }).join('');
  const taskRows = items.map(t => `<tr>
    <td class="mono">${esc(t.id)}</td>
    <td class="wrap">${esc(t.title || '—')}</td>
    <td>${esc(t.workspace || 'shared')}</td>
    <td>${statusTag(t.status || '—')}</td>
    <td>${fmtTime(t.createdAt)}</td>
  </tr>`).join('');
  const alertRows = openAlerts.map(a => `<tr>
    <td class="mono">${esc(a.id)}</td>
    <td>${renderAlertKindBadge(a.kind, a.severity)}</td>
    <td class="mono">${esc(a.taskId || '—')}</td>
    <td>${esc(a.workspace || 'shared')}</td>
    <td class="wrap">${esc(a.message || a.reason || '—')}${a.autoRerunBlocked ? ' <span class="tag gray">已阻止自动重跑</span>' : ''}</td>
    <td>${fmtTime(a.createdAt)}</td>
    <td><button type="button" class="btn sm" data-alert-ack="${esc(a.id)}" aria-label="确认告警 ${esc(a.id)}">确认</button></td>
  </tr>`).join('');
  const approvalRows = pendingApprovals.map(t => `<tr>
    <td class="mono">${esc(t.id)}</td>
    <td class="wrap">${esc(t.title || '—')}</td>
    <td>${esc(t.workspace || 'shared')}</td>
    <td>${esc(t.createdBy || '—')}</td>
    <td>${esc((t.routing && t.routing.targetExecutor) || '—')}</td>
    <td>${esc((t.routing && t.routing.blockReason) || 'pending_approval')}</td>
    <td style="white-space:nowrap">
      <button type="button" class="btn sm primary" data-approve-task="${esc(t.id)}" aria-label="批准任务 ${esc(t.id)}" ${canSwitchMode ? '' : 'disabled'}>批准</button>
      <button type="button" class="btn sm" data-reject-task="${esc(t.id)}" aria-label="拒绝任务 ${esc(t.id)}" ${canSwitchMode ? '' : 'disabled'}>拒绝</button>
    </td>
  </tr>`).join('');
  const verifyRows = unverifiedTasks.map(t => `<tr>
    <td class="mono">${esc(t.id)}</td>
    <td class="wrap">${esc(t.title || '—')}</td>
    <td>${esc(t.workspace || 'shared')}</td>
    <td>${esc(t.owner || '—')}</td>
    <td>${statusTag(t.status)}</td>
    <td style="white-space:nowrap">
      <button type="button" class="btn sm primary" data-verify-task="${esc(t.id)}" aria-label="复核通过 ${esc(t.id)}">通过（verified）</button>
      <button type="button" class="btn sm" data-verify-reject="${esc(t.id)}" aria-label="退回重做 ${esc(t.id)}">退回（pending）</button>
    </td>
  </tr>`).join('');
  const logsHtml = (ex.logs && ex.logs.length)
    ? ex.logs.slice(-40).map(l => `[${fmtTime(l.ts)}] [${l.stream}] ${l.text}`).join('\n')
    : '暂无执行器日志';

  return `
  <div class="page-head"><img src="${A}dispatch.png" alt=""><div><h1>云端队列 <span class="tag purple domain-tag">远端 · Q-xxx</span></h1>
    <div class="desc">管理远端云端队列健康状态、调度模式、Watchdog 告警、待审批任务与本机执行器子进程（本地 T-xxx 任务见成员域；渲染层不接触令牌明文）</div></div></div>
  <div id="cloudLiveRegion" class="visually-hidden" aria-live="polite"></div>

  <div class="grid g3" style="margin-bottom:12px">
    <div class="stat"><div class="lbl">执行器在线状态</div><div class="val" style="font-size:16px;margin-top:8px">${cloudExecTag(ex.state)} ${ex.pid ? `<span class="mono hint">PID ${esc(ex.pid)}</span>` : ''}</div></div>
    <div class="stat"><div class="lbl">本月用量 / 估算额度</div><div class="val" style="font-size:18px;margin-top:8px">${usageData && usageData.ok ? `${esc(usageData.totalTokens)} tok · $${esc(Number(usageData.estimatedCostUsd || 0).toFixed(4))}` : '—'}</div></div>
    <div class="stat"><div class="lbl">连接与诚实门禁状态</div><div class="val" style="font-size:16px;margin-top:8px">${h && h.ok ? '<span class="tag green">云端在线</span>' : honestGateTag('UNMEASURED', '未连接或未查询')} ${honestGateTag(overallGate, 'FAIL > UNMEASURED > PASS')} ${currentMode ? `<span class="tag ${isAuto ? 'green' : 'orange'}">${esc(currentMode)}</span>` : ''}</div></div>
  </div>
  <div id="cloudStatus3DWrap" style="margin-bottom:16px">${status3DStrip(resolveCloud3DStatus(cfg, st, ex))}</div>

  <div class="card">
    <div class="sec-title"><img src="${A}dashboard.png" alt=""><h2>连接状态与调度模式</h2>
      <div class="spacer"></div>
      <span class="hint" style="margin-right:8px">${cfg.autoRefresh ? `自动刷新：每 ${esc(cfg.refreshIntervalSec || 30)}s` : '自动刷新：关'}</span>
      <button type="button" class="btn sm primary" id="btnCloudRefresh">立即刷新</button>
      <button type="button" class="btn sm" id="btnCloudGoSettings">配置</button>
    </div>
    <div class="kv">
      <span class="k">服务器地址</span><span class="v mono">${esc(cfg.serverUrl || '（未配置）')}</span>
      <span class="k">管理员令牌</span><span class="v">${cfg.adminTokenConfigured ? '<span class="tag green">已配置</span>' : '<span class="tag gray">未配置</span>'}${h && h.accessRole ? ` <span class="tag blue">${esc(h.accessRole)}</span>` : ''}</span>
      <span class="k">健康状态</span><span class="v">${h ? (h.ok ? '<span class="tag green">在线</span>' : `<span class="tag red">异常（${esc(h.error || '不可达')}）</span>`) : (st && st.error ? `<span class="tag red">${esc(st.error)}</span>` : honestGateTag('UNMEASURED', '尚未查询云端健康接口'))}</span>
      <span class="k">Watchdog 守卫自测</span><span class="v">${wdSelf ? `${honestGateTag(wdSelf.status, wdSelf.error || '')} <span class="hint">${wdSelf.enabled ? '已启用' : '未启用'}</span>${wdSelf.logFile ? ` <span class="mono hint">${esc(wdSelf.logFile)}</span>` : ''}` : honestGateTag('UNMEASURED', '尚未查询自测状态')}${canSwitchMode ? ' <button type="button" class="btn sm" id="btnWatchdogSelfTest" style="margin-left:8px">重跑自测</button>' : ''}</span>
      <span class="k">运行时间 / 刷新时间</span><span class="v">${h && h.ok ? esc(h.uptimeSec + 's') : '—'} / ${st && st.fetchedAt ? fmtTime(st.fetchedAt) : '—'}</span>
      <span class="k">队列概况</span><span class="v">${h && h.queue ? esc(Object.entries(h.queue).map(([k, v]) => `${k}:${v}`).join(' · ')) : '—'}</span>
      <span class="k">调度模式</span><span class="v">
        <label class="cloud-switch-label" for="cloudDispatchSwitch">
          <input id="cloudDispatchSwitch" type="checkbox" switch role="switch" aria-checked="${isAuto ? 'true' : 'false'}" ${isAuto ? 'checked' : ''} ${canSwitchMode ? '' : 'disabled'}>
          <span>${currentMode ? (isAuto ? '<span class="tag green">auto（自动派发）</span>' : '<span class="tag orange">observe（仅观察）</span>') : '<span class="tag gray">未知</span>'}</span>
        </label>
        ${canSwitchMode ? '<span class="hint" style="margin-left:8px">切换为 auto 后白名单任务将自动生成工单派发</span>' : '<span class="hint" style="margin-left:8px">仅管理员令牌可切换调度模式</span>'}
      </span>
    </div>
  </div>

  <div class="card" id="cloudAlertsCard">
    <div class="sec-title"><img src="${A}review.png" alt=""><h2>Watchdog 未确认告警</h2>
      <span class="tag ${openAlertCount > 0 ? 'red' : 'gray'}" style="margin-left:6px">${esc(openAlertCount)} 条</span>
    </div>
    ${alertsData && !alertsData.ok ? `<div class="note">${esc(alertsData.error || '告警列表查询失败')}</div>`
      : (openAlerts.length ? `<div class="tablewrap"><table>
          <caption>当前未确认的 Watchdog 异常告警（有副作用任务不自动重跑）</caption>
          <thead><tr><th scope="col">ID</th><th scope="col">类型</th><th scope="col">任务</th><th scope="col">工作区</th><th scope="col">说明</th><th scope="col">时间</th><th scope="col">操作</th></tr></thead>
          <tbody>${alertRows}</tbody></table></div>`
        : '<div class="hint">当前无未确认告警</div>')}
  </div>

  <div class="card" id="cloudApprovalCard">
    <div class="sec-title"><img src="${A}dispatch.png" alt=""><h2>待审批任务（pending_approval）</h2>
      <span class="tag ${pendingApprovals.length > 0 ? 'orange' : 'gray'}" style="margin-left:6px">${esc(pendingApprovals.length)} 条</span>
    </div>
    ${pendingApprovals.length ? `<div class="tablewrap"><table>
        <caption>非白名单或待人工确认任务，需管理员批准后才生成工单派发</caption>
        <thead><tr><th scope="col">ID</th><th scope="col">标题</th><th scope="col">工作区</th><th scope="col">创建者</th><th scope="col">目标执行器</th><th scope="col">拦截原因</th><th scope="col">操作</th></tr></thead>
        <tbody>${approvalRows}</tbody></table></div>`
      : '<div class="hint">暂无待审批任务</div>'}
  </div>

  <div class="card" id="cloudVerifyCard">
    <div class="sec-title"><img src="${A}review.png" alt=""><h2>待人工复核任务（done_unverified → verified）</h2>
      <span class="tag ${unverifiedTasks.length > 0 ? 'yellow' : 'gray'}" style="margin-left:6px">${esc(unverifiedTasks.length)} 条</span>
    </div>
    ${unverifiedTasks.length ? `<div class="tablewrap"><table>
        <caption>执行者报告完成仅进入 done_unverified，必须人工复核通过才转 verified</caption>
        <thead><tr><th scope="col">ID</th><th scope="col">标题</th><th scope="col">工作区</th><th scope="col">负责人</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead>
        <tbody>${verifyRows}</tbody></table></div>`
      : '<div class="hint">暂无待复核任务</div>'}
  </div>

  ${renderScreenMonitorCardHtml()}

  <dialog id="cloudConfirmDialog" class="cloud-dialog" closedby="any" aria-labelledby="cloudConfirmTitle">
    <h1 id="cloudConfirmTitle">确认操作</h1>
    <p id="cloudConfirmDesc" class="hint" style="margin-bottom:12px"></p>
    <form method="dialog">
      <div id="cloudConfirmReleaseWrap" style="display:none;margin-bottom:10px">
        <label style="display:flex;align-items:center;gap:8px;font-size:var(--fs-sm)">
          <input type="checkbox" id="cloudConfirmRelease" checked>
          <span>同时放行当前已观察（observed）的白名单任务</span>
        </label>
      </div>
      <div id="cloudConfirmReasonWrap" style="display:none;margin-bottom:10px">
        <label class="field" for="cloudConfirmReason">拒绝原因（可选）</label>
        <input type="text" id="cloudConfirmReason" maxlength="200" placeholder="例如：信息不完整或需人工补充">
      </div>
      <div class="actions">
        <button type="submit" class="btn sm" value="cancel" autofocus>取消</button>
        <button type="submit" class="btn sm primary" id="cloudConfirmOk" value="confirm">确认</button>
      </div>
    </form>
  </dialog>

  <div class="card">
    <div class="sec-title"><img src="${A}running.png" alt=""><h2>Windows 执行器</h2>
      <div class="spacer"></div>
      <select id="cloudExecHandlerSel" style="width:auto;min-width:175px" ${ex.running ? 'disabled' : ''}>
        <option value="default" ${effCloudExecHandler !== 'echo' ? 'selected' : ''}>default（真执行：agy / 模型路由）</option>
        <option value="echo" ${effCloudExecHandler === 'echo' ? 'selected' : ''} ${isRemoteCloudUrl ? 'disabled' : ''}>${isRemoteCloudUrl ? 'echo（仅限本机 127.0.0.1 联调，远端禁用）' : 'echo（联调回显）'}</option>
      </select>
      <button class="btn sm primary" id="btnExecutorStart" ${ex.running ? 'disabled' : ''}>启动执行器</button>
      <button class="btn sm" id="btnExecutorStop" ${ex.running || ex.state === 'stopping' ? '' : 'disabled'}>停止执行器</button>
    </div>
    <div class="kv">
      <span class="k">运行状态</span><span class="v">${cloudExecTag(ex.state)} ${ex.pid ? `<span class="mono">PID ${esc(ex.pid)}</span>` : ''}</span>
      <span class="k">执行器令牌</span><span class="v">${cfg.executorTokenConfigured ? '<span class="tag green">已配置</span>' : '<span class="tag gray">未配置</span>'}</span>
      <span class="k">启动 / 停止时间</span><span class="v">${fmtTime(ex.startedAt)} / ${fmtTime(ex.stoppedAt)}</span>
    </div>
    ${ex.state === 'crashed' && ex.lastError ? `<div class="note" style="margin-top:8px">${esc(ex.lastError)}</div>` : ''}
    <div class="hint" style="margin:10px 0 4px">最近日志（已自动脱敏，不显示令牌）</div>
    <pre class="workspace mono" id="cloudExecutorLogs" style="max-height:180px;overflow:auto;margin:0;white-space:pre-wrap">${esc(logsHtml)}</pre>
  </div>

  <div class="card">
    <div class="sec-title"><img src="${A}review.png" alt=""><h2>本月用量（/api/usage）</h2></div>
    ${usageData && !usageData.ok ? `<div class="note">${esc(usageData.error || '用量查询失败')}</div>`
      : (usageData ? `<div class="kv" style="margin-bottom:8px">
          <span class="k">月份</span><span class="v">${esc(usageData.month || '—')}</span>
          <span class="k">调用次数 / 总 Token</span><span class="v">${esc(usageData.totalCalls)} / ${esc(usageData.totalTokens)}</span>
          <span class="k">估算费用（USD）</span><span class="v">${esc(Number(usageData.estimatedCostUsd || 0).toFixed(4))}</span>
        </div>
        <div class="row wrap" style="gap:16px">
          <div style="flex:1;min-width:260px"><div class="hint" style="margin-bottom:4px">按通道</div>
            ${provRows ? `<div class="tablewrap"><table><thead><tr><th>通道</th><th>调用</th><th>Token</th><th>费用(USD)</th></tr></thead><tbody>${provRows}</tbody></table></div>` : '<div class="hint">暂无通道用量记录</div>'}
          </div>
          <div style="flex:1;min-width:260px"><div class="hint" style="margin-bottom:4px">按档位</div>
            ${tierRows ? `<div class="tablewrap"><table><thead><tr><th>档位</th><th>调用</th><th>Token</th><th>费用(USD)</th></tr></thead><tbody>${tierRows}</tbody></table></div>` : '<div class="hint">暂无档位用量记录</div>'}
          </div>
        </div>` : '<div class="hint">点击「立即刷新」获取本月用量</div>')}
  </div>

  <div class="card">
    <div class="sec-title"><img src="${A}dashboard.png" alt=""><h2>云端任务列表（/api/tasks）</h2></div>
    ${tasksData && !tasksData.ok ? `<div class="note">${esc(tasksData.error || '任务列表查询失败')}</div>`
      : (items.length ? `<div class="tablewrap"><table>
          <thead><tr><th>ID</th><th>标题</th><th>工作区</th><th>状态</th><th>创建时间</th></tr></thead>
          <tbody>${taskRows}</tbody></table></div>`
        : '<div class="hint">暂无云端任务（或尚未刷新）</div>')}
  </div>`;
}

// ============ 页面注册表 ============

const PAGES = {
  home: renderHome, members: renderMembers, dispatch: renderDispatch,
  running: renderRunning, cloud: renderCloud, screen: renderScreenPage, alerts: renderAlertsPage,
  review: renderReview, history: renderHistory,
  mcp: renderMcp, library: renderLibrary, settings: renderSettings,
  workbench: renderWorkbench, models: renderModels
};

const TITLES = {
  home: '任务', members: '成员管理', dispatch: '派发区', running: '运行区',
  cloud: '云端', screen: '画面监测', alerts: '告警',
  review: '审核区', history: '历史记录', mcp: 'MCP 工具', library: '项目资料库',
  settings: '设置', workbench: '成员工作台', models: '模型服务'
};

/** 面包屑分组（三域定版 + 独立系统设置） */
function groupOf(p) {
  if (p === 'settings') return '系统 · 设置';
  if (p === 'models' || p === 'mcp') return '模型域 · 通道';
  if (p === 'cloud' || p === 'screen' || p === 'alerts') return '云端域 · 远端';
  return '成员域 · 本地';
}

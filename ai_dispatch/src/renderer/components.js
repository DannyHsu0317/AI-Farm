// 可复用 UI 组件：状态标签、成员卡片、空态、格式化
//
// 所有模块共用同一套组件，保证视觉与语义一致。
'use strict';

/** 资源根路径 */
const A = 'assets/naiwa/';

/** 成员头像：支持内置相对路径与受限大小的 base64 data URL，其它值回退默认图 */
function avatarOf(member) {
  let raw = (member && member.avatar) || '';
  if (!raw && member && member.name) {
    const m = memberMap[member.name];
    if (m && m.avatar) raw = m.avatar;
  }
  raw = String(raw || '').trim();
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(raw) && raw.length <= 420000) return raw;
  if (/^[A-Za-z0-9_-][A-Za-z0-9_./-]*$/.test(raw) && raw.indexOf('..') < 0 && raw.charAt(0) !== '/') return A + raw;
  return A + 'status/idle.png';
}

/** 任务状态 → 奶娃表情 */
const STATUS_ICON = {
  '空闲': 'status/idle.png',
  '等待交接': 'status/waiting.png',
  '运行中': 'status/working.png',
  '等待人工确认': 'status/approval.png',
  '已完成': 'status/success.png',
  '失败': 'status/error.png',
  '已取消': 'status/offline.png',
  '离线': 'status/offline.png',
  '连接中': 'status/connecting.png',
  '项目完成': 'status/celebration.png',
  // 外部 AI Agent 展示状态
  '未连接': 'status/offline.png',
  '在线': 'status/idle.png',
  '执行中': 'status/working.png',
  '等待授权': 'status/approval.png',
  '执行失败': 'status/error.png',
  '异常': 'status/error.png'
};

/** 标签配色 */
const TAG_COLOR = {
  '空闲': 'gray', '等待交接': 'orange', '运行中': 'blue', '等待人工确认': 'purple',
  '已完成': 'green', '失败': 'red', '已取消': 'gray',
  '官方接口': 'blue', '手动交接': 'orange', '未配置': 'gray',
  '未验证': 'gray', '可用': 'green', '连接失败': 'red',
  '未连接': 'gray', '在线': 'green', '执行中': 'blue', '等待授权': 'purple',
  '执行失败': 'red', '异常': 'red', '已停用': 'gray',
  '待确认': 'orange', '已确认': 'green', '退回': 'red',
  // 三态状态 / 模型服务 / 诚实门禁
  '平台内建': 'gray', '未探测': 'yellow', '未配置密钥': 'yellow', '密钥无效': 'red',
  'UNMEASURED': 'yellow', 'PASS': 'green', 'FAIL': 'red',
  '待复核': 'yellow', '已复核': 'green', '已领取': 'blue', '待执行': 'gray', '待审批': 'orange',
  '限流': 'orange', '模型接口': 'blue', '本机客户端': 'blue', '外部平台': 'purple',
  '人工交接': 'orange', '未接入': 'gray', '未启用': 'gray',
  'READ': 'blue', 'ANALYZE': 'purple', 'EXECUTE': 'orange', 'APPROVE': 'red'
};

/** 全局成员映射（由 app.js 填充） */
let memberMap = {};

/** HTML 转义 */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * 状态标签。
 * 连接来源（真实探测 / 手动交接 / 模拟测试）用角标区分，避免混淆。
 */
function statusTag(s, source) {
  const color = TAG_COLOR[s] || 'gray';
  const ic = STATUS_ICON[s] ? `<img src="${A}${STATUS_ICON[s]}" alt="">` : '';
  const src = source ? `<span class="srcbadge">${esc(source)}</span>` : '';
  return `<span class="tag ${color}">${ic}${esc(s || '—')}${src}</span>`;
}

function cloudTaskStatusLabel(task) {
  if (task.status === 'pending' && (task.routing?.status || task.routingStatus) === 'pending_approval') return '待审批';
  return ({
    pending: '待执行', claimed: '已领取', running: '运行中', done: '已完成',
    done_unverified: '待复核', verified: '已复核', failed: '失败', cancelled: '已取消'
  })[task.status] || '状态未知';
}

/** 诚实门禁标签：UNMEASURED 始终标黄，严禁静默显示为通过 */
function honestGateTag(status, reason) {
  const norm = String(status || '').trim().toUpperCase();
  const s = (norm === 'PASS' || norm === 'FAIL' || norm === 'UNMEASURED') ? norm : 'UNMEASURED';
  const color = s === 'PASS' ? 'green' : (s === 'FAIL' ? 'red' : 'yellow');
  const titleAttr = reason ? ` title="${esc(reason)}"` : '';
  return `<span class="tag ${color}"${titleAttr}>${esc(s)}</span>`;
}

/** 三维正交状态条（配置 / 连接 / 执行，含停用≠故障、历史失败分离与上游根因遮罩受阻置灰） */
function status3DStrip(statusDimensions) {
  if (!statusDimensions || typeof statusDimensions !== 'object') return '';
  const dims = [
    ['config', '配置'],
    ['connection', '连接'],
    ['execution', '执行']
  ];
  const pills = dims.map(([key, label]) => {
    const d = statusDimensions[key];
    if (!d) return '';
    const blocked = Boolean(d.blocked);
    const isDisabled = d.kind === 'disabled' || d.code === 'member_disabled' || d.code === 'provider_disabled';
    const gate = String(d.effectiveGate || d.gate || 'UNMEASURED').toUpperCase();
    const cls = blocked
      ? 'dim-blocked'
      : (isDisabled
        ? 'dim-disabled'
        : (gate === 'PASS' ? 'dim-pass' : (gate === 'FAIL' ? 'dim-fail' : 'dim-unmeasured')));
    const txt = blocked ? '受阻' : (d.label || gate);
    let tip = blocked
      ? `受上游「${d.blockedBy === 'config' ? '配置' : '连接'}」阻断：${d.reason || d.label || ''}`
      : (d.reason || d.label || gate);
    if (!blocked && d.hasHistoricalFailure && d.historicalFailure) {
      tip += `（含历史失败记录 ${d.historicalFailure.taskId || ''}，当前无活动故障）`;
    }
    const histBadge = (!blocked && d.hasHistoricalFailure) ? ' *' : '';
    return `<span class="dim-pill ${cls}" data-dim="${key}" data-blocked="${blocked ? '1' : '0'}" data-kind="${esc(d.kind || '')}" data-code="${esc(d.code || '')}" title="${esc(tip)}"><span class="dim-k">${esc(label)}</span><span class="dim-v">${esc(txt + histBadge)}</span></span>`;
  }).filter(Boolean).join('');
  if (!pills) return '';
  return `<div class="status-3d-strip" aria-label="三维状态：配置、连接、执行">${pills}</div>`;
}

/** 渲染层解析云端三维状态（仅在输入全空时回退主进程缓存，防止 executor 启停后读到过期 statusDimensions） */
function resolveCloud3DStatus(cloudConfig, cloudStatus, executorStatus) {
  const hasCc = Boolean(cloudConfig && typeof cloudConfig === 'object');
  const hasCs = Boolean(cloudStatus && typeof cloudStatus === 'object');
  const hasEx = Boolean(executorStatus && typeof executorStatus === 'object');
  const cc = hasCc ? cloudConfig : {};
  const cs = hasCs ? cloudStatus : null;
  const ex = hasEx ? executorStatus : null;
  if (!hasCc && !hasCs && !hasEx && typeof DATA !== 'undefined' && DATA.cloudStatusDimensions) {
    return DATA.cloudStatusDimensions;
  }
  // 仅当未提供 executorStatus 与 cloudConfig 时才直接使用 cs.statusDimensions，避免执行器状态变化被旧缓存遮蔽
  if (!hasCc && !hasEx && cs && cs.statusDimensions && cs.statusDimensions.config && cs.statusDimensions.connection && cs.statusDimensions.execution) {
    return cs.statusDimensions;
  }
  // 与 src/core/status-dict.js evaluateCloud3DStatus 保持严格一致
  let cfg;
  if (!cc.serverUrl) {
    cfg = { dimension: 'config', gate: 'UNMEASURED', effectiveGate: 'UNMEASURED', kind: 'unconfigured', isFault: false, code: 'missing_url', label: '未配URL', reason: '尚未配置云端服务器 URL', blocked: false, blockedBy: '', displayTone: 'warning' };
  } else if (!cc.executorTokenConfigured && !cc.adminTokenConfigured) {
    cfg = { dimension: 'config', gate: 'UNMEASURED', effectiveGate: 'UNMEASURED', kind: 'unconfigured', isFault: false, code: 'missing_token', label: '未配令牌', reason: '尚未配置执行器或管理员令牌', blocked: false, blockedBy: '', displayTone: 'warning' };
  } else {
    cfg = { dimension: 'config', gate: 'PASS', effectiveGate: 'PASS', kind: 'ok', isFault: false, code: 'configured', label: '已配置', reason: cc.serverUrl, blocked: false, blockedBy: '', displayTone: 'success' };
  }
  let con;
  if (cs && cs.health && cs.health.ok === false && cs.health.error) {
    con = { dimension: 'connection', gate: 'FAIL', effectiveGate: 'FAIL', kind: 'fault', isFault: true, code: 'cloud_offline', label: '云端断连', reason: cs.health.error, blocked: false, blockedBy: '', displayTone: 'danger' };
  } else if (cs && cs.health && cs.health.ok === true) {
    con = { dimension: 'connection', gate: 'PASS', effectiveGate: 'PASS', kind: 'ok', isFault: false, code: 'cloud_online', label: '云端在线', reason: `mode=${cs.health.dispatchMode || '—'}`, blocked: false, blockedBy: '', displayTone: 'success' };
  } else {
    con = { dimension: 'connection', gate: 'UNMEASURED', effectiveGate: 'UNMEASURED', kind: 'unconfigured', isFault: false, code: 'unqueried', label: '未查询', reason: '尚未查询云端健康状态', blocked: false, blockedBy: '', displayTone: 'warning' };
  }
  let exe;
  if (ex && ex.state === 'crashed') {
    exe = { dimension: 'execution', gate: 'FAIL', effectiveGate: 'FAIL', kind: 'fault', isFault: true, code: 'exec_crashed', label: '执行器崩溃', reason: ex.lastError || '进程异常退出', blocked: false, blockedBy: '', displayTone: 'danger' };
  } else if (ex && ex.state === 'reconnecting') {
    exe = { dimension: 'execution', gate: 'UNMEASURED', effectiveGate: 'UNMEASURED', kind: 'unconfigured', isFault: false, code: 'exec_reconnecting', label: '重连中', reason: ex.lastError || '退避重连中', blocked: false, blockedBy: '', displayTone: 'warning' };
  } else if (ex && ex.running) {
    exe = { dimension: 'execution', gate: 'PASS', effectiveGate: 'PASS', kind: 'ok', isFault: false, code: 'exec_running', label: '运行中', reason: ex.lastTaskId ? `最近 ${ex.lastTaskId}` : '轮询待命中', blocked: false, blockedBy: '', displayTone: 'success' };
  } else {
    exe = { dimension: 'execution', gate: 'UNMEASURED', effectiveGate: 'UNMEASURED', kind: 'unconfigured', isFault: false, code: 'exec_stopped', label: '未启动', reason: '本地执行器尚未启动', blocked: false, blockedBy: '', displayTone: 'warning' };
  }
  let rootCause = null;
  if (cfg.gate !== 'PASS') {
    rootCause = { dimension: 'config', gate: cfg.gate, kind: cfg.kind, isFault: cfg.isFault, code: cfg.code, label: cfg.label, reason: cfg.reason };
    const mask = `受阻（上游配置：${cfg.reason || cfg.label}）`;
    con = Object.assign({}, con, { blocked: true, blockedBy: 'config', effectiveGate: 'UNMEASURED', displayTone: 'muted', isFault: false, label: '受阻', reason: mask });
    exe = Object.assign({}, exe, { blocked: true, blockedBy: 'config', effectiveGate: 'UNMEASURED', displayTone: 'muted', isFault: false, label: '受阻', reason: mask });
  } else if (con.gate === 'FAIL') {
    rootCause = { dimension: 'connection', gate: con.gate, kind: con.kind, isFault: con.isFault, code: con.code, label: con.label, reason: con.reason };
    const mask = `受阻（上游连接：${con.reason || con.label}）`;
    exe = Object.assign({}, exe, { blocked: true, blockedBy: 'connection', effectiveGate: 'UNMEASURED', displayTone: 'muted', isFault: false, label: '受阻', reason: mask });
  } else if (exe.gate === 'FAIL') {
    rootCause = { dimension: 'execution', gate: exe.gate, kind: exe.kind, isFault: exe.isFault, code: exe.code, label: exe.label, reason: exe.reason };
  }
  const activeGates = [cfg, con, exe].filter(d => !d.blocked).map(d => d.effectiveGate);
  const overallGate = activeGates.includes('FAIL') ? 'FAIL' : (activeGates.includes('UNMEASURED') ? 'UNMEASURED' : 'PASS');
  return { schemaVersion: 3, overallGate, rootCause, config: cfg, connection: con, execution: exe };
}

/** 空态块 */
function emptyBlock(icon, title, hint, small) {
  return `<div class="empty${small ? ' small' : ''}">
    <img src="${A}${icon}" alt="">
    <div class="t">${esc(title)}</div>
    ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}
  </div>`;
}

/** 时长格式化 */
function fmtDur(ms) {
  if (!ms || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60;
  if (h > 0) return h + '时' + m + '分';
  if (m > 0) return m + '分' + ss + '秒';
  return ss + '秒';
}

/** 时间格式化 */
function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 成员卡片。
 * 展示：头像、名称、类型、职责、能力标签、接入方式、连接状态（含来源）、任务状态、
 *       当前任务、已完成数、最近执行、开始时间、已用时、最近更新、交付物、权限、可用工具。
 * 外部 AI Agent 额外展示：展示状态（未连接 / 在线 / 执行中 / 等待授权 / 执行失败 / 异常）、
 *       任务分配规则、网页入口与启用/停用开关。
 */
function memberCard(m, projectEnabled) {
  const busy = m.status === '运行中';
  const external = m.type === '外部 AI Agent';
  const av = `<img class="mimg" src="${avatarOf(m)}" alt="">`;
  const connTag = external ? statusTag(m.agentState || '未连接') : statusTag(m.conn, m.connSource);
  const caps = (m.capabilities || []).length
    ? `<div class="caps">${m.capabilities.map(c => `<span class="cap">${esc(c)}</span>`).join('')}</div>` : '';
  const ruleNote = ((m.suitableFor || []).length || (m.notSuitableFor || []).length)
    ? `<div class="note">适合：${(m.suitableFor || []).map(esc).join('、') || '—'}<br>不适合：${(m.notSuitableFor || []).map(esc).join('、') || '—'}</div>` : '';
  return `<div class="mcard mcard-compact ${busy ? 'busy' : ''}${m.enabled === false ? ' off' : ''}" data-mem="${esc(m.name)}" data-member-id="${esc(m.memberId || m.id || '')}">
    <div class="mh">
      ${av}
      <div style="flex:1;min-width:0">
        <div class="mn">${esc(m.name)}${m.type ? `<span class="mtype">${esc(m.type)}</span>` : ''}${(m.memberId || m.id) ? `<span class="mid-badge mono" title="不可变 memberId">${esc(m.memberId || m.id)}</span>` : ''}</div>
        <div class="mr mcard-duty">${esc(m.duty || '')}</div>
      </div>
      ${m.enabled === false ? statusTag('已停用') : statusTag(m.status)}
    </div>
    <div class="mrow">
      ${statusTag(m.access)}
      ${connTag}
      <span class="mcard-stat">${m.completedCount || 0} 项完成${busy ? ` · <span id="el-${esc(m.name)}">${fmtDur(m.elapsed)}</span>` : ''}</span>
    </div>
    ${status3DStrip(m.statusDimensions)}
    <div class="mcard-task">${m.taskId ? `<span class="mono">${esc(m.taskId)}</span> ${esc(m.taskTitle || '')}` : '<span class="hint">当前无进行中任务</span>'}</div>
    <div class="ops">
      <button class="btn sm" data-act="tasks" data-mem="${esc(m.name)}">查看任务</button>
      <button class="btn sm" data-act="config" data-mem="${esc(m.name)}">接入设置</button>
      ${m.webUrl ? `<button class="btn sm" data-act="openweb" data-mem="${esc(m.name)}">网页入口</button>` : ''}
      <button class="btn sm" data-act="toggle" data-mem="${esc(m.name)}">${m.enabled === false ? '启用' : '停用'}</button>
    </div>
    <details class="mcard-details">
      <summary><span class="hig-disc-title">能力、规则与更多操作</span></summary>
      <div class="mcard-details-body">
        ${caps}
        <div class="kv">
          <span class="k">最近执行</span><span class="v">${fmtTime(m.lastRunAt)}</span>
          <span class="k">开始时间</span><span class="v">${fmtTime(m.startedAt)}</span>
          <span class="k">最近更新</span><span class="v">${fmtTime(m.updatedAt)}</span>
          <span class="k">权限等级</span><span class="v">${esc(m.permission || '—')}</span>
          <span class="k">可用工具</span><span class="v">${(m.tools || []).map(esc).join('、') || '—'}</span>
          <span class="k">交付物</span><span class="v">${(m.deliverables || []).map(esc).join('、') || '—'}</span>
        </div>
        ${ruleNote}
        ${projectEnabled === false ? '<div class="note">本项目已停用该成员</div>' : ''}
        ${m.connDetail ? `<div class="note">${esc(m.connDetail)}</div>` : ''}
        <div class="ops">
          ${typeof projectEnabled === 'boolean' ? '<button type="button" class="btn sm" data-proj-member-toggle="' + escAttr(m.name) + '" data-enabled="' + (projectEnabled ? '0' : '1') + '">' + (projectEnabled ? '在本项目停用' : '在本项目启用') + '</button>' : ''}
          <button class="btn sm" data-act="history" data-mem="${esc(m.name)}">任务历史</button>
          ${m.result ? `<button class="btn sm" data-act="result" data-mem="${esc(m.name)}">结果</button>` : ''}
          ${m.log ? `<button class="btn sm" data-act="log" data-mem="${esc(m.name)}">日志</button>` : ''}
          <button class="btn sm danger" data-act="delete" data-mem="${esc(m.name)}" title="删除该 Agent 配置">删除</button>
        </div>
      </div>
    </details>
  </div>`;
}

/** 目录行（原件/输出/交接/待确认） */
function dirRows(p) {
  const rows = [
    ['source', '原件（只读）', p && p.sourceDir],
    ['output', '输出（可写）', p && p.outputDir],
    ['handoff', '交接记录', p && p.handoffDir],
    ['pending', '待确认', p && p.pendingDir]
  ];
  return rows.map(([k, label, dir]) => `
    <tr><td style="width:130px">${esc(label)}</td>
      <td class="mono">${esc(dir || '—')}</td>
      <td style="width:90px"><button class="btn sm" data-folder="${k}">打开</button></td></tr>
  `).join('');
}

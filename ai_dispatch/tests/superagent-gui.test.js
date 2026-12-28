// AI Farm · Superagent 任务流转层与可选 agent-desktop GUI 后端单元测试
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { createCloudServer } = require('../src/server/server');
const { TaskQueue, QUEUE_STATUS, DISPATCH_MODES, ROUTE_STATUS, ALERT_KIND } = require('../src/server/queue');
const { loadExecutorConfig } = require('../src/executor/config');
const { TaskExecutor } = require('../src/executor/executor');
const { createDefaultHandler } = require('../src/executor/handlers');
const {
  GUI_MODES,
  MAX_GUI_RETRIES,
  resolveWindowsNativeBin,
  findAgentDesktopBinary,
  parsePermissionsResponse,
  normalizeSnapshot,
  buildCliActionArgs,
  probeAgentDesktop,
  resolveElementRef,
  summarizeSnapshot,
  executeGuiTask,
  createGuiHandler
} = require('../src/executor/gui-agent-desktop');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  OK  ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''));
  }
}

function reqJson(url, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const bodyStr = o.body !== undefined ? JSON.stringify(o.body) : '';
    const headers = Object.assign({}, o.headers || {});
    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: o.method || 'GET',
      headers
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* ignore */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-superagent-'));
  const admTok = 'sa-adm-' + crypto.randomBytes(18).toString('hex');
  const engAllowTok = 'sa-ea1-' + crypto.randomBytes(18).toString('hex');
  const engDeniedTok = 'sa-ed1-' + crypto.randomBytes(18).toString('hex');
  const engOverrideDenyTok = 'sa-eo1-' + crypto.randomBytes(18).toString('hex');
  const accTok = 'sa-acc-' + crypto.randomBytes(18).toString('hex');
  const execEngTok = 'sa-xe1-' + crypto.randomBytes(18).toString('hex');
  const execAccTok = 'sa-xa1-' + crypto.randomBytes(18).toString('hex');

  const memberTokens = {
    [admTok]: { memberId: 'admin', accessRole: 'admin', workspace: 'shared' },
    [engAllowTok]: { memberId: 'eng-trusted', accessRole: 'member', workspace: 'engineering' },
    [engDeniedTok]: { memberId: 'eng-guest', accessRole: 'member', workspace: 'engineering' },
    [engOverrideDenyTok]: { memberId: 'eng-blocked', accessRole: 'member', workspace: 'engineering', allowAutoDispatch: false },
    [accTok]: { memberId: 'acc-member', accessRole: 'member', workspace: 'accounting' },
    [execEngTok]: { memberId: 'win-eng-01', accessRole: 'executor', workspace: 'engineering' },
    [execAccTok]: { memberId: 'win-acc-01', accessRole: 'executor', workspace: 'accounting' }
  };

  const hAdm = { Authorization: 'Bearer ' + admTok };
  const hEngAllow = { Authorization: 'Bearer ' + engAllowTok };
  const hEngDenied = { Authorization: 'Bearer ' + engDeniedTok };
  const hEngBlocked = { Authorization: 'Bearer ' + engOverrideDenyTok };
  const hAcc = { Authorization: 'Bearer ' + accTok };
  const hExecEng = { Authorization: 'Bearer ' + execEngTok };

  const quietLogger = { info: () => {}, warn: () => {}, error: () => {} };
  const prevEnvMode = process.env.AI_FARM_DISPATCH_MODE;
  const prevEnvAllow = process.env.AI_FARM_AUTO_DISPATCH_ALLOWLIST;
  delete process.env.AI_FARM_DISPATCH_MODE;
  delete process.env.AI_FARM_AUTO_DISPATCH_ALLOWLIST;

  let srv = null;

  try {
    console.log('--- 1. Router/Worker 两级路由与默认 observe 模式 ---');
    const obsDir = path.join(tmpDir, 'observe');
    fs.mkdirSync(obsDir, { recursive: true });
    srv = await createCloudServer({
      memberTokens,
      dataDir: obsDir,
      host: '127.0.0.1',
      port: 0,
      autoDispatchAllowlist: ['admin', 'eng-trusted', 'eng-blocked'],
      sweepMs: 60000
    });
    ok('队列服务默认调度模式为 observe', srv.dispatchMode === DISPATCH_MODES.OBSERVE);

    const hz = await reqJson(srv.url + '/healthz', { headers: hAdm });
    ok('/healthz 返回 dispatchMode=observe 与 openAlerts=0',
      hz.status === 200 && hz.json.dispatchMode === 'observe' && hz.json.openAlerts === 0);

    // 裸 TaskQueue 也默认 observe 且默认空 allowlist
    const rawQ = new TaskQueue({ file: path.join(obsDir, 'raw-default.json') });
    ok('TaskQueue 默认 observe 且 allowlist fail-closed',
      rawQ.dispatchMode === 'observe' && !rawQ.allowlist.wildcard && rawQ.allowlist.members.size === 0);
    rawQ.close();

    // 白名单成员在 observe 模式下创建任务：记录本来会怎么派，但不真派发
    const tObs = await reqJson(srv.url + '/api/tasks', {
      method: 'POST',
      headers: hEngAllow,
      body: { title: '整理接口文档', important: true, priority: 4 }
    });
    const rObs = tObs.json && tObs.json.task && tObs.json.task.routing;
    ok('observe 模式创建任务记录完整路由判定（targetExecutor/priority/plannedTicket/wouldDispatch）',
      tObs.status === 201 &&
      rObs &&
      rObs.mode === 'observe' &&
      rObs.status === ROUTE_STATUS.OBSERVED &&
      rObs.actionable === true &&
      rObs.allowlisted === true &&
      rObs.wouldDispatch === true &&
      rObs.dispatchEligible === false &&
      rObs.targetExecutor === 'win-eng-01' &&
      rObs.priority >= 8 &&
      !!rObs.plannedTicket &&
      !rObs.ticket,
      rObs);

    // 路由判定在列表与单任务查询中均可查
    const gotObs = await reqJson(srv.url + `/api/tasks/${tObs.json.task.id}`, { headers: hEngAllow });
    ok('路由判定结果持久化并可通过单任务接口查询',
      gotObs.status === 200 && gotObs.json.task.routing.status === 'observed');

    // observe 模式下 claim 不派发
    const clEmpty = await reqJson(srv.url + '/api/tasks/claim', { method: 'POST', headers: hExecEng, body: {} });
    const clTarget = await reqJson(srv.url + `/api/tasks/${tObs.json.task.id}/claim`, { method: 'POST', headers: hExecEng, body: {} });
    ok('observe 模式下自动领取返回 null，指定领取返回 409',
      clEmpty.status === 200 && clEmpty.json.task === null && clTarget.status === 409,
      { clEmpty: clEmpty.json, clTargetStatus: clTarget.status });

    // 非工作项判定（显式标记 / kind / 仅通知前缀）
    const tNonWork1 = await reqJson(srv.url + '/api/tasks', {
      method: 'POST', headers: hEngAllow, body: { title: '普通标题', payload: { actionable: false } }
    });
    const tNonWork2 = await reqJson(srv.url + '/api/tasks', {
      method: 'POST', headers: hEngAllow, body: { title: '[FYI] 本周维护通知' }
    });
    ok('非工作项被路由判定为 rejected_non_work',
      tNonWork1.json.task.routing.actionable === false &&
      tNonWork1.json.task.routing.status === ROUTE_STATUS.REJECTED_NON_WORK &&
      tNonWork2.json.task.routing.actionable === false &&
      tNonWork2.json.task.routing.status === ROUTE_STATUS.REJECTED_NON_WORK);

    // 切换模式权限控制
    const swMem = await reqJson(srv.url + '/api/dispatch-mode', { method: 'POST', headers: hEngAllow, body: { mode: 'auto' } });
    const swExec = await reqJson(srv.url + '/api/dispatch-mode', { method: 'POST', headers: hExecEng, body: { mode: 'auto' } });
    ok('非 admin 切换 dispatch-mode 返回 403', swMem.status === 403 && swExec.status === 403);

    // admin 切到 auto 并释放已 observe 的白名单任务
    const swAdm = await reqJson(srv.url + '/api/dispatch-mode', {
      method: 'POST', headers: hAdm, body: { mode: 'auto', releaseObserved: true }
    });
    ok('admin 切 auto 并放行白名单 observed 任务（不放行非工作项）',
      swAdm.status === 200 && swAdm.json.mode === 'auto' &&
      swAdm.json.releasedTaskIds.includes(tObs.json.task.id) &&
      !swAdm.json.releasedTaskIds.includes(tNonWork1.json.task.id) &&
      !swAdm.json.releasedTaskIds.includes(tNonWork2.json.task.id),
      swAdm.json);

    // worker 在独立目录运行并回写结果到原任务串
    const execWorkdirBase = path.join(tmpDir, 'exec-workdirs');
    let seenWorkdir = null;
    let seenTicketId = '';
    const ex = new TaskExecutor({
      config: loadExecutorConfig({ serverUrl: srv.url, token: execEngTok, pollMs: 30, leaseMs: 5000 }),
      workdirBase: execWorkdirBase,
      logger: quietLogger,
      handler: async (task, ctx) => {
        seenWorkdir = ctx.workdir;
        seenTicketId = ctx.ticketId;
        return { result: { ok: true, handledWorkdir: !!ctx.workdir && fs.existsSync(ctx.workdir.output) } };
      }
    });
    const worked = await ex.runOnce();
    const afterDone = await reqJson(srv.url + `/api/tasks/${tObs.json.task.id}`, { headers: hEngAllow });
    ok('worker 在独立隔离工作目录执行工单并回写原任务',
      worked === true &&
      !!seenTicketId && seenTicketId.startsWith('TKT-') &&
      !!seenWorkdir && seenWorkdir.root.startsWith(execWorkdirBase) &&
      fs.existsSync(seenWorkdir.input) && fs.existsSync(seenWorkdir.output) &&
      afterDone.json.task.status === 'done_unverified' &&
      afterDone.json.task.result.handledWorkdir === true,
      { seenTicketId, seenWorkdir, status: afterDone.json.task.status });

    // auto 模式重启后保留
    await srv.close();
    srv = await createCloudServer({
      memberTokens, dataDir: obsDir, host: '127.0.0.1', port: 0,
      autoDispatchAllowlist: ['admin', 'eng-trusted', 'eng-blocked'], sweepMs: 60000
    });
    ok('dispatchMode=auto 重启后持久化保留', srv.dispatchMode === 'auto');

    console.log('\n--- 2. Allowed list 白名单拦截与人工批准 ---');
    const tGuest = await reqJson(srv.url + '/api/tasks', {
      method: 'POST', headers: hEngDenied, body: { title: '非白名单成员任务' }
    });
    const tExplicitDeny = await reqJson(srv.url + '/api/tasks', {
      method: 'POST', headers: hEngBlocked, body: { title: '显式禁用自动派发成员任务' }
    });
    ok('非白名单与显式拒绝成员任务停留在 pending_approval',
      tGuest.json.task.routing.status === ROUTE_STATUS.PENDING_APPROVAL &&
      tGuest.json.task.routing.dispatchEligible === false &&
      tExplicitDeny.json.task.routing.status === ROUTE_STATUS.PENDING_APPROVAL &&
      tExplicitDeny.json.task.routing.dispatchEligible === false);

    const clBlocked = await reqJson(srv.url + '/api/tasks/claim', { method: 'POST', headers: hExecEng, body: {} });
    const clGuestTarget = await reqJson(srv.url + `/api/tasks/${tGuest.json.task.id}/claim`, { method: 'POST', headers: hExecEng, body: {} });
    ok('白名单拦截任务不可被自动或指定领取',
      clBlocked.status === 200 && clBlocked.json.task === null && clGuestTarget.status === 409);

    const appMem = await reqJson(srv.url + `/api/tasks/${tGuest.json.task.id}/approve`, { method: 'POST', headers: hEngDenied, body: {} });
    const appAdm = await reqJson(srv.url + `/api/tasks/${tGuest.json.task.id}/approve`, { method: 'POST', headers: hAdm, body: {} });
    ok('仅 admin 可人工批准白名单外任务并生成工单',
      appMem.status === 403 && appAdm.status === 200 &&
      appAdm.json.task.routing.status === ROUTE_STATUS.DISPATCHED &&
      appAdm.json.task.routing.dispatchEligible === true &&
      !!appAdm.json.task.ticket &&
      appAdm.json.task.routing.approvedBy === 'admin');

    const clAfterApprove = await reqJson(srv.url + '/api/tasks/claim', { method: 'POST', headers: hExecEng, body: {} });
    ok('人工批准后执行器可领取该任务',
      clAfterApprove.status === 200 && clAfterApprove.json.task && clAfterApprove.json.task.id === tGuest.json.task.id);

    console.log('\n--- 3. Watchdog 心跳超时 / 租约过期 / 异常退出告警 ---');
    const wdDir = path.join(tmpDir, 'watchdog');
    fs.mkdirSync(wdDir, { recursive: true });
    let wdClock = 10_000_000;
    await srv.close();
    srv = await createCloudServer({
      memberTokens,
      dataDir: wdDir,
      host: '127.0.0.1',
      port: 0,
      dispatchMode: 'auto',
      autoDispatchAllowlist: '*',
      heartbeatTimeoutMs: 500,
      maxAttempts: 2,
      defaultLeaseMs: 5000,
      minHeartbeatIntervalMs: 0,
      sweepMs: 60000,
      now: () => wdClock
    });

    // 心跳超时（非幂等，running）-> failed + alert，不自动重跑
    const wdHbTask = srv.queue.create({ title: '工程副作用任务-心跳超时', workspace: 'engineering', createdBy: 'admin' }).task;
    const wdHbClaim = srv.queue.claim({ taskId: wdHbTask.id, workerId: 'win-eng-01', leaseMs: 5000 }).task;
    srv.queue.start(wdHbTask.id, { workerId: 'win-eng-01', leaseToken: wdHbClaim.leaseToken, leaseMs: 5000 });
    wdClock += 600; // 未超过 5000ms 租约，但超过 500ms 心跳超时
    const afterHb = srv.queue.get(wdHbTask.id);
    const hbAlerts = srv.queue.listAlerts({ taskId: wdHbTask.id });
    ok('心跳超时标记非幂等任务为 failed 并生成 heartbeat_timeout 告警（不自动重跑）',
      afterHb.status === QUEUE_STATUS.FAILED &&
      afterHb.error === 'heartbeat_timeout_non_idempotent' &&
      afterHb.watchdogFlag && afterHb.watchdogFlag.kind === ALERT_KIND.HEARTBEAT_TIMEOUT &&
      hbAlerts.length === 1 && hbAlerts[0].autoRerunBlocked === true && hbAlerts[0].sideEffectTask === true,
      { afterHb, hbAlerts });

    // 租约过期（非幂等，claimed）-> failed + lease_expired 告警
    const wdLeaseTask = srv.queue.create({ title: '会计副作用任务-租约过期', workspace: 'accounting', createdBy: 'admin' }).task;
    srv.queue.claim({ taskId: wdLeaseTask.id, workerId: 'win-acc-01', leaseMs: 1000 });
    wdClock += 1200;
    const afterLease = srv.queue.get(wdLeaseTask.id);
    const leaseAlerts = srv.queue.listAlerts({ taskId: wdLeaseTask.id });
    ok('租约过期标记非幂等任务为 failed 并生成 lease_expired 告警',
      afterLease.status === QUEUE_STATUS.FAILED &&
      leaseAlerts.length === 1 && leaseAlerts[0].kind === ALERT_KIND.LEASE_EXPIRED &&
      leaseAlerts[0].autoRerunBlocked === true);

    // Worker 异常退出 -> failed + worker_abnormal_exit 告警
    const wdCrashTask = srv.queue.create({ title: 'worker异常退出任务', workspace: 'engineering', createdBy: 'admin' }).task;
    const exCrash = new TaskExecutor({
      config: loadExecutorConfig({ serverUrl: srv.url, token: execEngTok, pollMs: 30, leaseMs: 5000 }),
      workdirBase: path.join(tmpDir, 'wd-workdirs'),
      logger: quietLogger,
      handler: async () => { throw new Error('模拟 worker 崩溃'); }
    });
    await exCrash.runOnce();
    const afterCrash = srv.queue.get(wdCrashTask.id);
    const crashAlerts = srv.queue.listAlerts({ taskId: wdCrashTask.id });
    ok('worker 异常退出回传 abnormalExit 触发 worker_abnormal_exit 告警且不自动重跑',
      afterCrash.status === QUEUE_STATUS.FAILED &&
      afterCrash.watchdogFlag && afterCrash.watchdogFlag.kind === ALERT_KIND.WORKER_ABNORMAL_EXIT &&
      crashAlerts.length === 1 && crashAlerts[0].autoRerunBlocked === true);

    // 告警 API 工作区隔离与确认
    const alExec = await reqJson(srv.url + '/api/alerts', { headers: hExecEng });
    const alEng = await reqJson(srv.url + '/api/alerts', { headers: hEngAllow });
    const alAcc = await reqJson(srv.url + '/api/alerts', { headers: hAcc });
    const alAdm = await reqJson(srv.url + '/api/alerts', { headers: hAdm });
    ok('Watchdog 告警接口严格按工作区过滤（executor 403）',
      alExec.status === 403 &&
      alEng.status === 200 && alEng.json.alerts.length === 2 && alEng.json.alerts.every(a => a.workspace === 'engineering') &&
      alAcc.status === 200 && alAcc.json.alerts.length === 1 && alAcc.json.alerts[0].workspace === 'accounting' &&
      alAdm.status === 200 && alAdm.json.openCount === 3);

    const ackCross = await reqJson(srv.url + `/api/alerts/${leaseAlerts[0].id}/ack`, { method: 'POST', headers: hEngAllow, body: {} });
    const ackOk = await reqJson(srv.url + `/api/alerts/${hbAlerts[0].id}/ack`, { method: 'POST', headers: hEngAllow, body: { note: '人工已查' } });
    const hzAfterAck = await reqJson(srv.url + '/healthz', { headers: hAdm });
    ok('告警确认按工作区鉴权并更新 openAlerts 计数',
      ackCross.status === 403 && ackOk.status === 200 && ackOk.json.alert.status === 'acknowledged' &&
      hzAfterAck.json.openAlerts === 2);

    console.log('\n--- 4. 算存分离（queue.json 与 queue-logs.json 独立存储与清理）---');
    const diskQueueRaw = JSON.parse(fs.readFileSync(srv.queueFile, 'utf8'));
    const diskLogsRaw = JSON.parse(fs.readFileSync(srv.logFile, 'utf8'));
    ok('queue.json 磁盘不含内嵌 history，日志独立落盘 queue-logs.json',
      diskQueueRaw.tasks.every(t => !('history' in t)) &&
      Array.isArray(diskLogsRaw.logs[wdHbTask.id]) &&
      diskLogsRaw.logs[wdHbTask.id].length >= 2);

    const logsResp = await reqJson(srv.url + `/api/tasks/${wdHbTask.id}/logs`, { headers: hEngAllow });
    const logsCross = await reqJson(srv.url + `/api/tasks/${wdLeaseTask.id}/logs`, { headers: hEngAllow });
    const pruneMem = await reqJson(srv.url + '/api/logs/prune', { method: 'POST', headers: hEngAllow, body: { clearAll: true } });
    const pruneAdm = await reqJson(srv.url + '/api/logs/prune', { method: 'POST', headers: hAdm, body: { clearAll: true } });
    const afterPruneTask = await reqJson(srv.url + `/api/tasks/${wdHbTask.id}`, { headers: hEngAllow });
    const afterPruneLogs = await reqJson(srv.url + `/api/tasks/${wdHbTask.id}/logs`, { headers: hEngAllow });
    ok('独立清理日志不影响 queue.json 任务状态（仅 admin 可清理）',
      logsResp.status === 200 && logsResp.json.logs.length >= 2 &&
      logsCross.status === 403 && pruneMem.status === 403 &&
      pruneAdm.status === 200 && pruneAdm.json.removedEntries >= 3 &&
      afterPruneLogs.json.logs.length === 0 &&
      afterPruneTask.json.task.status === QUEUE_STATUS.FAILED &&
      afterPruneTask.json.task.error === 'heartbeat_timeout_non_idempotent');

    // 损坏日志库自动备份恢复，不阻塞 queue.json
    await srv.close();
    fs.writeFileSync(srv.logFile, '{corrupt-logs', 'utf8');
    const warns = [];
    srv = await createCloudServer({
      memberTokens, dataDir: wdDir, host: '127.0.0.1', port: 0,
      dispatchMode: 'auto', autoDispatchAllowlist: '*', sweepMs: 60000,
      warn: m => warns.push(m)
    });
    const logBackups = fs.readdirSync(wdDir).filter(f => f.startsWith('queue-logs.json.corrupt-'));
    ok('日志库损坏备份恢复且不丢失 queue.json 任务',
      logBackups.length === 1 && warns.some(m => m.includes('queue-logs.json')) &&
      srv.queue.get(wdHbTask.id).status === QUEUE_STATUS.FAILED);

    // 旧版 queue.json 内嵌 history 自动迁移至独立日志库
    const legacyMigDir = path.join(tmpDir, 'legacy-mig');
    fs.mkdirSync(legacyMigDir, { recursive: true });
    const legacyFile = path.join(legacyMigDir, 'queue.json');
    fs.writeFileSync(legacyFile, JSON.stringify({
      schemaVersion: 2,
      seq: 1,
      tasks: [{ id: 'Q-0001', title: 'old', status: 'done', workspace: 'shared', history: [{ at: 1, from: null, to: 'pending', reason: 'legacy' }] }]
    }), 'utf8');
    const migQueue = new TaskQueue({ file: legacyFile });
    const migratedDiskQueue = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
    ok('旧版内嵌 history 自动迁移至 queue-logs.json 并从 queue.json 剥离',
      !('history' in migratedDiskQueue.tasks[0]) &&
      migQueue.getTaskLogs('Q-0001').length === 1 &&
      migQueue.getTaskLogs('Q-0001')[0].reason === 'legacy');
    migQueue.close();

    console.log('\n--- 5. 可选 agent-desktop GUI 执行后端 ---');
    // 本机真实未安装探针（指向不存在路径，绝不静默）
    const realMissing = await probeAgentDesktop({ binPath: path.join(tmpDir, 'nonexistent-agent-desktop.exe') });
    ok('agent-desktop 未安装时探针显式报错 GUI_BACKEND_NOT_INSTALLED',
      realMissing.ok === false && realMissing.installed === false &&
      realMissing.errorCode === 'GUI_BACKEND_NOT_INSTALLED' && /未安装/.test(realMissing.error));

    // 默认处理器遇 guiAction 未启用时明确提示
    const defHandler = createDefaultHandler({ dataDir: tmpDir });
    let defGuiErr = '';
    try { await defHandler({ id: 'Q-GUI-0', payload: { guiAction: { action: 'snapshot' } } }, {}); } catch (e) { defGuiErr = e.message; }
    ok('默认处理器拒绝未启用的 GUI 任务并给出可读说明', /可选模块|AI_FARM_HANDLER=gui/.test(defGuiErr));

    // 权限未授权探针
    const deniedProbe = await probeAgentDesktop({
      runner: async () => ({ installed: true, version: '0.2.0', permissions: { status: 'denied', detail: 'no accessibility' } })
    });
    ok('agent-desktop 权限未授权时返回 GUI_PERMISSION_DENIED',
      deniedProbe.ok === false && deniedProbe.installed === true && deniedProbe.errorCode === 'GUI_PERMISSION_DENIED');

    // observe 默认模式：snapshot 可用且脱敏，click 被拦截且零交互调用
    const sensitiveSecret = 'SENSITIVE_SNAPSHOT_SECRET_MARKER_9876';
    let interactiveCalls = 0;
    const obsLogs = [];
    const obsRunner = async (op) => {
      if (op === 'probe') return { installed: true, version: '0.2.0', permissions: { status: 'granted' } };
      if (op === 'snapshot') {
        return {
          snapshotId: 'snap-1',
          windowTitle: sensitiveSecret,
          elements: [{ ref: 'r1', role: 'button', name: 'submit', text: sensitiveSecret }]
        };
      }
      interactiveCalls += 1;
      return { ok: true };
    };
    const snapOnly = await executeGuiTask(
      { id: 'Q-GUI-1', payload: { guiAction: { action: 'snapshot', target: { role: 'button', name: 'submit' } } } },
      { runner: obsRunner, logger: { info: m => obsLogs.push(m) } }
    );
    const snapText = JSON.stringify(snapOnly) + JSON.stringify(obsLogs);
    ok('snapshot 仅返回脱敏摘要，绝不泄漏敏感内容',
      snapOnly.ok === true && snapOnly.result.snapshotSummary.elementCount === 1 &&
      snapOnly.result.snapshotSummary.targetRefFound === true &&
      !snapText.includes(sensitiveSecret), snapOnly);

    const blockedObserve = await executeGuiTask(
      { id: 'Q-GUI-2', payload: { guiAction: { action: 'click', target: { role: 'button', name: 'submit' } } } },
      { runner: obsRunner, logger: { info: m => obsLogs.push(m) } } // guiMode 默认 observe
    );
    ok('默认 observe 模式拦截 click 且零交互调用',
      blockedObserve.ok === false && blockedObserve.errorCode === 'GUI_OBSERVE_ONLY' && interactiveCalls === 0);

    // 审批门禁：未获审批 / taskId 不匹配 / action 不匹配 / 多步数组均拦截
    const noApproval = await executeGuiTask(
      { id: 'Q-GUI-3', payload: { guiAction: { action: 'click', target: { role: 'button', name: 'submit' } } } },
      { guiMode: GUI_MODES.APPROVED_STEP, runner: obsRunner }
    );
    const badBind = await executeGuiTask(
      {
        id: 'Q-GUI-3',
        payload: {
          guiAction: { action: 'click', target: { role: 'button', name: 'submit' } },
          approval: { approved: true, approvedBy: 'admin', approvedAt: Date.now(), taskId: 'Q-OTHER', action: 'click' }
        }
      },
      { guiMode: GUI_MODES.APPROVED_STEP, runner: obsRunner }
    );
    const multiStep = await executeGuiTask(
      { id: 'Q-GUI-3', payload: { guiAction: { steps: [{ action: 'click', ref: 'r1' }] } } },
      { guiMode: GUI_MODES.APPROVED_STEP, runner: obsRunner }
    );
    ok('审批未通过、绑定不匹配或多步指令均被拦截且零交互调用',
      noApproval.errorCode === 'APPROVAL_REQUIRED' &&
      badBind.errorCode === 'APPROVAL_REQUIRED' &&
      multiStep.errorCode === 'MULTI_STEP_NOT_SUPPORTED' &&
      interactiveCalls === 0);

    // 审批通过：snapshot -> ref -> 单步操作 -> 再 snapshot 验证（且不泄漏敏感文本）
    const approvedClick = await executeGuiTask(
      {
        id: 'Q-GUI-4',
        payload: {
          guiAction: { action: 'click', target: { role: 'button', name: 'submit' } },
          approval: { approved: true, approvedBy: 'admin', approvedAt: Date.now(), taskId: 'Q-GUI-4', action: 'click', approvalId: 'APR-1' }
        }
      },
      { guiMode: GUI_MODES.APPROVED_STEP, runner: obsRunner, logger: { info: m => obsLogs.push(m) } }
    );
    ok('审批通过后执行单步操作并二次 snapshot 验证，无敏感全文泄漏',
      approvedClick.ok === true && approvedClick.executed === true &&
      approvedClick.verified === true && approvedClick.result.refUsed === 'r1' &&
      interactiveCalls === 1 && !JSON.stringify(approvedClick).includes(sensitiveSecret),
      approvedClick);

    // STALE_REF：必须重新 snapshot 换新 ref，不盲目复用旧 ref
    let staleSnapSeq = 0;
    const refsTried = [];
    const staleRecoverRunner = async (op, params) => {
      if (op === 'probe') return { installed: true, version: '0.2.0', permissions: { status: 'granted' } };
      if (op === 'snapshot') {
        staleSnapSeq += 1;
        return {
          snapshotId: `snap-${staleSnapSeq}`,
          elements: [{ ref: `ref-v${staleSnapSeq}`, role: 'button', name: 'save' }]
        };
      }
      if (op === 'action') {
        refsTried.push(params.ref);
        if (params.ref === 'ref-v1') {
          const err = new Error('element ref is stale');
          err.code = 'STALE_REF';
          throw err;
        }
        return { ok: true };
      }
    };
    const staleOk = await executeGuiTask(
      {
        id: 'Q-GUI-5',
        payload: {
          guiAction: { action: 'click', target: { role: 'button', name: 'save' } },
          approval: { approved: true, approvedBy: 'admin', approvedAt: Date.now(), taskId: 'Q-GUI-5', action: 'click' }
        }
      },
      { guiMode: GUI_MODES.APPROVED_STEP, runner: staleRecoverRunner }
    );
    ok('STALE_REF 后重新 snapshot 解析新 ref（ref-v2）并重试成功',
      staleOk.ok === true &&
      JSON.stringify(refsTried) === '["ref-v1","ref-v2"]' &&
      staleOk.result.retriesUsed === 1 &&
      staleOk.result.attempts.length === 2,
      { refsTried, result: staleOk.result });

    // 持续 STALE_REF：严格受 MAX_GUI_RETRIES 硬上限限制（忽略 payload.maxRetries=99）
    let exhaustAttempts = 0;
    const alwaysStaleRunner = async (op) => {
      if (op === 'probe') return { installed: true, version: '0.2.0', permissions: { status: 'granted' } };
      if (op === 'snapshot') {
        exhaustAttempts += 1;
        return { snapshotId: `s-${exhaustAttempts}`, elements: [{ ref: `r-${exhaustAttempts}`, role: 'button', name: 'go' }] };
      }
      return { ok: false, errorCode: 'STALE_REF', error: 'STALE_REF' };
    };
    const guiHandler = createGuiHandler({ guiMode: GUI_MODES.APPROVED_STEP, runner: alwaysStaleRunner });
    let exhaustErr = null;
    try {
      await guiHandler({
        id: 'Q-GUI-6',
        payload: {
          maxRetries: 99,
          guiAction: { action: 'click', target: { role: 'button', name: 'go' }, maxRetries: 99 },
          approval: { approved: true, approvedBy: 'admin', approvedAt: Date.now(), taskId: 'Q-GUI-6', action: 'click' }
        }
      }, {});
    } catch (e) {
      exhaustErr = e;
    }
    ok(`持续 STALE_REF 严格按硬上限 MAX_GUI_RETRIES=${MAX_GUI_RETRIES} 中止并记录尝试`,
      !!exhaustErr &&
      exhaustErr.code === 'STALE_REF_RETRY_EXHAUSTED' &&
      exhaustErr.details.retriesUsed === MAX_GUI_RETRIES &&
      exhaustErr.details.attempts.length === MAX_GUI_RETRIES + 1,
      exhaustErr && exhaustErr.details);

    // GUI 处理器默认配置检查
    const guiCfg = loadExecutorConfig({
      AI_FARM_SERVER_URL: 'http://127.0.0.1:8787',
      AI_FARM_EXECUTOR_TOKEN: 'dummy-test-token-value',
      AI_FARM_HANDLER: 'gui'
    });
    ok('执行器配置支持 handlerMode=gui 且 guiMode 默认 observe',
      guiCfg.handlerMode === 'gui' && guiCfg.guiMode === 'observe' && guiCfg.guiTransport === 'cli');

    // agent-desktop 1.4.1 新旧格式兼容与 CLI/Windows 启动适配
    const permsNewOk = parsePermissionsResponse({
      version: '2.7',
      ok: true,
      command: 'permissions',
      data: {
        accessibility: { state: 'granted' },
        automation: { state: 'not_required' },
        screen_recording: { state: 'not_required' }
      }
    });
    const permsNewDenied = parsePermissionsResponse({
      version: '2.7',
      ok: true,
      data: { accessibility: { state: 'denied' } }
    });
    const permsLegacy = parsePermissionsResponse({ status: 'granted', detail: 'legacy ok' });
    ok('permissions 解析兼容 1.4.1 嵌套结构与旧版扁平结构',
      permsNewOk.status === 'granted' &&
      permsNewOk.detail.includes('accessibility=granted') &&
      permsNewDenied.status === 'denied' &&
      permsLegacy.status === 'granted' &&
      permsLegacy.detail === 'legacy ok',
      { permsNewOk, permsNewDenied, permsLegacy });

    const snapV141 = {
      version: '2.7',
      ok: true,
      command: 'snapshot',
      data: {
        app: 'SecretApp-' + sensitiveSecret,
        window: { title: 'Window-' + sensitiveSecret },
        complete: true,
        ref_count: 2,
        snapshot_id: 's8f3k2p9',
        tree: {
          role: 'window',
          name: 'Root-' + sensitiveSecret,
          children: [
            {
              role: 'group',
              children: [
                { ref: '@s8f3k2p9:e1', role: 'button', name: 'Confirm', id: 'btn-ok' },
                { ref: '@s8f3k2p9:e2', role: 'textfield', name: sensitiveSecret }
              ]
            }
          ]
        }
      }
    };
    const normV141 = normalizeSnapshot(snapV141);
    const sumV141 = summarizeSnapshot(snapV141, { target: { role: 'button', name: 'Confirm' } });
    const sumLegacy = summarizeSnapshot({
      snapshotId: 'legacy-1',
      elements: [{ ref: 'r-old', role: 'button', name: 'OK' }]
    }, { target: { role: 'button', name: 'OK' } });
    ok('snapshot 解析兼容 1.4.1 递归 tree 与旧版 elements 且严禁泄漏原文',
      normV141.snapshotId === 's8f3k2p9' &&
      normV141.elementCount === 2 &&
      normV141.complete === true &&
      resolveElementRef(snapV141, { target: { id: 'btn-ok' } }) === '@s8f3k2p9:e1' &&
      sumV141.snapshotId === 's8f3k2p9' &&
      sumV141.elementCount === 2 &&
      sumV141.complete === true &&
      sumV141.targetRefFound === true &&
      !JSON.stringify(sumV141).includes(sensitiveSecret) &&
      !('tree' in sumV141) &&
      !('elements' in sumV141) &&
      sumLegacy.snapshotId === 'legacy-1' &&
      sumLegacy.elementCount === 1 &&
      sumLegacy.targetRefFound === true,
      { sumV141, sumLegacy });

    const snapArgs = buildCliActionArgs('snapshot', {});
    const clickArgs = buildCliActionArgs('action', { action: 'click', ref: '@s8f3k2p9:e1' });
    const dblArgs = buildCliActionArgs('action', { action: 'double_click', ref: '@s8f3k2p9:e1' });
    const rclickArgs = buildCliActionArgs('action', { action: 'right_click', ref: '@s8f3k2p9:e1' });
    const typeArgs = buildCliActionArgs('action', { action: 'type', ref: '@s8f3k2p9:e2', value: 'hello' });
    ok('CLI 参数对齐 1.4.1（移除 --json，使用子命令与位置参数）',
      JSON.stringify(snapArgs) === '["snapshot"]' &&
      JSON.stringify(clickArgs) === '["click","@s8f3k2p9:e1"]' &&
      JSON.stringify(dblArgs) === '["double-click","@s8f3k2p9:e1"]' &&
      JSON.stringify(rclickArgs) === '["right-click","@s8f3k2p9:e1"]' &&
      JSON.stringify(typeArgs) === '["type","@s8f3k2p9:e2","hello"]' &&
      ![snapArgs, clickArgs, dblArgs, rclickArgs, typeArgs].some(a => a.includes('--json')));

    // 1.4.1 nested probe/observe/approved/STALE_REF 执行流
    let v141Step = 0;
    let v141Interactive = 0;
    const v141Refs = [];
    const v141Runner = async (op, params) => {
      if (op === 'probe') {
        return {
          installed: true,
          version: 'agent-desktop 1.4.1',
          data: { accessibility: { state: 'granted' }, automation: { state: 'not_required' } }
        };
      }
      if (op === 'snapshot') {
        v141Step += 1;
        return {
          version: '2.7',
          ok: true,
          data: {
            snapshot_id: `s${v141Step}`,
            ref_count: 1,
            complete: true,
            tree: { role: 'window', children: [{ ref: `@s${v141Step}:e1`, role: 'button', name: 'Run' }] }
          }
        };
      }
      v141Interactive += 1;
      v141Refs.push(params.ref);
      if (params.ref === '@s1:e1') {
        return { ok: false, error: { code: 'STALE_REF', message: 'ref expired, snapshot again' } };
      }
      return { ok: true, data: { disposition: { delivery: 'semantic', retry: 'unsafe' } } };
    };
    const v141ObsDenied = await executeGuiTask(
      { id: 'Q-V141-1', payload: { guiAction: { action: 'click', target: { role: 'button', name: 'Run' } } } },
      { runner: v141Runner }
    );
    const v141Approved = await executeGuiTask(
      {
        id: 'Q-V141-2',
        payload: {
          guiAction: { action: 'click', target: { role: 'button', name: 'Run' } },
          approval: { approved: true, approvedBy: 'admin', approvedAt: Date.now(), taskId: 'Q-V141-2', action: 'click' }
        }
      },
      { guiMode: GUI_MODES.APPROVED_STEP, runner: v141Runner }
    );
    ok('1.4.1 嵌套格式下 observe 拦截且审批单步可识别对象形式 STALE_REF 重快照成功',
      v141ObsDenied.errorCode === 'GUI_OBSERVE_ONLY' &&
      v141Approved.ok === true &&
      v141Approved.executed === true &&
      v141Approved.verified === true &&
      v141Approved.result.retriesUsed === 1 &&
      JSON.stringify(v141Refs) === '["@s1:e1","@s2:e1"]' &&
      v141Interactive === 2,
      { v141ObsDenied, v141Approved, v141Refs });

    // Windows 原生 .exe 解析与 AI_FARM_AGENT_DESKTOP_BIN fail-closed
    const fakeShimDir = path.join(tmpDir, 'fake-npm-bin');
    const fakeNativeExe = path.join(fakeShimDir, 'node_modules', 'agent-desktop', 'bin', 'agent-desktop-win32-x64.exe');
    const fakeShim = path.join(fakeShimDir, 'agent-desktop.cmd');
    fs.mkdirSync(path.dirname(fakeNativeExe), { recursive: true });
    fs.writeFileSync(fakeShim, '@echo off', 'utf8');
    fs.writeFileSync(fakeNativeExe, 'MZ', 'utf8');
    const resolvedFromShim = resolveWindowsNativeBin(fakeShim, { platform: 'win32', arch: 'x64' });
    const resolvedFromEnv = findAgentDesktopBinary(undefined, {
      env: { AI_FARM_AGENT_DESKTOP_BIN: fakeNativeExe, PATH: '' },
      platform: 'win32',
      arch: 'x64'
    });
    const missingEnvFailClosed = findAgentDesktopBinary(undefined, {
      env: { AI_FARM_AGENT_DESKTOP_BIN: path.join(tmpDir, 'missing.exe'), PATH: fakeShimDir },
      platform: 'win32',
      arch: 'x64'
    });
    const resolvedFromPath = findAgentDesktopBinary(undefined, {
      env: { PATH: fakeShimDir },
      platform: 'win32',
      arch: 'x64'
    });
    ok('Windows .cmd shim 自动解析原生 .exe 且 AI_FARM_AGENT_DESKTOP_BIN 缺失时 fail-closed',
      resolvedFromShim === path.resolve(fakeNativeExe) &&
      resolvedFromEnv === path.resolve(fakeNativeExe) &&
      resolvedFromPath === path.resolve(fakeNativeExe) &&
      missingEnvFailClosed === '',
      { resolvedFromShim, resolvedFromEnv, resolvedFromPath, missingEnvFailClosed });
  } finally {
    if (prevEnvMode !== undefined) process.env.AI_FARM_DISPATCH_MODE = prevEnvMode;
    if (prevEnvAllow !== undefined) process.env.AI_FARM_AUTO_DISPATCH_ALLOWLIST = prevEnvAllow;
    if (srv) await srv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('superagent-gui.test.js 执行异常:', err);
  process.exit(1);
});

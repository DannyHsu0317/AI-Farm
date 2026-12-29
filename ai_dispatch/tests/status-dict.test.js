'use strict';

// P1 三维状态字典与根因遮罩单元测试

const sd = require('../src/core/status-dict');
const agents = require('../src/core/agents');
const config = require('../src/core/config');

let pass = 0;
let fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log('  [PASS] ' + name); }
  else { fail += 1; console.error('  [FAIL] ' + name, detail !== undefined ? JSON.stringify(detail) : ''); }
}

function main() {
  // 1. 配置维 FAIL 遮罩连接与执行（根因 = config）
  const rCfgFail = sd.evaluate3DStatus({
    config: { gate: 'FAIL', code: 'missing_model', label: '缺模型', reason: '未填模型 ID' },
    connection: { gate: 'FAIL', code: 'conn_fail', label: '连接失败', reason: 'timeout' },
    execution: { gate: 'FAIL', code: 'exec_fail', label: '执行失败', reason: 'boom' }
  });
  ok('配置 FAIL 遮罩连接与执行，下游 blocked=true/displayTone=muted/受阻',
    rCfgFail.rootCause && rCfgFail.rootCause.dimension === 'config' &&
    rCfgFail.connection.blocked === true && rCfgFail.connection.blockedBy === 'config' && rCfgFail.connection.displayTone === 'muted' &&
    rCfgFail.execution.blocked === true && rCfgFail.execution.blockedBy === 'config' && rCfgFail.execution.displayTone === 'muted' &&
    rCfgFail.overallGate === 'FAIL', rCfgFail);

  // 2. 配置阻断型 UNMEASURED（如缺密钥/已停用）遮罩下游，不误报执行崩溃
  const rCfgUnm = sd.evaluate3DStatus({
    config: { gate: 'UNMEASURED', blocking: true, code: 'missing_key', label: '缺密钥', reason: '未配置 Key' },
    connection: { gate: 'UNMEASURED', code: 'untested', label: '未探测' },
    execution: { gate: 'FAIL', code: 'old_err', label: '旧执行错误' }
  });
  ok('配置阻断型 UNMEASURED 遮罩下游并保持 overallGate=UNMEASURED',
    rCfgUnm.rootCause && rCfgUnm.rootCause.dimension === 'config' &&
    rCfgUnm.connection.blocked === true && rCfgUnm.execution.blocked === true &&
    rCfgUnm.overallGate === 'UNMEASURED', rCfgUnm);

  // 3. 配置 PASS、连接 FAIL → 仅遮罩执行，根因 = connection
  const rConFail = sd.evaluate3DStatus({
    config: { gate: 'PASS', code: 'ok', label: '已配置' },
    connection: { gate: 'FAIL', code: 'offline', label: '云端断连', reason: 'ECONNREFUSED' },
    execution: { gate: 'PASS', code: 'idle', label: '空闲' }
  });
  ok('配置正常、连接 FAIL 时仅遮罩执行，根因指向 connection',
    rConFail.rootCause && rConFail.rootCause.dimension === 'connection' &&
    rConFail.connection.blocked === false &&
    rConFail.execution.blocked === true && rConFail.execution.blockedBy === 'connection' &&
    rConFail.overallGate === 'FAIL', rConFail);

  // 4. 配置与连接均 PASS，执行 FAIL → 暴露真实执行异常
  const rExeFail = sd.evaluate3DStatus({
    config: { gate: 'PASS', code: 'ok', label: '已配置' },
    connection: { gate: 'PASS', code: 'ok', label: '已连通' },
    execution: { gate: 'FAIL', code: 'crashed', label: '执行器崩溃', reason: 'exit 1' }
  });
  ok('配置与连接 PASS 时暴露执行 FAIL，根因指向 execution',
    rExeFail.rootCause && rExeFail.rootCause.dimension === 'execution' &&
    rExeFail.execution.blocked === false && rExeFail.overallGate === 'FAIL', rExeFail);

  // 5. 全维 PASS → rootCause 为 null 且 overallGate=PASS
  const rAllPass = sd.evaluate3DStatus({
    config: { gate: 'PASS', label: '已配置' },
    connection: { gate: 'PASS', label: '可用' },
    execution: { gate: 'PASS', label: '运行中' }
  });
  ok('全维 PASS 时无根因且 overallGate=PASS',
    rAllPass.rootCause === null && rAllPass.overallGate === 'PASS', rAllPass);

  // 6. Provider 三维推导（缺 Key 遮罩下游）
  const pNoKey = sd.evaluateProvider3DStatus({ id: 'doubao', kind: 'ark-api', model: 'doubao-seed-evolving', keyConfigured: false, envKeyPresent: false });
  ok('Provider 缺 Key 时遮罩连接与执行',
    pNoKey.config.gate === 'UNMEASURED' && pNoKey.connection.blocked === true && pNoKey.execution.blocked === true, pNoKey);

  // 7. Cloud 三维推导（云端断连遮罩执行器）
  const cOffline = sd.evaluateCloud3DStatus(
    { serverUrl: 'https://farm.example.com', executorTokenConfigured: true },
    { health: { ok: false, error: 'timeout' } },
    { state: 'running', running: true }
  );
  ok('Cloud 断连时遮罩执行维度并标注根因 connection',
    cOffline.rootCause && cOffline.rootCause.dimension === 'connection' && cOffline.execution.blocked === true, cOffline);

  // 8. agents.js 升级 schemaVersion=3 并完整保留 v2 旧字段
  const m = config.normalizeMember({ name: 'Meta Muse', id: 'meta_muse', type: '外部 AI Agent', connection: { mode: 'manual', url: 'https://muse.ai', access: '手动交接', conn: '未验证' } }, 'Meta Muse');
  const av = agents.buildAgentView('Meta Muse', m, { runtime: { status: '空闲' } });
  ok('agents.buildAgentView schemaVersion=3 且保留全部旧字段并附带 memberId/statusDimensions',
    agents.SCHEMA_VERSION === 3 && av.schemaVersion === 3 &&
    av.memberId === 'meta_muse' && av.agentId === 'meta_muse' &&
    av.displayName === 'Meta Muse' && av.modelStatus === '平台内建' &&
    av.connectionStatus === '未验证' && av.executionEnvironmentStatus === '外部平台' &&
    av.statusDimensions && av.statusDimensions.schemaVersion === 3 &&
    av.statusDimensions.config && av.statusDimensions.connection && av.statusDimensions.execution, av);

  // 9. P5 停用≠故障（独立原因码 member_disabled / provider_disabled，isFault=false）
  const mDis = sd.evaluateMember3DStatus({ name: 'DisabledM', enabled: false, connection: { mode: 'manual' } }, { status: '空闲' });
  const pDis = sd.evaluateProvider3DStatus({ id: 'doubao', kind: 'ark-api', enabled: false, model: 'x', keyConfigured: true });
  ok('停用≠故障：member_disabled 与 provider_disabled 返回 kind=disabled/isFault=false/displayTone=muted',
    mDis.config.kind === 'disabled' && mDis.config.code === 'member_disabled' && mDis.config.isFault === false && mDis.config.displayTone === 'muted' &&
    mDis.rootCause && mDis.rootCause.isFault === false &&
    pDis.config.kind === 'disabled' && pDis.config.code === 'provider_disabled' && pDis.config.isFault === false && pDis.config.displayTone === 'muted',
    { mDis, pDis });

  // 10. P5 历史失败与当前活动故障严格分离
  const mHist = sd.evaluateMember3DStatus(
    { name: 'Worker', enabled: true, connection: { mode: 'manual', access: '手动交接', conn: '可用' } },
    { status: '空闲' },
    null,
    { lastFailedTask: { id: 'T-099', failReason: 'old timeout', finishedAt: 1000 } }
  );
  const mActive = sd.evaluateMember3DStatus(
    { name: 'Worker', enabled: true, connection: { mode: 'manual', access: '手动交接', conn: '可用' } },
    { status: '失败', log: 'active crash' }
  );
  ok('历史失败与当前故障分离：空闲带历史失败保持 PASS/isFault=false，当前失败才为 FAIL/isFault=true',
    mHist.execution.gate === 'PASS' && mHist.execution.isFault === false &&
    mHist.execution.hasHistoricalFailure === true && mHist.execution.historicalFailure.taskId === 'T-099' &&
    mActive.execution.gate === 'FAIL' && mActive.execution.isFault === true && mActive.execution.code === 'task_failed',
    { mHist, mActive });

  // 11. v1.16.1 历史失败恢复 + 改名复用迁移测试
  const failedT404 = { id: 'T-404', title: '失败后恢复任务', owner: '旧工', status: '失败', failReason: 'net reset', finishedAt: 2000 };
  const renamedOld = config.normalizeMember({
    name: '新工', displayName: '新工', memberId: 'mem_legacy_worker', legacyNames: ['旧工'],
    enabled: true, connection: { mode: 'manual', access: '手动交接', conn: '可用' }
  }, '新工');
  const reusedNew = config.normalizeMember({
    name: '旧工', displayName: '旧工', memberId: 'mem_reused_worker',
    enabled: true, connection: { mode: 'manual', access: '手动交接', conn: '可用' }
  }, '旧工');
  const migMap = { '新工': renamedOld, '旧工': reusedNew };
  const avOldFailed = agents.buildAgentView('新工', renamedOld, { membersMap: migMap, tasks: [failedT404], runtime: { status: '失败', log: 'net reset' } });
  const avOldRecovered = agents.buildAgentView('新工', renamedOld, { membersMap: migMap, tasks: [failedT404], runtime: { status: '空闲' } });
  const avNewReused = agents.buildAgentView('旧工', reusedNew, { membersMap: migMap, tasks: [failedT404], runtime: { status: '空闲' } });
  ok('v1.16.1 历史失败恢复迁移：改名复用后原成员保留历史失败 T-404、恢复后无活动故障，同名新成员不被污染',
    avOldFailed.statusDimensions.execution.gate === 'FAIL' && avOldFailed.statusDimensions.execution.isFault === true &&
    avOldRecovered.statusDimensions.execution.gate === 'PASS' && avOldRecovered.statusDimensions.execution.isFault === false &&
    avOldRecovered.statusDimensions.rootCause === null &&
    avOldRecovered.lastError && avOldRecovered.lastError.taskId === 'T-404' &&
    avOldRecovered.statusDimensions.execution.hasHistoricalFailure === true &&
    avNewReused.lastError === null && !avNewReused.statusDimensions.execution.hasHistoricalFailure,
    { avOldFailed: avOldFailed.statusDimensions, avOldRecovered: avOldRecovered.statusDimensions, avNewReusedLastErr: avNewReused.lastError });

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();

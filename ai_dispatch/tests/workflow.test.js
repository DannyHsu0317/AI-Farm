// AI Farm · 协作闭环 IPC 集成测试（纯 Node，验证真实 IPC 鉴权、幂等台账、退回再派发与目录边界）
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const Module = require('module');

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

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-workflow-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'members.json'), JSON.stringify({
    MemberA: { id: 'member_a', name: 'MemberA', role: '执行', duty: '通用协作', enabled: true, accessRole: 'member', workspace: 'engineering' },
    MemberB: { id: 'member_b', name: 'MemberB', role: '执行', duty: '协同处理', enabled: true, accessRole: 'member', workspace: 'engineering' },
    MemberApi: {
      id: 'member_api', name: 'MemberApi', role: '执行', duty: '接口派发测试', enabled: true,
      accessRole: 'member', workspace: 'engineering',
      mode: 'api', access: '官方接口', conn: '可用', connSource: '真实探测', connDetail: 'test stub'
    },
    MemberOff: { id: 'member_off', name: 'MemberOff', role: '执行', duty: '已停用', enabled: false, accessRole: 'member', workspace: 'engineering' },
    MemberAcc: { id: 'member_acc', name: 'MemberAcc', role: '执行', duty: '受控工作区', enabled: true, accessRole: 'member', workspace: 'accounting' }
  }), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'projects.json'), JSON.stringify({
    projects: [{
      id: 'proj-wf', name: 'WF', root: 'projects/WF',
      sourceDir: 'projects/WF/01_原件_只读',
      outputDir: 'projects/WF/02_输出_可写',
      handoffDir: 'projects/WF/03_交接记录',
      pendingDir: 'projects/WF/04_待确认',
      standards: ['SPEC-A'],
      tasks: []
    }]
  }), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'history.json'), '[]', 'utf8');

  const handlers = new Map();
  const fakeElectron = {
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    ipcRenderer: { invoke: (ch, ...args) => ({ channel: ch, args }), on: () => {} },
    contextBridge: { exposeInMainWorld: () => {} },
    shell: { openPath: async () => '', openExternal: async () => {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    app: { getPath: () => tmpDir, getVersion: () => '1.10.0', isPackaged: false }
  };

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return fakeElectron;
    if (request === './main' && parent && parent.filename === path.resolve(__dirname, '../src/ipc.js')) {
      return {
        win: null,
        ROOT: path.resolve(__dirname, '..'),
        USER_DIR: tmpDir,
        DATA_DIR: dataDir,
        FILES: {
          agents: path.join(dataDir, 'members.json'),
          projects: path.join(dataDir, 'projects.json'),
          history: path.join(dataDir, 'history.json'),
          mcp: path.join(dataDir, 'mcp.json')
        },
        foldWindow: () => null,
        expandWindow: () => {},
        togglePin: () => false
      };
    }
    return origLoad.apply(this, arguments);
  };

  try {
    const paths = require('../src/paths');
    paths.init({
      appDir: path.resolve(__dirname, '..'),
      baseDir: tmpDir,
      userDataDir: tmpDir,
      dataDir,
      files: {
        agents: path.join(dataDir, 'members.json'),
        projects: path.join(dataDir, 'projects.json'),
        history: path.join(dataDir, 'history.json'),
        mcp: path.join(dataDir, 'mcp.json')
      }
    });
    require('../src/ipc');

    const trustedEvent = { senderFrame: { url: pathToFileURL(path.resolve(__dirname, '../index.html')).href } };
    const engViewer = { accessRole: 'member', workspace: 'engineering' };
    const accViewer = { accessRole: 'member', workspace: 'accounting' };
    const adminViewer = { accessRole: 'admin', workspace: 'shared' };

    console.log('--- 1. sender 校验与协作闭环基础通路 ---');
    const untrustedWf = await handlers.get('workflow:get')(null, {});
    ok('workflow:get 拒绝未授权 IPC 来源', untrustedWf.ok === false && /未授权/.test(untrustedWf.error));

    const cEng = await handlers.get('task:create')(trustedEvent, {
      title: '工程闭环任务', owner: 'MemberA', workspace: 'engineering',
      expect: '核查报告', basis: 'SPEC-A', acceptance: '列明来源与页码', execMode: '手动交接'
    });
    const cAcc = await handlers.get('task:create')(trustedEvent, {
      title: '受控闭环任务', owner: 'MemberAcc', workspace: 'accounting',
      expect: '异常清单', basis: '原始台账', acceptance: '逐项标注', execMode: '手动交接', modelTier: 'review'
    });
    ok('创建含 acceptance/execMode 的双工作区任务成功', cEng.ok && cAcc.ok && cEng.task.acceptance === '列明来源与页码');

    const wfEng = await handlers.get('workflow:get')(trustedEvent, { viewer: engViewer });
    ok('workflow:get 按工作区过滤（eng 看不到 accounting）',
      wfEng.ok && wfEng.items.length === 1 && wfEng.items[0].taskId === cEng.task.id, wfEng);

    console.log('\n--- 2. 跨工作区派发/回收/审核被拒，review 档位受限 ---');
    const xHandoff = await handlers.get('handoff:prompt')(trustedEvent, { taskId: cAcc.task.id, member: 'MemberAcc', viewer: engViewer });
    const xMark = await handlers.get('handoff:mark')(trustedEvent, { taskId: cAcc.task.id, member: 'MemberAcc', viewer: engViewer });
    const xDispatch = await handlers.get('member:dispatch')(trustedEvent, { taskId: cAcc.task.id, member: 'MemberAcc', viewer: engViewer });
    const xImport = await handlers.get('result:import')(trustedEvent, { taskId: cAcc.task.id, member: 'MemberAcc', content: 'x', viewer: engViewer });
    const xReview = await handlers.get('result:review')(trustedEvent, { taskId: cAcc.task.id, verdict: '已确认', viewer: engViewer });
    ok('跨工作区 handoff/mark/dispatch/import/review 全部被拒',
      !xHandoff.ok && !xMark.ok && !xDispatch.ok && !xImport.ok && !xReview.ok);

    const revPromptDeny = await handlers.get('handoff:prompt')(trustedEvent, { taskId: cAcc.task.id, member: 'MemberAcc', viewer: accViewer });
    const revMarkDeny = await handlers.get('handoff:mark')(trustedEvent, { taskId: cAcc.task.id, member: 'MemberAcc', viewer: accViewer });
    const revTierDeny = await handlers.get('member:dispatch')(trustedEvent, { taskId: cAcc.task.id, member: 'MemberAcc', viewer: accViewer });
    ok('普通 member 视图在 prompt/mark/dispatch 三路均拒绝 review 档位',
      revPromptDeny.ok === false && /review/.test(revPromptDeny.error) &&
      revMarkDeny.ok === false && /review/.test(revMarkDeny.error) &&
      revTierDeny.ok === false && /review/.test(revTierDeny.error),
      { revPromptDeny, revMarkDeny, revTierDeny });

    const dlAll = await handlers.get('data:load')(trustedEvent);
    const dlEng = await handlers.get('data:load')(trustedEvent, { viewer: engViewer });
    ok('data:load 传 viewer 时按工作区过滤 workflow 列表，不传则返回全部',
      dlAll.workflow.length === 2 &&
      dlEng.workflow.length === 1 && dlEng.workflow[0].taskId === cEng.task.id,
      { all: dlAll.workflow.length, eng: dlEng.workflow.length });

    console.log('\n--- 3. 停用成员派发被拒 ---');
    const cOff = await handlers.get('task:create')(trustedEvent, { title: '停用测试', owner: 'MemberA', workspace: 'engineering', expect: 'r', basis: 'b' });
    const offHandoff = await handlers.get('handoff:prompt')(trustedEvent, { taskId: cOff.task.id, member: 'MemberOff', viewer: adminViewer });
    const offMark = await handlers.get('handoff:mark')(trustedEvent, { taskId: cOff.task.id, member: 'MemberOff', viewer: adminViewer });
    const offDisp = await handlers.get('member:dispatch')(trustedEvent, { taskId: cOff.task.id, member: 'MemberOff', viewer: adminViewer });
    ok('停用成员 handoff/mark/dispatch 全部被拒', !offHandoff.ok && !offMark.ok && !offDisp.ok);

    console.log('\n--- 4. 派发幂等台账、回收待审、退回再派发与护栏注入 ---');
    const hp1 = await handlers.get('handoff:prompt')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', viewer: engViewer });
    ok('handoff:prompt 仅写本地 03_交接记录且含验收标准与安全边界',
      hp1.ok && hp1.file.includes('03_交接记录') && hp1.prompt.includes('列明来源与页码') && hp1.prompt.includes('【安全边界】'),
      hp1);

    const cAccGuard = await handlers.get('task:create')(trustedEvent, {
      title: '受控护栏校验', owner: 'MemberAcc', workspace: 'accounting',
      expect: '异常清单', basis: '原始台账', acceptance: '保留位置引用', execMode: '手动交接'
    });
    const hpAcc = await handlers.get('handoff:prompt')(trustedEvent, { taskId: cAccGuard.task.id, member: 'MemberAcc', viewer: accViewer });
    ok('受控工作区 handoff:prompt 强制注入通用护栏规则',
      cAccGuard.ok && hpAcc.ok && hpAcc.prompt.includes('【通用护栏规则（不可违反）】') && hpAcc.prompt.includes('所有关键数据必须可追溯到原始文件位置'),
      hpAcc);

    const mk1 = await handlers.get('handoff:mark')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', execMode: '手动交接', viewer: engViewer, confirm: true });
    const mk2 = await handlers.get('handoff:mark')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', execMode: '手动交接', viewer: engViewer, confirm: true });
    ok('重复派发幂等返回 alreadyDispatched=true 且不累加轮次',
      mk1.ok && !mk1.alreadyDispatched && mk1.attempt === 1 &&
      mk2.ok && mk2.alreadyDispatched === true && mk2.attempt === 1, { mk1, mk2 });

    // 模拟重启：从磁盘重载 dispatch-ledger.json，仍识别未回收派发
    const wfMod = require('../src/core/workflow');
    const diskLedger = wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json'));
    ok('重启后从磁盘加载台账仍阻止重复派发', !!wfMod.activeEntry(diskLedger, 'proj-wf', cEng.task.id));

    const imp1 = await handlers.get('result:import')(trustedEvent, {
      taskId: cEng.task.id, member: 'MemberA', content: '第1轮初稿', authRecord: '未涉及敏感操作', viewer: engViewer
    });
    ok('result:import 进入「等待人工确认」（不直达完成）', imp1.ok && imp1.status === '等待人工确认', imp1);

    const rvRet = await handlers.get('result:review')(trustedEvent, {
      taskId: cEng.task.id, verdict: '退回', reason: '需补充第2页引用', viewer: engViewer
    });
    ok('审核退回记录 returnReason 并关闭在途台账', rvRet.ok && rvRet.status === '等待交接' && rvRet.returnReason === '需补充第2页引用', rvRet);

    const hp2 = await handlers.get('handoff:prompt')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', viewer: engViewer });
    const mk3 = await handlers.get('handoff:mark')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', execMode: '手动交接', viewer: engViewer, confirm: true });
    ok('退回后可再次派发（attempt=2）且提示词携带退回原因与上轮结果',
      hp2.ok && hp2.prompt.includes('需补充第2页引用') && hp2.prompt.includes('第1轮初稿') &&
      mk3.ok && !mk3.alreadyDispatched && mk3.attempt === 2, { mk3 });

    const imp2 = await handlers.get('result:import')(trustedEvent, {
      taskId: cEng.task.id, member: 'MemberA', content: '第2轮修订稿', viewer: engViewer
    });
    const rvOk = await handlers.get('result:review')(trustedEvent, {
      taskId: cEng.task.id, verdict: '已确认', viewer: engViewer
    });
    ok('审核通过后才置为已完成', imp2.ok && rvOk.ok && rvOk.status === '已完成', rvOk);

    console.log('\n--- 5. 交接目录越界被拒 ---');
    const badProjRes = await handlers.get('projects:save')(trustedEvent, {
      projects: [{
        id: 'proj-bad', name: 'Bad', root: 'projects/Bad',
        sourceDir: 'projects/Bad/src', outputDir: 'projects/Bad/out',
        handoffDir: '../outside', pendingDir: 'projects/Bad/pd', tasks: []
      }]
    });
    ok('projects:save 拒绝越界 handoffDir', badProjRes.ok === false, badProjRes);

    // 模拟已被篡改落盘的越界 handoffDir，验证 handoff:prompt 硬拦截（先 select 再篡改磁盘，避免 select 写回 currentProjectId 覆盖测试数据）
    await handlers.get('project:select')(trustedEvent, 'proj-wf');
    const pjPath = path.join(dataDir, 'projects.json');
    const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
    pj.projects[0].handoffDir = '../outside_handoff';
    fs.writeFileSync(pjPath, JSON.stringify(pj, null, 2), 'utf8');
    // 强制重读模拟进程重启后载入越界配置
    const ipcMod = require('../src/ipc');
    void ipcMod;
    const directProj = paths.context().files.projects;
    const projLoaded = JSON.parse(fs.readFileSync(directProj, 'utf8'));
    const projectMod = require('../src/project');
    ok('assertProjectDirsSafe 检出越界 handoffDir', !projectMod.assertProjectDirsSafe(projLoaded.projects[0], tmpDir).ok);

    // 另测：直接通过 handoff:prompt/result:import 对越界目录返回 ok:false（在未缓存的独立模块实例中）
    delete require.cache[require.resolve('../src/ipc')];
    const handlers2 = new Map();
    fakeElectron.ipcMain.handle = (ch, fn) => handlers2.set(ch, fn);
    require('../src/ipc');
    const escHandoff = await handlers2.get('handoff:prompt')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', viewer: engViewer });
    const escImport = await handlers2.get('result:import')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', content: 'x', viewer: engViewer });
    ok('handoff:prompt 与 result:import 对越界 handoffDir 硬拒绝',
      escHandoff.ok === false && /越界/.test(escHandoff.error) &&
      escImport.ok === false && /越界/.test(escImport.error),
      { escHandoff, escImport });

    // Item 2: member:dispatch 写台账前校验越界 handoffDir；空 handoffDir 三路 + results.importResult 统一拒绝且不写 baseDir 根
    const cDispEsc = await handlers2.get('task:create')(trustedEvent, {
      title: '越界派发校验', owner: 'MemberApi', workspace: 'engineering', expect: '报告', basis: '依据'
    });
    const ledgerBeforeEsc = wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json')).entries.length;
    const escDispatch = await handlers2.get('member:dispatch')(trustedEvent, {
      taskId: cDispEsc.task.id, member: 'MemberApi', viewer: engViewer
    });
    const ledgerAfterEsc = wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json')).entries.length;
    ok('member:dispatch 记台账前拒绝越界 handoffDir 且不落台账',
      escDispatch.ok === false && /越界/.test(escDispatch.error) && ledgerAfterEsc === ledgerBeforeEsc,
      { escDispatch, ledgerBeforeEsc, ledgerAfterEsc });
    const escMark = await handlers2.get('handoff:mark')(trustedEvent, { taskId: cDispEsc.task.id, member: 'MemberApi', viewer: engViewer });
    const ledgerAfterMark = wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json')).entries.length;
    ok('handoff:mark 对越界 handoffDir 硬拒绝且不落台账',
      escMark.ok === false && /越界/.test(escMark.error) && ledgerAfterMark === ledgerBeforeEsc,
      { escMark, ledgerBeforeEsc, ledgerAfterMark });

    const pjEmpty = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
    pjEmpty.projects[0].handoffDir = '   ';
    fs.writeFileSync(pjPath, JSON.stringify(pjEmpty, null, 2), 'utf8');
    delete require.cache[require.resolve('../src/ipc')];
    const handlersEmpty = new Map();
    fakeElectron.ipcMain.handle = (ch, fn) => handlersEmpty.set(ch, fn);
    require('../src/ipc');
    const cEmpty = await handlersEmpty.get('task:create')(trustedEvent, {
      title: '空交接目录校验', owner: 'MemberApi', workspace: 'engineering', expect: '报告', basis: '依据'
    });
    const emptyPrompt = await handlersEmpty.get('handoff:prompt')(trustedEvent, { taskId: cEmpty.task.id, member: 'MemberApi', viewer: engViewer });
    const emptyDispatch = await handlersEmpty.get('member:dispatch')(trustedEvent, { taskId: cEmpty.task.id, member: 'MemberApi', viewer: engViewer });
    const emptyImport = await handlersEmpty.get('result:import')(trustedEvent, { taskId: cEmpty.task.id, member: 'MemberApi', content: '有效内容', viewer: engViewer });
    const resultsMod = require('../src/core/results');
    const directEmpty = resultsMod.importResult({ handoffDir: '' }, cEmpty.task, 'MemberApi', '有效内容', '', tmpDir);
    const rootMds = fs.readdirSync(tmpDir).filter(f => f.endsWith('.md'));
    ok('空 handoffDir 在三路 IPC 与 results.importResult 均拒绝且未写入 baseDir 根',
      !emptyPrompt.ok && !emptyDispatch.ok && !emptyImport.ok && !directEmpty.ok && rootMds.length === 0,
      { emptyPrompt, emptyDispatch, emptyImport, directEmpty, rootMds });

    // 恢复合法项目目录，创建独立实例测试 3、4、5、6、7 与小项
    const pjOk = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
    pjOk.projects[0].handoffDir = 'projects/WF/03_交接记录';
    fs.writeFileSync(pjPath, JSON.stringify(pjOk, null, 2), 'utf8');
    delete require.cache[require.resolve('../src/ipc')];
    const h3 = new Map();
    fakeElectron.ipcMain.handle = (ch, fn) => h3.set(ch, fn);
    require('../src/ipc');

    console.log('\n--- 6. 状态门禁、防重覆盖待审核、导入校验与台账关闭/截断 ---');
    const cGate = await h3.get('task:create')(trustedEvent, {
      title: '状态门禁任务', owner: 'MemberA', workspace: 'engineering', expect: '交付', basis: '依据'
    });
    const impIdle = await h3.get('result:import')(trustedEvent, {
      taskId: cGate.task.id, member: 'MemberA', content: '未派发导入', viewer: engViewer
    });
    const revIdle = await h3.get('result:review')(trustedEvent, {
      taskId: cGate.task.id, verdict: '已确认', viewer: engViewer
    });
    ok('从未派发的空闲任务拒绝 import 与 review', !impIdle.ok && !revIdle.ok, { impIdle, revIdle });

    await h3.get('handoff:mark')(trustedEvent, { taskId: cGate.task.id, member: 'MemberA', viewer: engViewer, confirm: true });
    const revHandoff = await h3.get('result:review')(trustedEvent, {
      taskId: cGate.task.id, verdict: '已确认', viewer: engViewer
    });
    const impEmpty = await h3.get('result:import')(trustedEvent, {
      taskId: cGate.task.id, member: 'MemberA', content: '   ', viewer: engViewer
    });
    const impUnknownMember = await h3.get('result:import')(trustedEvent, {
      taskId: cGate.task.id, member: 'Ghost', content: '有效内容', viewer: engViewer
    });
    const impWrongMember = await h3.get('result:import')(trustedEvent, {
      taskId: cGate.task.id, member: 'MemberB', content: '有效内容', viewer: engViewer
    });
    ok('等待交接拒绝 review，import 拒绝空内容/不存在成员/与派发成员不一致',
      !revHandoff.ok && !impEmpty.ok && !impUnknownMember.ok && !impWrongMember.ok,
      { revHandoff, impEmpty, impUnknownMember, impWrongMember });

    const impOk = await h3.get('result:import')(trustedEvent, {
      taskId: cGate.task.id, member: 'MemberA', content: '首份回收结果', viewer: engViewer
    });
    const markConfirm = await h3.get('handoff:mark')(trustedEvent, {
      taskId: cGate.task.id, member: 'MemberA', viewer: engViewer
    });
    const impDup = await h3.get('result:import')(trustedEvent, {
      taskId: cGate.task.id, member: 'MemberA', content: '覆盖结果', viewer: engViewer
    });
    ok('待审核（等待人工确认）阻止重复 mark 与重复 import 覆盖',
      impOk.ok && !markConfirm.ok && !impDup.ok, { impOk, markConfirm, impDup });

    // Item 4: task:update 直达已完成须经 review 确认
    const updDoneBypass1 = await h3.get('task:update')(trustedEvent, {
      taskId: cGate.task.id, patch: { status: '已完成' }
    });
    const updDoneBypass2 = await h3.get('task:update')(trustedEvent, {
      taskId: cGate.task.id, patch: { status: '已完成', review: '已确认' }
    });
    ok('task:update 禁止未经 review 确认直达已完成或伪造已确认',
      !updDoneBypass1.ok && !updDoneBypass2.ok, { updDoneBypass1, updDoneBypass2 });

    // Item 4: 终态不可重复审核/反转；已完成/已取消不可 mark/import 复活；task:reopen 可显式重开
    const revApprove = await h3.get('result:review')(trustedEvent, {
      taskId: cGate.task.id, verdict: '已确认', viewer: engViewer
    });
    const revAgain = await h3.get('result:review')(trustedEvent, {
      taskId: cGate.task.id, verdict: '退回', reason: '试图反转终态', viewer: engViewer
    });
    const markDone = await h3.get('handoff:mark')(trustedEvent, {
      taskId: cGate.task.id, member: 'MemberA', viewer: engViewer
    });
    const impDone = await h3.get('result:import')(trustedEvent, {
      taskId: cGate.task.id, member: 'MemberA', content: '试图复活', viewer: engViewer
    });
    const reopenOk = await h3.get('task:reopen')(trustedEvent, { taskId: cGate.task.id, reason: '复核重开' });
    const statusAfterReopen = reopenOk.task && reopenOk.task.status;
    const reviewAfterReopen = reopenOk.task && reopenOk.task.review;
    const markAfterReopen = await h3.get('handoff:mark')(trustedEvent, {
      taskId: cGate.task.id, member: 'MemberA', viewer: engViewer, confirm: true
    });
    ok('终态不可重复审核反转或 mark/import 复活，task:reopen 后可重派',
      revApprove.ok && !revAgain.ok && !markDone.ok && !impDone.ok &&
      reopenOk.ok && statusAfterReopen === '空闲' && reviewAfterReopen === '待确认' && markAfterReopen.ok,
      { revApprove, revAgain, markDone, impDone, statusAfterReopen, reviewAfterReopen, markAfterReopen });

    // 已取消任务同样不可 mark/import 复活
    const cCancel = await h3.get('task:create')(trustedEvent, {
      title: '取消门禁', owner: 'MemberA', workspace: 'engineering', expect: '交付', basis: '依据'
    });
    await h3.get('task:update')(trustedEvent, { taskId: cCancel.task.id, patch: { status: '已取消' } });
    const markCancel = await h3.get('handoff:mark')(trustedEvent, { taskId: cCancel.task.id, member: 'MemberA', viewer: engViewer });
    const impCancel = await h3.get('result:import')(trustedEvent, { taskId: cCancel.task.id, member: 'MemberA', content: 'x', viewer: engViewer });
    const revCancel = await h3.get('result:review')(trustedEvent, { taskId: cCancel.task.id, verdict: '已确认', viewer: engViewer });
    ok('已取消任务拒绝 mark/import/review', !markCancel.ok && !impCancel.ok && !revCancel.ok, { markCancel, impCancel, revCancel });

    // 缺少待审核台账条目的等待人工确认任务拒绝 review
    const cNoLedger = await h3.get('task:create')(trustedEvent, {
      title: '无台账待审', owner: 'MemberA', workspace: 'engineering', expect: '交付', basis: '依据'
    });
    await h3.get('task:update')(trustedEvent, { taskId: cNoLedger.task.id, patch: { status: '等待交接' } });
    await h3.get('task:update')(trustedEvent, { taskId: cNoLedger.task.id, patch: { status: '等待人工确认' } });
    const revNoLedger = await h3.get('result:review')(trustedEvent, { taskId: cNoLedger.task.id, verdict: '已确认', viewer: engViewer });
    ok('缺少待审核台账条目时 result:review 拒绝', !revNoLedger.ok, revNoLedger);

    // closeActive 关闭全部在途条目 & 截断不淘汰在途条目
    const multiLed = {
      version: 1,
      entries: [
        { key: 'p::T-MULTI', projectId: 'p', taskId: 'T-MULTI', member: 'A', status: wfMod.LEDGER.DISPATCHED, attempt: 1 },
        { key: 'p::T-MULTI', projectId: 'p', taskId: 'T-MULTI', member: 'A', status: wfMod.LEDGER.AWAITING_REVIEW, attempt: 2 }
      ]
    };
    wfMod.closeActive(multiLed, 'p', 'T-MULTI', wfMod.LEDGER.DONE);
    ok('closeActive 关闭全部在途条目不留残留',
      multiLed.entries.every(e => e.status === wfMod.LEDGER.DONE) && !wfMod.activeEntry(multiLed, 'p', 'T-MULTI'));

    const truncLed = {
      version: 1,
      entries: [{ key: 'p::LIVE', projectId: 'p', taskId: 'LIVE', member: 'A', status: wfMod.LEDGER.DISPATCHED, attempt: 1 }]
    };
    for (let i = 0; i < 610; i++) {
      truncLed.entries.push({ key: 'p::OLD-' + i, projectId: 'p', taskId: 'OLD-' + i, member: 'A', status: wfMod.LEDGER.DONE, attempt: 1 });
    }
    wfMod.recordDispatch(truncLed, { projectId: 'p', taskId: 'NEW', member: 'A', execMode: wfMod.EXEC_MODE.MANUAL });
    ok('台账超过上限截断时不淘汰在途条目',
      truncLed.entries.some(e => e.key === 'p::LIVE' && e.status === wfMod.LEDGER.DISPATCHED) &&
      truncLed.entries.some(e => e.key === 'p::NEW' && e.status === wfMod.LEDGER.DISPATCHED) &&
      truncLed.entries.length === 600);

    console.log('\n--- 7. task:update 改负责人与 task:transfer 同语义 ---');
    const cOwner = await h3.get('task:create')(trustedEvent, {
      title: '改派测试', owner: 'MemberA', workspace: 'engineering', expect: '交付', basis: '依据'
    });
    const updIdleOwner = await h3.get('task:update')(trustedEvent, { taskId: cOwner.task.id, patch: { owner: 'MemberB' } });
    await h3.get('handoff:mark')(trustedEvent, { taskId: cOwner.task.id, member: 'MemberB', viewer: engViewer, confirm: true });
    const updActiveOwner = await h3.get('task:update')(trustedEvent, { taskId: cOwner.task.id, patch: { owner: 'MemberA' } });
    const trOk = await h3.get('task:transfer')(trustedEvent, { taskId: cOwner.task.id, to: 'MemberA', reason: '改派闭环' });
    const ledAfterTr = wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json'));
    ok('空闲改 owner 允许，在途改 owner 拒绝并提示走 transfer，transfer 关闭台账并重置空闲',
      updIdleOwner.ok && !updActiveOwner.ok && /transfer/.test(updActiveOwner.error) &&
      trOk.ok && trOk.resetStatus && trOk.task.owner === 'MemberA' && trOk.task.status === '空闲' &&
      !wfMod.activeEntry(ledAfterTr, 'proj-wf', cOwner.task.id),
      { updIdleOwner, updActiveOwner, trOk });

    console.log('\n--- 8. member:dispatch await 后重读台账与冲突丢弃 ---');
    const membersCore = require('../src/core/members');
    const origRunCli = membersCore.runCli;
    const makeDeferred = () => {
      let resolve, reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    };
    try {
      // 8A: 执行期间任务被删除 -> 丢弃结果、不复活孤儿台账
      const dDel = makeDeferred();
      membersCore.runCli = () => dDel.promise;
      const cDel = await h3.get('task:create')(trustedEvent, {
        title: '派发中删除', owner: 'MemberApi', workspace: 'engineering', expect: '交付', basis: '依据'
      });
      const pDel = h3.get('member:dispatch')(trustedEvent, { taskId: cDel.task.id, member: 'MemberApi', viewer: engViewer, confirm: true });
      await new Promise(r => setImmediate(r));
      const delMid = await h3.get('task:delete')(trustedEvent, cDel.task.id);
      dDel.resolve('迟到的结果内容');
      const rDel = await pDel;
      const ledAfterDel = wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json'));
      ok('派发中删除任务后迟到结果被丢弃且无在途孤儿台账',
        delMid.ok && !rDel.ok && /冲突/.test(rDel.error) && !wfMod.activeEntry(ledAfterDel, 'proj-wf', cDel.task.id),
        { delMid, rDel });

      // 8B: 执行期间任务被删除且 CLI 报错 -> 不复活孤儿台账
      const dDelErr = makeDeferred();
      membersCore.runCli = () => dDelErr.promise;
      const cDelErr = await h3.get('task:create')(trustedEvent, {
        title: '派发中删除报错', owner: 'MemberApi', workspace: 'engineering', expect: '交付', basis: '依据'
      });
      const pDelErr = h3.get('member:dispatch')(trustedEvent, { taskId: cDelErr.task.id, member: 'MemberApi', viewer: engViewer, confirm: true });
      await new Promise(r => setImmediate(r));
      await h3.get('task:delete')(trustedEvent, cDelErr.task.id);
      dDelErr.reject(new Error('late boom'));
      const rDelErr = await pDelErr;
      const ledAfterDelErr = wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json'));
      ok('派发中删除任务后迟到异常不复活孤儿台账',
        !rDelErr.ok && !wfMod.activeEntry(ledAfterDelErr, 'proj-wf', cDelErr.task.id),
        rDelErr);

      // 8C: 执行期间任务被转交并产生新派发（attempt=2）-> 旧结果丢弃且不覆盖新台账
      const dSwap = makeDeferred();
      membersCore.runCli = () => dSwap.promise;
      const cSwap = await h3.get('task:create')(trustedEvent, {
        title: '派发中改派', owner: 'MemberApi', workspace: 'engineering', expect: '交付', basis: '依据'
      });
      const pSwap = h3.get('member:dispatch')(trustedEvent, { taskId: cSwap.task.id, member: 'MemberApi', viewer: engViewer, confirm: true });
      await new Promise(r => setImmediate(r));
      const oldAct = wfMod.activeEntry(wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json')), 'proj-wf', cSwap.task.id);
      const oldAttempt = oldAct && oldAct.attempt;
      const trMid = await h3.get('task:transfer')(trustedEvent, { taskId: cSwap.task.id, to: 'MemberA', reason: '并发改派' });
      const mkNew = await h3.get('handoff:mark')(trustedEvent, { taskId: cSwap.task.id, member: 'MemberA', execMode: '手动交接', viewer: engViewer, confirm: true });
      dSwap.resolve('过期 attempt 的结果');
      const rSwap = await pSwap;
      const ledAfterSwap = wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json'));
      const curAct = wfMod.activeEntry(ledAfterSwap, 'proj-wf', cSwap.task.id);
      ok('派发中改派并重派后旧结果丢弃且新台账完整保留',
        trMid.ok && mkNew.ok && oldAttempt >= 1 && mkNew.attempt === oldAttempt + 1 && !rSwap.ok && /冲突/.test(rSwap.error) &&
        curAct && curAct.member === 'MemberA' && curAct.attempt === mkNew.attempt && curAct.status === wfMod.LEDGER.DISPATCHED,
        { oldAttempt, trMid, mkNew, rSwap, curAct });
    } finally {
      membersCore.runCli = origRunCli;
    }

    console.log('\n--- 9. task:update 终态离开清 review 与任务 ID 单调递增 ---');
    // Item 2: completed -> waiting-handoff 清 review，再直达 completed 被拒；cancelled -> waiting-handoff 可用
    const cRevBypass = await h3.get('task:create')(trustedEvent, {
      title: '终态复核绕过回归', owner: 'MemberA', workspace: 'engineering', expect: '交付', basis: '依据'
    });
    await h3.get('handoff:mark')(trustedEvent, { taskId: cRevBypass.task.id, member: 'MemberA', viewer: engViewer, confirm: true });
    await h3.get('result:import')(trustedEvent, { taskId: cRevBypass.task.id, member: 'MemberA', content: '首轮结果', viewer: engViewer });
    const done1 = await h3.get('result:review')(trustedEvent, { taskId: cRevBypass.task.id, verdict: '已确认', viewer: engViewer });
    const backToHandoff = await h3.get('task:update')(trustedEvent, { taskId: cRevBypass.task.id, patch: { status: '等待交接' } });
    const reviewAfterBack = backToHandoff.task && backToHandoff.task.review;
    const directDoneAgain = await h3.get('task:update')(trustedEvent, { taskId: cRevBypass.task.id, patch: { status: '已完成' } });
    ok('completed→等待交接清除 review 且禁止直达已完成',
      done1.ok && backToHandoff.ok && reviewAfterBack === '待确认' && !directDoneAgain.ok,
      { done1, backToHandoff, reviewAfterBack, directDoneAgain });

    const cCancelRe = await h3.get('task:create')(trustedEvent, {
      title: '取消后重派回归', owner: 'MemberA', workspace: 'engineering', expect: '交付', basis: '依据'
    });
    await h3.get('task:update')(trustedEvent, { taskId: cCancelRe.task.id, patch: { status: '已取消' } });
    const cancelToHandoff = await h3.get('task:update')(trustedEvent, { taskId: cCancelRe.task.id, patch: { status: '等待交接' } });
    ok('cancelled→等待交接重新派发路径保持可用',
      cancelToHandoff.ok && cancelToHandoff.task.status === '等待交接' && cancelToHandoff.task.review === '待确认',
      cancelToHandoff);

    // Item 3: 删除最高编号任务后新建任务 ID 单调递增不复用，旧台账不串话
    const cMono1 = await h3.get('task:create')(trustedEvent, {
      title: '高编号待删任务', owner: 'MemberA', workspace: 'engineering', expect: '交付', basis: '依据'
    });
    const monoSeq1 = require('../src/core/tasks').parseTaskSeq(cMono1.task.id);
    await h3.get('handoff:mark')(trustedEvent, { taskId: cMono1.task.id, member: 'MemberA', viewer: engViewer, confirm: true });
    await h3.get('task:delete')(trustedEvent, cMono1.task.id);
    const cMono2 = await h3.get('task:create')(trustedEvent, {
      title: '删后新建任务', owner: 'MemberA', workspace: 'engineering', expect: '交付', basis: '依据'
    });
    const monoSeq2 = require('../src/core/tasks').parseTaskSeq(cMono2.task.id);
    const monoLedger = wfMod.loadLedger(path.join(tmpDir, 'dispatch-ledger.json'));
    ok('删除最高编号任务后新建 ID 单调递增且无旧台账串话',
      monoSeq1 > 0 && monoSeq2 > monoSeq1 && cMono2.task.id !== cMono1.task.id &&
      !wfMod.latestEntry(monoLedger, 'proj-wf', cMono2.task.id) &&
      wfMod.priorResults(monoLedger, 'proj-wf', cMono2.task.id, 3).length === 0,
      { id1: cMono1.task.id, id2: cMono2.task.id, monoSeq1, monoSeq2 });

    console.log('\n--- 10. 串行分工保留验收标准并传递已复核的前置成果 ---');
    const parent = await h3.get('task:create')(trustedEvent, {
      title: '合成设备核查', owner: 'MemberA', workspace: 'engineering',
      input: ['sample-evidence.md'], expect: '核查记录', basis: '合成资料第 2 页', acceptance: '列出证据编号'
    });
    const split = await h3.get('task:split')(trustedEvent, {
      parentTaskId: parent.task.id, mode: 'serial', aggregate: true, viewer: engViewer,
      steps: [
        { title: '收集证据', owner: 'MemberA', execMode: '手动交接' },
        { title: '交叉核对证据', owner: 'MemberB', acceptance: '说明依据和缺口' }
      ]
    });
    const [collect, check] = split.tasks;
    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects.json'), 'utf8')).projects[0].tasks;
    const group = [collect.id, check.id, split.aggregate.id].map(id => stored.find(task => task.id === id));
    ok('拆解保留工作区、输入文件、执行方式与继承或覆盖的验收标准',
      group.every(task => task.workspace === 'engineering' && task.input[0] === 'sample-evidence.md') &&
      group[0].execMode === '手动交接' && group[0].acceptance === '列出证据编号' &&
      group[1].acceptance === '说明依据和缺口' && group[2].acceptance === '列出证据编号');

    const foreignSplit = await h3.get('task:split')(trustedEvent, {
      parentTaskId: parent.task.id, viewer: accViewer, steps: [{ title: '跨工作区复制', owner: 'MemberAcc' }]
    });
    const foreignPrompt = await h3.get('handoff:prompt')(trustedEvent, {
      taskId: collect.id, member: collect.owner, viewer: accViewer
    });
    ok('受限视图不能拆解其他工作区任务或读取拆解后的交接提示词',
      !foreignSplit.ok && !foreignPrompt.ok);

    const handoff = { taskId: check.id, member: check.owner, viewer: engViewer, confirm: true };
    const mark = await h3.get('handoff:mark')(trustedEvent, {
      taskId: collect.id, member: collect.owner, viewer: engViewer, confirm: true
    });
    const imported = await h3.get('result:import')(trustedEvent, {
      taskId: collect.id, member: collect.owner, viewer: engViewer, content: 'FIXTURE-EVIDENCE-002'
    });
    const beforeApproval = await h3.get('handoff:prompt')(trustedEvent, handoff);
    const blocked = await h3.get('handoff:mark')(trustedEvent, handoff);
    ok('证据仍待复核时，下游交接不带该结果且服务端拒绝派发',
      mark.ok && imported.ok && beforeApproval.ok && !beforeApproval.prompt.includes('FIXTURE-EVIDENCE-002') &&
      !blocked.ok && /依赖未就绪/.test(blocked.error));

    const verified = await h3.get('result:review')(trustedEvent, { taskId: collect.id, verdict: '已确认', viewer: engViewer });
    const next = await h3.get('handoff:prompt')(trustedEvent, handoff);
    ok('审核通过后，下游提示词带有前置结果摘要和文件路径',
      verified.ok && next.ok && next.prompt.includes('FIXTURE-EVIDENCE-002') && next.prompt.includes(imported.file));

    const nextMark = await h3.get('handoff:mark')(trustedEvent, handoff);
    const nextResult = await h3.get('result:import')(trustedEvent, { ...handoff, content: 'FIXTURE-CROSS-CHECK-002' });
    const nextReview = await h3.get('result:review')(trustedEvent, { ...handoff, verdict: '已确认' });
    const summary = await h3.get('handoff:prompt')(trustedEvent, {
      taskId: split.aggregate.id, member: split.aggregate.owner, viewer: engViewer
    });
    ok('第二位成员完成复核阶段后，汇总能引用两项已审核结果',
      nextMark.ok && nextResult.ok && nextReview.ok && summary.ok &&
      summary.prompt.includes('FIXTURE-EVIDENCE-002') && summary.prompt.includes('FIXTURE-CROSS-CHECK-002'));

    console.log('\n--- 11. 派发台账损坏隔离与 fail-closed ---');
    const missingLedPath = path.join(tmpDir, 'missing-ledger.json');
    const missingLoaded = wfMod.loadLedger(missingLedPath);
    ok('台账文件确实不存在时返回空台账', missingLoaded.version === 1 && missingLoaded.entries.length === 0);

    const badSchemaPath = path.join(tmpDir, 'bad-schema-ledger.json');
    fs.writeFileSync(badSchemaPath, JSON.stringify({ version: 1, entries: [{ key: '', status: 'BOGUS' }] }), 'utf8');
    let schemaThrew = false;
    try { wfMod.loadLedger(badSchemaPath); } catch (e) { schemaThrew = e && e.code === wfMod.LEDGER_CORRUPT_CODE; }
    const schemaMarker = fs.existsSync(wfMod.quarantinePathOf(badSchemaPath));
    const schemaBackups = fs.readdirSync(tmpDir).filter(f => f.startsWith('bad-schema-ledger.json.corrupt-'));
    ok('非法条目 schema 的台账被隔离并报错，不静默吞掉',
      schemaThrew && schemaMarker && schemaBackups.length === 1,
      { schemaThrew, schemaMarker, schemaBackups });

    const liveLedPath = path.join(tmpDir, 'dispatch-ledger.json');
    fs.writeFileSync(liveLedPath, '{broken json', 'utf8');
    const wfFail1 = await h3.get('workflow:get')(trustedEvent, { viewer: engViewer });
    const markFail1 = await h3.get('handoff:mark')(trustedEvent, { taskId: cOwner.task.id, member: 'MemberA', viewer: engViewer });
    const wfFail2 = await h3.get('workflow:get')(trustedEvent, { viewer: engViewer });
    let saveRefused = false;
    try { wfMod.saveLedger(liveLedPath, { version: 1, entries: [] }); } catch (e) { saveRefused = e && e.code === wfMod.LEDGER_CORRUPT_CODE; }
    const dlCorrupt = await h3.get('data:load')(trustedEvent);
    const liveBackups = fs.readdirSync(tmpDir).filter(f => f.startsWith('dispatch-ledger.json.corrupt-'));
    ok('损坏 JSON 台账改名隔离并持续拒绝派发/覆盖写，data:load 返回 ledgerError',
      !wfFail1.ok && !markFail1.ok && !wfFail2.ok && saveRefused &&
      fs.existsSync(wfMod.quarantinePathOf(liveLedPath)) && liveBackups.length === 1 &&
      typeof dlCorrupt.ledgerError === 'string' && dlCorrupt.ledgerError.length > 0,
      { wfFail1, markFail1, saveRefused, liveBackups, ledgerError: dlCorrupt.ledgerError });
  } finally {
    Module._load = origLoad;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('workflow.test.js 执行异常:', err);
  process.exit(1);
});

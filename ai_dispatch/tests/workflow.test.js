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

    const revTierDeny = await handlers.get('member:dispatch')(trustedEvent, { taskId: cAcc.task.id, member: 'MemberAcc', viewer: accViewer });
    ok('普通 member 派发 review 档位任务被拒', revTierDeny.ok === false && /review/.test(revTierDeny.error));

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

    const mk1 = await handlers.get('handoff:mark')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', execMode: '手动交接', viewer: engViewer });
    const mk2 = await handlers.get('handoff:mark')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', execMode: '手动交接', viewer: engViewer });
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
    const mk3 = await handlers.get('handoff:mark')(trustedEvent, { taskId: cEng.task.id, member: 'MemberA', execMode: '手动交接', viewer: engViewer });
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

    // 模拟已被篡改落盘的越界 handoffDir，验证 handoff:prompt 硬拦截
    const pjPath = path.join(dataDir, 'projects.json');
    const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
    pj.projects[0].handoffDir = '../outside_handoff';
    fs.writeFileSync(pjPath, JSON.stringify(pj, null, 2), 'utf8');
    await handlers.get('project:select')(trustedEvent, 'proj-wf');
    // 强制重读模拟进程重启后载入越界配置
    const ipcMod = require('../src/ipc');
    void ipcMod;
    const directProj = paths.context().files.projects;
    const projLoaded = JSON.parse(fs.readFileSync(directProj, 'utf8'));
    const projectMod = require('../src/project');
    ok('assertProjectDirsSafe 检出越界 handoffDir', !projectMod.assertProjectDirsSafe(projLoaded.projects[0], tmpDir).ok);

    // 另测：直接通过 task:create/handoff:prompt 对越界目录返回 ok:false（在未缓存的独立模块实例中）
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

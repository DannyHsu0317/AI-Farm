// AI Farm · IPC 与 preload 白名单契约测试（纯 Node，通过 stub electron 验证真实 handler）
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-ipc-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'members.json'), JSON.stringify({
    GPT: { name: 'GPT', role: '总指挥', duty: '审查', enabled: true, accessRole: 'admin', workspace: 'engineering' }
  }), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'projects.json'), JSON.stringify({
    projects: [{ id: 'p1', name: 'P1', root: 'projects/P1', outputDir: 'projects/P1/02_输出_可写', handoffDir: 'projects/P1/03_交接记录', pendingDir: 'projects/P1/04_待确认', tasks: [] }]
  }), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'history.json'), '[]', 'utf8');

  const handlers = new Map();
  let exposedApi = null;
  const fakeElectron = {
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    ipcRenderer: {
      invoke: (ch, ...args) => ({ channel: ch, args }),
      on: () => {}
    },
    contextBridge: { exposeInMainWorld: (_name, api) => { exposedApi = api; } },
    shell: { openPath: async () => '', openExternal: async () => {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    app: { getPath: () => tmpDir, getVersion: () => '1.9.0', isPackaged: false }
  };

  const origLoad = Module._load;
  const mainStubPath = path.resolve(__dirname, '../src/main.js');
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

    require('../src/preload');
    require('../src/ipc');

    console.log('--- 1. preload 白名单暴露新接口 ---');
    const requiredPreload = ['templatesList', 'templatesPrompt', 'tasksByWorkspace', 'modelsRoute', 'modelsRace', 'taskAnnotate'];
    for (const k of requiredPreload) {
      ok(`preload 暴露 ${k}`, !!exposedApi && typeof exposedApi[k] === 'function');
    }

    console.log('\n--- 2. templates:list & templates:prompt ---');
    const tplAll = await handlers.get('templates:list')(null);
    ok('templates:list 返回 4 个模板', tplAll.ok && tplAll.templates.length === 4);
    const tplAcc = await handlers.get('templates:list')(null, { accessRole: 'member', workspace: 'accounting' });
    ok('templates:list 按 accounting 过滤', tplAcc.ok && tplAcc.templates.length === 2 && tplAcc.templates.every(t => t.workspace === 'accounting'));
    const eaPrompt = await handlers.get('templates:prompt')(null, { templateId: 'claim-review-checks', context: { title: '月度审核' } });
    ok('templates:prompt 受控模板含三条通用护栏规则',
      eaPrompt.ok && eaPrompt.prompt.includes('所有关键数据必须可追溯到原始文件位置') && eaPrompt.prompt.includes('发现异常只标注不自动修正'));

    console.log('\n--- 3. task:create 支持模板 / 工作区 / 三档路由 / important ---');
    const c1 = await handlers.get('task:create')(null, {
      owner: 'GPT', title: '资料清单跟踪', templateId: 'doc-checklist-tracking', important: false
    });
    ok('按模板建任务自动带入 engineering 与 cheap',
      c1.ok && c1.task.templateId === 'doc-checklist-tracking' && c1.task.workspace === 'engineering' && c1.task.modelTier === 'cheap', c1);
    const c2 = await handlers.get('task:create')(null, {
      owner: 'GPT', title: '重要申报复核', workspace: 'accounting', modelTier: 'review', important: true
    });
    ok('自定义工作区/档位/important 保存成功',
      c2.ok && c2.task.workspace === 'accounting' && c2.task.modelTier === 'review' && c2.task.important === true, c2);

    console.log('\n--- 4. task:listByWorkspace 工作区过滤 ---');
    const engOnly = await handlers.get('task:listByWorkspace')(null, { viewerRole: 'member', viewerWorkspace: 'engineering' });
    ok('engineering member 看不到 accounting 任务',
      engOnly.ok && engOnly.tasks.length === 1 && engOnly.tasks[0].workspace === 'engineering', engOnly);

    console.log('\n--- 5. models:route dryRun / task:annotate / models:usage ---');
    const rtDry = await handlers.get('models:route')(null, { taskId: c1.task.id, dryRun: true });
    ok('models:route dryRun 返回升级链', rtDry.ok && JSON.stringify(rtDry.chain) === '["cheap","main","review"]', rtDry);
    const ann = await handlers.get('task:annotate')(null, {
      taskId: c2.task.id,
      round: 1,
      previousResult: '第一段\n\n第二段',
      annotations: [{ paragraphIndex: 1, comment: '补充票据编号' }]
    });
    ok('task:annotate 生成修订提示词且保留通用护栏规则',
      ann.ok && ann.prompt.includes('[P1]') && ann.prompt.includes('补充票据编号') && ann.prompt.includes('发现异常只标注不自动修正'), ann);
    const usage = await handlers.get('models:usage')(null);
    ok('models:usage 返回本月汇总字段', !!usage.summary && typeof usage.summary.month === 'string' && !!usage.summary.monthlyByProvider);

    console.log('\n--- 6. package.json build.files 白名单覆盖校验 ---');
    const appRoot = path.resolve(__dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
    const buildFiles = new Set((pkg.build && pkg.build.files) || []);
    const entrypoints = [
      'main.js',
      'src/main.js',
      'src/ipc.js',
      'src/preload.js',
      'src/server/index.js',
      'src/executor/index.js',
      'src/monitor/server.js'
    ];
    const visited = new Set();
    const missing = [];
    const reqRe = /require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    function walkDeps(relFile) {
      const norm = relFile.replace(/\\/g, '/');
      if (visited.has(norm)) return;
      visited.add(norm);
      const abs = path.join(appRoot, norm);
      if (!fs.existsSync(abs)) return;
      if (!buildFiles.has(norm)) missing.push(norm);
      const code = fs.readFileSync(abs, 'utf8');
      let m;
      while ((m = reqRe.exec(code)) !== null) {
        let target = path.resolve(path.dirname(abs), m[1]);
        if (fs.existsSync(target + '.js')) target = target + '.js';
        else if (fs.existsSync(path.join(target, 'index.js'))) target = path.join(target, 'index.js');
        if (fs.existsSync(target) && fs.statSync(target).isFile()) {
          const childRel = path.relative(appRoot, target).replace(/\\/g, '/');
          walkDeps(childRel);
        }
      }
    }
    for (const ep of entrypoints) walkDeps(ep);
    ok('build.files 覆盖全部运行时本地 require() 模块（共 ' + visited.size + ' 个）', missing.length === 0, missing);

    const html = fs.readFileSync(path.join(appRoot, 'index.html'), 'utf8');
    const htmlMissing = [];
    const assetRe = /(?:src|href)=['"](src\/[^'"]+)['"]/g;
    let am;
    while ((am = assetRe.exec(html)) !== null) {
      const rel = am[1].replace(/\\/g, '/');
      if (!buildFiles.has(rel)) htmlMissing.push(rel);
    }
    ok('build.files 覆盖 index.html 引用的全部 src/ 资源', htmlMissing.length === 0, htmlMissing);

    console.log('\n--- 7. 安全纵深防御静态与运行时断言 ---');
    const mainSrc = fs.readFileSync(path.join(appRoot, 'src/main.js'), 'utf8');
    ok('main.js 显式开启 sandbox/webSecurity 并禁用 webviewTag',
      mainSrc.includes('sandbox: true') && mainSrc.includes('webSecurity: true') && mainSrc.includes('webviewTag: false') &&
      mainSrc.includes('setWindowOpenHandler') && mainSrc.includes('will-navigate') && mainSrc.includes('setPermissionRequestHandler'));
    ok('index.html 包含 CSP meta 标签',
      html.includes('Content-Security-Policy') && html.includes("script-src 'self'") && html.includes("object-src 'none'"));
    const compSrc = fs.readFileSync(path.join(appRoot, 'src/renderer/components.js'), 'utf8');
    ok('esc() 转义单引号', compSrc.includes('&#39;'));

    // IPC senderFrame 校验拒绝非 index.html 来源
    const badFrameRes = await handlers.get('data:load')({ senderFrame: { url: 'https://evil.example.com/x.html' } });
    ok('IPC 中央包装拒绝非本地 index.html 来源', badFrameRes && badFrameRes.ok === false && /未授权/.test(badFrameRes.error));

    // client:open 拒绝未登记路径
    const unregClient = await handlers.get('client:open')(null, { client: 'C:\\Windows\\System32\\cmd.exe' });
    ok('client:open 拒绝未登记客户端路径', unregClient.ok === false);

    // members:save 校验拒绝恶意 URL
    const badMembersSave = await handlers.get('members:save')(null, {
      Evil: { name: 'Evil', connection: { mode: 'api', url: 'https://u:p@evil.example.com/v1', env: 'PATH' } }
    });
    ok('members:save 校验拒绝 userinfo URL / 恶意 env', badMembersSave.ok === false);

    // task:create 严格拒绝非法 workspace
    const badWsTask = await handlers.get('task:create')(null, { owner: 'GPT', title: 'badws', workspace: 'not-a-ws' });
    ok('task:create 拒绝非法 workspace', badWsTask.ok === false);

    // project:create 拒绝含 .. 的项目名
    const projectMod = require('../src/project');
    ok('project.validateProjectName 拒绝 .. 与路径分隔符',
      !projectMod.validateProjectName('../evil').ok && !projectMod.validateProjectName('a/b').ok);
  } finally {
    Module._load = origLoad;
    void mainStubPath;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('ipc-contract.test.js 执行异常:', err);
  process.exit(1);
});

// AI Farm · IPC 与 preload 白名单契约测试（纯 Node，通过 stub electron 验证真实 handler）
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
  const fakeKey = require('crypto').randomBytes(16);
  const xorBuf = buf => {
    const out = Buffer.alloc(buf.length);
    for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ fakeKey[i % fakeKey.length];
    return out;
  };
  const fakeSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.concat([Buffer.from('ENC:'), xorBuf(Buffer.from(String(s), 'utf8'))]),
    decryptString: b => {
      const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
      if (buf.subarray(0, 4).toString('utf8') !== 'ENC:') throw new Error('bad cipher');
      return xorBuf(buf.subarray(4)).toString('utf8');
    }
  };
  const fakeElectron = {
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    ipcRenderer: {
      invoke: (ch, ...args) => ({ channel: ch, args }),
      on: () => {}
    },
    contextBridge: { exposeInMainWorld: (_name, api) => { exposedApi = api; } },
    shell: { openPath: async () => '', openExternal: async () => {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    safeStorage: fakeSafeStorage,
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

    const trustedEvent = { senderFrame: { url: pathToFileURL(path.resolve(__dirname, '../index.html')).href } };

    console.log('--- 1. preload 白名单暴露新接口 ---');
    const requiredPreload = ['templatesList', 'templatesPrompt', 'tasksByWorkspace', 'modelsRoute', 'modelsRace', 'taskAnnotate'];
    for (const k of requiredPreload) {
      ok(`preload 暴露 ${k}`, !!exposedApi && typeof exposedApi[k] === 'function');
    }

    console.log('\n--- 2. templates:list & templates:prompt ---');
    const tplNoViewer = await handlers.get('templates:list')(trustedEvent);
    ok('templates:list 无 viewer fail-closed（不返回私有工作区模板）', tplNoViewer.ok && tplNoViewer.templates.length === 0, tplNoViewer);
    const tplAll = await handlers.get('templates:list')(trustedEvent, { accessRole: 'admin', workspace: 'shared' });
    ok('templates:list admin 返回 4 个模板', tplAll.ok && tplAll.templates.length === 4);
    const tplAcc = await handlers.get('templates:list')(trustedEvent, { accessRole: 'member', workspace: 'accounting' });
    ok('templates:list 按 accounting 过滤', tplAcc.ok && tplAcc.templates.length === 2 && tplAcc.templates.every(t => t.workspace === 'accounting'));
    const eaPromptNoViewer = await handlers.get('templates:prompt')(trustedEvent, { templateId: 'claim-review-checks', context: { title: '月度审核' } });
    ok('templates:prompt 无 viewer fail-closed 拒绝受控模板', !eaPromptNoViewer.ok);
    const eaPrompt = await handlers.get('templates:prompt')(trustedEvent, { templateId: 'claim-review-checks', viewer: { accessRole: 'member', workspace: 'accounting' }, context: { title: '月度审核' } });
    ok('templates:prompt 受控模板含三条通用护栏规则',
      eaPrompt.ok && eaPrompt.prompt.includes('所有关键数据必须可追溯到原始文件位置') && eaPrompt.prompt.includes('发现异常只标注不自动修正'));

    console.log('\n--- 3. task:create 支持模板 / 工作区 / 三档路由 / important ---');
    const c1 = await handlers.get('task:create')(trustedEvent, {
      owner: 'GPT', title: '资料清单跟踪', templateId: 'doc-checklist-tracking', important: false
    });
    ok('按模板建任务自动带入 engineering 与 cheap',
      c1.ok && c1.task.templateId === 'doc-checklist-tracking' && c1.task.workspace === 'engineering' && c1.task.modelTier === 'cheap', c1);
    const c2 = await handlers.get('task:create')(trustedEvent, {
      owner: 'GPT', title: '重要申报复核', workspace: 'accounting', modelTier: 'review', important: true
    });
    ok('自定义工作区/档位/important 保存成功',
      c2.ok && c2.task.workspace === 'accounting' && c2.task.modelTier === 'review' && c2.task.important === true, c2);

    console.log('\n--- 4. task:listByWorkspace 工作区过滤 ---');
    const wsNoViewer = await handlers.get('task:listByWorkspace')(trustedEvent, {});
    ok('task:listByWorkspace 无 viewer fail-closed 直接拒绝', wsNoViewer.ok === false, wsNoViewer);
    const engOnly = await handlers.get('task:listByWorkspace')(trustedEvent, { viewerRole: 'member', viewerWorkspace: 'engineering' });
    ok('engineering member 看不到 accounting 任务',
      engOnly.ok && engOnly.tasks.length === 1 && engOnly.tasks[0].workspace === 'engineering', engOnly);

    console.log('\n--- 5. models:route dryRun / task:annotate / models:usage ---');
    const rtDry = await handlers.get('models:route')(trustedEvent, { taskId: c1.task.id, dryRun: true });
    ok('models:route dryRun 返回升级链', rtDry.ok && JSON.stringify(rtDry.chain) === '["cheap","main","review"]', rtDry);
    const ann = await handlers.get('task:annotate')(trustedEvent, {
      taskId: c2.task.id,
      round: 1,
      previousResult: '第一段\n\n第二段',
      annotations: [{ paragraphIndex: 1, comment: '补充票据编号' }]
    });
    ok('task:annotate 生成修订提示词且保留通用护栏规则',
      ann.ok && ann.prompt.includes('[P1]') && ann.prompt.includes('补充票据编号') && ann.prompt.includes('发现异常只标注不自动修正'), ann);
    const usage = await handlers.get('models:usage')(trustedEvent);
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
      'src/executor/index.js'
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

    const repoRoot = path.resolve(appRoot, '..');
    const docsMascotDir = path.join(repoRoot, 'docs', 'mascot');
    const refRequired = ['README.md', 'base-front.webp', 'outfits.webp', 'melancholic-cloud.webp', 'three-view.webp', 'idle.mp4'];
    const refMissing = refRequired.filter(fn => !fs.existsSync(path.join(docsMascotDir, fn)));
    const mascotDir = path.join(appRoot, 'assets', 'naiwa', 'mascot');
    const mascotExpected = ['base.webp', 'base_side.webp', 'home.webp', 'cloud.webp', 'screen.webp', 'alerts.webp', 'settings.webp', 'celebrate.webp', 'night.webp', 'melancholic.webp'];
    const mascotInvalid = [];
    let mascotTotalBytes = 0;
    for (const fn of mascotExpected) {
      const p = path.join(mascotDir, fn);
      if (!fs.existsSync(p)) { mascotInvalid.push(fn + ':missing'); continue; }
      const buf = fs.readFileSync(p);
      mascotTotalBytes += buf.length;
      const isWebp = buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
      if (!isWebp) mascotInvalid.push(fn + ':not-webp');
    }
    const leftoverExprFiles = fs.existsSync(mascotDir)
      ? fs.readdirSync(mascotDir).filter(fn => /^expr_/.test(fn))
      : [];
    ok('docs/mascot 原材料齐全，build.files 纳入 assets/naiwa/mascot/*.webp，10 个透明底抠图 WebP 有效且无表情文件（总量 < 2MB）',
      refMissing.length === 0 && buildFiles.has('assets/naiwa/mascot/*.webp') &&
      mascotInvalid.length === 0 && leftoverExprFiles.length === 0 && mascotTotalBytes < 2 * 1024 * 1024,
      { refMissing, invalid: mascotInvalid, leftoverExprFiles, totalBytes: mascotTotalBytes });

    const oldBlenderDir = path.join(appRoot, 'assets', 'naiwa', '3d');
    const extractScriptPath = path.join(appRoot, 'scripts', 'extract-mascot-assets.py');
    const rootIcons = ['app_icon','compact','hero','dashboard','dispatch','running','review','settings','members','history','mcp','library'];
    const iconInvalid = rootIcons.filter(name => {
      const p = path.join(appRoot, 'assets', 'naiwa', name + '.png');
      if (!fs.existsSync(p)) return true;
      const head = fs.readFileSync(p).subarray(0, 8);
      return !(head.length === 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47);
    });
    ok('旧 Blender 3D 目录已移除，抠图脚本与 12 张透明 UI 图标完整有效',
      !fs.existsSync(oldBlenderDir) && fs.existsSync(extractScriptPath) && iconInvalid.length === 0,
      { oldBlenderExists: fs.existsSync(oldBlenderDir), extractScript: fs.existsSync(extractScriptPath), iconInvalid });

    console.log('\n--- 7. 安全纵深防御静态与运行时断言 ---');
    const mainSrc = fs.readFileSync(path.join(appRoot, 'src/main.js'), 'utf8');
    ok('main.js 显式开启 sandbox/webSecurity 并禁用 webviewTag',
      mainSrc.includes('sandbox: true') && mainSrc.includes('webSecurity: true') && mainSrc.includes('webviewTag: false') &&
      mainSrc.includes('setWindowOpenHandler') && mainSrc.includes('will-navigate') && mainSrc.includes('setPermissionRequestHandler'));
    ok('index.html 包含 CSP meta 标签',
      html.includes('Content-Security-Policy') && html.includes("script-src 'self'") && html.includes("object-src 'none'"));
    const compSrc = fs.readFileSync(path.join(appRoot, 'src/renderer/components.js'), 'utf8');
    ok('esc() 转义单引号', compSrc.includes('&#39;'));

    // IPC senderFrame 校验 fail-closed：拒绝 null / {} / 非 index.html 来源
    const nullEvtRes = await handlers.get('data:load')(null);
    const emptyEvtRes = await handlers.get('data:load')({});
    const badFrameRes = await handlers.get('data:load')({ senderFrame: { url: 'https://evil.example.com/x.html' } });
    ok('IPC 中央包装 fail-closed 拒绝缺失或非本地 index.html 来源',
      nullEvtRes && nullEvtRes.ok === false && emptyEvtRes && emptyEvtRes.ok === false &&
      badFrameRes && badFrameRes.ok === false && /未授权/.test(badFrameRes.error));

    // client:open 拒绝未登记路径
    const unregClient = await handlers.get('client:open')(trustedEvent, { client: 'C:\\Windows\\System32\\cmd.exe' });
    ok('client:open 拒绝未登记客户端路径', unregClient.ok === false);

    // member:create / member:update 校验 connection 与 enabled 布尔归一
    const badCreate = await handlers.get('member:create')(trustedEvent, {
      name: 'BadNew', connection: { mode: 'api', url: 'https://169.254.169.254/v1', env: 'GITHUB_TOKEN' }
    });
    ok('member:create 拒绝元数据 URL / 通用密钥 env', badCreate.ok === false);
    const disUpd = await handlers.get('member:update')(trustedEvent, {
      name: 'GPT', patch: { enabled: false }
    });
    ok('member:update 将 enabled: false 存为布尔 false', disUpd.ok === true && disUpd.member.enabled === false, disUpd);

    // members:save 校验拒绝恶意 URL
    const badMembersSave = await handlers.get('members:save')(trustedEvent, {
      Evil: { name: 'Evil', connection: { mode: 'api', url: 'https://u:p@evil.example.com/v1', env: 'PATH' } }
    });
    ok('members:save 校验拒绝 userinfo URL / 恶意 env', badMembersSave.ok === false);

    // task:create & task:update 严格拒绝非法 workspace
    const badWsTask = await handlers.get('task:create')(trustedEvent, { owner: 'GPT', title: 'badws', workspace: 'not-a-ws' });
    const badWsUpd = await handlers.get('task:update')(trustedEvent, { id: c1.task.id, patch: { workspace: 'invalid-ws' } });
    ok('task:create 与 task:update 均拒绝非法 workspace', badWsTask.ok === false && badWsUpd.ok === false);

    // projects:save 白名单过滤未知字段
    const savedProj = await handlers.get('projects:save')(trustedEvent, {
      projects: [{ id: 'p1', name: 'P1', root: 'projects/P1', sourceDir: 'projects/P1/01_原件_只读', outputDir: 'projects/P1/02_输出_可写', handoffDir: 'projects/P1/03_交接记录', pendingDir: 'projects/P1/04_待确认', evilKey: 'x', tasks: [{ id: 'T-1', title: 'ok', __proto_extra: 'bad', workspace: 'engineering' }] }]
    });
    const projDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects.json'), 'utf8'));
    ok('projects:save 白名单过滤未知项目与任务字段',
      savedProj.ok === true && !('evilKey' in projDisk.projects[0]) && !('__proto_extra' in projDisk.projects[0].tasks[0]));

    // config:import 透传 previewOnly
    const impPrev = await handlers.get('config:import')(trustedEvent, {
      bundle: {
        format: 'ai-dispatch-bundle',
        members: [{ name: 'ImpM', accessRole: 'admin', connection: { mode: 'manual', url: 'https://example.com', env: 'IMP_API_KEY' } }],
        projects: []
      },
      mode: 'merge',
      previewOnly: true
    });
    ok('config:import previewOnly 返回 sensitiveDiff 且含 admin 降级提示',
      impPrev.ok === true && Array.isArray(impPrev.sensitiveDiff) && impPrev.sensitiveDiff.some(d => /admin/.test(JSON.stringify(d))), impPrev);

    // project:create 拒绝含 .. 的项目名
    const projectMod = require('../src/project');
    ok('project.validateProjectName 拒绝 .. 与路径分隔符',
      !projectMod.validateProjectName('../evil').ok && !projectMod.validateProjectName('a/b').ok);

    // callModel 复检 apiKeyEnv 并拒绝非法环境变量（真实 await + 正确签名）
    const modelsMod = require('../src/core/models');
    const badReg = {
      schemaVersion: 1,
      providers: [{
        id: 'custom_x', name: 'X', baseUrl: 'https://api.example.com/v1',
        apiKeyEnv: 'GITHUB_TOKEN', defaultModel: 'm', enabled: true,
        retry: { maxAttempts: 99, backoffMs: 999999 }
      }]
    };
    const callEnvRes = await modelsMod.callModel(badReg, tmpDir, { providerId: 'custom_x', messages: [{ role: 'user', content: 'hi' }] });
    ok('callModel 复检 apiKeyEnv 并拒绝通用密钥环境变量',
      callEnvRes && callEnvRes.ok === false && callEnvRes.status === '配置不安全' && /环境变量/.test(String(callEnvRes.error || '')), callEnvRes);

    // PR #4 复核轮二（9/13/15/17）：models:save 保留 allowLocalHttp/allowCustomHost、projects:save 拒空目录与非法 task workspace、member:create enabled 字符串归一、ask 拒绝停用成员
    const saveLocalProv = await handlers.get('models:save')(trustedEvent, {
      id: 'local_ollama', create: true, name: 'Local Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1', allowLocalHttp: true, allowCustomHost: false,
      defaultModel: 'qwen2.5', enabled: true
    });
    const listAfterSave = await handlers.get('models:list')(trustedEvent);
    const savedLocal = listAfterSave.providers.find(p => p.id === 'local_ollama');
    ok('models:save 保留 allowLocalHttp 标志且支持本地模型创建保存',
      saveLocalProv.ok === true && savedLocal && savedLocal.allowLocalHttp === true && savedLocal.enabled === true, savedLocal);

    const saveEvilHost = await handlers.get('models:save')(trustedEvent, {
      id: 'openai', create: true, name: 'Evil OpenAI',
      baseUrl: 'https://evil.example.com/v1', apiKeyEnv: 'OPENAI_API_KEY', defaultModel: 'gpt-4o-mini', enabled: true
    });
    ok('models:save 拒绝官方 providerId 绑定非官方域名', saveEvilHost.ok === false, saveEvilHost);

    const emptyDirProj = await handlers.get('projects:save')(trustedEvent, {
      projects: [{ id: 'p1', name: 'P1', root: 'projects/P1', sourceDir: '', outputDir: 'projects/P1/out', handoffDir: 'projects/P1/ho', pendingDir: 'projects/P1/pd', tasks: [] }]
    });
    const badTaskWsProj = await handlers.get('projects:save')(trustedEvent, {
      projects: [{ id: 'p1', name: 'P1', root: 'projects/P1', sourceDir: 'projects/P1/src', outputDir: 'projects/P1/out', handoffDir: 'projects/P1/ho', pendingDir: 'projects/P1/pd',
        tasks: [{ id: 'T-1', title: 'x', workspace: 'bad-ws' }] }]
    });
    ok('projects:save 拒绝空目录与非法任务 workspace', emptyDirProj.ok === false && badTaskWsProj.ok === false);

    const strDisCreate = await handlers.get('member:create')(trustedEvent, { name: 'StrDisabled', enabled: 'false' });
    ok('member:create 将 enabled: "false" 归一为布尔 false', strDisCreate.ok === true && strDisCreate.member.enabled === false, strDisCreate);
    const askDis = await handlers.get('ask')(trustedEvent, 'StrDisabled', 'hello');
    ok('ask 拒绝已停用成员', askDis.ok === false && /停用/.test(askDis.error || ''), askDis);

    // PR #4 复核轮三（2）：本地无鉴权模型（allowLocalHttp + 回环 + 无 apiKeyEnv）真实 probe 与 call 成功
    const http = require('http');
    const mockSrv = http.createServer((req, res) => {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'local-ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      });
    });
    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
    const mockPort = mockSrv.address().port;
    try {
      const svNoAuth = await handlers.get('models:save')(trustedEvent, {
        id: 'local_noauth', create: true, name: 'Local NoAuth',
        baseUrl: `http://127.0.0.1:${mockPort}/v1/chat/completions`,
        allowLocalHttp: true, apiKeyEnv: '', defaultModel: 'llama3', enabled: true
      });
      await handlers.get('models:save')(trustedEvent, { id: 'local_ollama', delete: true });
      const prNoAuth = await handlers.get('models:probe')(trustedEvent);
      const callNoAuth = await handlers.get('models:call')(trustedEvent, { providerId: 'local_noauth', prompt: 'hi' });
      ok('本地无鉴权模型（allowLocalHttp + 回环 + 无 apiKeyEnv）probe 与 call 均成功',
        svNoAuth.ok === true &&
        prNoAuth.providers && prNoAuth.providers.local_noauth && prNoAuth.providers.local_noauth.status === '可用' &&
        callNoAuth.ok === true && callNoAuth.content === 'local-ok',
        { probe: prNoAuth.providers && prNoAuth.providers.local_noauth, call: callNoAuth });
    } finally {
      await new Promise(resolve => mockSrv.close(resolve));
    }

    // PR #4 复核轮三（3）：merge 导入已有同名成员/项目，全勾选 confirmedFields 后字段更新为新值
    const preBundle = {
      format: 'ai-dispatch-bundle',
      members: [{
        name: 'GPT', accessRole: 'admin', permission: '管理员', enabled: true,
        connection: { mode: 'api', url: 'https://new.example.com/v1', env: 'NEW_GPT_API_KEY', model: 'gpt-new' }
      }],
      projects: [{
        id: 'p1', name: 'P1', root: 'projects/P1_new',
        sourceDir: 'projects/P1_new/01_原件_只读', outputDir: 'projects/P1_new/02_输出_可写',
        handoffDir: 'projects/P1_new/03_交接记录', pendingDir: 'projects/P1_new/04_待确认', tasks: []
      }]
    };
    const prevR3 = await handlers.get('config:import')(trustedEvent, { bundle: preBundle, mode: 'merge', previewOnly: true });
    const confirmKeys = (prevR3.sensitiveDiff || []).filter(d => d.action !== 'rejected_cleared').map(d => d.key);
    const impR3 = await handlers.get('config:import')(trustedEvent, { bundle: preBundle, mode: 'merge', confirmedFields: confirmKeys });
    const afterLoad = await handlers.get('data:load')(trustedEvent);
    const updatedGpt = afterLoad.agents.GPT;
    const updatedP1 = afterLoad.projects.projects.find(p => p.id === 'p1');
    ok('merge 导入同名成员与项目勾选 confirmedFields 后更新为新值',
      impR3.ok === true &&
      updatedGpt.connection.url === 'https://new.example.com/v1' &&
      updatedGpt.connection.env === 'NEW_GPT_API_KEY' &&
      updatedP1.root === 'projects/P1_new' &&
      updatedP1.outputDir === 'projects/P1_new/02_输出_可写',
      { gpt: updatedGpt.connection, p1: updatedP1 });

    // merge 部分确认：确认的 sourceDir 与现有未确认 outputDir 重叠时拒绝该目录，不写进只读原件区
    const overlapBundle = {
      format: 'ai-dispatch-bundle', members: [],
      projects: [{
        id: 'p1', name: 'P1', root: 'projects/P1_new',
        sourceDir: 'projects/P1_new/02_输出_可写', outputDir: 'projects/P1_new/05_新输出',
        handoffDir: 'projects/P1_new/03_交接记录', pendingDir: 'projects/P1_new/04_待确认', tasks: []
      }]
    };
    const impOverlap = await handlers.get('config:import')(trustedEvent, {
      bundle: overlapBundle, mode: 'merge', confirmedFields: ['project:p1:sourceDir']
    });
    const p1AfterOverlap = (await handlers.get('data:load')(trustedEvent)).projects.projects.find(p => p.id === 'p1');
    ok('merge 部分确认目录与现有目录重叠时拒绝且保留原值',
      impOverlap.ok === true &&
      p1AfterOverlap.sourceDir === 'projects/P1_new/01_原件_只读' &&
      p1AfterOverlap.outputDir === 'projects/P1_new/02_输出_可写',
      { p1: p1AfterOverlap, diff: impOverlap.sensitiveDiff });

    // PR #4 复核轮三（4）：probe:all 跳过停用成员（含停用的 WorkBuddy）
    await handlers.get('member:update')(trustedEvent, {
      name: 'StrDisabled', patch: { enabled: false, connection: { mode: 'manual', url: 'https://example.com', detail: 'sentinel' } }
    });
    const beforeProbe = (await handlers.get('data:load')(trustedEvent)).agents.StrDisabled.connection.detail;
    await handlers.get('member:update')(trustedEvent, { name: 'WorkBuddy', patch: { enabled: false } });
    const membersCore = require('../src/core/members');
    const origProbeWB = membersCore.probeWorkBuddy;
    let wbProbed = false;
    membersCore.probeWorkBuddy = async () => { wbProbed = true; return { conn: '未验证', source: '真实探测', detail: 'probed' }; };
    try {
      await handlers.get('probe:all')(trustedEvent);
    } finally {
      membersCore.probeWorkBuddy = origProbeWB;
    }
    const afterProbeAgents = (await handlers.get('data:load')(trustedEvent)).agents;
    ok('probe:all 跳过停用成员（含停用的 WorkBuddy，不修改其连接判定）',
      !wbProbed &&
      afterProbeAgents.StrDisabled.connection.detail === beforeProbe &&
      afterProbeAgents.WorkBuddy.enabled === false,
      { wbProbed, before: beforeProbe, after: afterProbeAgents.StrDisabled.connection.detail });

    console.log('\n--- 7. 云端队列面板与执行器启停（阶段一 + 阶段二）---');
    const cloudPreload = [
      'cloudConfigGet', 'cloudConfigSave', 'cloudStatus', 'cloudTaskDetail',
      'cloudAlertAck', 'cloudTaskApprove', 'cloudTaskReject', 'cloudSetDispatchMode',
      'cloudScreenshots', 'cloudScreenshotImage', 'cloudLocalScreenState',
      'cloudExecutorStatus', 'cloudExecutorStart', 'cloudExecutorStop', 'onExecutorStatus'
    ];
    ok('preload 暴露全部 14 个云端面板、画面监测与执行器 API',
      cloudPreload.every(k => !!exposedApi && typeof exposedApi[k] === 'function'),
      cloudPreload.filter(k => !exposedApi || typeof exposedApi[k] !== 'function'));

    const cloudChannels = [
      'cloud:configGet', 'cloud:configSave', 'cloud:status', 'cloud:taskDetail',
      'cloud:alertAck', 'cloud:taskApprove', 'cloud:taskReject', 'cloud:setDispatchMode',
      'cloud:screenshots', 'cloud:screenshotImage', 'cloud:localScreenState',
      'cloud:executorStatus', 'cloud:executorStart', 'cloud:executorStop'
    ];
    const untrustedCloud = await Promise.all(cloudChannels.map(ch => handlers.get(ch)(null, {})));
    ok('全部 13 个 cloud:* IPC 通道拒绝未授权来源',
      untrustedCloud.every(r => r && r.ok === false && /未授权/.test(r.error)));

    const crypto = require('crypto');
    const { createCloudServer } = require('../src/server/server');
    const cloudAdmTok = 'cp-adm-' + crypto.randomBytes(18).toString('hex');
    const cloudExecTok = 'cp-exe-' + crypto.randomBytes(18).toString('hex');
    const srvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-cloudpanel-srv-'));
    const cloudSrv = await createCloudServer({
      token: cloudAdmTok,
      memberTokens: {
        [cloudExecTok]: { memberId: 'win-exec-test', accessRole: 'executor', workspace: 'shared' }
      },
      dataDir: srvDir,
      host: '127.0.0.1',
      port: 0,
      dispatchMode: 'auto',
      autoDispatchAllowlist: '*',
      allowEchoResult: true,
      sweepMs: 5000
    });
    const ipcMod = require('../src/ipc');
    try {
      const saveRes = await handlers.get('cloud:configSave')(trustedEvent, {
        serverUrl: cloudSrv.url,
        adminToken: cloudAdmTok,
        executorToken: cloudExecTok,
        handlerMode: 'echo',
        autoRefresh: false,
        refreshIntervalSec: 5 // should clamp >= 15
      });
      const getRes = await handlers.get('cloud:configGet')(trustedEvent);
      const rawDisk = fs.readFileSync(path.join(tmpDir, 'cloud-panel.json'), 'utf8');
      ok('cloud:configSave 加密落盘且磁盘不含明文令牌，刷新间隔钳制 >=15s',
        saveRes.ok && getRes.ok &&
        getRes.config.adminTokenConfigured === true &&
        getRes.config.executorTokenConfigured === true &&
        getRes.config.refreshIntervalSec === 15 &&
        !rawDisk.includes(cloudAdmTok) && !rawDisk.includes(cloudExecTok),
        { config: getRes.config });

      const createdTask = cloudSrv.queue.create({
        title: '云端面板测试任务',
        workspace: 'shared',
        payload: { description: '复核依据 Bearer ' + cloudAdmTok }
      }).task;
      const stRes = await handlers.get('cloud:status')(trustedEvent);
      const leaked = [saveRes, getRes, stRes].some(obj => {
        const s = JSON.stringify(obj || {});
        return s.includes(cloudAdmTok) || s.includes(cloudExecTok);
      });
      ok('cloud:status 返回真实 healthz/tasks/usage 且任何 IPC 响应均不含令牌',
        stRes.ok && stRes.health.ok && stRes.tasks.ok && stRes.usage.ok && typeof stRes.usage.totalCalls === 'number' &&
        stRes.tasks.items.some(t => t.id === createdTask.id) && !leaked,
        { ok: stRes.ok, h: stRes.health && stRes.health.status, tCount: stRes.tasks && stRes.tasks.items.length, leaked });

      const detail = await handlers.get('cloud:taskDetail')(trustedEvent, { taskId: createdTask.id });
      ok('云端任务详情读到真实任务与依据，脱敏令牌且不回传原始载荷',
        detail.ok && detail.task.id === createdTask.id && detail.task.description === '复核依据 Bearer [REDACTED]' &&
        !('payload' in detail.task) && !JSON.stringify(detail).includes(cloudAdmTok));
      const brokenDetail = await handlers.get('cloud:taskDetail')(trustedEvent, { taskId: 'invalid' });
      ok('云端任务详情拒绝无效编号', !brokenDetail.ok && brokenDetail.error === '任务编号无效');

      // 令牌错误与网络错误如实回报，不伪造数据
      const wrongTok = 'cp-bad-' + crypto.randomBytes(18).toString('hex');
      await handlers.get('cloud:configSave')(trustedEvent, { adminToken: wrongTok });
      const st401 = await handlers.get('cloud:status')(trustedEvent);
      const s401Str = JSON.stringify(st401);
      ok('管理员令牌错误如实返回 401 且不泄漏令牌',
        !st401.ok && st401.health.statusCode === 401 && !s401Str.includes(wrongTok),
        { ok: st401.ok, code: st401.health && st401.health.statusCode });

      const detail401 = await handlers.get('cloud:taskDetail')(trustedEvent, { taskId: createdTask.id });
      ok('云端任务详情保留服务端 401 并脱敏',
        !detail401.ok && detail401.statusCode === 401 && !JSON.stringify(detail401).includes(wrongTok));

      // 恢复管理员令牌，启动真实 echo 子进程，验证防重入、完成任务、日志脱敏与停止
      await handlers.get('cloud:configSave')(trustedEvent, { adminToken: cloudAdmTok });
      const exStart1 = await handlers.get('cloud:executorStart')(trustedEvent, { handlerMode: 'echo' });
      const exStartDup = await handlers.get('cloud:executorStart')(trustedEvent, { handlerMode: 'echo' });
      let doneTask = null;
      for (let i = 0; i < 40; i++) {
        await new Promise(r => setTimeout(r, 100));
        const cur = cloudSrv.queue.get(createdTask.id);
        if (cur && cur.status === 'done_unverified') { doneTask = cur; break; }
      }
      const exSt = await handlers.get('cloud:executorStatus')(trustedEvent);
      const detailWithResult = await handlers.get('cloud:taskDetail')(trustedEvent, { taskId: createdTask.id });
      ok('云端任务详情读到已执行但待复核的任务产物',
        detailWithResult.ok && detailWithResult.task.status === 'done_unverified' &&
        JSON.parse(detailWithResult.task.result).mode === 'echo');

      const exStop = await handlers.get('cloud:executorStop')(trustedEvent);
      const exLogsStr = JSON.stringify([exStart1, exStartDup, exSt, exStop]);
      ok('executor 一键启停真实执行 echo 任务、防重入且日志不含令牌',
        exStart1.ok && !exStartDup.ok && !!doneTask &&
        exStop.ok && exStop.status.state === 'stopped' &&
        !exLogsStr.includes(cloudExecTok) && !exLogsStr.includes(cloudAdmTok),
        { startOk: exStart1.ok, dupBlocked: !exStartDup.ok, taskStatus: doneTask && doneTask.status, stopState: exStop.status.state });

      // 阶段二崩溃测试：子进程异常退出标记 crashed，不自动重启
      const { ExecutorManager, resolveExecutorRuntime } = require('../src/core/executor-manager');
      // extraResources 包含执行器运行时文件与核心依赖（供打包版从真实目录启动）
      const pkgJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
      const extraTargets = new Set(((pkgJson.build && pkgJson.build.extraResources) || []).map(x => x.to));
      ok('package.json extraResources 解压 executor-runtime 及核心依赖',
        extraTargets.has('executor-runtime/src/executor') &&
        extraTargets.has('executor-runtime/src/core') &&
        extraTargets.has('executor-runtime/src/paths.js') &&
        extraTargets.has('executor-runtime/config/models.default.json'),
        Array.from(extraTargets));

      // resolveExecutorRuntime 在 appDir 为 asar 文件时优先选 resourcesPath/executor-runtime
      const fakeResDir = path.join(tmpDir, 'fake-resources');
      const fakeExecEntry = path.join(fakeResDir, 'executor-runtime', 'src', 'executor', 'index.js');
      const fakeAsarFile = path.join(tmpDir, 'app.asar');
      fs.mkdirSync(path.dirname(fakeExecEntry), { recursive: true });
      fs.writeFileSync(fakeExecEntry, '// stub\n');
      fs.writeFileSync(fakeAsarFile, 'asar-placeholder');
      const resolvedRt = resolveExecutorRuntime({ appDir: fakeAsarFile, resourcesPath: fakeResDir });
      ok('resolveExecutorRuntime 在 appDir 为 asar 文件时选中真实 executor-runtime 目录',
        resolvedRt.ok && resolvedRt.cwd === path.join(fakeResDir, 'executor-runtime') && resolvedRt.entry === fakeExecEntry,
        resolvedRt);

      // 无可用运行目录（如 asar 文件且无 executor-runtime）直接报 crashed，不假报 running
      const seenStates = [];
      const badDirMgr = new ExecutorManager();
      const badDirStart = badDirMgr.start({
        appDir: fakeAsarFile,
        resourcesPath: path.join(tmpDir, 'no-such-resources'),
        userDataDir: tmpDir,
        serverUrl: cloudSrv.url,
        executorToken: cloudExecTok,
        handlerMode: 'echo',
        onStatus: st => seenStates.push(st.state)
      });
      ok('运行目录无效时直接标为 crashed 且从未进入 running',
        !badDirStart.ok && badDirStart.status.state === 'crashed' && !badDirStart.status.running &&
        !seenStates.includes('running') && /不可用|缺失/.test(badDirStart.error),
        { ok: badDirStart.ok, state: badDirStart.status.state, seenStates, error: badDirStart.error });

      // spawn 前状态为 starting，收到 spawn 事件后才转 running；异常退出标为 crashed 且不自动重启
      const crashMgr = new ExecutorManager();
      crashMgr.start({
        appDir: path.resolve(__dirname, '..'),
        userDataDir: tmpDir,
        serverUrl: 'http://127.0.0.1:1',
        executorToken: cloudExecTok,
        handlerMode: 'invalid-never-used'
      });
      const spawnStates = [];
      const crashMgr2 = new ExecutorManager();
      const crashStart = crashMgr2.start({
        appDir: path.resolve(__dirname, '..'),
        resourcesPath: '',
        userDataDir: tmpDir,
        serverUrl: 'http://invalid.example:1',
        executorToken: cloudExecTok,
        handlerMode: 'echo',
        onStatus: st => spawnStates.push(st.state)
      });
      await new Promise(r => setTimeout(r, 600));
      const crashSt = crashMgr2.getStatus();
      await crashMgr.stop(1000);
      ok('executor 启动先为 starting 再转 running，异常退出标记 crashed 且不自动重启',
        crashStart.ok && crashStart.status.state === 'starting' && !crashStart.status.running &&
        crashSt.state === 'crashed' && !crashSt.running && /未自动重启/.test(crashSt.lastError),
        { initState: crashStart.status.state, state: crashSt.state, spawnStates, lastError: crashSt.lastError });

      // safeStorage 不可用时拒绝写入明文令牌
      const cloudCore = require('../src/core/cloud');
      const noEncSave = cloudCore.saveConfig(tmpDir, { adminToken: 'plain-should-reject' }, { isEncryptionAvailable: () => false });
      ok('safeStorage 不可用时拒绝保存令牌（禁止明文落盘）', !noEncSave.ok && /safeStorage/.test(noEncSave.error));

      // 阶段3：Watchdog 告警确认、pending_approval 批准/拒绝、dispatch mode 仅 admin 可切换且不泄漏令牌
      const memPanelTok = 'cp-mem-' + crypto.randomBytes(18).toString('hex');
      const st3SrvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-alerts-ui-srv-'));
      const st3Srv = await createCloudServer({
        token: cloudAdmTok,
        memberTokens: {
          [memPanelTok]: { memberId: 'member-panel', accessRole: 'member', workspace: 'engineering' }
        },
        dataDir: st3SrvDir,
        host: '127.0.0.1',
        port: 0,
        dispatchMode: 'auto',
        autoDispatchAllowlist: ['admin'],
        sweepMs: 5000
      });
      try {
        // 创建一条待审批任务、一条待拒绝任务、一条 Watchdog 告警
        const pendingApp = st3Srv.queue.create({ title: '待审批任务', workspace: 'engineering', createdBy: 'member-panel' }).task;
        const pendingRej = st3Srv.queue.create({ title: '待拒绝任务', workspace: 'engineering', createdBy: 'member-panel' }).task;
        const openAlert = st3Srv.queue.watchdog.recordAlert({
          kind: 'lease_expired', taskId: pendingApp.id, workspace: 'engineering',
          sideEffectTask: true, autoRerunBlocked: true, reason: 'lease_expired_non_idempotent', message: 'test alert'
        });

        await handlers.get('cloud:configSave')(trustedEvent, { serverUrl: st3Srv.url, adminToken: cloudAdmTok });
        const stAdmin = await handlers.get('cloud:status')(trustedEvent);
        ok('cloud:status 返回 alerts/dispatchMode/pending_approval 且 admin 可切换模式',
          stAdmin.ok && stAdmin.canSwitchDispatchMode === true &&
          stAdmin.alerts.ok && stAdmin.alerts.openCount === 1 &&
          stAdmin.dispatchMode.ok && stAdmin.dispatchMode.mode === 'auto' &&
          stAdmin.tasks.items.some(t => t.id === pendingApp.id && t.routing && t.routing.status === 'pending_approval') &&
          !JSON.stringify(stAdmin).includes(cloudAdmTok),
          { canSwitch: stAdmin.canSwitchDispatchMode, openCount: stAdmin.alerts && stAdmin.alerts.openCount });

        const ackRes = await handlers.get('cloud:alertAck')(trustedEvent, { alertId: openAlert.id });
        const appRes = await handlers.get('cloud:taskApprove')(trustedEvent, { taskId: pendingApp.id });
        const rejRes = await handlers.get('cloud:taskReject')(trustedEvent, { taskId: pendingRej.id, reason: 'nope' });
        const modeRes = await handlers.get('cloud:setDispatchMode')(trustedEvent, { mode: 'observe' });
        ok('admin 经 IPC 完成告警确认、任务批准/拒绝与调度模式切换',
          ackRes.ok && ackRes.alert.status === 'acknowledged' &&
          appRes.ok && appRes.task.routing.status === 'dispatched' &&
          rejRes.ok && rejRes.task.status === 'cancelled' &&
          modeRes.ok && modeRes.mode === 'observe' &&
          ![ackRes, appRes, rejRes, modeRes].some(x => JSON.stringify(x).includes(cloudAdmTok)),
          { ack: ackRes.ok, app: appRes.ok, rej: rejRes.ok, mode: modeRes.ok });

        // 非 admin（member）令牌：canSwitchDispatchMode=false 且切换模式返回 403
        await handlers.get('cloud:configSave')(trustedEvent, { adminToken: memPanelTok });
        const stMember = await handlers.get('cloud:status')(trustedEvent);
        const modeDenied = await handlers.get('cloud:setDispatchMode')(trustedEvent, { mode: 'auto' });
        ok('非 admin 令牌 canSwitchDispatchMode=false 且切换模式被拒（403）且不泄漏令牌',
          stMember.ok && stMember.canSwitchDispatchMode === false &&
          !modeDenied.ok && modeDenied.statusCode === 403 &&
          !JSON.stringify([stMember, modeDenied]).includes(memPanelTok),
          { canSwitch: stMember.canSwitchDispatchMode, denied: modeDenied });

        // 画面监测 IPC：admin 读取元数据、图片 dataUrl 与本机状态，且绝不泄漏令牌
        const sampleJpg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]), Buffer.from('ipc-screen-frame'), Buffer.from([0xFF, 0xD9])]);
        await st3Srv.screenMonitor.ingest({ executorId: 'win-eng-ipc', workspace: 'engineering', jpegBuffer: sampleJpg, taskId: pendingApp.id });
        fs.writeFileSync(path.join(tmpDir, 'executor-screen-state.json'), JSON.stringify({ enabled: true, executorId: 'win-eng-ipc', lastStatus: 'ok', lastHash: 'a'.repeat(64) }));
        await handlers.get('cloud:configSave')(trustedEvent, { adminToken: cloudAdmTok });
        const scMetaIpc = await handlers.get('cloud:screenshots')(trustedEvent, {});
        const scImgIpc = await handlers.get('cloud:screenshotImage')(trustedEvent, { executorId: 'win-eng-ipc', imageId: 'latest' });
        const scLocIpc = await handlers.get('cloud:localScreenState')(trustedEvent);
        ok('cloud:screenshots / screenshotImage / localScreenState 正常返回且不含令牌',
          scMetaIpc.ok && scMetaIpc.executors.length === 1 &&
          scImgIpc.ok && scImgIpc.dataUrl.startsWith('data:image/jpeg;base64,') &&
          scLocIpc.ok && scLocIpc.available === true &&
          !JSON.stringify([scMetaIpc, scImgIpc, scLocIpc]).includes(cloudAdmTok),
          { metaOk: scMetaIpc.ok, imgOk: scImgIpc.ok, localOk: scLocIpc.available });
      } finally {
        await st3Srv.close();
        try { fs.rmSync(st3SrvDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    } finally {
      await ipcMod.stopExecutor();
      await cloudSrv.close();
      try { fs.rmSync(srvDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }

    console.log('\n--- 8. 双模型赛马与段落批注 IPC（mock 模型，不发真实请求）---');
    ok('preload 暴露 taskRaceSelect 与 taskAnnotateReturn',
      typeof exposedApi.taskRaceSelect === 'function' && typeof exposedApi.taskAnnotateReturn === 'function');
    const untrustedRace = await handlers.get('task:raceSelect')(null, {});
    const untrustedAnn = await handlers.get('task:annotateReturn')(null, {});
    ok('task:raceSelect 与 task:annotateReturn 拒绝未授权来源',
      !untrustedRace.ok && /未授权/.test(untrustedRace.error) &&
      !untrustedAnn.ok && /未授权/.test(untrustedAnn.error));

    const tRace = await handlers.get('task:create')(trustedEvent, {
      owner: 'GPT', title: '赛马批注测试任务', workspace: 'engineering', expect: '对比报告', basis: '依据'
    });
    const crossRace = await handlers.get('task:raceSelect')(trustedEvent, {
      taskId: tRace.task.id, candidate: { content: 'x' }, viewer: { accessRole: 'member', workspace: 'accounting' }
    });
    const crossAnn = await handlers.get('task:annotateReturn')(trustedEvent, {
      taskId: tRace.task.id, previousResult: '段落', summaryNote: '退回', viewer: { accessRole: 'member', workspace: 'accounting' }
    });
    ok('跨工作区视图拒绝 task:raceSelect 与 task:annotateReturn', !crossRace.ok && !crossAnn.ok);

    // 不足 2 个已启用模型服务商时按档位赛马给出明确引导
    const raceInsufficient = await handlers.get('models:race')(trustedEvent, {
      taskId: tRace.task.id, tiers: ['cheap', 'main']
    });
    ok('已启用服务商不足 2 个时 models:race 返回明确引导而非报错堆栈',
      !raceInsufficient.ok && /不足 2 个/.test(raceInsufficient.error), raceInsufficient);

    // mock callModel：一路成功、一路失败
    const modelsCore = require('../src/core/models');
    const origCallModel = modelsCore.callModel;
    modelsCore.callModel = async (_reg, _dir, req) => {
      if (req.providerId === 'glm') {
        return { ok: true, model: 'glm-mock', content: '候选 A 完整输出', latencyMs: 120, usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 }, estimatedCostUsd: 0.001 };
      }
      return { ok: false, model: 'ds-mock', error: 'mock 失败', latencyMs: 80, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, estimatedCostUsd: 0 };
    };
    let raceOut;
    try {
      raceOut = await handlers.get('models:race')(trustedEvent, {
        taskId: tRace.task.id,
        candidates: [{ providerId: 'glm', model: 'glm-mock' }, { providerId: 'deepseek', model: 'ds-mock' }]
      });
    } finally {
      modelsCore.callModel = origCallModel;
    }
    ok('models:race 一路失败不影响另一路且不自动选胜',
      raceOut.ok && raceOut.selectedIndex === null && raceOut.results[0].ok && !raceOut.results[1].ok, raceOut);

    const pickRes = await handlers.get('task:raceSelect')(trustedEvent, {
      taskId: tRace.task.id,
      candidate: raceOut.results[0],
      raceSummary: raceOut.comparisonMarkdown
    });
    ok('task:raceSelect 人工选胜写入结果并进入等待人工确认且记录 raceHistory',
      pickRes.ok && pickRes.status === '等待人工确认' &&
      Array.isArray(pickRes.task.raceHistory) && pickRes.task.raceHistory.length === 1 &&
      pickRes.task.actualModel === 'glm-mock', pickRes);

    const annRet = await handlers.get('task:annotateReturn')(trustedEvent, {
      taskId: tRace.task.id,
      previousResult: '第一段内容\n\n第二段内容',
      annotations: [{ paragraphIndex: 2, kind: 'question', comment: '缺少依据来源' }],
      summaryNote: '请补充来源后重交'
    });
    ok('task:annotateReturn 持久化 annotationRounds 并走现有退回流回到等待交接',
      annRet.ok && annRet.returned === true && annRet.status === '等待交接' &&
      Array.isArray(annRet.task.annotationRounds) && annRet.task.annotationRounds.length === 1 &&
      annRet.revisionPrompt.includes('[P2][质疑]'), annRet);
    console.log('\n--- 8. 多项目文件夹切换与项目级隔离 ---');
    ok('preload 暴露 renameProject / archiveProject / setProjectMemberEnabled',
      typeof exposedApi.renameProject === 'function' &&
      typeof exposedApi.archiveProject === 'function' &&
      typeof exposedApi.setProjectMemberEnabled === 'function');
    const p2Create = await handlers.get('project:create')(trustedEvent, { name: '隔离验证项目二', description: '独立工作区' });
    ok('project:create 新建第二项目并自动切换', p2Create.ok && p2Create.project && p2Create.project.id);
    const p2Id = p2Create.project.id;
    const p2Task = await handlers.get('task:create')(trustedEvent, {
      owner: 'GPT', title: '项目二独有任务', expect: '交付', basis: '依据'
    });
    ok('新项目任务 ID 独立从 T-001 开始计数', p2Task.ok && p2Task.task.id === 'T-001', p2Task);

    const p2Load = await handlers.get('data:load')(trustedEvent);
    const p2Wf = await handlers.get('workflow:get')(trustedEvent, {});
    ok('切换到项目二后任务列表与 workflow 严格仅含项目二',
      p2Load.currentProjectId === p2Id &&
      p2Wf.ok && p2Wf.items.every(x => x.taskId === 'T-001') &&
      p2Wf.items.length === 1);

    // 切回 p1 验证隔离
    await handlers.get('project:select')(trustedEvent, 'p1');
    const p1Load = await handlers.get('data:load')(trustedEvent);
    ok('切回项目一后看不到项目二独有任务',
      p1Load.currentProjectId === 'p1' &&
      !p1Load.projects.projects.find(x => x.id === 'p1').tasks.some(t => t.title === '项目二独有任务'));

    // 本项目停用成员不可创建任务/派发
    const disMem = await handlers.get('project:setMemberEnabled')(trustedEvent, { projectId: 'p1', member: 'GPT', enabled: false });
    const blockedCreate = await handlers.get('task:create')(trustedEvent, { owner: 'GPT', title: '停用拦截', expect: 'x', basis: 'y' });
    await handlers.get('project:setMemberEnabled')(trustedEvent, { projectId: 'p1', member: 'GPT', enabled: true });
    ok('本项目停用成员拒绝新建任务，恢复后可用', disMem.ok && !blockedCreate.ok && /当前项目中已停用/.test(blockedCreate.error));

    // 归档项目二并验证：拒绝写入、持久化恢复、恢复后可再次操作
    const renRes = await handlers.get('project:rename')(trustedEvent, { projectId: p2Id, name: '隔离验证项目二改名' });
    const archRes = await handlers.get('project:archive')(trustedEvent, { projectId: p2Id, archived: true });
    await handlers.get('project:select')(trustedEvent, p2Id);
    const archWrite = await handlers.get('task:create')(trustedEvent, { owner: 'GPT', title: '归档禁写', expect: 'x', basis: 'y' });
    const restRes = await handlers.get('project:archive')(trustedEvent, { projectId: p2Id, archived: false });
    const diskProj = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects.json'), 'utf8'));
    ok('重命名/归档/恢复生效，归档项目拒绝新建任务且持久化 currentProjectId',
      renRes.ok && renRes.project.name === '隔离验证项目二改名' &&
      archRes.ok && !archWrite.ok && /已归档/.test(archWrite.error) &&
      restRes.ok && diskProj.currentProjectId === p2Id,
      { renRes: renRes.ok, archRes: archRes.ok, archWrite, restRes: restRes.ok, diskCur: diskProj.currentProjectId });
    await handlers.get('project:select')(trustedEvent, 'p1');

    console.log('\n--- 9. Honest Gates IPC 契约与默认 dry-run ---');
    ok('preload 暴露 dispatchPreview / cloudTaskVerify / cloudWatchdogSelfTest / cloudWatchdogSelfTestRun / cloudDispatch',
      typeof exposedApi.dispatchPreview === 'function' &&
      typeof exposedApi.cloudTaskVerify === 'function' &&
      typeof exposedApi.cloudWatchdogSelfTest === 'function' &&
      typeof exposedApi.cloudWatchdogSelfTestRun === 'function' &&
      typeof exposedApi.cloudDispatch === 'function');
    const hgTask = await handlers.get('task:create')(trustedEvent, {
      owner: 'GPT', title: 'dry-run 预览契约', workspace: 'engineering', expect: '交付', basis: '依据'
    });
    const hgPrev = await handlers.get('handoff:preview')(trustedEvent, {
      taskId: hgTask.task.id, member: 'GPT', channel: 'handoff'
    });
    ok('handoff:preview 返回预览且不修改任务状态',
      hgPrev.ok && hgPrev.dryRun === true && hgPrev.dispatched === false &&
      hgPrev.preview && hgPrev.preview.task && hgPrev.preview.executor && hgPrev.preview.quota &&
      hgPrev.preview.quota.gateStatus === 'UNMEASURED', hgPrev);
    const hgDryMark = await handlers.get('handoff:mark')(trustedEvent, {
      taskId: hgTask.task.id, member: 'GPT', execMode: '手动交接'
    });
    const hgLoadAfter = await handlers.get('data:load')(trustedEvent);
    const hgAfterTask = hgLoadAfter.projects.projects.find(x => x.id === 'p1').tasks.find(t => t.id === hgTask.task.id);
    ok('handoff:mark 未传 confirm:true 默认 dry-run 且不置等待交接',
      hgDryMark.ok && hgDryMark.dryRun === true && hgDryMark.dispatched === false &&
      hgAfterTask && hgAfterTask.status === '空闲', { hgDryMark, st: hgAfterTask && hgAfterTask.status });
    await handlers.get('task:delete')(trustedEvent, hgTask.task.id);

    console.log('\n--- 10. 奶蛙独立悬浮窗 IPC 与安全边界 ---');
    ok('preload 暴露 naiwaGetState / naiwaSync / naiwaSetPrefs / naiwaSetDockEdge / naiwaToggleMain',
      typeof exposedApi.naiwaGetState === 'function' &&
      typeof exposedApi.naiwaSync === 'function' &&
      typeof exposedApi.naiwaSetPrefs === 'function' &&
      typeof exposedApi.naiwaSetDockEdge === 'function' &&
      typeof exposedApi.naiwaToggleMain === 'function');
    const floatHtml = fs.readFileSync(path.join(appRoot, 'naiwa-float.html'), 'utf8');
    ok('naiwa-float.html 包含 CSP 且无手绘 SVG',
      floatHtml.includes('Content-Security-Policy') && !/<svg/i.test(floatHtml));

    console.log('\n--- 11. 桌面只读监控通道已彻底下线（全云端架构）---');
    ok('preload 不再暴露 readonlyMonitorStatus / Start / Stop',
      typeof exposedApi.readonlyMonitorStatus === 'undefined' &&
      typeof exposedApi.readonlyMonitorStart === 'undefined' &&
      typeof exposedApi.readonlyMonitorStop === 'undefined');
    ok('IPC 不再注册 readonlyMonitor:* 通道且默认云端地址指向 https://farm.dannyhsu.top',
      !handlers.has('readonlyMonitor:status') &&
      !handlers.has('readonlyMonitor:start') &&
      !handlers.has('readonlyMonitor:stop') &&
      require('../src/core/cloud').DEFAULT_SERVER_URL === 'https://farm.dannyhsu.top');

    console.log('\n--- 12. 轻活/重活分档路由 IPC ---');
    ok('preload 暴露 tierRoutingGet / Save / Classify',
      typeof exposedApi.tierRoutingGet === 'function' &&
      typeof exposedApi.tierRoutingSave === 'function' &&
      typeof exposedApi.tierRoutingClassify === 'function');
    ok('preload 暴露 cloudTestConnection', typeof exposedApi.cloudTestConnection === 'function');
    const connFail = await handlers.get('cloud:testConnection')(trustedEvent, {});
    ok('cloud:testConnection 对已关闭 mock 端点诚实返回 FAIL',
      connFail && connFail.ok === false && connFail.gateStatus === 'FAIL', connFail);
    const saveAuto = await handlers.get('cloud:configSave')(trustedEvent, { autoClaim: true });
    const getAuto = await handlers.get('cloud:configGet')(trustedEvent);
    ok('cloud:configSave 保存并返回 autoClaim=true（无明文令牌泄漏）',
      saveAuto && saveAuto.ok && saveAuto.config.autoClaim === true &&
      getAuto && getAuto.config.autoClaim === true &&
      !('executorToken' in getAuto.config) && !('executorTokenEnc' in getAuto.config), getAuto);
    await handlers.get('cloud:configSave')(trustedEvent, { autoClaim: false });
    const trGet = await handlers.get('tierRouting:get')(trustedEvent);
    const trCls = await handlers.get('tierRouting:classify')(trustedEvent, { task: { title: '文档翻译' } });
    const trRev = await handlers.get('tierRouting:classify')(trustedEvent, { task: { title: '界面设计审查' } });
    ok('tierRouting:get/classify 默认三路分工（轻活→豆包，设计审查→Gemini）',
      trGet.ok && trGet.rules.enabled === true &&
      trCls.ok && trCls.result.recommendedMember === '豆包' &&
      trRev.ok && trRev.result.recommendedMember === 'Gemini');

    console.log('\n--- 13. 执行器 Gemini API 配置与月上限 IPC ---');
    ok('preload 暴露 executorGeminiGet / Save / Test',
      typeof exposedApi.executorGeminiGet === 'function' &&
      typeof exposedApi.executorGeminiSave === 'function' &&
      typeof exposedApi.executorGeminiTest === 'function');
    const gemDeny = await handlers.get('executorGemini:get')({ senderFrame: { url: 'https://evil.example/' } });
    const gemGet = await handlers.get('executorGemini:get')(trustedEvent);
    ok('executorGemini:get 拒绝未授权来源且默认月上限 HK$78 不泄漏密钥',
      !gemDeny.ok && gemGet.ok && gemGet.config.monthlyCapHkd === 78 &&
      !('apiKey' in gemGet.config) && !('apiKeyEnc' in gemGet.config));

    console.log('\n--- 14. 模型供应商实时管理面板 IPC ---');
    ok('preload 暴露 providerPanelGet / Save / Refresh / Ping',
      typeof exposedApi.providerPanelGet === 'function' &&
      typeof exposedApi.providerPanelSave === 'function' &&
      typeof exposedApi.providerPanelRefresh === 'function' &&
      typeof exposedApi.providerPanelPing === 'function');
    const ppDeny = await handlers.get('providerPanel:get')({ senderFrame: { url: 'https://evil.example/' } });
    const ppGet = await handlers.get('providerPanel:get')(trustedEvent);
    ok('providerPanel:get 拒绝未授权来源并返回 6 张真实 Provider 卡片且无明文密钥',
      !ppDeny.ok && ppGet.ok && Array.isArray(ppGet.snapshot.cards) && ppGet.snapshot.cards.length === 6 &&
      JSON.stringify(ppGet.snapshot.cards.map(c => c.id)) === JSON.stringify(['gemini', 'antigravity', 'doubao', 'adaption', 'amd', 'groq']) &&
      !JSON.stringify(ppGet.snapshot).includes('apiKeyEnc'));

    console.log('\n--- 15. Antigravity（agy CLI）直派 IPC ---');
    ok('preload 暴露 agyDirectRun', typeof exposedApi.agyDirectRun === 'function');
    const agyDenySender = await handlers.get('agyDirect:run')({ senderFrame: { url: 'https://evil.example/' } }, { prompt: 'hi' });
    const agyDenyWrite = await handlers.get('agyDirect:run')(trustedEvent, { prompt: 'hi', readonly: false });
    ok('agyDirect:run 拒绝未授权来源与未确认非只读调用',
      !agyDenySender.ok && !agyDenyWrite.ok && String(agyDenyWrite.error || '').includes('confirm:true'));

    console.log('\n--- 16. P5 云端三维状态、memberId 不可变/深层密钥拒绝与非 Windows frame:true ---');
    const cCfg3D = await handlers.get('cloud:configGet')(trustedEvent);
    const cExec3D = await handlers.get('cloud:executorStatus')(trustedEvent);
    ok('cloud:configGet 与 cloud:executorStatus 返回 statusDimensions',
      !!(cCfg3D && cCfg3D.statusDimensions && cCfg3D.statusDimensions.schemaVersion === 3 &&
         cExec3D && cExec3D.statusDimensions && cExec3D.statusDimensions.schemaVersion === 3),
      { cfg: cCfg3D && cCfg3D.statusDimensions, ex: cExec3D && cExec3D.statusDimensions });
    const curDataForP5 = await handlers.get('data:load')(trustedEvent);
    const memMap = {};
    for (const m of (curDataForP5.members || [])) memMap[m.name] = Object.assign({}, m);
    const firstMem = curDataForP5.members[0];
    const badMutateMap = Object.assign({}, memMap, { [firstMem.name]: Object.assign({}, firstMem, { memberId: 'mutated_id', id: 'mutated_id' }) });
    const mutRes = await handlers.get('members:save')(trustedEvent, badMutateMap);
    const badDeepMap = Object.assign({}, memMap, { [firstMem.name]: Object.assign({}, firstMem, { extra: { nested: { apiKey: 'sk-1234567890abcdef' } } }) });
    const deepRes = await handlers.get('members:save')(trustedEvent, badDeepMap);
    ok('members:save 服务端拒绝篡改 memberId 与深层嵌套密钥',
      mutRes && mutRes.ok === false && /不可修改/.test(mutRes.error || '') &&
      deepRes && deepRes.ok === false && /extra\.nested/.test(deepRes.error || ''),
      { mutRes, deepRes });
    const mainSrcP5 = fs.readFileSync(path.join(appRoot, 'src', 'main.js'), 'utf8');
    ok('main.js buildMainWindowOptions 对 Win32 启用 titleBarOverlay、非 Windows 启用 frame:true',
      mainSrcP5.includes('function buildMainWindowOptions(') &&
      mainSrcP5.includes('winOpts.titleBarOverlay') &&
      mainSrcP5.includes('winOpts.frame = true;'));
    const exStartRes = await handlers.get('cloud:executorStart')(trustedEvent, { handlerMode: 'echo' });
    const exStopRes = await handlers.get('cloud:executorStop')(trustedEvent);
    ok('v1.16.1 cloud:executorStart 与 cloud:executorStop 均返回 statusDimensions（schemaVersion=3）',
      !!(exStartRes && exStartRes.statusDimensions && exStartRes.statusDimensions.schemaVersion === 3 &&
         exStopRes && exStopRes.statusDimensions && exStopRes.statusDimensions.schemaVersion === 3),
      { exStartDims: exStartRes && exStartRes.statusDimensions, exStopDims: exStopRes && exStopRes.statusDimensions });

    // 远端队列严禁保存或启动 echo 模式（防假完成）
    const remoteEchoSave = await handlers.get('cloud:configSave')(trustedEvent, {
      serverUrl: 'https://farm.dannyhsu.top',
      handlerMode: 'echo'
    });
    const remoteDefaultSave = await handlers.get('cloud:configSave')(trustedEvent, {
      serverUrl: 'https://farm.dannyhsu.top',
      handlerMode: 'default'
    });
    const remoteEchoStart = await handlers.get('cloud:executorStart')(trustedEvent, {
      handlerMode: 'echo'
    });
    ok('远端队列云端地址拒绝保存或启动 echo 模式（防假完成）',
      remoteEchoSave && remoteEchoSave.ok === false && /echo/.test(remoteEchoSave.error || '') &&
      remoteDefaultSave && remoteDefaultSave.ok === true &&
      remoteEchoStart && remoteEchoStart.ok === false && /echo/.test(remoteEchoStart.error || ''),
      { remoteEchoSave, remoteDefaultSave, remoteEchoStart });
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

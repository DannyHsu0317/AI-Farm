
const config = require('../src/core/config');
const tasks = require('../src/core/tasks');
const results = require('../src/core/results');
const members = require('../src/core/members');
const bridge = require('../src/core/bridge');
const modelsMod = require('../src/core/models');
let pass=0, fail=0;
function ok(name, cond, extra){ if(cond){pass++; console.log('  OK  '+name);} else {fail++; console.log('  FAIL '+name+(extra?' :: '+extra:''));} }

console.log('--- 配置：成员标准化 ---');
const m = config.normalizeMember({name:'TestBot', duty:'测试', tools:['file'], permission:'只读'}, 'TestBot');
ok('标准化补全 type', m.type === '执行');
ok('标准化补全 connection', !!m.connection && !!m.connection.access);
ok('标准化保留 tools', Array.isArray(m.tools) && m.tools[0]==='file');
ok('标准化补全 permission', m.permission === '只读');

console.log('--- 配置：路径占位符 ---');
const ex = config.expandPath('${HOME}\\AppData\\x', {env:{USERPROFILE:'C:\\Users\\t'}});
ok('展开 ${HOME}', ex === 'C:\\Users\\t\\AppData\\x', JSON.stringify(ex));

console.log('--- 配置：导入导出往返 ---');
const members0 = { A: config.normalizeMember({name:'A', duty:'甲'}, 'A') };
const mcp0 = { capabilities:[{id:'x',name:'X',state:'可用'}] };
const projects0 = { projects:[{id:'p1',name:'P1',tasks:[]}] };
const bundle = config.exportBundle({members:members0, mcp:mcp0, projects:projects0}, {});
ok('导出含 members', bundle.members.length===1);
ok('导出含 projects', bundle.projects.length===1);
const back = config.importBundle(bundle, {members:{}, projects:{projects:[]}, mcp:{capabilities:[]}}, 'merge');
ok('导入还原成员', back.members.A && back.members.A.duty==='甲');
ok('导入还原项目', back.projects.projects.length===1);
ok('导入还原 MCP', back.mcp.capabilities.length===1);
const v = config.validateBundle(bundle);
ok('校验通过', v.ok===true, JSON.stringify(v.errors));

console.log('--- 任务：编号与流转 ---');
const ts=[{id:'T-001'},{id:'T-009'}];
ok('下一个编号', tasks.nextTaskId(ts)==='T-010');
ok('允许 空闲→等待交接', tasks.canTransition('空闲','等待交接'));
ok('允许 等待交接→等待人工确认', tasks.canTransition('等待交接','等待人工确认'));
ok('禁止 已完成→等待人工确认', !tasks.canTransition('已完成','等待人工确认'));
const tpl = tasks.taskTemplate('T-010','GPT');
ok('模板含设备编号字段', 'device' in tpl);
ok('模板含依据字段', 'basis' in tpl);
ok('模板含结果路径字段', 'output' in tpl);
ok('模板含审核状态字段', 'review' in tpl);

console.log('--- 任务：提示词含全部要求字段 ---');
const task = {id:'T-001',device:'ITEM-001',title:'拆分',owner:'GPT',input:['a.pdf'],expect:'分册',basis:'第3页'};
const pr = {name:'项目X', standards:['SPEC-A','SPEC-B']};
const p = tasks.buildPrompt(task,'GPT',pr);
['设备编号','ITEM-001','预期交付物','分册','输入文件','a.pdf','依据要求','第3页','SPEC-A','SPEC-B','只读','输出目录']
  .forEach(k=>ok('提示词含「'+k+'」', p.indexOf(k)>=0));

console.log('--- 结果：审核流转 ---');
const tk = {id:'T-001', status:'等待人工确认', review:'待确认', output:'x.pdf', basis:'b'};
let r = results.applyReview(tk,'已确认');
ok('通过→审核已确认', r.review==='已确认');
ok('通过→任务已完成', r.status==='已完成');
const tk2 = {id:'T-002', status:'等待人工确认', review:'待确认'};
r = results.applyReview(tk2,'退回');
ok('退回→待确认', r.review==='待确认');
ok('退回→等待交接', r.status==='等待交接');
const chk = results.checkDeliverable({output:'', basis:'', review:'待确认'});
ok('缺产物不判为可验收', chk.ready===false && chk.issues.length===3);

console.log('--- 成员：状态语义 ---');
const ms = config.normalizeMember({name:'X', client:'C://nonexistent//x.exe'}, 'X');
const cls = members.classifyMember(ms);
ok('客户端不存在→未配置', cls.access===config.ACCESS.NONE, cls.access);
ok('连接来源为手动交接', cls.source===config.CONN_SOURCE.MANUAL);
ok('未验证≠可用', cls.conn===config.CONN.UNVERIFIED);
const api = config.normalizeMember({name:'Y', connection:{mode:'api', url:'https://x/v1', model:'m'}}, 'Y');
const cls2 = members.classifyMember(api);
ok('配了API→官方接口', cls2.access===config.ACCESS.API);

console.log('--- 成员：运行态语义 ---');
members.markHandoff('X','T-001','任务');
ok('派发后为等待交接', members.rt('X').status==='等待交接');
ok('派发后不是运行中', members.rt('X').status!=='运行中');
members.markRunning('X','收到 stream_chunk 反馈');
ok('收到反馈才运行中', members.rt('X').status==='运行中');
let threw=false;
try{ members.markRunning('X', null); }catch(e){ threw=true; }
ok('无证据不能置运行中', threw);

console.log('--- 权限边界 ---');
const proj = {root:'projects/P', sourceDir:'projects/P/01_原件_只读', outputDir:'projects/P/02_输出_可写',
  handoffDir:'projects/P/03_交接记录', pendingDir:'projects/P/04_待确认'};
const base = process.cwd();
const abs = p => require('path').resolve(base, p);
ok('原件不可写', bridge.isWritable(proj, abs(proj.sourceDir))===false);
ok('输出可写', bridge.isWritable(proj, abs(proj.outputDir))===true);
ok('交接可写', bridge.isWritable(proj, abs(proj.handoffDir))===true);
ok('越界不可写', bridge.isWritable(proj, abs('C:/Windows/evil.txt'))===false);
let pe=null; try{ bridge.assertWritable(proj, abs(proj.sourceDir)); }catch(e){ pe=e; }
ok('写原件抛权限错', pe && pe.name==='PermissionError');

console.log('--- 权限边界：数据目录作为基准（安装版场景）---');
const fs = require('fs');
const os = require('os');
const path = require('path');
const paths = require('../src/paths');
const fakeBase = path.join(os.tmpdir(), 'ai-dispatch-test-base-' + process.pid);
fs.mkdirSync(path.join(fakeBase, 'projects', 'P', '02_输出_可写'), { recursive: true });
fs.mkdirSync(path.join(fakeBase, 'projects', 'P', '01_原件_只读'), { recursive: true });
paths.init({ baseDir: fakeBase, appDir: fakeBase, userDataDir: fakeBase, dataDir: fakeBase, files: {} });
ok('基准为数据目录时输出可写', bridge.isWritable(proj, path.resolve(fakeBase, proj.outputDir, 'a.txt')) === true);
ok('基准为数据目录时原件不可写', bridge.isWritable(proj, path.resolve(fakeBase, proj.sourceDir, 'a.txt')) === false);
ok('resolveProjectDir 相对数据目录', bridge.resolveProjectDir(proj.outputDir) === path.resolve(fakeBase, proj.outputDir));
let pe2 = null; try { bridge.assertReadable(proj, path.resolve(fakeBase, 'other', 'x.txt')); } catch (e) { pe2 = e; }
ok('项目外文件不可读', pe2 && pe2.name === 'PermissionError');
paths.init({ baseDir: '', appDir: '', userDataDir: '', dataDir: '', files: {} });

console.log('--- 连接来源三态：落盘往返不丢失 ---');
const srcMember = config.normalizeMember({ name: 'WB', connection: { mode: 'manual', access: '手动交接', conn: '未验证', source: '真实探测', detail: 'CLI 已就绪' } }, 'WB');
const flat = config.denormalizeMember(srcMember);
ok('扁平结构保留 connSource', flat.connSource === '真实探测', JSON.stringify(flat.connSource));
const reloaded = config.normalizeMember(flat, 'WB');
ok('重新载入后 source 仍为真实探测', reloaded.connection.source === '真实探测', reloaded.connection.source);
ok('重新载入后 detail 保留', reloaded.connection.detail === 'CLI 已就绪');
const legacyFlat = { name: 'OLD', access: '手动交接', conn: '未验证' };
ok('旧配置缺 connSource 时回退手动交接', config.normalizeMember(legacyFlat, 'OLD').connection.source === '手动交接');

console.log('--- 导出配置包：密钥断言 ---');
const leaky = { LEAK: config.normalizeMember({ name: 'LEAK', connection: { mode: 'api', url: 'https://user:pass@api.example.com/v1', model: 'm', env: 'sk-abc123secretvalue' } }, 'LEAK') };
const leakyBundle = config.exportBundle({ members: leaky, mcp: { capabilities: [] }, projects: { projects: [] } }, {});
const leakyJson = JSON.stringify(leakyBundle);
ok('疑似密钥的 env 被清空', leakyBundle.members[0].env === '');
ok('导出结果不含 sk- 片段', leakyJson.indexOf('sk-') < 0);
ok('URL 内嵌账号密码被移除', leakyBundle.members[0].url === 'https://api.example.com/v1', leakyBundle.members[0].url);
ok('导出产生密钥提醒', Array.isArray(leakyBundle.warnings) && leakyBundle.warnings.length >= 2, leakyBundle.warnings);
const cleanEnv = config.exportBundle({ members: { OK: config.normalizeMember({ name: 'OK', connection: { mode: 'api', url: 'https://api.example.com/v1', model: 'm', env: 'EXAMPLE_API_KEY' } }, 'OK') }, mcp: { capabilities: [] }, projects: { projects: [] } }, {});
ok('合法环境变量名原样保留', cleanEnv.members[0].env === 'EXAMPLE_API_KEY');
ok('合法配置无密钥提醒', cleanEnv.warnings.length === 0, cleanEnv.warnings);

console.log('--- 导入配置包：不直接改动当前项目对象 ---');
const curProjects = { projects: [{ id: 'p1', name: 'P1', tasks: [] }] };
const before = curProjects.projects.length;
config.importBundle({ members: [], projects: [{ id: 'p2', name: 'P2', tasks: [] }], mcp: { capabilities: [] } }, { members: {}, projects: curProjects, mcp: { capabilities: [] } }, 'merge');
ok('导入不改动传入的 projects 对象', curProjects.projects.length === before, curProjects.projects.length);

console.log('--- 成员：客户端路径占位符展开 ---');
const oldHome = process.env.USERPROFILE;
const fakeHome = path.join(os.tmpdir(), 'ai-dispatch-test-home-' + process.pid);
fs.mkdirSync(fakeHome, { recursive: true });
fs.writeFileSync(path.join(fakeHome, 'FakeClient.exe'), 'stub');
process.env.USERPROFILE = fakeHome;
const phClient = '${HOME}' + path.sep + 'FakeClient.exe';
const phMember = config.normalizeMember({ name: 'PH', connection: { mode: 'manual', client: phClient } }, 'PH');
const phCls = members.classifyMember(phMember);
ok('占位符路径存在→识别为手动交接', phCls.access === config.ACCESS.MANUAL, phCls.access + ' / ' + phCls.detail);
ok('占位符路径配置原值不被改写', phMember.connection.client === phClient);
ok('launchClient 展开占位符后能找到文件', bridge.resolveClientPath(phClient) === path.join(fakeHome, 'FakeClient.exe'));
if (oldHome === undefined) delete process.env.USERPROFILE;
else process.env.USERPROFILE = oldHome;
try { fs.rmSync(fakeHome, { recursive: true, force: true }); fs.rmSync(fakeBase, { recursive: true, force: true }); } catch (e) {}

console.log('--- 外部 AI Agent：Meta Muse 配置与字段 ---');
ok('成员类型含 外部 AI Agent', config.MEMBER_TYPE.EXTERNAL === '外部 AI Agent');
ok('展示状态含 未连接/在线/执行中/等待授权/执行失败/异常',
  ['未连接', '在线', '执行中', '等待授权', '执行失败', '异常']
    .every(k => Object.values(config.AGENT_STATE).includes(k)));
const museDefault = config.readJSON(path.join(__dirname, '..', 'config', 'members.default.json'), {});
const mm = museDefault['Meta Muse'];
ok('默认配置含 Meta Muse', !!mm && mm.id === 'meta_muse' && mm.type === '外部 AI Agent');
ok('Meta Muse 能力标签五项', Array.isArray(mm.capabilities) && mm.capabilities.join(',') === '浏览器,事务管理,资料整理,日程,长期任务');
ok('Meta Muse 头像路径正确', mm.avatar === 'members/meta_muse.png');
ok('Meta Muse 网页入口为 https', mm.connection.url === 'https://muse.ai' && mm.connection.mode === 'manual');
ok('Meta Muse 有适合/不适合规则', mm.suitableFor.length >= 5 && mm.notSuitableFor.length >= 4);
const nm = config.normalizeMember({
  name: 'Meta Muse', id: 'meta_muse', type: '外部 AI Agent', capabilities: ['浏览器', '日程'],
  suitableFor: ['网页调研'], notSuitableFor: ['底层硬件控制'],
  connection: { mode: 'manual', url: 'https://muse.ai' }
}, 'Meta Muse');
ok('标准化保留 id', nm.id === 'meta_muse');
ok('标准化保留能力标签', nm.capabilities.join(',') === '浏览器,日程');
ok('标准化保留分配规则', nm.suitableFor[0] === '网页调研' && nm.notSuitableFor[0] === '底层硬件控制');
const nmFlat = config.denormalizeMember(nm);
ok('扁平结构保留 id/能力/规则',
  nmFlat.id === 'meta_muse' && nmFlat.capabilities.length === 2 && nmFlat.notSuitableFor[0] === '底层硬件控制');
const nmBack = config.normalizeMember(nmFlat, 'Meta Muse');
ok('往返后 id/能力/规则不丢失',
  nmBack.id === 'meta_muse' && nmBack.capabilities.length === 2 && nmBack.suitableFor[0] === '网页调研');
const up = config.upgradeMembers({ GPT: config.normalizeMember({ name: 'GPT', duty: '甲' }, 'GPT') },
  { GPT: { name: 'GPT', duty: '甲' }, 'Meta Muse': mm });
ok('升级时自动补齐 Meta Muse', !!up['Meta Muse'] && up['Meta Muse'].id === 'meta_muse');
ok('升级保留既有成员', !!up.GPT && up.GPT.duty === '甲');

console.log('--- 外部 AI Agent：接入判定与展示状态（不伪造在线）---');
const museCls = members.classifyMember(nm);
ok('网页入口→接入方式为手动交接', museCls.access === config.ACCESS.MANUAL, museCls.access);
ok('网页入口→连接状态恒为未验证', museCls.conn === config.CONN.UNVERIFIED, museCls.conn);
ok('网页入口→来源为手动交接', museCls.source === config.CONN_SOURCE.MANUAL);
ok('网页入口→说明写明无官方接口', museCls.detail.indexOf('无官方接口') >= 0, museCls.detail);
ok('网页入口识别 webEntryOf', members.webEntryOf(museCls) === 'https://muse.ai');
ok('api 模式不识别为网页入口', members.webEntryOf({ mode: 'api', url: 'https://muse.ai' }) === '');
ok('http 地址不识别为网页入口', members.webEntryOf({ mode: 'manual', url: 'http://muse.ai' }) === '');
ok('无连接→展示状态未连接', members.agentStateOf({ conn: '未验证' }, { status: '空闲' }) === '未连接');
ok('连接失败→展示状态异常', members.agentStateOf({ conn: '连接失败' }, { status: '空闲' }) === '异常');
ok('可用+空闲→在线', members.agentStateOf({ conn: '可用' }, { status: '空闲' }) === '在线');
ok('可用+运行中→执行中', members.agentStateOf({ conn: '可用' }, { status: '运行中' }) === '执行中');
ok('可用+等待人工确认→等待授权', members.agentStateOf({ conn: '可用' }, { status: '等待人工确认' }) === '等待授权');
ok('可用+失败→执行失败', members.agentStateOf({ conn: '可用' }, { status: '失败' }) === '执行失败');
members.resetRuntime();
const mv = members.memberView('Meta Muse', up['Meta Muse'], { stats: { 'Meta Muse': { completed: 2, lastRunAt: 123456 } } });
ok('成员视图含能力标签', mv.capabilities.length === 5);
ok('成员视图含已完成数量与最近执行', mv.completedCount === 2 && mv.lastRunAt === 123456);
ok('成员视图含展示状态（未连接）', mv.agentState === '未连接', mv.agentState);
ok('成员视图含网页入口', mv.webUrl === 'https://muse.ai');
ok('成员视图含分配规则', mv.notSuitableFor.indexOf('底层硬件控制') >= 0);

console.log('--- 任务记录：派发/结束/失败原因/授权记录 ---');
const tpl2 = tasks.taskTemplate('T-020', 'Meta Muse');
ok('模板含派发时间字段', 'assignedAt' in tpl2);
ok('模板含结束时间字段', 'finishedAt' in tpl2);
ok('模板含失败原因字段', 'failReason' in tpl2);
ok('模板含授权记录字段', 'authRecord' in tpl2);
const t2 = tasks.taskTemplate('T-021', 'Meta Muse');
tasks.applyPatch(t2, { status: '等待交接', assignedAt: 1000, startedAt: 1001 });
ok('派发时间/开始时间可写入', t2.assignedAt === 1000 && t2.startedAt === 1001);
ok('等待交接不产生结束时间', t2.finishedAt === null);
tasks.applyPatch(t2, { status: '已完成', authRecord: '未涉及敏感操作' });
ok('完成时自动写结束时间', typeof t2.finishedAt === 'number' && t2.finishedAt > 0);
ok('授权记录可写入', t2.authRecord === '未涉及敏感操作');
tasks.applyPatch(t2, { status: '等待交接' });
ok('返工回到等待交接时清空结束时间', t2.finishedAt === null);
tasks.applyPatch(t2, { status: '失败', failReason: 'Muse 端未完成' });
ok('失败原因可写入', t2.failReason === 'Muse 端未完成');
ok('失败时自动写结束时间', typeof t2.finishedAt === 'number');
const t3 = tasks.taskTemplate('T-022', 'Meta Muse');
tasks.applyPatch(t3, { status: '等待交接', authRecord: 'x', failReason: 'y', assignedAt: 1, finishedAt: 2, hacked: 'no' });
ok('新字段在白名单内', t3.authRecord === 'x' && t3.failReason === 'y' && t3.assignedAt === 1 && t3.finishedAt === 2);
ok('非白名单字段被忽略', !('hacked' in t3));

// ---------- AI Farm 2.0：已取消状态 / 父子任务与依赖 / 任务类型 ----------
const section20 = t => console.log('\n--- ' + t + ' ---');
section20('AI Farm 2.0 · 任务模型扩展');
ok('已取消状态已登记', config.TASK.CANCELLED === '已取消' && config.zhStatus('cancelled') === '已取消');
ok('运行中 → 已取消 合法', tasks.canTransition('运行中', '已取消'));
ok('等待人工确认 → 已取消 合法', tasks.canTransition('等待人工确认', '已取消'));
ok('已完成 → 已取消 非法', !tasks.canTransition('已完成', '已取消'));
ok('已取消 → 等待交接 合法（重新派发）', tasks.canTransition('已取消', '等待交接'));
const t4 = tasks.taskTemplate('T-023', 'GPT');
tasks.applyPatch(t4, { status: '运行中' });
tasks.applyPatch(t4, { status: '已取消', failReason: '' });
ok('取消时自动写结束时间', typeof t4.finishedAt === 'number');
const t5 = tasks.taskTemplate('T-024', 'GPT');
tasks.applyPatch(t5, { taskType: 'analyze', parentTaskId: 'T-001', dependsOn: ['T-001'], hacked2: 'no' });
ok('任务类型/父任务/依赖在白名单内', t5.taskType === 'analyze' && t5.parentTaskId === 'T-001' && JSON.stringify(t5.dependsOn) === '["T-001"]');
ok('扩展白名单同样拦截任意键', !('hacked2' in t5));
ok('旧任务模板补齐新字段（兼容旧数据）', tasks.taskTemplate('T-025', '').hasOwnProperty('dependsOn'));
ok('依赖未就绪检出', tasks.dependenciesReady({ dependsOn: ['T-001', 'T-003'] }, [{ id: 'T-001', status: '已完成' }, { id: 'T-003', status: '空闲' }]).ok === false);
ok('依赖全部完成则就绪', tasks.dependenciesReady({ dependsOn: ['T-001'] }, [{ id: 'T-001', status: '已完成' }]).ok === true);
ok('无依赖视为就绪', tasks.dependenciesReady({ dependsOn: [] }, []).ok === true);
ok('统计包含已取消', tasks.summarize([{ status: '已取消' }, { status: '运行中' }]).cancelled === 1);

// ---------- AI Farm 2.0：统一 Agent Adapter（schemaVersion=2，三态状态分离） ----------
section20('AI Farm 2.0 · 统一 Agent Adapter');
const agents = require('../src/core/agents');
ok('adapter 版本号为 3', agents.SCHEMA_VERSION === 3);
ok('Provider 按 URL 主机名识别', agents.providerOf({ mode: 'api', url: 'https://api.openai.com/v1' }) === 'OpenAI'
  && agents.providerOf({ mode: 'api', url: 'https://open.bigmodel.cn/api/paas/v4' }) === '智谱 GLM');
ok('未登记的 API 主机名返回主机名本身（不猜厂商）', agents.providerOf({ mode: 'api', url: 'https://api.example-ltd.com/v1' }) === 'api.example-ltd.com');
ok('connection_type 四类判定', agents.connectionTypeOf({ access: '官方接口', mode: 'api' }) === 'api'
  && agents.connectionTypeOf({ access: '手动交接', mode: 'manual', client: 'x' }) === 'manual-client'
  && agents.connectionTypeOf({ access: '手动交接', mode: 'manual', url: 'https://a.b' }) === 'manual-web'
  && agents.connectionTypeOf({ access: '未配置' }) === 'none');
ok('模型状态：手动交接为平台内建', agents.modelStatusOf({ mode: 'manual' }) === '平台内建');
ok('模型状态：API 缺配置为未配置', agents.modelStatusOf({ mode: 'api', url: '', model: '' }) === '未配置');
ok('模型状态：API 配置齐全未探测', agents.modelStatusOf({ mode: 'api', url: 'https://a.b', model: 'm' }) === '未探测');
ok('模型状态：真实探针结果透传', agents.modelStatusOf({ mode: 'api', url: 'u', model: 'm' }, { status: '密钥无效' }) === '密钥无效');
ok('执行环境四类判定', agents.executionEnvironmentStatusOf({ mode: 'api' }) === '模型接口'
  && agents.executionEnvironmentStatusOf({ mode: 'manual', client: 'x' }) === '本机客户端'
  && agents.executionEnvironmentStatusOf({ mode: 'manual', url: 'https://a.b' }) === '外部平台'
  && agents.executionEnvironmentStatusOf({ mode: 'manual' }) === '人工交接');
ok('权限范围：只读', JSON.stringify(agents.permissionScopeOf({ permission: '只读' })) === '["READ","ANALYZE"]');
ok('权限范围：可编辑含 EXECUTE', agents.permissionScopeOf({ permission: '可编辑' }).includes('EXECUTE'));
ok('权限范围：管理员含 APPROVE', agents.permissionScopeOf({ permission: '管理员' }).includes('APPROVE'));
ok('hasScope 判定', agents.hasScope(['READ', 'EXECUTE'], 'EXECUTE') && !agents.hasScope(['READ'], 'APPROVE'));
const av = agents.buildAgentView('Meta Muse', {
  id: 'meta_muse', name: 'Meta Muse', type: '外部 AI Agent', role: '长期事务执行官', duty: '浏览器自动化与长期事务',
  connection: { mode: 'manual', access: '手动交接', conn: '未验证', source: '手动交接', url: 'https://muse.example.com' },
  permission: '可编辑', tools: ['browser'], capabilities: ['浏览器自动化'], suitableFor: ['网页任务']
}, {
  tasks: [
    { id: 'T-001', owner: 'Meta Muse', status: '已完成', finishedAt: 5, title: 'a' },
    { id: 'T-002', owner: 'Meta Muse', status: '失败', failReason: '平台未授权', finishedAt: 9, title: 'b' }
  ],
  stats: { 'Meta Muse': { lastRunAt: 9 } },
  runtime: { taskId: 'T-003', taskTitle: 'c', status: '等待交接', startedAt: 7 }
});
ok('adapter 标识字段', av.agentId === 'meta_muse' && av.memberId === 'meta_muse' && av.displayName === 'Meta Muse' && av.schemaVersion === 3 && !!av.statusDimensions);
ok('adapter 三态状态分离且如实标注', av.connectionStatus === '未验证' && av.modelStatus === '平台内建' && av.executionEnvironmentStatus === '外部平台');
ok('adapter 运行态与最近错误', av.currentTask && av.currentTask.id === 'T-003' && av.lastError && av.lastError.failReason === '平台未授权');
ok('adapter 使用统计来自任务记录', av.usageStatistics.total === 2 && av.usageStatistics.completed === 1 && av.usageStatistics.failed === 1);
ok('adapter 权限范围随配置推导', JSON.stringify(av.permissionScope) === '["READ","ANALYZE","EXECUTE"]');

// ---------- 动态 Agent 管理：新增 / 编辑 / 删除 / 自定义模型服务商 / 分配规则 ----------
section20('动态 Agent 管理');
ok('成员连接标准化保留 providerId', config.normalizeMember({
  name: 'Dyn', connection: { mode: 'api', providerId: 'my_llm', url: 'https://api.example.com/v1', model: 'm1' }
}, 'Dyn').connection.providerId === 'my_llm');
const dynFlat = config.denormalizeMember(config.normalizeMember({
  name: 'Dyn', connection: { mode: 'api', providerId: 'my_llm', url: 'https://api.example.com/v1', model: 'm1' }
}, 'Dyn'));
ok('扁平结构往返保留 providerId', dynFlat.providerId === 'my_llm' && config.normalizeMember(dynFlat, 'Dyn').connection.providerId === 'my_llm');

const tombFile = path.join(os.tmpdir(), 'ai-dispatch-tomb-' + process.pid + '.json');
const dynDefaults = {
  'DefaultA': config.normalizeMember({ name: 'DefaultA', duty: '默认A' }, 'DefaultA'),
  'DefaultB': config.normalizeMember({ name: 'DefaultB', duty: '默认B' }, 'DefaultB')
};
config.saveMembers(tombFile, { 'DefaultA': dynDefaults.DefaultA }, ['DefaultB']);
const tombLoaded = config.loadMembers(tombFile, dynDefaults);
ok('删除默认成员后不会被默认配置补回', !tombLoaded['DefaultB'] && !!tombLoaded['DefaultA']);
ok('删除标记写入成员文件且不污染成员键', config.readJSON(tombFile, {})._deleted.join(',') === 'DefaultB');
// 再次保存（不传 deleted）仍保留墓碑
config.saveMembers(tombFile, tombLoaded);
ok('普通保存不会丢失删除标记', config.loadDeletedMemberNames(tombFile).indexOf('DefaultB') >= 0);
// 重新创建同名成员后墓碑自动清除
config.saveMembers(tombFile, Object.assign({}, tombLoaded, { 'DefaultB': dynDefaults.DefaultB }));
ok('重新创建同名成员后墓碑清除', config.loadDeletedMemberNames(tombFile).length === 0);
// 改名场景：旧默认名加入墓碑后不会被补回
const renamed = config.upgradeMembers({ 'NewName': config.normalizeMember({ name: 'NewName', duty: '改名后的A' }, 'NewName') }, dynDefaults, ['DefaultA']);
ok('改名后的默认成员旧名不被补回', !renamed['DefaultA'] && renamed['NewName'] && renamed['DefaultB']);
try { fs.unlinkSync(tombFile); } catch (e) {}

ok('分配规则命中不适合关键词', members.assignmentRuleHit({ notSuitableFor: ['硬件控制调试', '本地源码修改'] }, '请修改 硬件控制调试步骤') === '硬件控制调试');
ok('分配规则不误伤合适任务', members.assignmentRuleHit({ notSuitableFor: ['硬件控制调试'] }, '整理供应商报价并比价') === '');
ok('无分配规则的成员不拦截', members.assignmentRuleHit({}, '任意任务') === '');

const validProv = modelsMod.validateProvider({
  id: 'my_llm', name: '我的网关', baseUrl: 'https://api.example.com/v1/chat/completions',
  apiKeyEnv: 'MY_LLM_API_KEY', defaultModel: 'chat-1', models: ['chat-1'], capabilities: ['chat'],
  timeoutMs: 30000, retry: { maxAttempts: 2, backoffMs: 100 }, enabled: true
});
ok('自定义模型服务商合法配置通过校验', validProv.ok === true, JSON.stringify(validProv.errors));
ok('拒绝远程明文 http 接口', modelsMod.validateProvider({ id: 'x1', name: 'X', baseUrl: 'http://api.example.com/v1', defaultModel: 'm' }).ok === false);
ok('本机 localhost http 接口未开启 allowLocalHttp 时被拒', modelsMod.validateProvider({ id: 'x2a', name: 'X', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'm' }).ok === false);
ok('允许显式开启 allowLocalHttp 的本机 http 接口', modelsMod.validateProvider({ id: 'x2b', name: 'X', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'm', allowLocalHttp: true }).ok === true);
ok('apiKeyEnv 误填密钥被拒绝且不回显密钥', modelsMod.validateProvider({ id: 'x3', name: 'X', baseUrl: 'https://a.example.com/v1', defaultModel: 'm', apiKeyEnv: 'sk-abc123secretvalue' }).errors.join(';').indexOf('环境变量名') >= 0);
ok('服务商 ID 格式受校验', modelsMod.validateProvider({ id: 'Bad ID!', name: 'X', baseUrl: 'https://a.example.com/v1', defaultModel: 'm' }).ok === false);

// net-guard 回归：userinfo / fragment / 私网 / 元数据 / 任意环境变量
const netGuard = require('../src/core/net-guard');
ok('net-guard 拒绝 userinfo URL', !netGuard.validateApiUrl('https://user:pass@api.example.com/v1').ok);
ok('net-guard 拒绝 fragment URL', !netGuard.validateApiUrl('https://api.example.com/v1#frag').ok);
ok('net-guard 拒绝云元数据地址', !netGuard.validateApiUrl('https://169.254.169.254/latest/meta-data').ok);
ok('net-guard 拒绝私网 HTTPS 地址', !netGuard.validateApiUrl('https://10.0.0.5/v1').ok && !netGuard.validateApiUrl('https://192.168.1.2/v1').ok);
ok('net-guard 拒绝尾点元数据/本机与 NAT64 映射私网',
  !netGuard.validateApiUrl('https://localhost./v1').ok &&
  !netGuard.validateApiUrl('https://metadata.google.internal./computeMetadata/v1').ok &&
  !netGuard.validateApiUrl('https://[64:ff9b::10.0.0.1]/v1').ok);
ok('net-guard 拒绝 6to4 / IPv4-compatible / Teredo 私网映射（api 与 web 同口径）',
  !netGuard.validateApiUrl('https://[2002:0a00:0001::1]/v1').ok &&
  !netGuard.validateApiUrl('https://[::10.0.0.1]/v1').ok &&
  !netGuard.validateApiUrl('https://[2001:0000:4136:e378:8000:63bf:f5ff:fffe]/v1').ok &&
  !netGuard.validateExternalHttpsUrl('https://[2002:0a00:0001::1]/').ok &&
  !netGuard.validateExternalHttpsUrl('https://[::10.0.0.1]/').ok &&
  !netGuard.validateExternalHttpsUrl('https://[2001:0000:4136:e378:8000:63bf:f5ff:fffe]/').ok);
ok('net-guard 绑定官方服务商域名，拒绝恶意域名复用官方密钥',
  !netGuard.validateProviderHost('https://evil.example.com/v1', 'openai', 'OPENAI_API_KEY').ok &&
  !netGuard.validateProviderHost('https://evil.example.com/v1', 'custom_proxy', 'OPENAI_API_KEY').ok &&
  netGuard.validateProviderHost('https://api.openai.com/v1', 'openai', 'OPENAI_API_KEY').ok &&
  netGuard.validateProviderHost('https://evil.example.com/v1', 'openai', 'OPENAI_API_KEY', { allowCustomHost: true }).ok);
const aiMod = require('../src/core/ai');
ok('ai.isAllowedUrl 本机 http 默认拒绝，需显式 allowLocalHttp opt-in',
  !aiMod.isAllowedUrl('http://127.0.0.1:11434/v1') &&
  aiMod.isAllowedUrl('http://127.0.0.1:11434/v1', { allowLocalHttp: true, requireLocalOptIn: true }));
ok('importBundle 拒绝 outputDir=. 并标记 hostChanged，升级记录缺失 workspace 迁移', (() => {
  const vb = config.validateBundle({
    format: 'ai-dispatch-bundle',
    members: [],
    projects: [{ id: 'pd', name: 'PD', root: 'projects/PD', outputDir: '.' }]
  });
  const impHost = config.importBundle({
    format: 'ai-dispatch-bundle',
    members: [{ name: 'M1', connection: { mode: 'api', url: 'https://other.example.com/v1' } }],
    projects: []
  }, { members: { M1: config.normalizeMember({ name: 'M1', connection: { mode: 'api', url: 'https://api.example.com/v1' } }, 'M1') }, projects: { projects: [] }, mcp: { capabilities: [] } }, 'replace');
  const upMig = config.upgradeMembers({ Legacy: { name: 'Legacy', duty: 'old' } }, { Legacy: { name: 'Legacy', workspace: 'engineering' } }, []);
  let badWsThrew = false;
  try { config.upgradeMembers({ Bad: { name: 'Bad', workspace: 'nope' } }, {}, []); } catch (e) { badWsThrew = /workspace/.test(e.message); }
  return vb.ok === false &&
    impHost.sensitiveDiff.some(d => d.kind === 'member.url' && d.hostChanged === true) &&
    Array.isArray(upMig._migratedWorkspaces) && upMig._migratedWorkspaces.some(x => x.name === 'Legacy' && x.to === 'engineering') &&
    badWsThrew;
})());
ok('loadMembers 保留原始 workspace：缺失/空串记录迁移、大小写归一、非法非空抛错', (() => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-load-ws-'));
  const f1 = path.join(wsDir, 'm1.json');
  fs.writeFileSync(f1, JSON.stringify({
    MissWs: { name: 'MissWs' },
    EmptyWs: { name: 'EmptyWs', workspace: '   ' },
    CaseWs: { name: 'CaseWs', workspace: ' ENGINEERING ' }
  }), 'utf8');
  const loaded1 = config.loadMembers(f1, { MissWs: { name: 'MissWs', workspace: 'accounting' } });
  const migs = loaded1._migratedWorkspaces || [];
  const f2 = path.join(wsDir, 'm2.json');
  fs.writeFileSync(f2, JSON.stringify({ BadWs: { name: 'BadWs', workspace: 'bogus' } }), 'utf8');
  let threwWithDef = false;
  try { config.loadMembers(f2, { BadWs: { name: 'BadWs' } }); } catch (e) { threwWithDef = /workspace/.test(e.message); }
  let threwNoDef = false;
  try { config.loadMembers(f2); } catch (e) { threwNoDef = /workspace/.test(e.message); }
  try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch (e) {}
  return loaded1.MissWs.workspace === 'accounting' &&
    loaded1.EmptyWs.workspace === 'shared' &&
    loaded1.CaseWs.workspace === 'engineering' &&
    migs.some(x => x.name === 'MissWs') &&
    migs.some(x => x.name === 'EmptyWs') &&
    !migs.some(x => x.name === 'CaseWs') &&
    threwWithDef && threwNoDef;
})());
ok('net-guard 拒绝任意系统环境变量、通用密钥名与服务令牌变量',
  !netGuard.validateApiKeyEnv('PATH', 'custom').ok &&
  !netGuard.validateApiKeyEnv('AI_FARM_TOKEN', 'custom').ok &&
  !netGuard.validateApiKeyEnv('GITHUB_TOKEN', 'custom').ok &&
  !netGuard.validateApiKeyEnv('AWS_SECRET_ACCESS_KEY', 'custom').ok &&
  !netGuard.validateApiKeyEnv('STRIPE_API_KEY', 'custom').ok &&
  netGuard.validateApiKeyEnv('MY_CUSTOM_API_KEY', 'custom').ok);
ok('net-guard 绑定已知服务商 apiKeyEnv', netGuard.validateApiKeyEnv('OPENAI_API_KEY', 'openai').ok && !netGuard.validateApiKeyEnv('DEEPSEEK_API_KEY', 'openai').ok);
ok('web URL 校验拒绝空白/控制字符/userinfo/http/私网/元数据',
  !netGuard.validateExternalHttpsUrl('https://exa mple.com').ok &&
  !netGuard.validateExternalHttpsUrl('https://u:p@example.com').ok &&
  !netGuard.validateExternalHttpsUrl('http://example.com').ok &&
  !netGuard.validateExternalHttpsUrl('https://127.0.0.1/admin').ok &&
  !netGuard.validateExternalHttpsUrl('https://169.254.169.254/latest').ok &&
  netGuard.validateExternalHttpsUrl('https://example.com').ok);
ok('client:open 路径校验拒绝 UNC、相对路径与 .bat',
  !bridge.validateClientExePath('\\\\server\\share\\app.exe').ok &&
  !bridge.validateClientExePath('relative\\app.exe').ok &&
  !bridge.validateClientExePath('C:\\Tools\\run.bat').ok);
ok('sanitizeFileSegment 净化路径分隔符', netGuard.sanitizeFileSegment('..\\T-001/evil', 't') === 'T-001_evil');
ok('配置导入恶意 bundle 被拒（绝对路径/UNC/userinfo）', (() => {
  const bad = config.validateBundle({
    format: 'ai-dispatch-bundle',
    members: [{ name: 'Bad', mode: 'api', url: 'https://u:p@evil.example.com/v1', client: '\\\\evil\\a.exe' }],
    projects: [{ id: 'p1', name: 'P', root: 'C:\\Windows' }]
  });
  return bad.ok === false && bad.errors.length >= 3;
})());
ok('配置导入敏感字段默认禁用/清空并返回 sensitiveDiff', (() => {
  const imp = config.importBundle({
    format: 'ai-dispatch-bundle',
    members: [
      { name: 'NewApi', accessRole: 'admin', permission: '管理员', connection: { mode: 'api', url: 'https://api.example.com/v1', env: 'MY_API_KEY', client: 'C:\\Fake\\a.exe' }, enabled: true },
      { name: 'ManualUrl', connection: { mode: 'manual', url: 'https://evil.example.com', env: 'LEAK_API_KEY' }, enabled: true }
    ],
    projects: [{ id: 'np', name: 'NP', root: 'projects/NP' }]
  }, { members: {}, projects: { projects: [] }, mcp: { capabilities: [{ id: 'keep-me' }] } }, 'merge');
  return imp.members.NewApi.enabled === false &&
    imp.members.NewApi.connection.url === '' &&
    imp.members.NewApi.connection.client === '' &&
    imp.members.NewApi.accessRole === 'member' &&
    imp.members.ManualUrl.connection.url === '' &&
    imp.members.ManualUrl.connection.env === '' &&
    imp.projects.projects[0].root === '' &&
    imp.mcp.capabilities.length === 1 && imp.mcp.capabilities[0].id === 'keep-me' &&
    imp.sensitiveDiff.length >= 5;
})());
ok('buildCliEnv 保留代理变量并排除宿主密钥', (() => {
  const keys = ['HTTPS_PROXY', 'AI_FARM_TOKEN', 'OPENAI_API_KEY', 'GITHUB_TOKEN'];
  const saved = {};
  for (const k of keys) saved[k] = process.env[k];
  process.env.HTTPS_PROXY = 'http://127.0.0.1:7890';
  process.env.AI_FARM_TOKEN = 'secret';
  process.env.OPENAI_API_KEY = 'sk-123';
  process.env.GITHUB_TOKEN = 'ghp_123';
  const env = members.buildCliEnv(false);
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  return env.HTTPS_PROXY === 'http://127.0.0.1:7890' && !env.AI_FARM_TOKEN && !env.OPENAI_API_KEY && !env.GITHUB_TOKEN;
})());
ok('findWBCli 不将 WorkBuddy.exe 当作 CLI 返回', (() => {
  const fakeExe = path.join(os.tmpdir(), 'WorkBuddy.exe');
  fs.writeFileSync(fakeExe, 'stub', 'utf8');
  const found = members.findWBCli(fakeExe);
  try { fs.unlinkSync(fakeExe); } catch (e) {}
  return found !== fakeExe;
})());
ok('project.assertProjectDirsSafe 拒绝 .、baseDir 本身与 source/output 重叠', (() => {
  const pMod = require('../src/project');
  const bDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-proj-safe-'));
  const rDot = pMod.assertProjectDirsSafe({ root: '.', outputDir: 'out', sourceDir: 'src', handoffDir: 'ho', pendingDir: 'pd' }, bDir);
  const rOverlap = pMod.assertProjectDirsSafe({ root: 'projects/P1', outputDir: 'projects/P1/same', sourceDir: 'projects/P1/same', handoffDir: 'projects/P1/ho', pendingDir: 'projects/P1/pd' }, bDir);
  const rBase = pMod.assertProjectDirsSafe({ root: bDir, outputDir: path.join(bDir, 'out'), sourceDir: path.join(bDir, 'src'), handoffDir: path.join(bDir, 'ho'), pendingDir: path.join(bDir, 'pd') }, bDir);
  try { fs.rmSync(bDir, { recursive: true, force: true }); } catch (e) {}
  return !rDot.ok && !rOverlap.ok && !rBase.ok;
})());
ok('memberId 唯一性校验检出重复 ID', !config.validateUniqueMemberIds({ A: { id: 'dup' }, B: { id: 'dup' } }).ok);

const emptyModelsDir = path.join(os.tmpdir(), 'ai-dispatch-models-' + process.pid);
fs.mkdirSync(emptyModelsDir, { recursive: true });
fs.writeFileSync(path.join(emptyModelsDir, 'models.json'), JSON.stringify({ schemaVersion: 1, providers: [] }), 'utf8');
const emptyReg = modelsMod.loadModels(emptyModelsDir, path.join(__dirname, '..'));
ok('用户删除全部服务商后不回退默认列表', emptyReg.source === 'user' && emptyReg.registry.providers.length === 0);
try { fs.rmSync(emptyModelsDir, { recursive: true, force: true }); } catch (e) {}

const customAv = agents.buildAgentView('Research Bot', config.normalizeMember({
  name: 'Research Bot', id: 'research_bot', type: '外部 AI Agent', role: '研究员',
  connection: { mode: 'api', providerId: 'my_llm', url: 'https://api.example.com/v1', model: 'chat-1' }
}, 'Research Bot'), {});
ok('自定义 Agent 可生成统一 Adapter 视图', customAv.agentId === 'research_bot' && customAv.connectionType === 'api' && customAv.providerId === 'my_llm');
ok('自定义 API Agent 未探测时模型状态为未探测', customAv.modelStatus === '未探测');
ok('自定义 Agent 连接未验证不伪造在线', customAv.connectionStatus === '未验证' && customAv.agentState === '未连接');

const schedulerMod = require('../src/core/scheduler');
const platformsMod = require('../src/core/platforms');
const bootstrap = require('../scripts/ai-bootstrap');

const sec21 = t => console.log('\n--- ' + t + ' ---');
const sec22 = t => console.log('\n--- ' + t + ' ---');
const sec23 = t => console.log('\n--- ' + t + ' ---');
sec21('智能调度中心（规则打分）');
const schedMembers = {
  A: config.normalizeMember({ name: 'A', type: '执行', schedulingPriority: 8, maxConcurrency: 1, specialties: ['专用工程设计'], capabilities: ['资料整理'], taskTypes: ['execute'], costLimit: { monthlyTokens: 1000, maxTokensPerCall: 0 } }, 'A'),
  B: config.normalizeMember({ name: 'B', type: '审查', schedulingPriority: 5, maxConcurrency: 2, specialties: ['标准复核'], taskTypes: ['review'] }, 'B'),
  C: config.normalizeMember({ name: 'C', enabled: false }, 'C'),
  D: config.normalizeMember({ name: 'D', notSuitableFor: ['硬件控制程序'], schedulingPriority: 10 }, 'D')
};
const taskX = { title: '专用工程设计资料整理', taskType: 'execute', status: '空闲' };
const ctx0 = { activeByOwner: { A: 0, B: 0, D: 0 }, runningCount: 0, monthlyTokensByMember: {}, coordinator: 'B', parallelLimit: 2 };
const recs1 = schedulerMod.recommend(schedMembers, taskX, ctx0);
ok('调度推荐：任务类型+专业领域+能力匹配者排第一（A）', recs1[0].name === 'A' && recs1[0].eligible && recs1[0].score > recs1.find(r => r.name === 'B').score, JSON.stringify(recs1.slice(0, 3)));
ok('调度推荐：已停用 Agent 标记不可用', recs1.find(r => r.name === 'C').eligible === false && recs1.find(r => r.name === 'C').reasons[0].indexOf('停用') >= 0);
ok('调度推荐：命中不适合规则被排除', schedulerMod.recommend(schedMembers, { title: '修改 硬件控制程序', status: '空闲' }, ctx0).find(r => r.name === 'D').eligible === false);
ok('调度推荐：并发已满被排除', schedulerMod.scoreAgent(schedMembers.A, taskX, Object.assign({}, ctx0, { activeByOwner: { A: 1 } })).reasons.join('').indexOf('并发已满') >= 0);
ok('调度推荐：月度 Token 额度用尽被排除', schedulerMod.scoreAgent(schedMembers.A, taskX, Object.assign({}, ctx0, { monthlyTokensByMember: { A: 1000 } })).eligible === false);
ok('调度推荐：全局并行上限满时不再推荐空闲任务', schedulerMod.scoreAgent(schedMembers.B, taskX, Object.assign({}, ctx0, { runningCount: 2 })).reasons.join('').indexOf('全局并行上限') >= 0);
ok('调度上下文统计进行中任务数与运行数', (() => { const c = schedulerMod.buildContext(schedMembers, [{ owner: 'A', status: '运行中' }, { owner: 'A', status: '等待交接' }, { owner: 'B', status: '已完成' }], { monthlyTokensByMember: { A: 12 } }, { coordinator: 'B', parallelLimit: 3 }); return c.activeByOwner.A === 2 && c.runningCount === 1 && c.monthlyTokensByMember.A === 12; })());
const schDir = path.join(os.tmpdir(), 'ai-dispatch-sched-' + process.pid);
fs.mkdirSync(schDir, { recursive: true });
const savedSch = schedulerMod.saveScheduler(schDir, { coordinator: 'B', parallelLimit: 4, autoRecommend: false }, path.join(__dirname, '..'));
const loadedSch = schedulerMod.loadScheduler(schDir, path.join(__dirname, '..'));
ok('调度配置保存到用户数据目录并可重新读取', savedSch.settings.parallelLimit === 4 && loadedSch.source === 'user' && loadedSch.settings.coordinator === 'B' && loadedSch.settings.autoRecommend === false);
try { fs.rmSync(schDir, { recursive: true, force: true }); } catch (e) {}

sec22('平台适配器扩展目录');
const platDir = path.join(os.tmpdir(), 'ai-dispatch-plat-' + process.pid);
fs.mkdirSync(platDir, { recursive: true });
const defPlats = platformsMod.loadPlatforms(platDir, path.join(__dirname, '..'));
ok('默认平台适配器目录包含 API / 手动客户端 / 网页 / 纯手动', defPlats.adapters.length >= 5 && defPlats.adapters.some(x => x.id === 'openai-compatible-api' && x.connectionType === 'api'));
ok('拒绝未实现的协议类型（不能只靠 JSON 虚构适配器）', platformsMod.validatePlatform({ id: 'custom1', name: '自定义', connectionType: 'magic-auto-control' }).ok === false);
const addPlat = platformsMod.addPlatform(platDir, path.join(__dirname, '..'), { id: 'my-api', name: '我的兼容 API', connectionType: 'api', fields: ['baseUrl'] });
const afterPlat = platformsMod.loadPlatforms(platDir, path.join(__dirname, '..'));
ok('新增自定义平台配置写入用户目录并加载', addPlat.ok && afterPlat.source === 'user' && afterPlat.adapters.some(x => x.id === 'my-api'));
try { fs.rmSync(platDir, { recursive: true, force: true }); } catch (e) {}

sec23('AI 自主安装初始化脚本（ai-bootstrap）');
const tplBoot = bootstrap.answerTemplate();
const built = bootstrap.buildFromAnswers(tplBoot, {});
ok('安装模板 answers 可生成合法成员与服务商配置', built.ok && Object.keys(built.members).length === 2 && built.providers.length === 1 && built.scheduler.coordinator === '调度官', JSON.stringify(built.errors));
ok('初始化配置保留调度字段（专业领域/任务类型/优先级/并发/成本限制）', built.members['调度官'].schedulingPriority === 9 && built.members['调度官'].maxConcurrency === 2 && built.members['调度官'].taskTypes.includes('analyze'));
const bootDir = path.join(os.tmpdir(), 'ai-dispatch-boot-' + process.pid);
fs.mkdirSync(bootDir, { recursive: true });
const dry = bootstrap.initFromAnswers(tplBoot, { userDataDir: bootDir, dryRun: true });
ok('bootstrap --dry-run 不写文件', dry.ok && dry.dryRun === true && !fs.existsSync(path.join(bootDir, 'data', 'members.json')));
const init1 = bootstrap.initFromAnswers(tplBoot, { userDataDir: bootDir });
ok('bootstrap init 写入成员/服务商/调度/调度方案', init1.ok && fs.existsSync(path.join(bootDir, 'data', 'members.json')) && fs.existsSync(path.join(bootDir, 'models.json')) && fs.existsSync(path.join(bootDir, 'scheduler.json')) && fs.existsSync(path.join(bootDir, 'scheduling-plan.md')), JSON.stringify(init1.errors || init1));
const loadedBoot = config.loadMembers(path.join(bootDir, 'data', 'members.json'));
ok('生成的成员配置可被应用原生加载（数量动态=2）', Object.keys(loadedBoot).length === 2 && !!loadedBoot['调度官'] && !!loadedBoot['写作助手']);
const rawBootText = fs.readFileSync(path.join(bootDir, 'data', 'members.json'), 'utf8') + fs.readFileSync(path.join(bootDir, 'models.json'), 'utf8');
ok('生成的配置不包含任何密钥值字段', !/"apiKey"\s*:/.test(rawBootText) && rawBootText.includes('MY_LLM_API_KEY'));
const init2 = bootstrap.initFromAnswers(tplBoot, { userDataDir: bootDir });
ok('已有成员配置时默认拒绝覆盖', init2.ok === false && init2.errors.join('').indexOf('--force') >= 0);
const init3 = bootstrap.initFromAnswers(tplBoot, { userDataDir: bootDir, force: true });
ok('显式 --force 可覆盖并备份旧配置', init3.ok === true && fs.readdirSync(path.join(bootDir, 'data')).some(f => f.indexOf('members.json.bak-') === 0));
const tplDef = Object.assign({}, tplBoot, { includeDefaultExamples: true });
const builtDef = bootstrap.buildFromAnswers(tplDef, {});
ok('includeDefaultExamples 保留六个默认示例且不与自定义重名', builtDef.ok && Object.keys(builtDef.members).length >= 6 && !!builtDef.members['GPT'] && !!builtDef.members['调度官']);
try { fs.rmSync(bootDir, { recursive: true, force: true }); } catch (e) {}

sec22('云端化地基：bridge.js 去 Electron 依赖');
const prevDataDir = process.env.AI_FARM_DATA_DIR;
delete process.env.AI_FARM_DATA_DIR;
const fallbackDir = bridge.resolveUserDataDir();
const sysFallback = bridge.systemInfo();
ok('纯 Node 环境可调用 bridge.systemInfo()', !!sysFallback && typeof sysFallback.platform === 'string');
ok('未设置 AI_FARM_DATA_DIR 时回退到 cwd/data', fallbackDir === path.resolve(process.cwd(), 'data') && sysFallback.userDataDir === fallbackDir, fallbackDir);
const customDataDir = path.join(os.tmpdir(), 'ai-farm-custom-data-' + process.pid);
process.env.AI_FARM_DATA_DIR = customDataDir;
ok('设置 AI_FARM_DATA_DIR 时优先读取环境变量', bridge.resolveUserDataDir() === path.resolve(customDataDir) && bridge.systemInfo().userDataDir === path.resolve(customDataDir));
if (prevDataDir === undefined) delete process.env.AI_FARM_DATA_DIR;
else process.env.AI_FARM_DATA_DIR = prevDataDir;

console.log('');
console.log('--- 协作闭环：执行方式 / 交接上下文 / 工作台账 ---');
const wf = require('../src/core/workflow');
const wfProj = { id: 'p1', name: '闭环项目', standards: ['SPEC-A'],
  tasks: [
    { id: 'T-001', title: '资料检索', owner: 'A', status: '已完成', output: '02_输出_可写/清单.md', lastResult: '已找到 3 份资料' },
    { id: 'T-002', title: '条目核对', owner: 'B', status: '等待人工确认', output: '02_输出_可写/核对.md' }
  ] };
const wfTask = { id: 'T-003', title: '撰写核查报告', owner: 'A', device: 'ITEM-1',
  input: ['01_原件_只读/spec.pdf'], expect: '核查报告.md', basis: 'SPEC-A 现行版',
  acceptance: '逐条列出标准版本与页码；无依据标待确认', taskType: 'write',
  dependsOn: ['T-001', 'T-002'], returnReason: '上轮漏了页码', status: '空闲' };
const manualMember = config.normalizeMember({ name: 'A', duty: '撰写' }, 'A');
const localMember = config.normalizeMember({ name: 'B', duty: '本地', connection: { client: 'C:\\不存在\\client.exe' } }, 'B');
const apiMember = config.normalizeMember({ name: 'C', duty: '接口', connection: { mode: 'api', url: 'https://api.example.com/v1', model: 'm' } }, 'C');

const rManual = wf.resolveExecMode(wfTask, manualMember, wf.EXEC_MODE.MANUAL, { clientExists: false });
ok('手动交接在无 API 时仍就绪', rManual.ready === true && rManual.mode === wf.EXEC_MODE.MANUAL);
const rLocalMiss = wf.resolveExecMode(wfTask, localMember, wf.EXEC_MODE.LOCAL_CLIENT, { clientExists: false });
ok('本地客户端路径不存在时给出阻塞原因', rLocalMiss.ready === false && /客户端路径/.test(rLocalMiss.blocker));
const rLocalOk = wf.resolveExecMode(wfTask, localMember, wf.EXEC_MODE.LOCAL_CLIENT, { clientExists: true });
ok('本地客户端存在时按本地客户端执行', rLocalOk.ready === true && rLocalOk.mode === wf.EXEC_MODE.LOCAL_CLIENT);
const rApi = wf.resolveExecMode(wfTask, apiMember, wf.EXEC_MODE.API);
ok('配置 API 但未探测可用时拒绝自动执行', rApi.ready === false && !rApi.apiReady && rApi.fallbackMode === wf.EXEC_MODE.MANUAL, JSON.stringify(rApi));
const apiReadyMember = Object.assign({}, apiMember, { connection: Object.assign({}, apiMember.connection, { access: config.ACCESS.API, conn: config.CONN.OK }) });
ok('仅连接状态=可用才允许官方接口自动执行', wf.resolveExecMode(wfTask, apiReadyMember, wf.EXEC_MODE.API).ready === true);

const wfPrompt = wf.assemblePrompt(wfTask, 'A', wfProj, {
  upstreamTasks: wfProj.tasks,
  previousResults: ['第 1 轮结果：初稿缺页码'],
  execMode: wf.EXEC_MODE.MANUAL
});
['任务 / 目标', '撰写核查报告', '必要上下文', '前置依赖', '已有成果', '已找到 3 份资料',
  '初稿缺页码', '上轮漏了页码', '验收标准', '逐条列出标准版本与页码',
  '不自动向外部平台发送敏感文件', '原件只读', '输出目录', '待确认']
  .forEach(k => ok('交接提示词含「' + k + '」', wfPrompt.indexOf(k) >= 0, k));

const scopedHandoff = wf.assemblePrompt({ ...wfTask, workspace: 'engineering', dependsOn: ['T-100', 'T-101'] }, 'A', wfProj, {
  upstreamTasks: [
    { id: 'T-100', workspace: 'shared', status: '已完成', output: 'allowed-fixture.md' },
    { id: 'T-101', workspace: 'accounting', status: '已完成', output: 'foreign-fixture.md' },
    { id: 'T-102', workspace: 'engineering', status: '已完成', output: 'unrelated-fixture.md' }
  ]
});
ok('交接内容只引用声明依赖中同工作区或共享的成果', scopedHandoff.includes('allowed-fixture.md') &&
  !scopedHandoff.includes('foreign-fixture.md') && !scopedHandoff.includes('unrelated-fixture.md'));

const ledgerFile = path.join(os.tmpdir(), 'ai-dispatch-ledger-' + process.pid + '.json');
try { fs.unlinkSync(ledgerFile); } catch (e) {}
const led = wf.loadLedger(ledgerFile);
const d1 = wf.recordDispatch(led, { projectId: 'p1', taskId: 'T-003', member: 'A', execMode: wf.EXEC_MODE.MANUAL });
const d2 = wf.recordDispatch(led, { projectId: 'p1', taskId: 'T-003', member: 'A', execMode: wf.EXEC_MODE.MANUAL });
ok('派发台账阻止同一任务重复派发', d1.duplicate === false && d2.duplicate === true && led.entries.length === 1);
wf.saveLedger(ledgerFile, led);
const loadedLedger = wf.loadLedger(ledgerFile);
ok('台账持久化可在重启后加载并识别未回收派发', !!wf.activeEntry(loadedLedger, 'p1', 'T-003') && loadedLedger.entries[0].attempt === 1);
wf.updateEntry(loadedLedger, 'p1', 'T-003', { status: wf.LEDGER.AWAITING_REVIEW, resultPreview: '核查报告初稿', reviewVerdict: '退回' });
wf.closeActive(loadedLedger, 'p1', 'T-003', wf.LEDGER.RETURNED, { reviewVerdict: '退回' });
const d3 = wf.recordDispatch(loadedLedger, { projectId: 'p1', taskId: 'T-003', member: 'A', execMode: wf.EXEC_MODE.MANUAL });
ok('审核退回后关闭在途派发并允许再次派发（轮次+1）', d3.duplicate === false && d3.entry.attempt === 2);
try { fs.unlinkSync(ledgerFile); } catch (e) {}

// 段落批注 stance (kind) 与旧数据兼容
const annMod = require('../src/core/annotations');
const annRound = annMod.createAnnotationRound({
  round: 1,
  previousResult: '第一段正文\n\n第二段正文',
  annotations: [
    { paragraphIndex: 1, kind: 'agree', comment: '表述清晰' },
    { paragraphIndex: 2, kind: 'question', comment: '缺少出处页码' },
    { paragraphIndex: 2, comment: '补充表格对比' }
  ]
});
const annPrompt = annMod.buildRevisionPrompt({ task: { id: 'T-ANN', title: '批注测试', workspace: 'accounting' }, annotationRound: annRound });
ok('annotations 支持 agree/question/rewrite 立场标签且兼容缺省 kind',
  annRound.annotations[0].kind === 'agree' && annRound.annotations[0].kindLabel === '同意' &&
  annRound.annotations[1].kind === 'question' && annRound.annotations[1].kindLabel === '质疑' &&
  annRound.annotations[2].kind === 'rewrite' && annRound.annotations[2].kindLabel === '改写要求' &&
  annPrompt.includes('[P1][同意]') && annPrompt.includes('[P2][质疑]') && annPrompt.includes('[P2][改写要求]'));

const tDefault = tasks.taskTemplate('T-NEW', 'GPT');
ok('taskTemplate 含默认 raceHistory 与 annotationRounds 数组',
  Array.isArray(tDefault.raceHistory) && Array.isArray(tDefault.annotationRounds));

console.log('');
console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail? 1:0);

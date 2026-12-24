// AI Farm · 双成员工作区隔离与内置模板单元测试
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const config = require('../src/core/config');
const membersMod = require('../src/core/members');
const tasksMod = require('../src/core/tasks');
const workspaces = require('../src/core/workspaces');
const templates = require('../src/core/templates');
const { createCloudServer } = require('../src/server/server');
const { MonitorStore } = require('../src/monitor/store');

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

function getJson(url, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: 'GET',
      headers: headers || {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  console.log('--- 1. 成员角色与工作区字段兼容 ---');
  const legacy = config.normalizeMember({ name: '旧成员', role: '技术审查', duty: '审查' }, '旧成员');
  ok('旧成员缺省 accessRole=member, workspace=shared（fail-closed）', legacy.accessRole === 'member' && legacy.workspace === 'shared');
  ok('不破坏原有中文 role 字段', legacy.role === '技术审查');

  const wife = config.normalizeMember({ name: '会计成员', role: '财务核对', accessRole: 'member', workspace: 'accounting' }, '会计成员');
  const flatWife = config.denormalizeMember(wife);
  const backWife = config.normalizeMember(flatWife, '会计成员');
  ok('accessRole/workspace 扁平往返不丢失', backWife.accessRole === 'member' && backWife.workspace === 'accounting');

  const viewWife = membersMod.memberView('会计成员', wife);
  ok('memberView 暴露 accessRole/workspace', viewWife.accessRole === 'member' && viewWife.workspace === 'accounting');

  const up = config.upgradeMembers({ 旧成员: { name: '旧成员', duty: '审查' } }, { 旧成员: { name: '旧成员', accessRole: 'member', workspace: 'engineering' } });
  ok('upgradeMembers 保留/补全 accessRole 与 workspace', !!up['旧成员'].accessRole && !!up['旧成员'].workspace);

  const taskTpl = tasksMod.taskTemplate('T-001', '会计成员');
  ok('任务模板默认 workspace=shared 且含 templateId', taskTpl.workspace === 'shared' && 'templateId' in taskTpl);

  console.log('\n--- 2. 工作区权限隔离矩阵 ---');
  const tasks = [
    { id: '1', title: '工程任务', workspace: 'engineering' },
    { id: '2', title: '会计任务', workspace: 'accounting' },
    { id: '3', title: '共享任务', workspace: 'shared' }
  ];
  const admin = { accessRole: 'admin', workspace: 'engineering' };
  const engMember = { accessRole: 'member', workspace: 'engineering' };
  const accMember = { accessRole: 'member', workspace: 'accounting' };
  const sharedMember = { accessRole: 'member', workspace: 'shared' };

  ok('admin 可见全部三个工作区', workspaces.filterTasksForMember(tasks, admin).map(t => t.id).join(',') === '1,2,3');
  ok('engineering member 看不到 accounting', workspaces.filterTasksForMember(tasks, engMember).map(t => t.id).join(',') === '1,3');
  ok('accounting member 看不到 engineering', workspaces.filterTasksForMember(tasks, accMember).map(t => t.id).join(',') === '2,3');
  ok('shared member 仅可见 shared', workspaces.filterTasksForMember(tasks, sharedMember).map(t => t.id).join(',') === '3');

  console.log('\n--- 3. 云端队列 API 按成员权限过滤 ---');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-ws-test-'));
  const crypto = require('crypto');
  const admTok = 'adm-' + crypto.randomBytes(18).toString('hex');
  const engTok = 'eng-' + crypto.randomBytes(18).toString('hex');
  const accTok = 'acc-' + crypto.randomBytes(18).toString('hex');
  const memberTokens = {};
  memberTokens[engTok] = { memberId: 'husband', accessRole: 'member', workspace: 'engineering' };
  memberTokens[accTok] = { memberId: 'wife', accessRole: 'member', workspace: 'accounting' };
  let srv = null;
  try {
    srv = await createCloudServer({ token: admTok, memberTokens, dataDir: tmpDir, host: '127.0.0.1', port: 0, sweepMs: 60000 });
    srv.queue.create({ title: '工程队列任务', workspace: 'engineering' });
    srv.queue.create({ title: '会计队列任务', workspace: 'accounting' });
    srv.queue.create({ title: '共享队列任务', workspace: 'shared' });

    const rAdmin = await getJson(srv.url + '/api/tasks', { Authorization: 'Bearer ' + admTok });
    const rEng = await getJson(srv.url + '/api/tasks', { Authorization: 'Bearer ' + engTok });
    const rAcc = await getJson(srv.url + '/api/tasks', { Authorization: 'Bearer ' + accTok });
    ok('队列 API: admin 看 3 条', rAdmin.status === 200 && rAdmin.json.tasks.length === 3);
    ok('队列 API: engineering member 看 2 条且无 accounting', rEng.json.tasks.length === 2 && !rEng.json.tasks.some(t => t.workspace === 'accounting'));
    ok('队列 API: accounting member 看 2 条且无 engineering', rAcc.json.tasks.length === 2 && !rAcc.json.tasks.some(t => t.workspace === 'engineering'));

    // fail-closed: 空 viewer 仅允许 shared；非法 workspace 返回 null
    ok('allowedWorkspacesFor(null) 仅返回 shared', workspaces.allowedWorkspacesFor(null).join(',') === 'shared');
    ok('normalizeAccessRole 空值返回 member', workspaces.normalizeAccessRole('') === 'member');
    ok('parseWorkspaceStrict 非法值返回 null', workspaces.parseWorkspaceStrict('invalid-ws') === null);

    console.log('\n--- 4. MonitorStore 按成员权限过滤 ---');
    const dataDir = path.join(tmpDir, 'mon', 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'members.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(dataDir, 'history.json'), '[]', 'utf8');
    fs.writeFileSync(path.join(dataDir, 'projects.json'), JSON.stringify({
      projects: [{
        id: 'p1', name: 'P1', tasks: [
          { id: 'T-1', title: 'BOM', workspace: 'engineering', status: '空闲' },
          { id: 'T-2', title: '报销', workspace: 'accounting', status: '空闲' },
          { id: 'T-3', title: '公告', workspace: 'shared', status: '空闲' }
        ]
      }]
    }), 'utf8');
    const store = new MonitorStore({ userDataDir: path.join(tmpDir, 'mon'), dataDir, processCheck: false });
    const mEng = await store.tasks({ viewerRole: 'member', viewerWorkspace: 'engineering' });
    const mAcc = await store.tasks({ viewerRole: 'member', viewerWorkspace: 'accounting' });
    ok('MonitorStore: engineering member 看不到 accounting', mEng.items.length === 2 && !mEng.items.some(t => t.workspace === 'accounting'));
    ok('MonitorStore: accounting member 看不到 engineering', mAcc.items.length === 2 && !mAcc.items.some(t => t.workspace === 'engineering'));
  } finally {
    if (srv) await srv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log('\n--- 5. 内置工程与会计模板及硬性约束 ---');
  ok('内置模板共 4 个', templates.TEMPLATES.length === 4);
  const na = templates.getTemplate('na-cert-21');
  ok('北美认证清单含 21 项且属 engineering', !!na && na.items.length === 21 && na.workspace === 'engineering');
  const bom = templates.getTemplate('bom-cert-check');
  ok('BOM 证书核对模板存在且属 engineering', !!bom && bom.workspace === 'engineering');
  const mp = templates.getTemplate('monthly-accounting-pack');
  ok('月度会计任务包含 4 模块（报表/核对/凭证/费用对比）',
    !!mp && mp.workspace === 'accounting' && mp.modules.map(m => m.title).join(',') === '报表,核对,凭证,费用对比');
  const ea = templates.getTemplate('expense-audit-four-checks');
  ok('报销审核四查含 4 检查项并输出异常清单',
    !!ea && ea.workspace === 'accounting' &&
    ea.checks.map(c => c.title).join(',') === '票据完整性,金额正确性,重复报销,审批链完整性' &&
    /异常清单/.test(ea.outputFormat));

  ok('会计硬性规则被 Object.freeze 保护', Object.isFrozen(templates.ACCOUNTING_GUARDRAILS) && templates.ACCOUNTING_GUARDRAILS.length === 3);

  const mpPrompt = templates.buildTemplatePrompt('monthly-accounting-pack', { title: '2026-12 月结' });
  const eaPrompt = templates.buildTemplatePrompt('expense-audit-four-checks', { title: '12月报销审核' });
  const requiredRules = [
    '数字必须可追溯到原始文件位置',
    'AI 只出初稿和异常清单，不做最终入账决定',
    '异常不自动修正'
  ];
  for (const rule of requiredRules) {
    ok(`月度会计提示词包含硬性规则: ${rule}`, mpPrompt.includes(rule));
    ok(`报销审核提示词包含硬性规则: ${rule}`, eaPrompt.includes(rule));
  }

  ok('engineering 成员仅看到工程模板', templates.listTemplates(engMember).every(t => t.workspace === 'engineering'));
  ok('accounting 成员仅看到会计模板', templates.listTemplates(accMember).every(t => t.workspace === 'accounting'));
  ok('admin 可见全部 4 个模板', templates.listTemplates(admin).length === 4);
  ok('无 viewer 调用 listTemplates fail-closed（不返回工程/会计私有模板）', templates.listTemplates(null).length === 0);
  let tplBlocked = false;
  try { templates.buildTemplatePrompt('expense-audit-four-checks', {}, engMember); } catch (e) { tplBlocked = e.status === 403; }
  ok('跨工作区 buildTemplatePrompt 被拒绝（403）', tplBlocked);

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('workspaces.test.js 执行异常:', err);
  process.exit(1);
});

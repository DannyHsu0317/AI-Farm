// AI Farm · 安装访谈 profile 与本地专属模板合并测试
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const bootstrap = require('../scripts/ai-bootstrap');
const templatesMod = require('../src/core/templates');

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

function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-onboarding-test-'));
  try {
    console.log('--- 1. answers.profile 生成（多人隔离 + 高敏感隐私模式）---');
    const answersHigh = {
      mode: 'dev',
      profile: {
        occupation: '项目管理',
        primaryWork: '进度跟踪与文档复核',
        topRepetitiveTasks: ['周报汇总', '资料齐套核对', '会议纪要整理'],
        teamSize: 2,
        isolationNeeded: true,
        existingSubscriptions: ['demo-plan'],
        budgetLevel: 'low',
        dataSensitivity: 'high',
        devices: ['windows-desktop'],
        needMobileMonitor: true,
        needCloudQueue: true
      }
    };
    const dry = bootstrap.initFromAnswers(answersHigh, { userDataDir: tmpDir, dryRun: true });
    ok('dry-run 返回 profilePlan 且不写盘',
      dry.ok && dry.dryRun === true && !!dry.profilePlan && !fs.existsSync(path.join(tmpDir, 'data', 'members.json')));
    ok('高敏感模式自动开启隐私模式（纯本地、监控 127.0.0.1、禁用云端队列推荐）',
      dry.profilePlan.privacyMode === true &&
      dry.profilePlan.monitorBind === '127.0.0.1' &&
      dry.profilePlan.cloudQueueRecommended === false &&
      dry.profilePlan.needCloudQueue === false);
    ok('多人隔离生成多工作区与 admin/member 角色',
      dry.profilePlan.workspaces.includes('engineering') &&
      dry.profilePlan.workspaces.includes('accounting') &&
      Object.values(dry.members).some(m => m.accessRole === 'admin') &&
      Object.values(dry.members).some(m => m.accessRole === 'member'));
    ok('生成 cheap/main/review 三档建议与 3 个本地模板',
      !!dry.profilePlan.tierRecommendations.cheap &&
      !!dry.profilePlan.tierRecommendations.main &&
      !!dry.profilePlan.tierRecommendations.review &&
      dry.profilePlan.localTemplates.length === 3);

    const written = bootstrap.initFromAnswers(answersHigh, { userDataDir: tmpDir });
    const tplFile = path.join(tmpDir, templatesMod.LOCAL_TEMPLATES_FILE);
    ok('init 写入 templates.local.json 到用户数据目录',
      written.ok && fs.existsSync(tplFile) && written.localTemplateCount === 3);

    console.log('\n--- 2. 本地模板合并与优先级 ---');
    const merged = templatesMod.listTemplates(null, { userDataDir: tmpDir });
    ok('合并内置模板与本地模板（数量大于内置）',
      merged.length === templatesMod.TEMPLATES.length + 3);
    const localPrompt = templatesMod.buildTemplatePrompt('local-task-1', { title: '测试' }, { userDataDir: tmpDir });
    ok('本地模板提示词包含自定义护栏规则',
      localPrompt.includes('护栏规则') && localPrompt.includes('所有关键数据必须可追溯到原始文件位置'));

    // 同 ID 本地模板覆盖内置模板
    const overrideId = templatesMod.TEMPLATES[0].id;
    const localData = JSON.parse(fs.readFileSync(tplFile, 'utf8'));
    localData.templates.push({
      id: overrideId,
      name: '本地覆盖模板',
      workspace: 'shared',
      defaultTier: 'cheap',
      description: '验证同 id 本地优先',
      guardrails: ['本地自定义护栏']
    });
    fs.writeFileSync(tplFile, JSON.stringify(localData, null, 2), 'utf8');
    const overTpl = templatesMod.getTemplate(overrideId, { userDataDir: tmpDir });
    ok('同 id 时本地模板优先覆盖内置模板', !!overTpl && overTpl.name === '本地覆盖模板' && overTpl.source === 'local');

    console.log('\n--- 3. 已有配置保护与 --force 自动备份 ---');
    const refuse = bootstrap.initFromAnswers(answersHigh, { userDataDir: tmpDir });
    ok('已有配置默认拒绝覆盖', refuse.ok === false && refuse.errors.join('').includes('--force'));
    const forced = bootstrap.initFromAnswers(answersHigh, { userDataDir: tmpDir, force: true });
    ok('--force 允许覆盖并自动备份 members.json 与 templates.local.json',
      forced.ok === true &&
      fs.readdirSync(path.join(tmpDir, 'data')).some(f => f.startsWith('members.json.bak-')) &&
      fs.readdirSync(tmpDir).some(f => f.startsWith('templates.local.json.bak-')));

    console.log('\n--- 4. 跳过职业生成通用配置 ---');
    const skipDir = path.join(tmpDir, 'skip-occ');
    fs.mkdirSync(skipDir, { recursive: true });
    const skipRes = bootstrap.initFromAnswers({
      profile: {
        occupation: '',
        topRepetitiveTasks: ['通用整理任务'],
        teamSize: 1,
        dataSensitivity: 'low'
      }
    }, { userDataDir: skipDir, dryRun: true });
    ok('跳过职业时正常生成通用配置',
      skipRes.ok &&
      skipRes.profilePlan.skippedOccupation === true &&
      skipRes.profilePlan.occupation === '通用' &&
      skipRes.profilePlan.workspaces.join(',') === 'shared');

    console.log('\n--- 5. 拒绝在 profile 中填入密钥值 ---');
    const secretRes = bootstrap.buildFromAnswers({
      profile: {
        occupation: '通用',
        existingSubscriptions: ['sk-test1234567890abcdef']
      }
    });
    ok('profile 含疑似密钥值时直接拒绝', secretRes.ok === false);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();

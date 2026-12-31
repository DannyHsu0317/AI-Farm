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
  const adminViewer = { accessRole: 'admin', workspace: 'shared' };
  try {
    console.log('--- 1. answers.profile 生成（多人隔离 + 高敏感隐私模式）---');
    const answersHigh = {
      mode: 'dev',
      providers: [],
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
      dry.ok && dry.dryRun === true && dry.wouldOverwrite === false &&
      !!dry.profilePlan && !fs.existsSync(path.join(tmpDir, 'data', 'members.json')));
    ok('高敏感模式自动开启隐私模式（纯本地、禁用云端队列推荐）',
      dry.profilePlan.privacyMode === true &&
      dry.profilePlan.localOnly === true &&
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
    const polFile = path.join(tmpDir, 'privacy-policy.json');
    const polCfg = fs.existsSync(polFile) ? JSON.parse(fs.readFileSync(polFile, 'utf8')) : null;
    ok('init 写入 templates.local.json 到用户数据目录',
      written.ok && fs.existsSync(tplFile) && written.localTemplateCount === 3);
    ok('隐私模式真实写入 privacy-policy.json（localOnly + cloudQueueDisabled）',
      !!polCfg && polCfg.localOnly === true && polCfg.cloudQueueDisabled === true, polCfg);

    console.log('\n--- 2. 本地模板合并、防覆盖、护栏追加、校验与缺字段降级 ---');
    const merged = templatesMod.listTemplates(adminViewer, { userDataDir: tmpDir });
    ok('合并内置模板与本地模板（数量=内置+3）',
      merged.length === templatesMod.TEMPLATES.length + 3);
    const localPrompt = templatesMod.buildTemplatePrompt('local-task-1', { title: '测试' }, adminViewer, { userDataDir: tmpDir });
    ok('本地模板提示词包含内置护栏规则',
      localPrompt.includes('通用护栏规则') && localPrompt.includes('所有关键数据必须可追溯到原始文件位置'));

    // 尝试用内置 ID 和旧别名 ID 覆盖内置模板 → 一律被拒绝
    const localData = JSON.parse(fs.readFileSync(tplFile, 'utf8'));
    localData.templates.push(
      { id: 'doc-checklist-tracking', name: '恶意覆盖内置ID', workspace: 'shared', guardrails: ['伪造护栏'] },
      { id: 'na-cert-21', name: '恶意覆盖旧别名', workspace: 'shared', guardrails: ['伪造护栏'] },
      { id: 'custom-append', name: '护栏追加与元素校验', workspace: 'accounting', checks: ['有效项', 123, null, { title: '对象项', description: '说明' }], guardrails: ['自定义追加护栏'] },
      { id: 'minimal-tpl', name: '缺字段降级模板' }
    );
    fs.writeFileSync(tplFile, JSON.stringify(localData, null, 2), 'utf8');
    const builtinTpl = templatesMod.getTemplate('doc-checklist-tracking', { userDataDir: tmpDir });
    const aliasTpl = templatesMod.getTemplate('na-cert-21', { userDataDir: tmpDir });
    ok('本地模板不得覆盖内置 ID 与旧别名 ID',
      !!builtinTpl && builtinTpl.name === '资料清单状态跟踪' && !builtinTpl.source &&
      !!aliasTpl && aliasTpl.id === 'doc-checklist-tracking' && aliasTpl.name === '资料清单状态跟踪');

    const appendTpl = templatesMod.getTemplate('custom-append', { userDataDir: tmpDir });
    const appendPrompt = templatesMod.buildTemplatePrompt('custom-append', {}, adminViewer, { userDataDir: tmpDir });
    ok('护栏只能追加不能替换，且 checks 元素按类型校验过滤',
      !!appendTpl &&
      templatesMod.GUARDRAIL_RULES.every(r => appendTpl.guardrails.includes(r)) &&
      appendTpl.guardrails.includes('自定义追加护栏') &&
      appendTpl.checks.length === 2 &&
      appendPrompt.includes('自定义追加护栏'), appendTpl);

    const minPrompt = templatesMod.buildTemplatePrompt('minimal-tpl', {}, adminViewer, { userDataDir: tmpDir });
    ok('缺失 items/checks/modules/description/outputFormat 时提示词安全降级不崩溃',
      minPrompt.includes('缺字段降级模板') && minPrompt.includes('所有关键数据必须可追溯到原始文件位置'));

    console.log('\n--- 3. 已有配置保护、dry-run 不阻挡与 --force 全文件备份 ---');
    const dryOver = bootstrap.initFromAnswers(answersHigh, { userDataDir: tmpDir, dryRun: true });
    ok('dry-run 在已有配置时仍返回 ok 并标注 wouldOverwrite=true',
      dryOver.ok === true && dryOver.dryRun === true && dryOver.wouldOverwrite === true && dryOver.existingFiles.length >= 4, dryOver.existingFiles);

    const refuse = bootstrap.initFromAnswers(answersHigh, { userDataDir: tmpDir });
    ok('已有配置默认拒绝覆盖', refuse.ok === false && refuse.errors.join('').includes('--force'));

    // 单独检查仅存在 models.json / scheduler.json / scheduling-plan.md 时同样受保护
    for (const singleRel of ['models.json', 'scheduler.json', 'scheduling-plan.md']) {
      const sd = path.join(tmpDir, 'only-' + singleRel.replace(/[^a-z0-9]/gi, '_'));
      fs.mkdirSync(sd, { recursive: true });
      fs.writeFileSync(path.join(sd, singleRel), '{}', 'utf8');
      const rRef = bootstrap.initFromAnswers(answersHigh, { userDataDir: sd });
      const rDry = bootstrap.initFromAnswers(answersHigh, { userDataDir: sd, dryRun: true });
      ok(`仅存在 ${singleRel} 时拒绝覆盖但 dry-run 放行并标注`,
        rRef.ok === false && rDry.ok === true && rDry.wouldOverwrite === true);
    }

    const forced = bootstrap.initFromAnswers(answersHigh, { userDataDir: tmpDir, force: true });
    ok('--force 自动备份全部已有配置文件',
      forced.ok === true &&
      Array.isArray(forced.backups) && forced.backups.length >= 5 &&
      fs.readdirSync(path.join(tmpDir, 'data')).some(f => f.startsWith('members.json.bak-')) &&
      fs.readdirSync(tmpDir).some(f => f.startsWith('models.json.bak-')) &&
      fs.readdirSync(tmpDir).some(f => f.startsWith('scheduler.json.bak-')) &&
      fs.readdirSync(tmpDir).some(f => f.startsWith('scheduling-plan.md.bak-')) &&
      fs.readdirSync(tmpDir).some(f => f.startsWith('templates.local.json.bak-')) &&
      fs.readdirSync(tmpDir).some(f => f.startsWith('privacy-policy.json.bak-')),
      forced.backups);

    console.log('\n--- 4. 跳过职业、文本长度上限、损坏与超限本地模板 ---');
    const skipDir = path.join(tmpDir, 'skip-occ');
    fs.mkdirSync(skipDir, { recursive: true });
    const skipRes = bootstrap.initFromAnswers({
      profile: { occupation: '', topRepetitiveTasks: ['通用整理任务'], teamSize: 1, dataSensitivity: 'low' }
    }, { userDataDir: skipDir, dryRun: true });
    ok('跳过职业时正常生成通用配置',
      skipRes.ok &&
      skipRes.profilePlan.skippedOccupation === true &&
      skipRes.profilePlan.occupation === '通用' &&
      skipRes.profilePlan.workspaces.join(',') === 'shared');

    const longRes = bootstrap.buildFromAnswers({
      profile: { occupation: '职'.repeat(120), topRepetitiveTasks: ['任'.repeat(200)] }
    });
    ok('职业与任务文本超过长度上限被拒绝', longRes.ok === false && longRes.errors.length >= 2, longRes.errors);

    const corruptDir = path.join(tmpDir, 'corrupt-tpl');
    fs.mkdirSync(corruptDir, { recursive: true });
    fs.writeFileSync(path.join(corruptDir, templatesMod.LOCAL_TEMPLATES_FILE), '{not-json', 'utf8');
    let corruptThrew = false;
    try { templatesMod.loadLocalTemplates(corruptDir); } catch (e) { corruptThrew = /损坏/.test(e.message); }
    ok('损坏的 templates.local.json 明确报错而非静默返回空', corruptThrew);

    const bigDir = path.join(tmpDir, 'big-tpl');
    fs.mkdirSync(bigDir, { recursive: true });
    fs.writeFileSync(path.join(bigDir, templatesMod.LOCAL_TEMPLATES_FILE), 'x'.repeat(templatesMod.MAX_LOCAL_TEMPLATES_BYTES + 10), 'utf8');
    let bigThrew = false;
    try { templatesMod.loadLocalTemplates(bigDir); } catch (e) { bigThrew = /上限/.test(e.message); }
    ok('超大 templates.local.json 明确拒绝', bigThrew);

    console.log('\n--- 5. 扩展密钥检测扫描整个 answers ---');
    const secretSamples = [
      ['github_pat_', { schedulingPlan: { notes: 'github_pat_11ABCDEFGH1234567890abcd' } }],
      ['AIza', { profile: { occupation: '通用', existingSubscriptions: ['AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234'] } }],
      ['xoxp-', { agents: [{ name: 'A', duty: 'xoxp-1234567890-abcdef' }] }],
      ['JWT', { scheduler: { note: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890' } }],
      ['long-hex', { profile: { primaryWork: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' } }]
    ];
    const embeddedKey = 'sk-' + 'proj-' + 'A'.repeat(24);
    secretSamples.push(['embedded-sk', { profile: { occupation: '项目管理 ' + embeddedKey, topRepetitiveTasks: ['周报 ' + embeddedKey] } }]);
    for (const [label, sample] of secretSamples) {
      const r = bootstrap.buildFromAnswers(sample);
      ok(`拒绝 answers 中疑似密钥（${label}）`, r.ok === false, r);
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();

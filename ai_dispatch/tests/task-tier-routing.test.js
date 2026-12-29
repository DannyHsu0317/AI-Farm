'use strict';

// 轻活 / 重活分档路由单元测试

const fs = require('fs');
const os = require('os');
const path = require('path');

const tr = require('../src/core/task-tier-routing');
const ark = require('../src/core/executor-ark');
const { buildDispatchPreview } = require('../src/core/dispatch-preview');

let pass = 0;
let fail = 0;

function ok(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('  [PASS] ' + name);
  } else {
    fail += 1;
    console.error('  [FAIL] ' + name, detail !== undefined ? JSON.stringify(detail) : '');
  }
}

function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-tier-routing-'));
  try {
    const def = tr.loadTierRules(tmpDir);
    ok('默认规则启用（schemaVersion=3）：轻活→豆包，设计审查→Gemini，重活→Antigravity',
      def.schemaVersion === 3 &&
      def.enabled === true &&
      def.lightTarget.member === '豆包' &&
      def.lightTarget.providerId === 'doubao' &&
      def.reviewTarget.member === 'Gemini' &&
      def.reviewTarget.providerId === 'gemini' &&
      def.reviewTarget.model === '' &&
      def.heavyTarget.member === 'Antigravity' &&
      def.heavyTarget.providerId === 'antigravity', def);

    const lightRes = tr.classifyTaskTier({ title: '文档翻译与清单整理' }, def);
    ok('轻活任务路由至豆包方舟额度池',
      lightRes.tier === 'light' && lightRes.recommendedMember === '豆包' &&
      lightRes.quotaBucket === 'ark-free-pool' && !lightRes.overridden, lightRes);

    const reviewRes = tr.classifyTaskTier({ title: '界面视觉设计与交互规范审查' }, def);
    ok('设计审查任务路由至 Gemini（gemini-flash-latest）',
      reviewRes.tier === 'review' && reviewRes.recommendedMember === 'Gemini' &&
      reviewRes.providerId === 'gemini' && reviewRes.model === 'gemini-flash-latest' &&
      !reviewRes.overridden, reviewRes);

    const heavyRes = tr.classifyTaskTier({ title: '核心模块架构重构与安全修复', important: true }, def);
    ok('重活任务路由至 Antigravity',
      heavyRes.tier === 'heavy' && heavyRes.recommendedMember === 'Antigravity' &&
      heavyRes.quotaBucket === 'antigravity-agent' && !heavyRes.overridden, heavyRes);

    const longRes = tr.classifyTaskTier({ title: '一般任务', desc: 'x'.repeat(350) }, def);
    ok('长描述任务判定为重活', longRes.tier === 'heavy', longRes);

    const ovRes = tr.classifyTaskTier({ title: '翻译与摘要' }, def, 'heavy');
    ok('手动覆盖重活生效且 overridden=true',
      ovRes.tier === 'heavy' && ovRes.recommendedMember === 'Antigravity' && ovRes.overridden === true, ovRes);

    const ovRev = tr.classifyTaskTier({ title: '翻译与摘要' }, def, 'design_review');
    ok('手动覆盖 design_review 归一化为 review→Gemini',
      ovRev.tier === 'review' && ovRev.recommendedMember === 'Gemini' && ovRev.overridden === true, ovRev);

    // 兼容旧版 schemaVersion=2 配置：保留用户自定义 lightMember，补齐默认 reviewTarget
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-tier-v2-'));
    try {
      fs.writeFileSync(path.join(legacyDir, tr.RULES_FILE), JSON.stringify({
        schemaVersion: 2,
        enabled: true,
        lightTarget: { member: 'CustomLight', providerId: '', thinkingEffort: 'low' },
        heavyTarget: { member: 'Antigravity', providerId: 'antigravity', thinkingEffort: 'high' }
      }), 'utf8');
      const upgraded = tr.loadTierRules(legacyDir);
      ok('旧版 schemaVersion=2 配置升级保留自定义 lightMember 并补齐 reviewTarget',
        upgraded.schemaVersion === 3 &&
        upgraded.lightTarget.member === 'CustomLight' &&
        upgraded.reviewTarget.member === 'Gemini' &&
        upgraded.heavyTarget.member === 'Antigravity', upgraded);
    } finally {
      try { fs.rmSync(legacyDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }

    const disabledRules = tr.saveTierRules(tmpDir, { enabled: false });
    const disRes = tr.classifyTaskTier({ title: '架构重构', owner: 'GPT' }, disabledRules);
    ok('关闭规则后沿用原负责人且 tier=null',
      disRes.enabled === false && disRes.tier === null && disRes.recommendedMember === 'GPT', disRes);

    const ovWhenOff = tr.classifyTaskTier({ title: '一般任务', owner: 'GPT' }, disabledRules, 'light');
    ok('规则关闭时仍允许手动覆盖',
      ovWhenOff.tier === 'light' && ovWhenOff.overridden === true && ovWhenOff.recommendedMember === '豆包', ovWhenOff);

    tr.saveTierRules(tmpDir, {
      enabled: true,
      lightMember: '豆包',
      reviewMember: 'Gemini',
      heavyMember: 'WorkBuddy',
      lightKeywords: ['海报', '文案'],
      reviewKeywords: ['排版', '原型']
    });
    const reloaded = tr.loadTierRules(tmpDir);
    const customHit = tr.classifyTaskTier({ title: '编写海报文案' }, reloaded);
    const customRev = tr.classifyTaskTier({ title: '审核排版原型' }, reloaded);
    ok('自定义三路规则持久化与重读生效',
      reloaded.enabled === true && customHit.recommendedMember === '豆包' && customHit.tier === 'light' &&
      customRev.recommendedMember === 'Gemini' && customRev.tier === 'review',
      { reloaded, customHit, customRev });

    const preview = buildDispatchPreview({
      task: { id: 'T-001', title: '文档翻译', workspace: 'engineering', modelTier: 'cheap' },
      member: { id: '豆包', name: '豆包', enabled: true },
      channel: 'handoff',
      promptText: '翻译这段说明',
      tierRouting: lightRes
    });
    ok('buildDispatchPreview 透传 tierRouting 信息',
      preview.dryRun === true && preview.tierRouting && preview.tierRouting.recommendedMember === '豆包', preview);

    const arkPanel = {
      cards: [{
        id: 'doubao',
        name: '豆包（火山方舟）',
        model: ark.DAILY_DEFAULT_ARK_MODEL,
        selectionMode: 'auto',
        models: ark.normalizeArkModelCatalog([]),
        freeQuotaSummary: '20 个语言模型 · 各 50 万免费 tokens',
        thinkingEffort: 'medium',
        quotaGateStatus: 'UNMEASURED'
      }]
    };
    const arkRules = tr.normalizeTierRules({ lightMember: '豆包', heavyMember: '豆包' }, tr.DEFAULT_TIER_RULES);
    const arkDaily = tr.classifyTaskTier({ title: '每日汇总' }, arkRules, '', { providerPanel: arkPanel });
    const arkOv = tr.classifyTaskTier({ title: '每日汇总' }, arkRules, '', { providerPanel: arkPanel, manualModel: 'deepseek-r1-250528' });
    ok('分档路由联动火山方舟自动选模型（日常优先 Doubao-Seed-Evolving，保留用途说明）与人工覆盖',
      arkDaily.model === 'doubao-seed-evolving' && arkDaily.modelSelectionMode === 'auto' &&
      arkDaily.availableModels.length === 20 &&
      arkDaily.availableModels.every(m => m.purpose && m.purpose.length > 0) &&
      arkOv.model === 'deepseek-r1-250528' && arkOv.modelSelectionMode === 'manual',
      { arkDailyModel: arkDaily.model, arkOvModel: arkOv.model });
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();

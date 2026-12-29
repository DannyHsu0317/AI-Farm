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
    ok('默认规则启用，轻活→Gemini桌面额度，重活→Antigravity',
      def.enabled === true &&
      def.lightTarget.member === 'Gemini' &&
      def.heavyTarget.member === 'Antigravity', def);

    const lightRes = tr.classifyTaskTier({ title: '文档翻译与清单整理' }, def);
    ok('轻活任务路由至 Gemini 桌面额度',
      lightRes.tier === 'light' && lightRes.recommendedMember === 'Gemini' &&
      lightRes.quotaBucket === 'gemini-desktop-quota' && !lightRes.overridden, lightRes);

    const heavyRes = tr.classifyTaskTier({ title: '核心模块架构重构与安全修复', important: true }, def);
    ok('重活任务路由至 Antigravity',
      heavyRes.tier === 'heavy' && heavyRes.recommendedMember === 'Antigravity' &&
      heavyRes.quotaBucket === 'antigravity-agent' && !heavyRes.overridden, heavyRes);

    const longRes = tr.classifyTaskTier({ title: '一般任务', desc: 'x'.repeat(350) }, def);
    ok('长描述任务判定为重活', longRes.tier === 'heavy', longRes);

    const ovRes = tr.classifyTaskTier({ title: '翻译与摘要' }, def, 'heavy');
    ok('手动覆盖重活生效且 overridden=true',
      ovRes.tier === 'heavy' && ovRes.recommendedMember === 'Antigravity' && ovRes.overridden === true, ovRes);

    const disabledRules = tr.saveTierRules(tmpDir, { enabled: false });
    const disRes = tr.classifyTaskTier({ title: '架构重构', owner: 'GPT' }, disabledRules);
    ok('关闭规则后沿用原负责人且 tier=null',
      disRes.enabled === false && disRes.tier === null && disRes.recommendedMember === 'GPT', disRes);

    const ovWhenOff = tr.classifyTaskTier({ title: '一般任务', owner: 'GPT' }, disabledRules, 'light');
    ok('规则关闭时仍允许手动覆盖',
      ovWhenOff.tier === 'light' && ovWhenOff.overridden === true && ovWhenOff.recommendedMember === 'Gemini', ovWhenOff);

    tr.saveTierRules(tmpDir, {
      enabled: true,
      lightMember: 'Doubao',
      heavyMember: 'WorkBuddy',
      lightKeywords: ['海报', '文案']
    });
    const reloaded = tr.loadTierRules(tmpDir);
    const customHit = tr.classifyTaskTier({ title: '编写海报文案' }, reloaded);
    ok('自定义规则持久化与重读生效',
      reloaded.enabled === true && customHit.recommendedMember === 'Doubao' && customHit.tier === 'light',
      { reloaded, customHit });

    const preview = buildDispatchPreview({
      task: { id: 'T-001', title: '文档翻译', workspace: 'engineering', modelTier: 'cheap' },
      member: { id: 'Gemini', name: 'Gemini', enabled: true },
      channel: 'handoff',
      promptText: '翻译这段说明',
      tierRouting: lightRes
    });
    ok('buildDispatchPreview 透传 tierRouting 信息',
      preview.dryRun === true && preview.tierRouting && preview.tierRouting.recommendedMember === 'Gemini', preview);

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
    ok('分档路由联动火山方舟自动选模型（日常优先 Doubao-Seed-Evolving）与人工覆盖',
      arkDaily.model === 'doubao-seed-evolving' && arkDaily.modelSelectionMode === 'auto' &&
      arkDaily.availableModels.length === 20 &&
      arkOv.model === 'deepseek-r1-250528' && arkOv.modelSelectionMode === 'manual',
      { arkDailyModel: arkDaily.model, arkOvModel: arkOv.model });
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main();

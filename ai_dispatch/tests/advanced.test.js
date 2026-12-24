// AI Farm · 优先级 4 单元测试（独立工作目录 / 双模型赛马 / 逐段批注打回）
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const workdir = require('../src/core/task-workdir');
const race = require('../src/core/race');
const annotations = require('../src/core/annotations');
const modelsMod = require('../src/core/models');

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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-adv-test-'));
  try {
    console.log('--- 1. 单任务独立工作目录 ---');
    const dirs1 = workdir.ensureTaskWorkdir(tmpDir, 'T-001');
    const dirs2 = workdir.ensureTaskWorkdir(tmpDir, 'T-002');
    ok('两个任务目录彼此隔离', dirs1.root !== dirs2.root && fs.existsSync(dirs1.input) && fs.existsSync(dirs1.output) && fs.existsSync(dirs1.artifacts) && fs.existsSync(dirs1.notes));

    const outPath = workdir.resolveTaskPath(tmpDir, 'T-001', 'output/report.md');
    fs.writeFileSync(outPath, 'hello', 'utf8');
    const listed = workdir.listTaskFiles(tmpDir, 'T-001', 'output');
    ok('列出任务目录文件', listed.length === 1 && listed[0].name === 'report.md');

    let blockedTraversal = false;
    try { workdir.resolveTaskPath(tmpDir, 'T-001', '../T-002/output/secret.md'); } catch (e) { blockedTraversal = e.name === 'PermissionError'; }
    ok('拒绝 .. 跨任务路径穿越', blockedTraversal);

    let blockedAbs = false;
    try { workdir.resolveTaskPath(tmpDir, 'T-001', path.join(tmpDir, 'evil.txt')); } catch (e) { blockedAbs = e.name === 'PermissionError'; }
    ok('拒绝绝对路径', blockedAbs);

    console.log('\n--- 2. 重要任务双模型赛马并排对比 ---');
    const reg = modelsMod.normalizeRegistry({
      providers: [
        { id: 'candA', name: 'A', baseUrl: 'https://example.com/a', defaultModel: 'm-a', enabled: true, pricing: { inputPer1M: 1, outputPer1M: 2 } },
        { id: 'candB', name: 'B', baseUrl: 'https://example.com/b', defaultModel: 'm-b', enabled: true, pricing: { inputPer1M: 3, outputPer1M: 6 } }
      ]
    });
    const raceRes = await race.runDualModelRace({
      registry: reg,
      task: { id: 'T-099', important: true, owner: 'GPT' },
      messages: [{ role: 'user', content: '核对清单条目' }],
      candidates: [{ providerId: 'candA' }, { providerId: 'candB' }],
      callFn: async (_reg, _dir, p) => {
        if (p.providerId === 'candA') {
          return { ok: true, model: 'm-a', content: '方案 A 结论', latencyMs: 120, usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 } };
        }
        return { ok: true, model: 'm-b', content: '方案 B 结论', latencyMs: 240, usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 } };
      }
    });
    ok('双模型赛马返回双方结果且不自动选胜', raceRes.ok && raceRes.results.length === 2 && raceRes.selectedIndex === null);
    ok('并排对比 Markdown 表包含双方模型与结论', raceRes.comparisonMarkdown.includes('m-a') && raceRes.comparisonMarkdown.includes('m-b') && raceRes.comparisonMarkdown.includes('方案 A') && raceRes.comparisonMarkdown.includes('方案 B'));

    const partialRes = await race.runDualModelRace({
      registry: reg,
      task: { id: 'T-100', important: true },
      messages: [],
      candidates: [{ providerId: 'candA' }, { providerId: 'candB' }],
      callFn: async (_reg, _dir, p) => {
        if (p.providerId === 'candA') throw new Error('network down');
        return { ok: true, model: 'm-b', content: '仅 B 成功', latencyMs: 100, usage: { totalTokens: 10 } };
      }
    });
    ok('一路抛错不影响另一路结果返回', partialRes.ok && partialRes.results[0].ok === false && partialRes.results[1].ok === true);

    console.log('\n--- 3. 结果逐段批注打回与新一轮输入 ---');
    const prev = '第一段：总金额为 1000 元。\n\n第二段：审批人签字缺失。\n\n第三段：其余票据齐全。';
    const paras = annotations.splitParagraphs(prev);
    ok('按段落拆分并编号 P1..P3', paras.length === 3 && paras[0].id === 'P1' && paras[2].id === 'P3');

    const round1 = annotations.createAnnotationRound({
      round: 2,
      previousResult: prev,
      annotations: [
        { paragraphIndex: 1, comment: '请注明原始单据文件名和页码', author: '复核员' },
        { paragraphIndex: 2, comment: '列为异常项，不要自动补填', author: '复核员' }
      ]
    });
    const revPrompt = annotations.buildRevisionPrompt({
      task: { id: 'T-200', title: '12月申报审核', workspace: 'accounting' },
      annotationRound: round1,
      summaryNote: '仅修改有批注的段落'
    });
    ok('修订提示词含轮次、原段落与批注', revPrompt.includes('第 2 轮批注打回') && revPrompt.includes('[P1]') && revPrompt.includes('请注明原始单据文件名和页码') && revPrompt.includes('[P2]'));
    ok('受控工作区任务修订提示词保留三条通用护栏规则',
      revPrompt.includes('所有关键数据必须可追溯到原始文件位置') &&
      revPrompt.includes('AI 只出初稿和异常清单，不做最终审批或确认决定') &&
      revPrompt.includes('发现异常只标注不自动修正'));
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('advanced.test.js 执行异常:', err);
  process.exit(1);
});

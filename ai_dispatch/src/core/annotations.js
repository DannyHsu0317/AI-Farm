// 结果逐段批注打回与新一轮修订提示词构建
//
// 流程：
//   1. 将上轮输出按段落拆分并编号（P1, P2, ...）
//   2. 人工对指定段落写批注并打回
//   3. 构建新一轮修订提示词，携带原文段落、批注与轮次信息
//   4. 若任务属受控工作区，强制附加通用护栏规则
'use strict';

const { WORKSPACE } = require('./workspaces');
const { GUARDRAIL_RULES } = require('./templates');

function splitParagraphs(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return [];
  return raw
    .split(/\n{2,}/)
    .map(s => s.trim())
    .filter(Boolean)
    .map((content, idx) => ({
      index: idx + 1,
      id: `P${idx + 1}`,
      content
    }));
}

const KIND_LABELS = Object.freeze({
  agree: '同意',
  question: '质疑',
  rewrite: '改写要求'
});

function normalizeKind(raw) {
  const k = String(raw || '').trim().toLowerCase();
  if (k === 'agree' || raw === '同意') return 'agree';
  if (k === 'question' || raw === '质疑') return 'question';
  return 'rewrite';
}

function createAnnotationRound(options) {
  const o = options || {};
  const round = Math.max(1, Number(o.round) || 1);
  const paragraphs = Array.isArray(o.paragraphs) ? o.paragraphs : splitParagraphs(o.previousResult || '');
  const rawAnnotations = Array.isArray(o.annotations) ? o.annotations : [];
  const annotations = rawAnnotations
    .map(a => {
      const kind = normalizeKind(a && a.kind);
      return {
        paragraphIndex: Number(a && a.paragraphIndex),
        paragraphId: a && a.paragraphId ? String(a.paragraphId) : `P${Number(a && a.paragraphIndex) || 0}`,
        kind,
        kindLabel: KIND_LABELS[kind],
        comment: String((a && a.comment) || '').trim(),
        author: String((a && a.author) || '人工审核').trim()
      };
    })
    .filter(a => a.comment && Number.isFinite(a.paragraphIndex) && a.paragraphIndex >= 1);

  return {
    round,
    createdAt: Date.now(),
    paragraphs,
    annotations
  };
}

function buildRevisionPrompt(options) {
  const o = options || {};
  const task = o.task || {};
  const roundObj = o.annotationRound
    ? o.annotationRound
    : createAnnotationRound({
      round: o.round || 1,
      previousResult: o.previousResult || '',
      annotations: o.annotations || []
    });

  const byIdx = new Map();
  for (const p of roundObj.paragraphs) byIdx.set(p.index, p);

  const lines = [];
  lines.push(`【修订任务】${task.title || '未命名任务'}（${task.id || '无编号'}）`);
  lines.push(`【修订轮次】第 ${roundObj.round} 轮批注打回`);
  if (o.summaryNote) lines.push(`【总体意见】${String(o.summaryNote).trim()}`);

  lines.push('');
  lines.push('【需修订段落与批注】');
  if (!roundObj.annotations.length) {
    lines.push('- （无指定段落批注，请按验收标准整体复核）');
  } else {
    for (const ann of roundObj.annotations) {
      const para = byIdx.get(ann.paragraphIndex);
      const tag = ann.kindLabel || KIND_LABELS[normalizeKind(ann.kind)];
      lines.push(`- [${ann.paragraphId}][${tag}] 原文：${para ? para.content : '（未找到对应段落）'}`);
      lines.push(`  批注（${ann.author}）：${ann.comment}`);
    }
  }

  lines.push('');
  lines.push('请仅针对上述批注修订对应内容，保留未批注的正确部分，并在返回时注明修改了哪些段落编号。');

  if (String(task.workspace || '').toLowerCase() === WORKSPACE.ACCOUNTING) {
    lines.push('');
    lines.push('【通用护栏规则（不可违反）】');
    GUARDRAIL_RULES.forEach((rule, idx) => {
      lines.push(`${idx + 1}. ${rule}`);
    });
  }

  return lines.join('\n');
}

module.exports = {
  KIND_LABELS,
  normalizeKind,
  splitParagraphs,
  createAnnotationRound,
  buildRevisionPrompt
};

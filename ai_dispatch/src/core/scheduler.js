// 智能调度中心（规则引擎，不依赖任何外部模型或网络）
//
// 职责：
//   1. 读取/保存用户自己的调度配置（总调度官、全局并行上限、是否自动推荐）
//   2. 按任务内容、专业领域、能力标签、任务类型、调度优先级、并发负载与成本限制给 Agent 打分
//   3. 给出可解释的推荐结果（不伪造在线状态、不自动越过用户写负责人）
'use strict';

const path = require('path');
const { readJSON, writeJSON, TASK, zhStatus } = require('./config');
const { assignmentRuleHit } = require('./members');

const DEFAULT_SCHEDULER = {
  schemaVersion: 1,
  coordinator: 'GPT',
  parallelLimit: 2,
  autoRecommend: true,
  rulesDoc: ''
};

const ACTIVE_STATUS = [TASK.HANDOFF, TASK.RUNNING, TASK.CONFIRM];

function normalizeScheduler(raw, defaults) {
  const d = Object.assign({}, DEFAULT_SCHEDULER, defaults || {});
  const r = raw || {};
  const limit = Number(r.parallelLimit);
  return {
    schemaVersion: 1,
    coordinator: String(r.coordinator !== undefined ? r.coordinator : d.coordinator || '').trim(),
    parallelLimit: Number.isFinite(limit) ? Math.min(20, Math.max(1, Math.round(limit)))
      : (Number(d.parallelLimit) || 2),
    autoRecommend: r.autoRecommend !== undefined ? r.autoRecommend !== false : d.autoRecommend !== false,
    rulesDoc: String(r.rulesDoc !== undefined ? r.rulesDoc : d.rulesDoc || '')
  };
}

/** 载入调度配置：用户数据目录 scheduler.json 优先，否则用仓库默认配置 */
function loadScheduler(userDataDir, appDir) {
  const file = path.join(userDataDir, 'scheduler.json');
  const user = readJSON(file, null);
  const defPath = appDir ? path.join(appDir, 'config', 'scheduler.default.json') : '';
  const def = (defPath && readJSON(defPath, null)) || DEFAULT_SCHEDULER;
  const settings = normalizeScheduler(user || def, def);
  return { settings, file: user ? file : defPath, source: user ? 'user' : 'default' };
}

/** 保存调度配置（局部更新），返回标准化后的完整配置 */
function saveScheduler(userDataDir, patch, appDir) {
  const cur = loadScheduler(userDataDir, appDir || '').settings;
  const next = normalizeScheduler(Object.assign({}, cur, patch || {}), cur);
  const file = path.join(userDataDir, 'scheduler.json');
  writeJSON(file, next);
  return { settings: next, file: file };
}

/** 汇总调度上下文：每人进行中任务数、全局运行数、本月成员 Token 用量 */
function buildContext(members, tasks, usageSummary, settings) {
  const activeByOwner = {};
  let runningCount = 0;
  for (const t of tasks || []) {
    const st = zhStatus(t.status);
    if (st === TASK.RUNNING) runningCount++;
    if (ACTIVE_STATUS.includes(st) && t.owner) {
      activeByOwner[t.owner] = (activeByOwner[t.owner] || 0) + 1;
    }
  }
  return {
    activeByOwner: activeByOwner,
    runningCount: runningCount,
    monthlyTokensByMember: (usageSummary && usageSummary.monthlyTokensByMember) || {},
    coordinator: (settings && settings.coordinator) || '',
    parallelLimit: (settings && settings.parallelLimit) || 0
  };
}

function taskText(task) {
  const t = task || {};
  return [t.title || '', t.device || '', t.expect || '', t.basis || '', t.taskType || '',
    Array.isArray(t.input) ? t.input.join(' ') : ''].join(' ').toLowerCase();
}

function countHits(tags, hay) {
  let n = 0;
  const hits = [];
  for (const tag of tags || []) {
    const k = String(tag || '').trim().toLowerCase();
    if (k.length >= 2 && hay.includes(k)) { n++; hits.push(tag); }
  }
  return { n: n, hits: hits };
}

/**
 * 对单个 Agent 打分。
 * 返回 { eligible, score, reasons[], hits:{taskType,specialties,capabilities,suitableFor}, active, maxConcurrency }
 */
function scoreAgent(member, task, ctx) {
  const m = member || {};
  const c = ctx || {};
  const name = m.name || '';
  const active = (c.activeByOwner && c.activeByOwner[name]) || 0;
  const maxConcurrency = m.maxConcurrency || 1;
  const reasons = [];
  const hits = { taskType: false, specialties: [], capabilities: [], suitableFor: [] };

  if (m.enabled === false) {
    return { name: name, eligible: false, score: 0, reasons: ['已停用'], hits: hits, active: active, maxConcurrency: maxConcurrency };
  }
  const hay = taskText(task);
  const blocked = assignmentRuleHit(m, hay);
  if (blocked) {
    return { name: name, eligible: false, score: 0, reasons: ['命中不适合规则：' + blocked], hits: hits, active: active, maxConcurrency: maxConcurrency };
  }
  if (active >= maxConcurrency) {
    return { name: name, eligible: false, score: 0, reasons: ['并发已满（' + active + '/' + maxConcurrency + '）'], hits: hits, active: active, maxConcurrency: maxConcurrency };
  }
  const limit = (m.costLimit && m.costLimit.monthlyTokens) || 0;
  const used = (c.monthlyTokensByMember && c.monthlyTokensByMember[name]) || 0;
  if (limit > 0 && used >= limit) {
    return { name: name, eligible: false, score: 0, reasons: ['月度 Token 额度已用尽（' + used + '/' + limit + '）'], hits: hits, active: active, maxConcurrency: maxConcurrency };
  }
  // 全局并行上限只在推荐空闲任务时检查；已经开始执行/交接的任务不因此被回溯拦截
  if (c.parallelLimit > 0 && c.runningCount >= c.parallelLimit && zhStatus((task && task.status) || TASK.IDLE) === TASK.IDLE) {
    return { name: name, eligible: false, score: 0, reasons: ['全局并行上限已满（运行中 ' + c.runningCount + '/' + c.parallelLimit + '）'], hits: hits, active: active, maxConcurrency: maxConcurrency };
  }

  let score = (m.schedulingPriority || 5) * 2;
  reasons.push('优先级 ' + (m.schedulingPriority || 5) + ' → ' + score + ' 分');
  const tt = String((task && task.taskType) || '').trim().toLowerCase();
  if (tt && (m.taskTypes || []).map(x => String(x).toLowerCase()).includes(tt)) {
    hits.taskType = true; score += 5; reasons.push('任务类型匹配 ' + tt + ' +5');
  }
  const sp = countHits(m.specialties, hay);
  if (sp.n) { hits.specialties = sp.hits; score += sp.n * 3; reasons.push('专业领域匹配 ' + sp.hits.join('、') + ' +' + sp.n * 3); }
  const cp = countHits(m.capabilities, hay);
  if (cp.n) { hits.capabilities = cp.hits; score += cp.n * 2; reasons.push('能力标签匹配 ' + cp.hits.join('、') + ' +' + cp.n * 2); }
  const sf = countHits(m.suitableFor, hay);
  if (sf.n) { hits.suitableFor = sf.hits; score += sf.n * 2; reasons.push('适合任务匹配 ' + sf.hits.join('、') + ' +' + sf.n * 2); }
  if (c.coordinator && c.coordinator === name) { score += 1; reasons.push('总调度官 +1'); }
  if (task && task.owner === name) { score += 1; reasons.push('当前负责人 +1'); }
  if (active > 0) { score -= active * 2; reasons.push('当前负载 ' + active + ' -' + active * 2); }
  return { name: name, eligible: true, score: score, reasons: reasons, hits: hits, active: active, maxConcurrency: maxConcurrency };
}

/** 对全部成员打分并排序（可用者在前，高分在前） */
function recommend(members, task, ctx) {
  const list = Array.isArray(members) ? members : Object.values(members || {});
  const scored = list.map(m => scoreAgent(m, task, ctx));
  scored.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    if (a.active !== b.active) return a.active - b.active;
    return String(a.name).localeCompare(String(b.name));
  });
  return scored;
}

/** 取最合适的可用 Agent；没有可用时返回 null（不强行指派） */
function pickBest(members, task, ctx) {
  const r = recommend(members, task, ctx)[0];
  return r && r.eligible ? r : null;
}

module.exports = {
  DEFAULT_SCHEDULER,
  normalizeScheduler, loadScheduler, saveScheduler,
  buildContext, scoreAgent, recommend, pickBest
};
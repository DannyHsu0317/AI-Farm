'use strict';

/**
 * 轻活 / 重活分档路由（规则可配、可关闭、dry-run 预览与手动覆盖）。
 *
 * 默认策略：
 *   - 轻活（light）→ Gemini（桌面额度，cheap）
 *   - 重活（heavy）→ Antigravity（heavy-agent，main）
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const executorArkMod = require('./executor-ark');

const RULES_FILE = 'task-tier-rules.json';

const DEFAULT_TIER_RULES = Object.freeze({
  schemaVersion: 2,
  enabled: true,
  lightTarget: Object.freeze({
    member: 'Gemini',
    providerId: 'gemini',
    model: '',
    thinkingEffort: 'low',
    quotaBucket: 'gemini-desktop-quota',
    label: '轻活（Gemini 桌面额度）',
    modelTier: 'cheap'
  }),
  heavyTarget: Object.freeze({
    member: 'Antigravity',
    providerId: 'antigravity',
    model: '',
    thinkingEffort: 'high',
    quotaBucket: 'antigravity-agent',
    label: '重活（Antigravity）',
    modelTier: 'main'
  }),
  lightKeywords: Object.freeze([
    '翻译', '摘要', '整理', '校对', '润色', '格式', 'ocr', '拆分', '目录', '清单', '比价', '问答', '提取'
  ]),
  heavyKeywords: Object.freeze([
    '架构', '重构', '开发', '编程', '调试', '修复', '审查', '复核', '送审', '规范', '安全', '代码', '算法', '多步', '脚本'
  ]),
  lightTaskTypes: Object.freeze(['translate', 'format', 'extract', 'summary', 'copyedit']),
  heavyTaskTypes: Object.freeze(['code', 'review', 'analyze', 'architecture', 'debug']),
  heavyDescLengthThreshold: 300,
  defaultTier: 'light'
});

function normList(val, fallback) {
  if (Array.isArray(val)) {
    return val.map(x => String(x || '').trim().toLowerCase()).filter(Boolean);
  }
  if (typeof val === 'string') {
    return val.split(/[,，\n]/).map(x => x.trim().toLowerCase()).filter(Boolean);
  }
  return Array.isArray(fallback) ? fallback.slice() : [];
}

function inferProviderIdForMember(memberName, explicitProviderId) {
  const exp = String(explicitProviderId || '').trim().toLowerCase();
  if (exp) return exp;
  const s = String(memberName || '').trim().toLowerCase();
  if (s.includes('gemini')) return 'gemini';
  if (s.includes('antigravity') || s === 'agy') return 'antigravity';
  if (s.includes('豆包') || s.includes('doubao')) return 'doubao';
  if (s.includes('workbuddy')) return 'workbuddy';
  if (s.includes('meta') || s.includes('muse')) return 'metamuse';
  if (s.includes('gpt') || s.includes('openai') || s.includes('chatgpt')) return 'gpt';
  return '';
}

function normalizeEffort(raw, fallback) {
  const s = String(raw || '').trim().toLowerCase();
  return ['auto', 'none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(s)
    ? s : (fallback || 'auto');
}

function normalizeTierRules(raw, base) {
  const b = base || DEFAULT_TIER_RULES;
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const lt = (r.lightTarget && typeof r.lightTarget === 'object') ? r.lightTarget : {};
  const ht = (r.heavyTarget && typeof r.heavyTarget === 'object') ? r.heavyTarget : {};
  const lightMember = String(lt.member || r.lightMember || b.lightTarget.member || 'Gemini').trim();
  const heavyMember = String(ht.member || r.heavyMember || b.heavyTarget.member || 'Antigravity').trim();
  const threshold = Number(r.heavyDescLengthThreshold);
  return {
    schemaVersion: 2,
    enabled: r.enabled !== undefined ? r.enabled !== false : b.enabled !== false,
    lightTarget: {
      member: lightMember,
      providerId: inferProviderIdForMember(lightMember, lt.providerId || r.lightProviderId || (lightMember === b.lightTarget.member ? b.lightTarget.providerId : '')),
      model: String(lt.model !== undefined ? lt.model : (r.lightModel !== undefined ? r.lightModel : (b.lightTarget.model || ''))).trim(),
      thinkingEffort: normalizeEffort(lt.thinkingEffort || r.lightEffort, b.lightTarget.thinkingEffort || 'low'),
      quotaBucket: String(lt.quotaBucket || b.lightTarget.quotaBucket || 'gemini-desktop-quota').trim(),
      label: String(lt.label || `轻活（${lightMember} 桌面额度）`).trim(),
      modelTier: String(lt.modelTier || b.lightTarget.modelTier || 'cheap').trim()
    },
    heavyTarget: {
      member: heavyMember,
      providerId: inferProviderIdForMember(heavyMember, ht.providerId || r.heavyProviderId || (heavyMember === b.heavyTarget.member ? b.heavyTarget.providerId : '')),
      model: String(ht.model !== undefined ? ht.model : (r.heavyModel !== undefined ? r.heavyModel : (b.heavyTarget.model || ''))).trim(),
      thinkingEffort: normalizeEffort(ht.thinkingEffort || r.heavyEffort, b.heavyTarget.thinkingEffort || 'high'),
      quotaBucket: String(ht.quotaBucket || b.heavyTarget.quotaBucket || 'antigravity-agent').trim(),
      label: String(ht.label || `重活（${heavyMember}）`).trim(),
      modelTier: String(ht.modelTier || b.heavyTarget.modelTier || 'main').trim()
    },
    lightKeywords: normList(r.lightKeywords, b.lightKeywords),
    heavyKeywords: normList(r.heavyKeywords, b.heavyKeywords),
    lightTaskTypes: normList(r.lightTaskTypes, b.lightTaskTypes),
    heavyTaskTypes: normList(r.heavyTaskTypes, b.heavyTaskTypes),
    heavyDescLengthThreshold: Number.isFinite(threshold) && threshold >= 50 ? Math.round(threshold) : b.heavyDescLengthThreshold,
    defaultTier: r.defaultTier === 'heavy' ? 'heavy' : 'light'
  };
}

function rulesFilePath(userDataDir) {
  return path.join(String(userDataDir || ''), RULES_FILE);
}

function loadTierRules(userDataDir) {
  if (!userDataDir) return normalizeTierRules({}, DEFAULT_TIER_RULES);
  const file = rulesFilePath(userDataDir);
  if (!fs.existsSync(file)) return normalizeTierRules({}, DEFAULT_TIER_RULES);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return normalizeTierRules(raw, DEFAULT_TIER_RULES);
  } catch (e) {
    return normalizeTierRules({}, DEFAULT_TIER_RULES);
  }
}

function saveTierRules(userDataDir, patch) {
  const cur = loadTierRules(userDataDir);
  const p = (patch && typeof patch === 'object' && !Array.isArray(patch)) ? patch : {};
  const merged = Object.assign({}, cur, p);
  if (p.lightMember && !(p.lightTarget && p.lightTarget.member)) {
    const lm = String(p.lightMember).trim();
    merged.lightTarget = Object.assign({}, cur.lightTarget, {
      member: lm,
      providerId: inferProviderIdForMember(lm, p.lightProviderId),
      label: (p.lightTarget && p.lightTarget.label) ? p.lightTarget.label : `轻活（${lm} 桌面额度）`
    });
  }
  if (p.heavyMember && !(p.heavyTarget && p.heavyTarget.member)) {
    const hm = String(p.heavyMember).trim();
    merged.heavyTarget = Object.assign({}, cur.heavyTarget, {
      member: hm,
      providerId: inferProviderIdForMember(hm, p.heavyProviderId),
      label: (p.heavyTarget && p.heavyTarget.label) ? p.heavyTarget.label : `重活（${hm}）`
    });
  }
  if (p.lightEffort !== undefined) {
    merged.lightTarget = Object.assign({}, merged.lightTarget || cur.lightTarget, {
      thinkingEffort: normalizeEffort(p.lightEffort, cur.lightTarget.thinkingEffort || 'low')
    });
  }
  if (p.heavyEffort !== undefined) {
    merged.heavyTarget = Object.assign({}, merged.heavyTarget || cur.heavyTarget, {
      thinkingEffort: normalizeEffort(p.heavyEffort, cur.heavyTarget.thinkingEffort || 'high')
    });
  }
  const next = normalizeTierRules(merged, cur);
  if (!userDataDir) return next;
  const file = rulesFilePath(userDataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
    throw err;
  }
  return next;
}

function enrichWithProviderPanel(target, options) {
  const o = options || {};
  const providerId = inferProviderIdForMember(target.member, target.providerId);
  const panel = o.providerPanel || null;
  const cards = (panel && Array.isArray(panel.cards)) ? panel.cards : [];
  const card = providerId ? cards.find(c => c && c.id === providerId) : null;
  const manualModel = String(o.manualModel || '').trim();
  let model = String(target.model || (card && card.model) || '').trim();
  let modelDisplayName = model;
  let modelPurpose = '';
  let modelSelectionMode = manualModel ? 'manual' : 'manual';
  let modelSelectionReason = manualModel ? `人工手动指定：${manualModel}` : '';
  let availableModels = [];

  if (card && card.id === 'doubao' && Array.isArray(card.models) && card.models.length) {
    const picked = executorArkMod.selectArkModelForTask(o.task || {}, card, { manualModel });
    model = picked.model;
    modelDisplayName = picked.displayName;
    modelPurpose = picked.purpose;
    modelSelectionMode = picked.mode;
    modelSelectionReason = picked.reason;
    availableModels = picked.candidates || [];
  } else if (manualModel) {
    model = manualModel;
    modelDisplayName = manualModel;
  } else if (card && Array.isArray(card.models) && card.models.length) {
    availableModels = card.models.filter(m => m && !m.deprecated).map(m => ({
      id: m.id,
      displayName: m.displayName || m.id,
      family: card.name || card.id,
      purpose: m.description || ''
    }));
  }

  const thinkingEffort = normalizeEffort(target.thinkingEffort || (card && card.thinkingEffort), 'auto');
  const contextLength = (card && card.contextLength) || null;
  const quotaGateStatus = (card && card.quotaGateStatus) || 'UNMEASURED';
  let quotaSummary = 'UNMEASURED';
  if (card && card.id === 'gemini' && card.budget) {
    quotaSummary = `本地记账 HK$${Number(card.budget.monthlySpentHkd || 0).toFixed(2)} / HK$${Number(card.budget.monthlyCapHkd || 78).toFixed(2)}`;
  } else if (card && card.quota && Array.isArray(card.quota.buckets) && card.quota.buckets.length) {
    quotaSummary = card.quota.buckets.slice(0, 2).map(b => `${b.window || b.name}:${b.remainingPct}%`).join(' · ');
  } else if (card && card.id === 'doubao' && card.freeQuotaSummary) {
    quotaSummary = card.freeQuotaSummary;
  }
  return {
    providerId,
    model,
    modelDisplayName,
    modelPurpose,
    modelSelectionMode,
    modelSelectionReason,
    availableModels,
    thinkingEffort,
    contextLength,
    quotaGateStatus,
    quotaSummary
  };
}

/**
 * 判断任务属于轻活或重活，并给出推荐执行者、联动模型、思考强度与额度池。
 */
function classifyTaskTier(task, rules, override, options) {
  const t = (task && typeof task === 'object') ? task : {};
  const cfg = normalizeTierRules(rules, DEFAULT_TIER_RULES);
  const ov = String(override || '').trim().toLowerCase();
  const baseOpts = Object.assign({}, options || {}, { task: t });

  if (ov === 'light' || ov === 'heavy') {
    const target = ov === 'heavy' ? cfg.heavyTarget : cfg.lightTarget;
    const ext = enrichWithProviderPanel(target, baseOpts);
    return Object.assign({
      enabled: cfg.enabled,
      tier: ov,
      label: target.label,
      recommendedMember: target.member,
      quotaBucket: target.quotaBucket,
      modelTier: target.modelTier,
      reasons: [`手动覆盖为${ov === 'heavy' ? '重活' : '轻活'}`],
      overridden: true,
      gateStatus: ext.quotaGateStatus === 'PASS' ? 'PASS' : 'UNMEASURED'
    }, ext);
  }

  if (!cfg.enabled) {
    const ext = enrichWithProviderPanel({ member: t.owner || '', providerId: '', model: '', thinkingEffort: 'auto' }, baseOpts);
    return Object.assign({
      enabled: false,
      tier: null,
      label: '分档规则已关闭',
      recommendedMember: String(t.owner || '').trim(),
      quotaBucket: 'manual',
      modelTier: String(t.modelTier || t.tier || 'cheap').trim(),
      reasons: ['分档路由已关闭，沿用原负责人'],
      overridden: false,
      gateStatus: 'UNMEASURED'
    }, ext);
  }

  const reasons = [];
  let heavyScore = 0;
  let lightScore = 0;

  if (t.important === true) {
    heavyScore += 2;
    reasons.push('标记为重要任务');
  }
  const mt = String(t.modelTier || t.tier || '').trim().toLowerCase();
  if (mt === 'review' || mt === 'main') {
    heavyScore += 1;
    reasons.push(`模型档位=${mt}`);
  }

  const tt = String(t.taskType || '').trim().toLowerCase();
  if (tt) {
    if (cfg.heavyTaskTypes.includes(tt)) {
      heavyScore += 2;
      reasons.push(`任务类型匹配重活(${tt})`);
    } else if (cfg.lightTaskTypes.includes(tt)) {
      lightScore += 2;
      reasons.push(`任务类型匹配轻活(${tt})`);
    }
  }

  const text = [t.title || '', t.desc || '', t.expect || '', t.basis || ''].join(' ').toLowerCase();
  const heavyHits = cfg.heavyKeywords.filter(k => k && text.includes(k));
  const lightHits = cfg.lightKeywords.filter(k => k && text.includes(k));
  if (heavyHits.length > 0) {
    heavyScore += heavyHits.length;
    reasons.push('命中重活关键词：' + heavyHits.slice(0, 3).join('、'));
  }
  if (lightHits.length > 0) {
    lightScore += lightHits.length;
    reasons.push('命中轻活关键词：' + lightHits.slice(0, 3).join('、'));
  }

  const descLen = String(t.desc || '').length + String(t.expect || '').length;
  if (descLen >= cfg.heavyDescLengthThreshold) {
    heavyScore += 1;
    reasons.push(`描述较长(${descLen}≥${cfg.heavyDescLengthThreshold})`);
  }

  let tier = cfg.defaultTier;
  if (heavyScore > lightScore) tier = 'heavy';
  else if (lightScore > heavyScore) tier = 'light';

  if (reasons.length === 0) reasons.push(`无明显关键词，采用默认档位（${tier === 'heavy' ? '重活' : '轻活'}）`);
  const target = tier === 'heavy' ? cfg.heavyTarget : cfg.lightTarget;
  const ext = enrichWithProviderPanel(target, baseOpts);
  return Object.assign({
    enabled: true,
    tier,
    label: target.label,
    recommendedMember: target.member,
    quotaBucket: target.quotaBucket,
    modelTier: target.modelTier,
    reasons,
    overridden: false,
    gateStatus: ext.quotaGateStatus === 'PASS' ? 'PASS' : 'UNMEASURED'
  }, ext);
}

module.exports = {
  RULES_FILE,
  DEFAULT_TIER_RULES,
  inferProviderIdForMember,
  normalizeTierRules,
  loadTierRules,
  saveTierRules,
  classifyTaskTier
};

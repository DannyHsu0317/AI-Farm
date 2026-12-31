'use strict';

/**
 * 三路分工分档路由（规则可配、可关闭、dry-run 预览与手动覆盖）。
 *
 * 默认策略（schemaVersion = 3）：
 *   - 轻活（light）        → 豆包（火山方舟 20 语言模型自动选，日常优先 Doubao-Seed-Evolving）
 *   - 设计审查（review）   → Gemini（gemini-flash-latest）
 *   - 重活（heavy）        → Antigravity（heavy-agent，main）
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const executorArkMod = require('./executor-ark');
const freeProvidersMod = require('./executor-free-providers');

const RULES_FILE = 'task-tier-rules.json';

const DEFAULT_TIER_RULES = Object.freeze({
  schemaVersion: 3,
  enabled: true,
  lightTarget: Object.freeze({
    member: '豆包',
    providerId: 'doubao',
    model: executorArkMod.DAILY_DEFAULT_ARK_MODEL,
    thinkingEffort: 'low',
    quotaBucket: 'ark-free-pool',
    label: '轻活（豆包 · 方舟20模型自动选）',
    modelTier: 'cheap'
  }),
  reviewTarget: Object.freeze({
    member: 'Gemini',
    providerId: 'gemini',
    model: '',
    thinkingEffort: 'medium',
    quotaBucket: 'gemini-api-budget',
    label: '设计审查（Gemini）',
    modelTier: 'main'
  }),
  heavyTarget: Object.freeze({
    member: 'Antigravity',
    providerId: 'antigravity',
    model: '',
    thinkingEffort: 'high',
    quotaBucket: 'antigravity-agent',
    label: '重活（Antigravity）',
    modelTier: 'review'
  }),
  lightKeywords: Object.freeze([
    '翻译', '摘要', '整理', '校对', '润色', '格式', 'ocr', '拆分', '目录', '清单', '比价', '问答', '提取', '纪要', '分类', '草稿', '汇总'
  ]),
  reviewKeywords: Object.freeze([
    '设计', 'ui', 'ux', '审查', '评审', '视觉', '交互', '排版', 'hig', '界面', '复核', '核对', '送审', '规范', '审阅'
  ]),
  heavyKeywords: Object.freeze([
    '架构', '重构', '开发', '编程', '调试', '修复', '安全', '代码', '算法', '多步', '脚本', '部署', '打包', '集成'
  ]),
  lightTaskTypes: Object.freeze(['translate', 'format', 'extract', 'summary', 'copyedit']),
  reviewTaskTypes: Object.freeze(['design', 'review', 'ui', 'audit']),
  heavyTaskTypes: Object.freeze(['code', 'analyze', 'architecture', 'debug']),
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
  if (s.includes('adaption')) return 'adaption';
  if (s.includes('amd') || s.includes('tokenlab')) return 'amd';
  if (s.includes('groq')) return 'groq';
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

function normalizeTierKey(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'light' || s === 'heavy' || s === 'review') return s;
  if (s === 'design_review' || s === 'design') return 'review';
  return '';
}

function normalizeTierRules(raw, base) {
  const b = base || DEFAULT_TIER_RULES;
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const lt = (r.lightTarget && typeof r.lightTarget === 'object') ? r.lightTarget : {};
  const rt = (r.reviewTarget && typeof r.reviewTarget === 'object') ? r.reviewTarget : {};
  const ht = (r.heavyTarget && typeof r.heavyTarget === 'object') ? r.heavyTarget : {};
  const lightMember = String(lt.member || r.lightMember || b.lightTarget.member || '豆包').trim();
  const baseReview = b.reviewTarget || DEFAULT_TIER_RULES.reviewTarget;
  const reviewMember = String(rt.member || r.reviewMember || baseReview.member || 'Gemini').trim();
  const heavyMember = String(ht.member || r.heavyMember || b.heavyTarget.member || 'Antigravity').trim();
  const threshold = Number(r.heavyDescLengthThreshold);
  const defTier = normalizeTierKey(r.defaultTier) || 'light';
  return {
    schemaVersion: 3,
    enabled: r.enabled !== undefined ? r.enabled !== false : b.enabled !== false,
    lightTarget: {
      member: lightMember,
      providerId: inferProviderIdForMember(lightMember, lt.providerId || r.lightProviderId || (lightMember === b.lightTarget.member ? b.lightTarget.providerId : '')),
      model: String(lt.model !== undefined ? lt.model : (r.lightModel !== undefined ? r.lightModel : (b.lightTarget.model || ''))).trim(),
      thinkingEffort: normalizeEffort(lt.thinkingEffort || r.lightEffort, b.lightTarget.thinkingEffort || 'low'),
      quotaBucket: String(lt.quotaBucket || b.lightTarget.quotaBucket || 'ark-free-pool').trim(),
      label: String(lt.label || `轻活（${lightMember}）`).trim(),
      modelTier: String(lt.modelTier || b.lightTarget.modelTier || 'cheap').trim()
    },
    reviewTarget: {
      member: reviewMember,
      providerId: inferProviderIdForMember(reviewMember, rt.providerId || r.reviewProviderId || (reviewMember === baseReview.member ? baseReview.providerId : '')),
      model: String(rt.model !== undefined ? rt.model : (r.reviewModel !== undefined ? r.reviewModel : (baseReview.model || ''))).trim(),
      thinkingEffort: normalizeEffort(rt.thinkingEffort || r.reviewEffort, baseReview.thinkingEffort || 'medium'),
      quotaBucket: String(rt.quotaBucket || baseReview.quotaBucket || 'gemini-api-budget').trim(),
      label: String(rt.label || `设计审查（${reviewMember}）`).trim(),
      modelTier: String(rt.modelTier || baseReview.modelTier || 'main').trim()
    },
    heavyTarget: {
      member: heavyMember,
      providerId: inferProviderIdForMember(heavyMember, ht.providerId || r.heavyProviderId || (heavyMember === b.heavyTarget.member ? b.heavyTarget.providerId : '')),
      model: String(ht.model !== undefined ? ht.model : (r.heavyModel !== undefined ? r.heavyModel : (b.heavyTarget.model || ''))).trim(),
      thinkingEffort: normalizeEffort(ht.thinkingEffort || r.heavyEffort, b.heavyTarget.thinkingEffort || 'high'),
      quotaBucket: String(ht.quotaBucket || b.heavyTarget.quotaBucket || 'antigravity-agent').trim(),
      label: String(ht.label || `重活（${heavyMember}）`).trim(),
      modelTier: String(ht.modelTier || b.heavyTarget.modelTier || 'review').trim()
    },
    lightKeywords: normList(r.lightKeywords, b.lightKeywords),
    reviewKeywords: normList(r.reviewKeywords, b.reviewKeywords || DEFAULT_TIER_RULES.reviewKeywords),
    heavyKeywords: normList(r.heavyKeywords, b.heavyKeywords),
    lightTaskTypes: normList(r.lightTaskTypes, b.lightTaskTypes),
    reviewTaskTypes: normList(r.reviewTaskTypes, b.reviewTaskTypes || DEFAULT_TIER_RULES.reviewTaskTypes),
    heavyTaskTypes: normList(r.heavyTaskTypes, b.heavyTaskTypes),
    heavyDescLengthThreshold: Number.isFinite(threshold) && threshold >= 50 ? Math.round(threshold) : b.heavyDescLengthThreshold,
    defaultTier: defTier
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
      label: (p.lightTarget && p.lightTarget.label) ? p.lightTarget.label : `轻活（${lm}）`
    });
  }
  if (p.reviewMember && !(p.reviewTarget && p.reviewTarget.member)) {
    const rm = String(p.reviewMember).trim();
    merged.reviewTarget = Object.assign({}, cur.reviewTarget, {
      member: rm,
      providerId: inferProviderIdForMember(rm, p.reviewProviderId),
      label: (p.reviewTarget && p.reviewTarget.label) ? p.reviewTarget.label : `设计审查（${rm}）`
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
  if (p.reviewEffort !== undefined) {
    merged.reviewTarget = Object.assign({}, merged.reviewTarget || cur.reviewTarget, {
      thinkingEffort: normalizeEffort(p.reviewEffort, (cur.reviewTarget && cur.reviewTarget.thinkingEffort) || 'medium')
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
  } else if (card && freeProvidersMod.getSpec(card.id) && Array.isArray(card.models) && card.models.length) {
    const picked = freeProvidersMod.selectModelForProvider(card.id, o.task || {}, card, { manualModel });
    model = picked.model;
    modelDisplayName = picked.displayName;
    modelPurpose = picked.purpose;
    modelSelectionMode = picked.mode;
    modelSelectionReason = picked.reason;
    availableModels = picked.candidates || [];
  } else if (manualModel) {
    model = manualModel;
    modelDisplayName = manualModel;
  } else {
    if (providerId === 'gemini' && !model) {
      model = 'gemini-flash-latest';
      modelDisplayName = 'Gemini Flash Latest';
      modelPurpose = '设计审查与多模态复核（公开默认通道）';
    }
    if (card && Array.isArray(card.models) && card.models.length) {
      availableModels = card.models.filter(m => m && !m.deprecated).map(m => ({
        id: m.id,
        displayName: m.displayName || m.id,
        family: card.name || card.id,
        purpose: m.description || m.purpose || ''
      }));
    }
  }

  const thinkingEffort = normalizeEffort(target.thinkingEffort || (card && card.thinkingEffort), 'auto');
  const contextLength = (card && card.contextLength) || null;
  const quotaGateStatus = (card && card.quotaGateStatus) || 'UNMEASURED';
  let quotaSummary = 'UNMEASURED';
  if (card && card.id === 'gemini' && card.budget) {
    quotaSummary = `本地记账 HK$${Number(card.budget.monthlySpentHkd || 0).toFixed(2)} / HK$${Number(card.budget.monthlyCapHkd || 78).toFixed(2)}`;
  } else if (card && card.quota && Array.isArray(card.quota.buckets) && card.quota.buckets.length) {
    quotaSummary = card.quota.buckets.slice(0, 2).map(b => `${b.window || b.name}:${b.remainingPct}%`).join(' · ');
  } else if ((card && card.id === 'doubao' || (card && freeProvidersMod.getSpec(card.id))) && card.freeQuotaSummary) {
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
 * 判断任务属于轻活 / 设计审查 / 重活，并给出推荐执行者、联动模型、思考强度与额度池。
 */
function targetOfTier(cfg, tier) {
  if (tier === 'heavy') return cfg.heavyTarget;
  if (tier === 'review') return cfg.reviewTarget || DEFAULT_TIER_RULES.reviewTarget;
  return cfg.lightTarget;
}

function tierDisplayLabel(tier) {
  if (tier === 'heavy') return '重活';
  if (tier === 'review') return '设计审查';
  return '轻活';
}

function classifyTaskTier(task, rules, override, options) {
  const t = (task && typeof task === 'object') ? task : {};
  const cfg = normalizeTierRules(rules, DEFAULT_TIER_RULES);
  const ov = normalizeTierKey(override);
  const baseOpts = Object.assign({}, options || {}, { task: t });

  if (ov) {
    const target = targetOfTier(cfg, ov);
    const ext = enrichWithProviderPanel(target, baseOpts);
    return Object.assign({
      enabled: cfg.enabled,
      tier: ov,
      label: target.label,
      recommendedMember: target.member,
      quotaBucket: target.quotaBucket,
      modelTier: target.modelTier,
      reasons: [`手动覆盖为${tierDisplayLabel(ov)}`],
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
  let reviewScore = 0;
  let lightScore = 0;

  if (t.important === true) {
    heavyScore += 2;
    reasons.push('标记为重要任务');
  }
  const mt = String(t.modelTier || t.tier || '').trim().toLowerCase();
  if (mt === 'review') {
    reviewScore += 1;
    reasons.push(`模型档位=${mt}`);
  } else if (mt === 'main') {
    heavyScore += 1;
    reasons.push(`模型档位=${mt}`);
  }

  const tt = String(t.taskType || '').trim().toLowerCase();
  if (tt) {
    if (cfg.heavyTaskTypes.includes(tt)) {
      heavyScore += 2;
      reasons.push(`任务类型匹配重活(${tt})`);
    } else if ((cfg.reviewTaskTypes || []).includes(tt)) {
      reviewScore += 2;
      reasons.push(`任务类型匹配设计审查(${tt})`);
    } else if (cfg.lightTaskTypes.includes(tt)) {
      lightScore += 2;
      reasons.push(`任务类型匹配轻活(${tt})`);
    }
  }

  const text = [t.title || '', t.desc || '', t.expect || '', t.basis || ''].join(' ').toLowerCase();
  const heavyHits = cfg.heavyKeywords.filter(k => k && text.includes(k));
  const reviewHits = (cfg.reviewKeywords || []).filter(k => k && text.includes(k));
  const lightHits = cfg.lightKeywords.filter(k => k && text.includes(k));
  if (heavyHits.length > 0) {
    heavyScore += heavyHits.length;
    reasons.push('命中重活关键词：' + heavyHits.slice(0, 3).join('、'));
  }
  if (reviewHits.length > 0) {
    reviewScore += reviewHits.length;
    reasons.push('命中设计审查关键词：' + reviewHits.slice(0, 3).join('、'));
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

  let tier = cfg.defaultTier || 'light';
  const maxScore = Math.max(lightScore, reviewScore, heavyScore);
  if (maxScore > 0) {
    if (heavyScore === maxScore && reviewScore === maxScore) {
      tier = (t.important === true && heavyHits.length > 0) ? 'heavy' : 'review';
    } else if (heavyScore === maxScore && heavyScore > lightScore) {
      tier = 'heavy';
    } else if (reviewScore === maxScore && reviewScore > lightScore) {
      tier = 'review';
    } else {
      tier = 'light';
    }
  }

  if (reasons.length === 0) reasons.push(`无明显关键词，采用默认档位（${tierDisplayLabel(tier)}）`);
  const target = targetOfTier(cfg, tier);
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
  normalizeTierKey,
  normalizeTierRules,
  loadTierRules,
  saveTierRules,
  classifyTaskTier
};

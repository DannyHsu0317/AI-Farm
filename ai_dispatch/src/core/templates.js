// 内置通用任务模板
//
// 通用护栏规则（不可篡改，Object.freeze）：
//   1. 所有关键数据必须可追溯到原始文件位置
//   2. AI 只出初稿和异常清单，不做最终审批或确认决定
//   3. 发现异常只标注不自动修正
'use strict';

const fs = require('fs');
const path = require('path');
const { WORKSPACE, canAccessWorkspace } = require('./workspaces');

const LOCAL_TEMPLATES_FILE = 'templates.local.json';
const MAX_LOCAL_TEMPLATES_BYTES = 256 * 1024;
const MAX_LOCAL_TEMPLATES = 50;
const MAX_LIST_ITEMS = 100;
const MAX_ITEM_TEXT_LEN = 300;
const MAX_NAME_LEN = 80;
const MAX_DESC_LEN = 500;
const MAX_OUTPUT_FMT_LEN = 400;
const MAX_GUARDRAILS = 20;

const GUARDRAIL_RULES = Object.freeze([
  '所有关键数据必须可追溯到原始文件位置',
  'AI 只出初稿和异常清单，不做最终审批或确认决定',
  '发现异常只标注不自动修正'
]);

const CHECKLIST_ITEMS = Object.freeze([
  '01. 基础信息与参数汇总表',
  '02. 总体布局与尺寸说明',
  '03. 核心结构/流程说明图',
  '04. 接口与连接清单',
  '05. 关键组成条目清单（含参考编号）',
  '06. 规格计算与能力说明',
  '07. 边界条件与限值说明',
  '08. 安全防护与合规声明',
  '09. 异常处理与应急预案',
  '10. 环境适应性与防护等级说明',
  '11. 辅助系统说明（如适用）',
  '12. 风险控制与隔离指引',
  '13. 标识与标签布置说明',
  '14. 配套材料规格依据',
  '15. 性能与稳定性评估',
  '16. 自动化与控制逻辑说明',
  '17. 检验记录与测试报告',
  '18. 综合风险评估与对策表',
  '19. 安装、操作与维护手册',
  '20. 现场实拍照片与佐证附件',
  '21. 历次整改回复与闭环证据'
]);

const MONTHLY_TASK_MODULES = Object.freeze([
  { id: 'reports', title: '报表汇总', description: '月度核心报表初稿汇总编制与勾稽检查' },
  { id: 'reconciliation', title: '数据核对', description: '多源流水、往来台账与汇总数据逐项核对' },
  { id: 'documents', title: '单据整理', description: '当月常规单据摘要、分类与附件索引初稿整理' },
  { id: 'expense-compare', title: '费用对比', description: '当月与上月/预算分类对比，标注大额波动项' }
]);

const CLAIM_REVIEW_CHECKS = Object.freeze([
  { id: 'doc-completeness', title: '单据完整性', description: '检查主单据、附件、佐证材料与关联记录是否齐全且对应' },
  { id: 'value-accuracy', title: '数值正确性', description: '复核单价、明细、合计、单位与换算是否一致' },
  { id: 'duplicate-claim', title: '重复申报', description: '比对单据编号、日期、数值与关联对象识别疑似重复提交' },
  { id: 'approval-chain', title: '审批链完整性', description: '核对发起人、复核人、审批人及升级审批节点是否齐备' }
]);

const TEMPLATE_ID_ALIASES = Object.freeze({
  'na-cert-21': 'doc-checklist-tracking',
  'bom-cert-check': 'parts-list-verification',
  'monthly-accounting-pack': 'monthly-task-pack',
  'expense-audit-four-checks': 'claim-review-checks'
});

const TEMPLATES = Object.freeze([
  {
    id: 'doc-checklist-tracking',
    name: '资料清单状态跟踪',
    workspace: WORKSPACE.ENGINEERING,
    defaultTier: 'cheap',
    description: '逐项跟踪项目提交资料清单的齐套状态、缺项与责任人',
    items: CHECKLIST_ITEMS.map((title, idx) => ({
      index: idx + 1,
      title,
      status: '待提供',
      sourceRef: '',
      note: ''
    })),
    outputFormat: '状态跟踪表（项号 / 资料名称 / 当前状态 / 文件位置 / 缺项说明 / 责任人）'
  },
  {
    id: 'parts-list-verification',
    name: '清单条目核对',
    workspace: WORKSPACE.ENGINEERING,
    defaultTier: 'main',
    description: '对照主清单与证明参考文件，核对条目编号、规格参数、证明编号与有效期一致性',
    checks: [
      '条目名称与来源一致性',
      '关键规格与额定参数匹配',
      '证明编号与适用标准版本有效',
      '替代项与未确认项标红列出'
    ],
    outputFormat: '核对差异表（清单行号 / 条目编号 / 证明编号 / 差异描述 / 原始文件页码 / 待确认项）'
  },
  {
    id: 'monthly-task-pack',
    name: '月度任务包',
    workspace: WORKSPACE.ACCOUNTING,
    defaultTier: 'main',
    description: '覆盖报表汇总、数据核对、单据整理、费用对比四项月度常规动作，仅输出初稿与异常清单',
    modules: MONTHLY_TASK_MODULES,
    guardrails: GUARDRAIL_RULES,
    outputFormat: '四模块初稿 + 异常清单（数值 / 分类 / 原始文件位置 / 差异说明 / 需人工确认）'
  },
  {
    id: 'claim-review-checks',
    name: '申报审核四查',
    workspace: WORKSPACE.ACCOUNTING,
    defaultTier: 'main',
    description: '围绕单据完整性、数值正确性、重复申报、审批链完整性四查，输出异常清单',
    checks: CLAIM_REVIEW_CHECKS,
    guardrails: GUARDRAIL_RULES,
    outputFormat: '异常清单（申报单号 / 检查项 / 异常类型 / 原始文件位置 / 涉及数值 / 需人工复核）'
  }
]);

function resolveTemplateId(templateId) {
  const id = String(templateId || '').trim();
  return Object.prototype.hasOwnProperty.call(TEMPLATE_ID_ALIASES, id)
    ? TEMPLATE_ID_ALIASES[id]
    : id;
}

const BUILTIN_IDS = new Set(TEMPLATES.map(t => t.id));

function sanitizeChecklistArray(rawArr, fieldName) {
  if (!Array.isArray(rawArr)) return [];
  const out = [];
  for (const el of rawArr.slice(0, MAX_LIST_ITEMS)) {
    if (typeof el === 'string') {
      const s = el.trim().slice(0, MAX_ITEM_TEXT_LEN);
      if (s) out.push(s);
    } else if (el && typeof el === 'object' && !Array.isArray(el)) {
      const title = String(el.title || el.name || '').trim().slice(0, MAX_ITEM_TEXT_LEN);
      if (!title) continue;
      if (fieldName === 'items') {
        out.push({
          index: Number.isInteger(el.index) ? el.index : out.length + 1,
          title,
          status: String(el.status || '待提供').trim().slice(0, 40),
          sourceRef: String(el.sourceRef || '').trim().slice(0, MAX_ITEM_TEXT_LEN),
          note: String(el.note || '').trim().slice(0, MAX_ITEM_TEXT_LEN)
        });
      } else {
        out.push({
          id: String(el.id || `item-${out.length + 1}`).trim().slice(0, 64),
          title,
          description: String(el.description || '').trim().slice(0, MAX_ITEM_TEXT_LEN)
        });
      }
    }
  }
  return out;
}

function appendOnlyGuardrails(rawGuardrails) {
  // 护栏只能追加不能替换：内置通用护栏永远排在最前
  const merged = GUARDRAIL_RULES.slice();
  if (Array.isArray(rawGuardrails)) {
    for (const g of rawGuardrails) {
      if (typeof g !== 'string') continue;
      const s = g.trim().slice(0, MAX_ITEM_TEXT_LEN);
      if (!s || merged.includes(s)) continue;
      if (merged.length >= MAX_GUARDRAILS) break;
      merged.push(s);
    }
  }
  return merged;
}

function normalizeLocalTemplate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = String(raw.id || '').trim();
  const name = String(raw.name || '').trim().slice(0, MAX_NAME_LEN);
  if (!id || !name) return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  // 本地模板不得覆盖内置模板（含旧 ID 别名解析后）
  if (BUILTIN_IDS.has(id) || BUILTIN_IDS.has(resolveTemplateId(id))) return null;

  const ws = String(raw.workspace || WORKSPACE.SHARED).trim().toLowerCase();
  const workspace = Object.values(WORKSPACE).includes(ws) ? ws : WORKSPACE.SHARED;
  const tier = String(raw.defaultTier || 'cheap').trim().toLowerCase();
  const defaultTier = ['cheap', 'main', 'review'].includes(tier) ? tier : 'cheap';
  const out = {
    id,
    name,
    workspace,
    defaultTier,
    description: String(raw.description || '').trim().slice(0, MAX_DESC_LEN),
    outputFormat: String(raw.outputFormat || '结构化输出清单（含原始文件位置与待人工确认项）').trim().slice(0, MAX_OUTPUT_FMT_LEN),
    guardrails: appendOnlyGuardrails(raw.guardrails),
    source: 'local'
  };
  if (Array.isArray(raw.items)) out.items = sanitizeChecklistArray(raw.items, 'items');
  if (Array.isArray(raw.checks)) out.checks = sanitizeChecklistArray(raw.checks, 'checks');
  if (Array.isArray(raw.modules)) out.modules = sanitizeChecklistArray(raw.modules, 'modules');
  return out;
}

/** 从用户数据目录读取本地专属模板（不入仓库；超限或损坏时明确报错） */
function loadLocalTemplates(userDataDir) {
  if (!userDataDir) return [];
  const file = path.join(userDataDir, LOCAL_TEMPLATES_FILE);
  if (!fs.existsSync(file)) return [];
  const st = fs.statSync(file);
  if (st.size > MAX_LOCAL_TEMPLATES_BYTES) {
    throw new Error(`本地模板文件超过大小上限（${MAX_LOCAL_TEMPLATES_BYTES} 字节）：${LOCAL_TEMPLATES_FILE}`);
  }
  let parsed = null;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`本地模板文件损坏，无法解析 JSON：${LOCAL_TEMPLATES_FILE}`);
  }
  const list = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray(parsed.templates) ? parsed.templates : null);
  if (!list) {
    throw new Error(`本地模板文件格式无效（需为数组或含 templates 数组的对象）：${LOCAL_TEMPLATES_FILE}`);
  }
  if (list.length > MAX_LOCAL_TEMPLATES) {
    throw new Error(`本地模板数量超过上限（${MAX_LOCAL_TEMPLATES}）：${LOCAL_TEMPLATES_FILE}`);
  }
  return list.map(normalizeLocalTemplate).filter(Boolean);
}

/** 合并内置模板与本地模板（内置优先，本地模板不得覆盖内置或旧别名 ID） */
function mergeTemplates(userDataDir) {
  const local = loadLocalTemplates(userDataDir);
  if (!local.length) return TEMPLATES.slice();
  const byId = new Map();
  for (const t of TEMPLATES) byId.set(t.id, t);
  for (const lt of local) {
    if (BUILTIN_IDS.has(lt.id) || BUILTIN_IDS.has(resolveTemplateId(lt.id))) continue;
    if (!byId.has(lt.id)) byId.set(lt.id, lt);
  }
  return Array.from(byId.values());
}

function getTemplate(templateId, opts) {
  const id = resolveTemplateId(templateId);
  const pool = (opts && opts.userDataDir) ? mergeTemplates(opts.userDataDir) : TEMPLATES;
  return pool.find(t => t.id === id) || null;
}

/** 按成员权限列出可见模板（仅列规范新 ID；fail-closed：无 viewer 时仅返回 shared 模板） */
function listTemplates(viewer, opts) {
  const pool = (opts && opts.userDataDir) ? mergeTemplates(opts.userDataDir) : TEMPLATES.slice();
  if (!viewer || typeof viewer !== 'object') {
    return pool.filter(t => t.workspace === WORKSPACE.SHARED);
  }
  return pool.filter(t => canAccessWorkspace(viewer, t.workspace));
}

/** 生成模板任务提示词；受控模板强制写入通用护栏规则；缺字段安全降级 */
function buildTemplatePrompt(templateId, context, viewer, opts) {
  const tpl = getTemplate(templateId, opts);
  if (!tpl) throw new Error(`未知模板：${templateId}`);
  if (viewer !== undefined) {
    if (!viewer || !canAccessWorkspace(viewer, tpl.workspace)) {
      throw Object.assign(new Error(`无权访问工作区 ${tpl.workspace} 的模板：${tpl.id}`), { status: 403 });
    }
  }
  const ctx = context || {};
  const lines = [];
  lines.push(`【模板】${tpl.name || tpl.id}（${tpl.id}）`);
  lines.push(`【工作区】${tpl.workspace || WORKSPACE.SHARED}`);
  lines.push(`【建议档位】${tpl.defaultTier || 'cheap'}`);
  if (ctx.title) lines.push(`【任务标题】${ctx.title}`);
  if (ctx.period) lines.push(`【期间】${ctx.period}`);
  if (Array.isArray(ctx.inputs) && ctx.inputs.length) {
    lines.push('【原始文件】\n- ' + ctx.inputs.join('\n- '));
  }
  if (tpl.description) lines.push(`【说明】${tpl.description}`);

  if (tpl.id === 'doc-checklist-tracking' && Array.isArray(tpl.items)) {
    lines.push('【资料清单条目】');
    for (const item of tpl.items) {
      if (item && typeof item === 'object') lines.push(`- ${item.title || ''} [${item.status || '待提供'}]`);
      else if (typeof item === 'string') lines.push(`- ${item}`);
    }
  } else if (tpl.id === 'monthly-task-pack' && Array.isArray(tpl.modules)) {
    lines.push('【四项月度模块】');
    for (const mod of tpl.modules) {
      if (mod && typeof mod === 'object') lines.push(`- ${mod.title || ''}：${mod.description || ''}`);
      else if (typeof mod === 'string') lines.push(`- ${mod}`);
    }
  } else if (tpl.id === 'claim-review-checks' && Array.isArray(tpl.checks)) {
    lines.push('【申报审核四查】');
    for (const chk of tpl.checks) {
      if (chk && typeof chk === 'object') lines.push(`- ${chk.title || ''}：${chk.description || ''}`);
      else if (typeof chk === 'string') lines.push(`- ${chk}`);
    }
  } else {
    if (Array.isArray(tpl.items) && tpl.items.length) {
      lines.push('【资料清单条目】');
      for (const item of tpl.items) {
        if (item && typeof item === 'object') lines.push(`- ${item.title || ''} [${item.status || '待提供'}]`);
        else if (typeof item === 'string') lines.push(`- ${item}`);
      }
    }
    if (Array.isArray(tpl.modules) && tpl.modules.length) {
      lines.push('【模块清单】');
      for (const mod of tpl.modules) {
        if (mod && typeof mod === 'object') lines.push(`- ${mod.title || ''}：${mod.description || ''}`);
        else if (typeof mod === 'string') lines.push(`- ${mod}`);
      }
    }
    if (Array.isArray(tpl.checks) && tpl.checks.length) {
      lines.push('【核对要点】');
      for (const c of tpl.checks) {
        if (c && typeof c === 'object') lines.push(`- ${c.title || ''}：${c.description || ''}`);
        else if (typeof c === 'string') lines.push(`- ${c}`);
      }
    }
  }

  lines.push(`【输出要求】${tpl.outputFormat || '结构化输出清单（含原始文件位置与待人工确认项）'}`);

  const rules = (tpl.source === 'local' || tpl.workspace === WORKSPACE.ACCOUNTING)
    ? appendOnlyGuardrails(tpl.guardrails)
    : (Array.isArray(tpl.guardrails) ? tpl.guardrails : []);
  if (rules.length) {
    lines.push('');
    lines.push('【通用护栏规则（不可违反）】');
    rules.forEach((rule, idx) => {
      lines.push(`${idx + 1}. ${rule}`);
    });
  }

  return lines.join('\n');
}

module.exports = {
  LOCAL_TEMPLATES_FILE,
  MAX_LOCAL_TEMPLATES_BYTES,
  MAX_LOCAL_TEMPLATES,
  GUARDRAIL_RULES,
  CHECKLIST_ITEMS,
  MONTHLY_TASK_MODULES,
  CLAIM_REVIEW_CHECKS,
  TEMPLATE_ID_ALIASES,
  TEMPLATES,
  BUILTIN_IDS,
  resolveTemplateId,
  normalizeLocalTemplate,
  loadLocalTemplates,
  mergeTemplates,
  getTemplate,
  listTemplates,
  buildTemplatePrompt
};

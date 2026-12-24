// 内置任务模板（工程 / 会计）
//
// 会计硬性规则（不可篡改，Object.freeze）：
//   1. 数字必须可追溯到原始文件位置
//   2. AI 只出初稿和异常清单，不做最终入账决定
//   3. 异常不自动修正
'use strict';

const { WORKSPACE, canAccessWorkspace } = require('./workspaces');

const ACCOUNTING_GUARDRAILS = Object.freeze([
  '数字必须可追溯到原始文件位置',
  'AI 只出初稿和异常清单，不做最终入账决定',
  '异常不自动修正'
]);

const NA_CERT_21_ITEMS = Object.freeze([
  '01. 设备铭牌与电气参数汇总',
  '02. 整机与控制柜外形尺寸图',
  '03. 电气原理图（主电路与控制电路）',
  '04. 接线图与端子排图',
  '05. 关键元器件清单（BOM，含认证号）',
  '06. 电源规格与过流保护计算',
  '07. 短路电流额定值（SCCR）说明',
  '08. 接地与等电位联结说明',
  '09. 安全联锁与急停回路说明',
  '10. 保护罩/防护等级（IP/NEMA）说明',
  '11. 气动/液压原理图（如适用）',
  '12. 危险能量隔离与 LOTO 说明',
  '13. 警告标签与铭牌布置图',
  '14. 电缆/导线规格与温升依据',
  '15. 控制柜温升与散热说明',
  '16. PLC/安全控制器功能说明',
  '17. 出厂检验记录与测试报告',
  '18. 风险评估与安全对策表',
  '19. 安装、操作与维护手册（英文版）',
  '20. 现场照片（铭牌/柜内/急停/标签）',
  '21. 历次整改回复与闭环证据'
]);

const MONTHLY_ACCOUNTING_MODULES = Object.freeze([
  { id: 'statements', title: '报表', description: '资产负债表、利润表、现金流量表初稿编制与勾稽检查' },
  { id: 'reconciliation', title: '核对', description: '银行流水、应收应付、往来科目与库存台账逐项核对' },
  { id: 'vouchers', title: '凭证', description: '当月记账凭证摘要、科目与附件索引初稿整理' },
  { id: 'expense-compare', title: '费用对比', description: '当月与上月/预算费用分类对比，标注大额波动项' }
]);

const EXPENSE_AUDIT_FOUR_CHECKS = Object.freeze([
  { id: 'receipt-completeness', title: '票据完整性', description: '检查发票、收据、行程单、付款凭证是否齐全且对应' },
  { id: 'amount-accuracy', title: '金额正确性', description: '复核单价、税额、合计、币种与汇率换算是否一致' },
  { id: 'duplicate-claim', title: '重复报销', description: '比对发票代码/号码、日期、金额、收款方识别疑似重复提交' },
  { id: 'approval-chain', title: '审批链完整性', description: '核对申请人、直属主管、财务复核、超额审批节点是否齐备' }
]);

const TEMPLATES = Object.freeze([
  {
    id: 'na-cert-21',
    name: '北美认证 21 项资料清单状态跟踪',
    workspace: WORKSPACE.ENGINEERING,
    defaultTier: 'cheap',
    description: '逐项跟踪北美认证（UL/NFPA/NEC/ETL）21 项提交资料的齐套状态、缺项与责任人',
    items: NA_CERT_21_ITEMS.map((title, idx) => ({
      index: idx + 1,
      title,
      status: '待提供',
      sourceRef: '',
      note: ''
    })),
    outputFormat: '状态跟踪表（项号 / 资料名称 / 当前状态 / 文件位置 / 缺项说明 / 责任人）'
  },
  {
    id: 'bom-cert-check',
    name: 'BOM 证书核对',
    workspace: WORKSPACE.ENGINEERING,
    defaultTier: 'main',
    description: '对照关键元器件清单（BOM）与认证证书，核对型号、额定参数、证书编号与有效期一致性',
    checks: [
      '型号与制造商一致性',
      '额定电压/电流/频率/温度参数匹配',
      '认证编号与适用标准版本有效',
      '替代料与未认证件标红列出'
    ],
    outputFormat: '核对差异表（BOM 行号 / 器件型号 / 证书编号 / 差异描述 / 原始文件页码 / 待确认项）'
  },
  {
    id: 'monthly-accounting-pack',
    name: '月度会计任务包',
    workspace: WORKSPACE.ACCOUNTING,
    defaultTier: 'main',
    description: '覆盖报表、核对、凭证、费用对比四项月度常规动作，仅输出初稿与异常清单',
    modules: MONTHLY_ACCOUNTING_MODULES,
    guardrails: ACCOUNTING_GUARDRAILS,
    outputFormat: '四模块初稿 + 异常清单（金额 / 科目 / 原始文件位置 / 差异说明 / 需人工确认）'
  },
  {
    id: 'expense-audit-four-checks',
    name: '报销审核四查',
    workspace: WORKSPACE.ACCOUNTING,
    defaultTier: 'main',
    description: '围绕票据完整性、金额正确性、重复报销、审批链完整性四查，输出异常清单',
    checks: EXPENSE_AUDIT_FOUR_CHECKS,
    guardrails: ACCOUNTING_GUARDRAILS,
    outputFormat: '异常清单（报销单号 / 检查项 / 异常类型 / 原始文件位置 / 涉及金额 / 需人工复核）'
  }
]);

function getTemplate(templateId) {
  const id = String(templateId || '').trim();
  return TEMPLATES.find(t => t.id === id) || null;
}

/** 按成员权限列出可见模板（fail-closed：无 viewer 时仅返回 shared 模板） */
function listTemplates(viewer) {
  if (!viewer || typeof viewer !== 'object') {
    return TEMPLATES.filter(t => t.workspace === WORKSPACE.SHARED);
  }
  return TEMPLATES.filter(t => canAccessWorkspace(viewer, t.workspace));
}

/** 生成模板任务提示词；会计模板强制写入三条硬性约束；传入 viewer 时强制校验工作区权限 */
function buildTemplatePrompt(templateId, context, viewer) {
  const tpl = getTemplate(templateId);
  if (!tpl) throw new Error(`未知模板：${templateId}`);
  if (viewer !== undefined) {
    if (!viewer || !canAccessWorkspace(viewer, tpl.workspace)) {
      throw Object.assign(new Error(`无权访问工作区 ${tpl.workspace} 的模板：${tpl.id}`), { status: 403 });
    }
  }
  const ctx = context || {};
  const lines = [];
  lines.push(`【模板】${tpl.name}（${tpl.id}）`);
  lines.push(`【工作区】${tpl.workspace}`);
  lines.push(`【建议档位】${tpl.defaultTier}`);
  if (ctx.title) lines.push(`【任务标题】${ctx.title}`);
  if (ctx.period) lines.push(`【期间】${ctx.period}`);
  if (Array.isArray(ctx.inputs) && ctx.inputs.length) {
    lines.push('【原始文件】\n- ' + ctx.inputs.join('\n- '));
  }
  lines.push(`【说明】${tpl.description}`);

  if (tpl.id === 'na-cert-21') {
    lines.push('【21 项资料清单】');
    for (const item of tpl.items) {
      lines.push(`- ${item.title} [${item.status}]`);
    }
  } else if (tpl.id === 'monthly-accounting-pack') {
    lines.push('【四项月度模块】');
    for (const mod of tpl.modules) {
      lines.push(`- ${mod.title}：${mod.description}`);
    }
  } else if (tpl.id === 'expense-audit-four-checks') {
    lines.push('【报销审核四查】');
    for (const chk of tpl.checks) {
      lines.push(`- ${chk.title}：${chk.description}`);
    }
  } else if (Array.isArray(tpl.checks)) {
    lines.push('【核对要点】');
    for (const c of tpl.checks) lines.push(`- ${c}`);
  }

  lines.push(`【输出要求】${tpl.outputFormat}`);

  if (tpl.workspace === WORKSPACE.ACCOUNTING) {
    lines.push('');
    lines.push('【会计硬性约束（不可违反）】');
    ACCOUNTING_GUARDRAILS.forEach((rule, idx) => {
      lines.push(`${idx + 1}. ${rule}`);
    });
  }

  return lines.join('\n');
}

module.exports = {
  ACCOUNTING_GUARDRAILS,
  NA_CERT_21_ITEMS,
  MONTHLY_ACCOUNTING_MODULES,
  EXPENSE_AUDIT_FOUR_CHECKS,
  TEMPLATES,
  getTemplate,
  listTemplates,
  buildTemplatePrompt
};

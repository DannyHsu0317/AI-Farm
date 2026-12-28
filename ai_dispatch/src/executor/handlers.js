// AI Farm Windows 执行器 · 可插拔任务处理器
//
// 接口约定：async (task, ctx) => { result, modelUsage? }
//   - ctx: { workerId, signal, logger, dataDir }
//
// 默认处理器策略（如实反映能力，绝不伪造成功）：
//   1. 若任务 payload.messages 为数组且本地存在已启用且已配置密钥的模型服务商，
//      调用 src/core/router.js 的三档路由真实执行并记录 model-usage.json。
//   2. 否则明确返回失败（说明未配置可用模型服务商，或尚未接线本地桌面客户端执行通道）。
//
// 开发/联调可显式选择 echo 处理器（AI_FARM_HANDLER=echo）进行端到端队列冒烟测试。
'use strict';

const modelsMod = require('../core/models');
const routerMod = require('../core/router');
const templatesMod = require('../core/templates');
const executorGeminiMod = require('../core/executor-gemini');

function createEchoHandler() {
  return async function echoHandler(task, ctx) {
    if (ctx && ctx.signal && ctx.signal.aborted) {
      throw new Error('executor_shutdown');
    }
    return {
      result: {
        mode: 'echo',
        taskId: task.id,
        title: task.title,
        workspace: task.workspace || 'shared',
        handledBy: (ctx && ctx.workerId) || 'echo',
        at: Date.now()
      },
      modelUsage: null
    };
  };
}

function enforceGuardrailMessages(task, rawMessages) {
  const tpl = task && task.templateId ? templatesMod.getTemplate(task.templateId) : null;
  const isControlledWs = String((task && task.workspace) || '').toLowerCase() === 'accounting';
  if (!tpl && !isControlledWs) return rawMessages;

  // 剥离客户端可能伪造的 system / developer 消息（先 trim 再转小写），统一前置权威护栏消息
  const filtered = (Array.isArray(rawMessages) ? rawMessages : []).filter(m => {
    const role = String((m && m.role) || '').trim().toLowerCase();
    return role !== 'system' && role !== 'developer';
  });
  const sysParts = [];
  if (tpl) {
    // 不把不可信的 task.title 拼入权威 system 护栏消息
    sysParts.push(templatesMod.buildTemplatePrompt(tpl.id, { title: '' }));
  } else {
    sysParts.push('【通用护栏规则（不可违反）】\n' + templatesMod.GUARDRAIL_RULES.map((r, i) => `${i + 1}. ${r}`).join('\n'));
  }
  return [{ role: 'system', content: sysParts.join('\n\n') }].concat(filtered);
}

function createDefaultHandler(options) {
  const o = options || {};
  const dataDir = o.dataDir || '';
  const appDir = o.appDir || '';
  const callFn = typeof o.callFn === 'function' ? o.callFn : undefined;
  const guiHandler = typeof o.guiHandler === 'function' ? o.guiHandler : null;

  return async function defaultHandler(task, ctx) {
    if (ctx && ctx.signal && ctx.signal.aborted) {
      throw new Error('executor_shutdown');
    }
    const payload = (task && task.payload) || {};
    if (payload.guiAction && typeof payload.guiAction === 'object') {
      if (guiHandler) return guiHandler(task, ctx);
      throw new Error('agent-desktop GUI 执行后端为可选模块且当前未启用（需设置 AI_FARM_HANDLER=gui、完成本机安装与系统授权，且交互动作须人工审批）');
    }
    if (Array.isArray(payload.messages) && payload.messages.length > 0 && dataDir) {
      // 受控工作区护栏：必须携带合法工作区受控模板 ID 或由 admin 创建，才允许执行 payload.messages
      if (String(task.workspace || '').toLowerCase() === 'accounting') {
        const tpl = task.templateId ? templatesMod.getTemplate(task.templateId) : null;
        const isControlledTemplate = !!(tpl && tpl.workspace === 'accounting');
        const isAdminTask = task.createdByRole === 'admin';
        if (!isControlledTemplate && !isAdminTask) {
          throw new Error('受控工作区任务必须绑定合法工作区受控模板或由 admin 创建，拒绝直接执行 payload.messages');
        }
      }
      const messages = enforceGuardrailMessages(task, payload.messages);
      const loaded = modelsMod.loadModels(dataDir, appDir);
      const gemCap = o.geminiMonthlyCapHkd !== undefined ? o.geminiMonthlyCapHkd : process.env.AI_FARM_GEMINI_MONTHLY_CAP_HKD;
      const gemBudget = executorGeminiMod.checkMonthlyBudget(dataDir, gemCap);
      const registry = loaded.registry;
      if (gemBudget.capReached) {
        const hadGemini = registry.providers.some(p => p.id === 'gemini' && p.enabled);
        registry.providers = registry.providers.filter(p => p.id !== 'gemini');
        if (hadGemini && !callFn && !registry.providers.some(p => p.enabled && modelsMod.apiKeyOf(p).present)) {
          throw new Error(`已达到本月 Gemini 费用上限（HK$${gemBudget.monthlyCapHkd}），拒绝执行 Gemini API 调用`);
        }
      }
      const hasReadyProvider = callFn || registry.providers.some(
        p => p.enabled && modelsMod.apiKeyOf(p).present
      );
      if (!hasReadyProvider) {
        throw new Error('未配置已启用且含有效环境变量密钥的模型服务商，无法自动执行 API 任务');
      }
      const res = await routerMod.routeAndCall({
        registry,
        userDataDir: dataDir,
        task,
        messages,
        signal: ctx && ctx.signal,
        callFn
      });
      if (!res.ok) {
        throw new Error(res.error || '模型路由调用失败');
      }
      return {
        result: {
          mode: 'model-router',
          content: res.content,
          providerId: res.providerId,
          model: res.model,
          tier: res.tier
        },
        modelUsage: {
          providerId: res.providerId,
          model: res.model,
          tier: res.tier,
          usage: res.usage || null,
          estimatedCostUsd: res.estimatedCostUsd || 0
        }
      };
    }

    throw new Error('当前执行器未接线本地桌面客户端执行通道（如 WorkBuddy GUI），请仅投递含 payload.messages 的 API 任务或使用 AI_FARM_HANDLER=echo 进行队列联调');
  };
}

module.exports = { createEchoHandler, createDefaultHandler, enforceGuardrailMessages };

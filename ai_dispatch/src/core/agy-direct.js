'use strict';

/**
 * Antigravity（agy CLI）直派执行通道。
 *
 * 安全边界：
 *   1. 默认只读模式（--sandbox --mode plan）；非只读操作须在 IPC 层显式传 confirm:true；
 *   2. 严禁传递 --dangerously-skip-permissions；
 *   3. 固定使用 execFile（shell: false、windowsHide: true），杜绝命令注入；
 *   4. 解析失败或额度前后采样不可用时一律标 UNMEASURED，绝不猜测额度。
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const providerPanelMod = require('./provider-panel');
const { GATE_STATUS } = require('./honest-status');

const ALLOWED_EFFORTS = Object.freeze(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
const MAX_PROMPT_CHARS = 16000;
const MIN_TIMEOUT_SEC = 10;
const MAX_TIMEOUT_SEC = 300;
const DEFAULT_TIMEOUT_SEC = 90;

function resolveAgyBin(explicitBin) {
  if (explicitBin && String(explicitBin).trim()) return String(explicitBin).trim();
  if (process.env.AGY_BIN && String(process.env.AGY_BIN).trim()) return String(process.env.AGY_BIN).trim();
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const candidate = path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
    try { if (fs.existsSync(candidate)) return candidate; } catch (e) { /* ignore */ }
  }
  return process.platform === 'win32' ? 'agy.exe' : 'agy';
}

function defaultExecFile(bin, args, timeoutMs, extraOpts) {
  const xo = extraOpts || {};
  return new Promise((resolve, reject) => {
    if (xo.signal && xo.signal.aborted) {
      reject(new Error('executor_shutdown'));
      return;
    }
    const execOpts = {
      timeout: timeoutMs,
      windowsHide: true,
      shell: false,
      maxBuffer: 4 * 1024 * 1024
    };
    if (xo.signal) execOpts.signal = xo.signal;
    if (xo.cwd) {
      try {
        if (fs.existsSync(xo.cwd) && fs.statSync(xo.cwd).isDirectory()) {
          execOpts.cwd = xo.cwd;
        }
      } catch (e) { /* ignore invalid cwd */ }
    }
    execFile(bin, args, execOpts, (err, stdout, stderr) => {
      if (err) {
        if (xo.signal && xo.signal.aborted) {
          reject(new Error('executor_shutdown'));
          return;
        }
        const msg = String(stderr || err.message || err).trim();
        reject(new Error(msg || 'agy 执行失败'));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function clampTimeoutSec(val) {
  if (val === undefined || val === null || String(val).trim() === '') return DEFAULT_TIMEOUT_SEC;
  const n = Number(val);
  if (!Number.isFinite(n)) return DEFAULT_TIMEOUT_SEC;
  return Math.max(MIN_TIMEOUT_SEC, Math.min(MAX_TIMEOUT_SEC, Math.round(n)));
}

/** 构造安全的 agy --print 参数数组；永不包含 --dangerously-skip-permissions */
function buildAgyArgs(opts) {
  const o = opts || {};
  const prompt = String(o.prompt || '').trim();
  if (!prompt) throw new Error('直派提示词不能为空');
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new Error(`直派提示词过长（${prompt.length} > ${MAX_PROMPT_CHARS} 字符）`);
  }

  const timeoutSec = clampTimeoutSec(o.timeoutSec);
  const args = [
    '--print', prompt,
    '--output-format', 'json',
    '--disable-slash-commands',
    '--print-timeout', `${timeoutSec}s`
  ];

  const model = String(o.model || '').trim();
  if (model) {
    if (!/^[a-z0-9][a-z0-9._-]{1,80}$/i.test(model)) {
      throw new Error('非法的模型 ID 格式');
    }
    args.push('--model', model);
  }

  const effort = String(o.effort || '').trim().toLowerCase();
  if (effort) {
    if (!ALLOWED_EFFORTS.includes(effort)) {
      throw new Error('非法的思考强度档位：' + effort);
    }
    args.push('--effort', effort);
  }

  const readonly = o.readonly !== false;
  if (readonly) {
    args.push('--sandbox', '--mode', 'plan');
  }

  return args;
}

/** 解析 `agy --print --output-format json` 输出；非 JSON 时诚实标 UNMEASURED，成功但空内容标 FAIL */
function parseAgyPrintJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) {
    return {
      ok: false,
      status: 'EMPTY_OUTPUT',
      gateStatus: GATE_STATUS.UNMEASURED,
      conversationId: '',
      response: '',
      durationSeconds: null,
      numTurns: null,
      usage: null,
      usageMeasured: false
    };
  }
  let obj = null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed;
  } catch (e) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].startsWith('{')) continue;
      try {
        const cand = JSON.parse(lines[i]);
        if (cand && typeof cand === 'object' && !Array.isArray(cand) &&
          (Object.prototype.hasOwnProperty.call(cand, 'status') || Object.prototype.hasOwnProperty.call(cand, 'response'))) {
          obj = cand;
          break;
        }
      } catch (e2) { /* continue */ }
    }
  }

  if (obj) {
    const status = String(obj.status || '').trim().toUpperCase();
    const rawUsage = (obj.usage && typeof obj.usage === 'object') ? obj.usage : null;
    const usageMeasured = !!(rawUsage && (
      Number.isFinite(Number(rawUsage.input_tokens)) ||
      Number.isFinite(Number(rawUsage.output_tokens)) ||
      Number.isFinite(Number(rawUsage.total_tokens))
    ));
    const response = typeof obj.response === 'string' ? obj.response : '';
    const statusOk = status === 'SUCCESS' || status === 'OK';
    const hasContent = response.trim().length > 0;
    const finalStatus = !status ? 'MISSING_STATUS' : ((statusOk && !hasContent) ? 'EMPTY_RESPONSE' : status);
    const ok = statusOk && hasContent;
    return {
      ok,
      status: finalStatus,
      gateStatus: ok ? (usageMeasured ? GATE_STATUS.PASS : GATE_STATUS.UNMEASURED) : GATE_STATUS.FAIL,
      conversationId: String(obj.conversation_id || ''),
      response,
      durationSeconds: Number.isFinite(Number(obj.duration_seconds)) ? Number(obj.duration_seconds) : null,
      numTurns: Number.isFinite(Number(obj.num_turns)) ? Number(obj.num_turns) : null,
      usage: usageMeasured ? {
        inputTokens: Number(rawUsage.input_tokens) || 0,
        outputTokens: Number(rawUsage.output_tokens) || 0,
        thinkingTokens: Number(rawUsage.thinking_tokens) || 0,
        cacheReadTokens: Number(rawUsage.cache_read_tokens) || 0,
        totalTokens: Number(rawUsage.total_tokens) || 0
      } : null,
      usageMeasured
    };
  }

  return {
    ok: false,
    status: 'TEXT_FALLBACK',
    gateStatus: GATE_STATUS.FAIL,
    conversationId: '',
    response: '',
    rawPreview: text.slice(0, 200),
    durationSeconds: null,
    numTurns: null,
    usage: null,
    usageMeasured: false
  };
}

/** 对比任务执行前后 agy usage 额度变化 */
function computeUsageDelta(beforeParsed, afterParsed) {
  if (!beforeParsed || !beforeParsed.ok || !afterParsed || !afterParsed.ok) {
    return { gateStatus: GATE_STATUS.UNMEASURED, buckets: [] };
  }
  const beforeMap = new Map();
  for (const b of (beforeParsed.buckets || [])) {
    if (b && b.id) beforeMap.set(b.id, b);
  }
  const buckets = [];
  for (const a of (afterParsed.buckets || [])) {
    if (!a || !a.id) continue;
    const b = beforeMap.get(a.id);
    if (!b || b.remainingFraction == null || a.remainingFraction == null) continue;
    const deltaFraction = Math.round((a.remainingFraction - b.remainingFraction) * 1000000) / 1000000;
    const deltaPct = Math.round(deltaFraction * 10000) / 100;
    buckets.push({
      id: a.id,
      group: a.group,
      window: a.window || a.name,
      remainingPctBefore: b.remainingPct,
      remainingPctAfter: a.remainingPct,
      deltaPct,
      resetTime: a.resetTime || ''
    });
  }
  return {
    gateStatus: buckets.length ? GATE_STATUS.PASS : GATE_STATUS.UNMEASURED,
    buckets
  };
}

async function readUsageSnapshot(bin, execFn, timeoutMs) {
  try {
    let r = null;
    try {
      r = await execFn(bin, ['usage', '--json'], timeoutMs);
    } catch (eJson) {
      r = await execFn(bin, ['usage'], timeoutMs);
    }
    return providerPanelMod.parseAgyUsage(r.stdout);
  } catch (err) {
    return {
      ok: false,
      groups: [],
      buckets: [],
      gateStatus: GATE_STATUS.UNMEASURED,
      error: String((err && err.message) || err).slice(0, 160)
    };
  }
}

/** 探测本地 agy 是否可用（不消耗模型额度） */
async function probeAgyDirect(opts) {
  const o = opts || {};
  const bin = resolveAgyBin(o.agyBin);
  const execFn = typeof o.execFileFn === 'function' ? o.execFileFn : defaultExecFile;
  try {
    const r = await execFn(bin, ['models'], o.timeoutMs || 15000);
    const parsed = providerPanelMod.parseAgyModels(r.stdout);
    return {
      ok: parsed.ok,
      bin,
      modelCount: parsed.models.length,
      models: parsed.models,
      gateStatus: parsed.gateStatus,
      error: parsed.error || ''
    };
  } catch (err) {
    return {
      ok: false,
      bin,
      modelCount: 0,
      models: [],
      gateStatus: GATE_STATUS.UNMEASURED,
      error: String((err && err.message) || err).slice(0, 200)
    };
  }
}

/** 执行一次 agy 直派任务（默认 readonly=true，采样前后额度） */
async function runAgyDirectTask(opts) {
  const o = opts || {};
  const readonly = o.readonly !== false;
  const timeoutSec = clampTimeoutSec(o.timeoutSec);
  const model = String(o.model || '').trim();
  const effort = String(o.effort || '').trim().toLowerCase();
  const measureUsage = o.measureUsage !== false;
  const bin = resolveAgyBin(o.agyBin);
  const execFn = typeof o.execFileFn === 'function' ? o.execFileFn : defaultExecFile;

  let args;
  try {
    args = buildAgyArgs({ prompt: o.prompt, model, effort, readonly, timeoutSec });
  } catch (err) {
    return {
      ok: false,
      status: 'INVALID_ARGS',
      gateStatus: GATE_STATUS.FAIL,
      conversationId: '',
      model,
      effort,
      readonly,
      latencyMs: 0,
      durationSeconds: null,
      numTurns: null,
      response: '',
      usage: null,
      usageMeasured: false,
      quotaBefore: null,
      quotaAfter: null,
      quotaDelta: { gateStatus: GATE_STATUS.UNMEASURED, buckets: [] },
      error: String(err.message || err)
    };
  }

  if (o.signal && o.signal.aborted) {
    return {
      ok: false,
      status: 'ABORTED',
      gateStatus: GATE_STATUS.FAIL,
      conversationId: '',
      model,
      effort,
      readonly,
      latencyMs: 0,
      durationSeconds: null,
      numTurns: null,
      response: '',
      usage: null,
      usageMeasured: false,
      quotaBefore: null,
      quotaAfter: null,
      quotaDelta: { gateStatus: GATE_STATUS.UNMEASURED, buckets: [] },
      error: 'executor_shutdown'
    };
  }

  const quotaBefore = measureUsage ? await readUsageSnapshot(bin, execFn, 15000) : null;
  const t0 = Date.now();
  try {
    const r = await execFn(bin, args, (timeoutSec + 15) * 1000, { signal: o.signal, cwd: o.cwd });
    const latencyMs = Date.now() - t0;
    const parsed = parseAgyPrintJson(r.stdout);
    const quotaAfter = measureUsage ? await readUsageSnapshot(bin, execFn, 15000) : null;
    const quotaDelta = measureUsage ? computeUsageDelta(quotaBefore, quotaAfter) : { gateStatus: GATE_STATUS.UNMEASURED, buckets: [] };
    return {
      ok: parsed.ok,
      status: parsed.status,
      gateStatus: parsed.gateStatus,
      conversationId: parsed.conversationId || '',
      model,
      effort,
      readonly,
      latencyMs,
      durationSeconds: parsed.durationSeconds,
      numTurns: parsed.numTurns,
      response: parsed.response,
      usage: parsed.usage,
      usageMeasured: parsed.usageMeasured,
      quotaBefore: quotaBefore && quotaBefore.ok ? quotaBefore.buckets : null,
      quotaAfter: quotaAfter && quotaAfter.ok ? quotaAfter.buckets : null,
      quotaDelta,
      error: parsed.ok
        ? ''
        : (parsed.status === 'EMPTY_RESPONSE'
          ? 'agy 返回空内容，拒绝标记完成'
          : (parsed.status === 'TEXT_FALLBACK'
            ? 'agy 未返回合法 JSON 结构化结果（TEXT_FALLBACK），拒绝假完成'
            : (parsed.status === 'MISSING_STATUS'
              ? 'agy JSON 缺少有效 SUCCESS 状态，拒绝假完成'
              : ('agy 返回状态：' + parsed.status))))
    };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    return {
      ok: false,
      status: (o.signal && o.signal.aborted) ? 'ABORTED' : 'EXEC_ERROR',
      gateStatus: GATE_STATUS.FAIL,
      conversationId: '',
      model,
      effort,
      readonly,
      latencyMs,
      durationSeconds: null,
      numTurns: null,
      response: '',
      usage: null,
      usageMeasured: false,
      quotaBefore: quotaBefore && quotaBefore.ok ? quotaBefore.buckets : null,
      quotaAfter: null,
      quotaDelta: { gateStatus: GATE_STATUS.UNMEASURED, buckets: [] },
      error: String((err && err.message) || err).slice(0, 280)
    };
  }
}

module.exports = {
  ALLOWED_EFFORTS,
  MAX_PROMPT_CHARS,
  resolveAgyBin,
  buildAgyArgs,
  parseAgyPrintJson,
  computeUsageDelta,
  probeAgyDirect,
  runAgyDirectTask
};

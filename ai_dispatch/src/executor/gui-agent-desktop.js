// AI Farm Windows 执行器 · 可选 agent-desktop GUI 执行后端
//
// 借鉴思路：snapshot 获取元素 ref -> 按 ref 单步操作 -> 再 snapshot 验证。
// 安全边界（严格强制，不可被任务 payload 绕过）：
//   1. 仅作可选后端：未安装时明确报错（GUI_BACKEND_NOT_INSTALLED），绝不静默失败或伪造成功；
//   2. 默认 observe 模式：仅允许 probe / snapshot，拒绝一切点击/输入类交互动作；
//   3. 实际点击/输入动作必须先通过人工审批卡（taskId/action/approved/approvedBy/approvedAt），
//      未获审批一律拒绝，零交互调用下发；
//   4. 第一版仅支持探针与单步操作，拒绝多步数组指令；
//   5. snapshot 内容视为敏感数据：绝不写入公开日志，绝不回传云端全文，仅返回脱敏摘要；
//   6. ref 失效（STALE_REF 类）绝不盲目重试旧 ref，重新 snapshot 解析后再判定，重试上限写死 MAX_GUI_RETRIES = 2。
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const GUI_MODES = Object.freeze({
  OBSERVE: 'observe',
  APPROVED_STEP: 'approved_step'
});

const MAX_GUI_RETRIES = 2; // 硬上限：最多重快照重试 2 次（总尝试上限 3 次）
const MAX_STDOUT_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15000;

const READONLY_ACTIONS = Object.freeze(['probe', 'snapshot']);
const INTERACTIVE_ACTIONS = Object.freeze([
  'click', 'double_click', 'right_click', 'type', 'fill',
  'press', 'key', 'select', 'drag', 'scroll', 'focus'
]);
const INTERACTIVE_SET = new Set(INTERACTIVE_ACTIONS);
const STALE_REF_CODES = Object.freeze(['STALE_REF', 'ERR_STALE_REF', 'ELEMENT_NOT_FOUND_STALE', 'REF_EXPIRED']);
const STALE_REF_RE = /stale[_\s-]*ref|ref.*(expired|invalid|stale)/i;

const ALLOWED_ENV_KEYS = [
  'PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR',
  'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOME', 'LOCALAPPDATA',
  'APPDATA', 'LANG', 'LC_ALL', 'DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY'
];

function minimalEnv() {
  const out = {};
  for (const k of ALLOWED_ENV_KEYS) {
    if (process.env[k] !== undefined) out[k] = process.env[k];
  }
  return out;
}

function normalizeGuiMode(raw) {
  return String(raw || '').trim().toLowerCase() === GUI_MODES.APPROVED_STEP
    ? GUI_MODES.APPROVED_STEP
    : GUI_MODES.OBSERVE;
}

function isExecutableFile(filePath, statFn) {
  if (!filePath) return false;
  try {
    const st = (statFn || fs.statSync)(filePath);
    return !!(st && st.isFile());
  } catch (e) {
    return false;
  }
}

/**
 * Windows 下把 npm 生成的 agent-desktop.cmd/.bat/.ps1 shim 解析为同目录 node_modules 里的原生 .exe，
 * 以便始终保持 spawn(..., { shell: false })。
 */
function resolveWindowsNativeBin(candidatePath, opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const raw = String(candidatePath || '').trim();
  if (!raw || platform !== 'win32') return raw;
  const lower = raw.toLowerCase();
  if (!lower.endsWith('.cmd') && !lower.endsWith('.bat') && !lower.endsWith('.ps1')) {
    return raw;
  }
  const arch = String(o.arch || process.arch).toLowerCase();
  const primary = arch === 'arm64' ? 'agent-desktop-win32-arm64.exe' : 'agent-desktop-win32-x64.exe';
  const fallback = arch === 'arm64' ? 'agent-desktop-win32-x64.exe' : 'agent-desktop-win32-arm64.exe';
  const dir = path.dirname(raw);
  const candidates = [
    path.join(dir, 'node_modules', 'agent-desktop', 'bin', primary),
    path.join(dir, 'node_modules', 'agent-desktop', 'bin', fallback),
    path.join(dir, primary),
    path.join(dir, fallback)
  ];
  for (const exe of candidates) {
    if (isExecutableFile(exe, o.statSync)) return path.resolve(exe);
  }
  return raw;
}

/** 在显式路径或 PATH 中查找 agent-desktop 可执行文件（不使用 shell） */
function findAgentDesktopBinary(explicitBin, opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const platform = o.platform || process.platform;
  const statFn = o.statSync;
  const explicit = String(explicitBin !== undefined ? explicitBin : (env.AI_FARM_AGENT_DESKTOP_BIN || '')).trim();
  if (explicit) {
    if (!isExecutableFile(explicit, statFn)) return '';
    return resolveWindowsNativeBin(path.resolve(explicit), { platform, arch: o.arch, statSync: statFn });
  }
  const pathEnv = env.PATH || env.Path || '';
  if (!pathEnv) return '';
  const isWin = platform === 'win32';
  const sep = isWin ? ';' : ':';
  const candidates = isWin
    ? ['agent-desktop.exe', 'agent-desktop.cmd', 'agent-desktop.bat', 'agent-desktop.ps1', 'agent-desktop']
    : ['agent-desktop'];
  for (const rawDir of pathEnv.split(sep)) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    for (const name of candidates) {
      const full = path.join(dir, name);
      if (isExecutableFile(full, statFn)) {
        return resolveWindowsNativeBin(full, { platform, arch: o.arch, statSync: statFn });
      }
    }
  }
  return '';
}

function runCliCommand(binPath, args, opts) {
  const o = opts || {};
  const timeoutMs = Math.max(500, Math.min(60000, Number(o.timeoutMs) || DEFAULT_TIMEOUT_MS));
  return new Promise((resolve, reject) => {
    if (o.signal && o.signal.aborted) {
      return reject(Object.assign(new Error('操作已取消'), { code: 'ABORTED' }));
    }
    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const outChunks = [];
    const errChunks = [];
    let child;
    try {
      child = spawn(binPath, Array.isArray(args) ? args.map(String) : [], {
        shell: false,
        env: minimalEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (err) {
      return reject(err);
    }

    const cleanup = () => {
      clearTimeout(timer);
      if (o.signal && onAbort) {
        try { o.signal.removeEventListener('abort', onAbort); } catch (e) { /* ignore */ }
      }
    };
    const killChild = () => {
      try { child.kill('SIGTERM'); } catch (e) { /* ignore */ }
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* ignore */ } }, 1000);
      if (t.unref) t.unref();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killChild();
      cleanup();
      reject(Object.assign(new Error('GUI 后端命令超时'), { code: 'TIMEOUT' }));
    }, timeoutMs);
    if (timer.unref) timer.unref();

    const onAbort = () => {
      if (settled) return;
      settled = true;
      killChild();
      cleanup();
      reject(Object.assign(new Error('操作已取消'), { code: 'ABORTED' }));
    };
    if (o.signal) o.signal.addEventListener('abort', onAbort, { once: true });

    if (child.stdout) {
      child.stdout.on('data', chunk => {
        stdoutBytes += chunk.length;
        if (stdoutBytes <= MAX_STDOUT_BYTES) outChunks.push(chunk);
      });
    }
    if (child.stderr) {
      child.stderr.on('data', chunk => {
        stderrBytes += chunk.length;
        if (stderrBytes <= 65536) errChunks.push(chunk);
      });
    }
    child.once('error', err => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    child.once('close', code => {
      if (settled) return;
      settled = true;
      cleanup();
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        return reject(Object.assign(new Error('GUI 后端输出超过大小上限'), { code: 'OUTPUT_TOO_LARGE' }));
      }
      resolve({
        code: typeof code === 'number' ? code : 1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8')
      });
    });
  });
}

function runMcpStdioCall(binPath, toolName, params, opts) {
  const o = opts || {};
  const timeoutMs = Math.max(500, Math.min(60000, Number(o.timeoutMs) || DEFAULT_TIMEOUT_MS));
  return new Promise((resolve, reject) => {
    if (o.signal && o.signal.aborted) {
      return reject(Object.assign(new Error('操作已取消'), { code: 'ABORTED' }));
    }
    let settled = false;
    let buf = '';
    let totalBytes = 0;
    let child;
    try {
      child = spawn(binPath, ['mcp'], {
        shell: false,
        env: minimalEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (err) {
      return reject(err);
    }

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (o.signal) {
        try { o.signal.removeEventListener('abort', onAbort); } catch (e) { /* ignore */ }
      }
      try { child.kill('SIGTERM'); } catch (e) { /* ignore */ }
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error('GUI MCP stdio 调用超时'), { code: 'TIMEOUT' })), timeoutMs);
    if (timer.unref) timer.unref();
    const onAbort = () => finish(Object.assign(new Error('操作已取消'), { code: 'ABORTED' }));
    if (o.signal) o.signal.addEventListener('abort', onAbort, { once: true });

    child.once('error', err => finish(err));
    child.stdout.on('data', chunk => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_STDOUT_BYTES) {
        return finish(Object.assign(new Error('GUI MCP 输出超过大小上限'), { code: 'OUTPUT_TOO_LARGE' }));
      }
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg = null;
        try { msg = JSON.parse(trimmed); } catch (e) { continue; }
        if (msg && msg.id === 1 && !msg.error) {
          const req = {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: toolName, arguments: params || {} }
          };
          child.stdin.write(JSON.stringify(req) + '\n');
        } else if (msg && msg.id === 2) {
          if (msg.error) {
            return finish(Object.assign(new Error(String(msg.error.message || 'MCP error')), { code: msg.error.code || 'MCP_ERROR' }));
          }
          return finish(null, msg.result);
        }
      }
    });
    child.once('close', code => {
      if (!settled) finish(Object.assign(new Error(`GUI MCP 进程提前退出（code=${code}）`), { code: 'MCP_EXIT' }));
    });

    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'ai-farm-executor', version: '1.10.0' } }
    }) + '\n');
  });
}

function defaultNotInstalledResult(detail) {
  return {
    ok: false,
    installed: false,
    version: null,
    permissions: { status: 'unknown', detail: '未安装 agent-desktop' },
    errorCode: 'GUI_BACKEND_NOT_INSTALLED',
    error: detail || '本机未安装 agent-desktop（可选 GUI 执行后端），请先安装并完成系统权限授权后再启用'
  };
}

function parseJsonSafe(raw) {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw || '')); } catch (e) { return null; }
}

function extractErrorInfo(parsed, fallbackMsg) {
  const errObj = parsed && parsed.error && typeof parsed.error === 'object' ? parsed.error : null;
  const code = errObj && errObj.code
    ? String(errObj.code).trim()
    : (parsed && parsed.errorCode ? String(parsed.errorCode).trim() : '');
  const message = errObj && errObj.message
    ? String(errObj.message).trim()
    : (parsed && typeof parsed.error === 'string' ? parsed.error.trim() : String(fallbackMsg || '').trim());
  return { code, message: message.slice(0, 200) };
}

function isStaleRefError(resOrErr) {
  if (!resOrErr) return false;
  const info = extractErrorInfo(resOrErr, '');
  const code = String(resOrErr.errorCode || resOrErr.code || info.code || '').trim().toUpperCase();
  if (STALE_REF_CODES.includes(code)) return true;
  const msg = String(info.message || resOrErr.message || resOrErr.stderr || '');
  return STALE_REF_RE.test(msg);
}

/**
 * 解析 agent-desktop permissions 响应（兼容 1.4.1 嵌套结构与旧版扁平结构）。
 *   - 1.4.1：{ ok: true, data: { accessibility: { state }, automation: { state }, screen_recording: { state } } }
 *   - 旧版：{ status: 'granted'|'denied'|'unknown', detail?: '' }
 */
function parsePermissionsResponse(parsed) {
  const p = parseJsonSafe(parsed);
  if (!p || typeof p !== 'object') {
    return { status: 'unknown', detail: '' };
  }
  const nested = (p.data && typeof p.data === 'object' && p.data.accessibility && typeof p.data.accessibility === 'object')
    ? p.data
    : (p.accessibility && typeof p.accessibility === 'object' ? p : null);
  if (nested) {
    const a11y = String((nested.accessibility && nested.accessibility.state) || 'unknown').trim().toLowerCase();
    const parts = [`accessibility=${a11y}`];
    if (nested.automation && nested.automation.state) {
      parts.push(`automation=${String(nested.automation.state).trim().toLowerCase()}`);
    }
    if (nested.screen_recording && nested.screen_recording.state) {
      parts.push(`screen_recording=${String(nested.screen_recording.state).trim().toLowerCase()}`);
    }
    return { status: a11y || 'unknown', detail: parts.join(', ').slice(0, 200) };
  }
  if (p.permissions && typeof p.permissions === 'object' && p.permissions.status) {
    return {
      status: String(p.permissions.status).trim().toLowerCase(),
      detail: String(p.permissions.detail || '').slice(0, 200)
    };
  }
  if (p.status) {
    return {
      status: String(p.status).trim().toLowerCase(),
      detail: String(p.detail || '').slice(0, 200)
    };
  }
  return { status: 'unknown', detail: '' };
}

/** 仅在内存中 DFS 展开 snapshot tree 节点（防环与节点数上限），不对外输出全文 */
function flattenSnapshotTree(tree, maxNodes) {
  const cap = Math.max(1, Number(maxNodes) || 50000);
  const out = [];
  if (!tree) return out;
  const visited = new WeakSet();
  const stack = Array.isArray(tree) ? tree.slice().reverse() : [tree];
  while (stack.length > 0 && out.length < cap) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (visited.has(node)) continue;
    visited.add(node);
    out.push({
      ref: node.ref !== undefined ? node.ref : (node.ref_id !== undefined ? node.ref_id : ''),
      role: node.role !== undefined ? node.role : '',
      name: node.name !== undefined ? node.name : (node.label !== undefined ? node.label : ''),
      id: node.id !== undefined ? node.id : (node.identifier !== undefined ? node.identifier : '')
    });
    const children = Array.isArray(node.children) ? node.children : null;
    if (children) {
      for (let i = children.length - 1; i >= 0; i--) {
        if (children[i] && typeof children[i] === 'object') stack.push(children[i]);
      }
    }
  }
  return out;
}

/** 归一化 1.4.1 嵌套 snapshot 与旧版扁平 snapshot */
function normalizeSnapshot(rawSnapshot) {
  const raw = rawSnapshot && typeof rawSnapshot === 'object' ? rawSnapshot : {};
  const data = (raw.data && typeof raw.data === 'object' &&
    ('snapshot_id' in raw.data || 'ref_count' in raw.data || 'tree' in raw.data || 'elements' in raw.data))
    ? raw.data
    : raw;

  const isTreeShape = data.tree !== undefined && data.tree !== null;
  const flatElements = Array.isArray(data.elements)
    ? data.elements
    : (isTreeShape ? flattenSnapshotTree(data.tree) : []);
  const refElements = flatElements.filter(el => el && typeof el === 'object' && el.ref);
  const refCountRaw = data.ref_count !== undefined ? data.ref_count : data.elementCount;
  const elementCount = Number.isFinite(Number(refCountRaw))
    ? Number(refCountRaw)
    : (isTreeShape ? refElements.length : flatElements.length);

  return {
    snapshotId: String(data.snapshot_id || data.snapshotId || data.id || '').slice(0, 64),
    elements: flatElements,
    elementCount,
    complete: typeof data.complete === 'boolean' ? data.complete : undefined,
    capturedAt: Number.isFinite(Number(data.capturedAt))
      ? Number(data.capturedAt)
      : (Number.isFinite(Number(raw.capturedAt)) ? Number(raw.capturedAt) : Date.now())
  };
}

/** 按 agent-desktop 1.4.1 CLI 规范构建参数（默认输出 JSON，不传 --json） */
function buildCliActionArgs(op, params) {
  if (op === 'snapshot') return ['snapshot'];
  const p = params && typeof params === 'object' ? params : {};
  const act = String(p.action || op || '').trim().toLowerCase();
  const ref = String(p.ref || '').trim();
  const hasVal = p.value !== undefined && p.value !== null;
  switch (act) {
    case 'click':
      return ['click', ref];
    case 'double_click':
    case 'double-click':
      return ['double-click', ref];
    case 'right_click':
    case 'right-click':
      return ['right-click', ref];
    case 'focus':
      return ['focus', ref];
    case 'scroll':
      return hasVal ? ['scroll', ref, String(p.value)] : ['scroll', ref];
    case 'type':
    case 'fill':
      return ['type', ref, hasVal ? String(p.value) : ''];
    case 'press':
    case 'key':
      return hasVal ? ['press', ref, String(p.value)] : ['press', ref];
    case 'select':
      return ['select', ref, hasVal ? String(p.value) : ''];
    case 'drag':
      return ['drag', ref, hasVal ? String(p.value) : ''];
    default:
      return [act.replace(/_/g, '-'), ref];
  }
}

/** 从快照元素中解析目标 ref（不泄漏文本内容到外部结果） */
function resolveElementRef(snapshot, guiAction) {
  const snap = normalizeSnapshot(snapshot);
  const elements = snap.elements;
  const matcher = guiAction && guiAction.target && typeof guiAction.target === 'object'
    ? guiAction.target
    : null;

  if (matcher) {
    const wantId = matcher.id !== undefined ? String(matcher.id) : '';
    const wantRole = matcher.role !== undefined ? String(matcher.role).toLowerCase() : '';
    const wantName = matcher.name !== undefined ? String(matcher.name).toLowerCase() : '';
    const hit = elements.find(el => {
      if (!el || typeof el !== 'object' || !el.ref) return false;
      if (wantId && String(el.id || '') !== wantId) return false;
      if (wantRole && String(el.role || '').toLowerCase() !== wantRole) return false;
      if (wantName && String(el.name || '').toLowerCase() !== wantName) return false;
      return true;
    });
    return hit ? String(hit.ref) : '';
  }

  const explicitRef = guiAction && guiAction.ref ? String(guiAction.ref).trim() : '';
  if (!explicitRef) return '';
  if (elements.length > 0) {
    const exists = elements.some(el => el && String(el.ref || '') === explicitRef);
    return exists ? explicitRef : '';
  }
  return explicitRef;
}

/**
 * 脱敏快照摘要：严格剥离元素文本、窗口标题、应用名、输入框值与原始元素树。
 */
function summarizeSnapshot(rawSnapshot, guiAction) {
  const snap = normalizeSnapshot(rawSnapshot);
  const targetRef = guiAction ? resolveElementRef(snap, guiAction) : '';
  const summary = {
    snapshotId: snap.snapshotId,
    elementCount: snap.elementCount,
    hasTargetMatch: Boolean(targetRef),
    targetRefFound: Boolean(targetRef),
    capturedAt: snap.capturedAt
  };
  if (typeof snap.complete === 'boolean') {
    summary.complete = snap.complete;
  }
  return summary;
}

/**
 * 校验单步 GUI 操作与人工审批卡。
 *   - 拒绝多步数组指令（v1 仅支持探针 + 审批后单步）；
 *   - 默认 observe 模式一律拒绝交互动作；
 *   - 审批卡必须绑定 taskId、action，且 approved=true、含 approvedBy 与有效时间。
 */
function validateGuiApproval(task, guiAction, options) {
  const o = options || {};
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const guiMode = normalizeGuiMode(o.guiMode);

  if (!guiAction || typeof guiAction !== 'object' || Array.isArray(guiAction)) {
    return { ok: false, errorCode: 'INVALID_GUI_ACTION', error: 'guiAction 必须是单步操作对象' };
  }
  if (Array.isArray(guiAction.steps) || Array.isArray(guiAction.actions) || Array.isArray(guiAction.action)) {
    return {
      ok: false,
      errorCode: 'MULTI_STEP_NOT_SUPPORTED',
      error: '第一版 GUI 通道仅支持探针与审批后单步操作，不支持多步无人值守指令'
    };
  }
  const action = String(guiAction.action || '').trim().toLowerCase();
  if (!action) {
    return { ok: false, errorCode: 'INVALID_GUI_ACTION', error: '缺少 guiAction.action' };
  }
  if (READONLY_ACTIONS.includes(action)) {
    return { ok: true, action, requiresApproval: false };
  }
  if (!INTERACTIVE_SET.has(action)) {
    return { ok: false, errorCode: 'UNSUPPORTED_GUI_ACTION', error: `不支持的 GUI 动作：${action}` };
  }

  if (guiMode !== GUI_MODES.APPROVED_STEP) {
    return {
      ok: false,
      errorCode: 'GUI_OBSERVE_ONLY',
      error: 'GUI 后端当前处于默认 observe 模式（仅 snapshot），拒绝执行点击/输入动作'
    };
  }

  const payload = (task && task.payload && typeof task.payload === 'object') ? task.payload : {};
  const approval = guiAction.approval || payload.approval || null;
  if (!approval || typeof approval !== 'object' || approval.approved !== true) {
    return {
      ok: false,
      errorCode: 'APPROVAL_REQUIRED',
      error: '点击/输入类 GUI 动作必须经过人工审批卡批准后才可执行'
    };
  }
  const approvedBy = String(approval.approvedBy || '').trim();
  const approvedAt = Number(approval.approvedAt);
  if (!approvedBy || !Number.isFinite(approvedAt) || approvedAt <= 0) {
    return {
      ok: false,
      errorCode: 'APPROVAL_REQUIRED',
      error: '审批卡缺少有效的 approvedBy 或 approvedAt'
    };
  }
  if (approval.expiresAt !== undefined && approval.expiresAt !== null) {
    const exp = Number(approval.expiresAt);
    if (!Number.isFinite(exp) || now > exp) {
      return {
        ok: false,
        errorCode: 'APPROVAL_REQUIRED',
        error: 'GUI 操作审批卡已过期，请重新人工确认'
      };
    }
  }
  if (String(approval.taskId || '').trim() !== String((task && task.id) || '').trim()) {
    return {
      ok: false,
      errorCode: 'APPROVAL_REQUIRED',
      error: '审批卡 taskId 与当前任务不匹配'
    };
  }
  if (String(approval.action || '').trim().toLowerCase() !== action) {
    return {
      ok: false,
      errorCode: 'APPROVAL_REQUIRED',
      error: '审批卡 action 与当前操作不匹配'
    };
  }
  if (typeof o.verifyApproval === 'function' && o.verifyApproval(approval, task, guiAction) !== true) {
    return {
      ok: false,
      errorCode: 'APPROVAL_REQUIRED',
      error: '外部审批校验未通过，拒绝执行交互动作'
    };
  }

  return {
    ok: true,
    action,
    requiresApproval: true,
    approvalRef: {
      approvalId: String(approval.approvalId || '').trim(),
      approvedBy,
      approvedAt
    }
  };
}

/**
 * 探测本机 agent-desktop 安装状态、版本与系统权限状态。
 */
async function probeAgentDesktop(options) {
  const o = options || {};
  const transport = o.transport === 'mcp-stdio' ? 'mcp-stdio' : 'cli';

  if (typeof o.runner === 'function') {
    try {
      const raw = await o.runner('probe', { transport }, o);
      if (!raw || raw.installed === false) {
        return defaultNotInstalledResult(raw && raw.error);
      }
      const parsedPerms = parsePermissionsResponse(raw);
      const permStatus = parsedPerms.status || 'unknown';
      if (permStatus === 'denied') {
        return {
          ok: false,
          installed: true,
          transport,
          version: raw.version ? String(raw.version) : null,
          permissions: {
            status: 'denied',
            detail: parsedPerms.detail || '系统辅助功能权限未授权'
          },
          errorCode: 'GUI_PERMISSION_DENIED',
          error: 'agent-desktop 已安装，但系统辅助功能/桌面控制权限未授权'
        };
      }
      return {
        ok: true,
        installed: true,
        transport,
        version: raw.version ? String(raw.version) : 'unknown',
        permissions: {
          status: permStatus || 'unknown',
          detail: parsedPerms.detail || ''
        },
        errorCode: '',
        error: ''
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') return defaultNotInstalledResult();
      return {
        ok: false,
        installed: false,
        transport,
        version: null,
        permissions: { status: 'unknown', detail: '探针调用失败' },
        errorCode: (err && err.code) || 'GUI_PROBE_FAILED',
        error: String((err && err.message) || err)
      };
    }
  }

  const binPath = findAgentDesktopBinary(o.binPath);
  if (!binPath) return defaultNotInstalledResult();

  try {
    if (transport === 'mcp-stdio') {
      const res = await runMcpStdioCall(binPath, 'permissions', {}, { timeoutMs: o.timeoutMs, signal: o.signal });
      const parsed = parseJsonSafe(res);
      const permissions = parsePermissionsResponse(parsed);
      const version = (parsed && parsed.version) || (parsed && parsed.data && parsed.data.version) || 'unknown';
      if (permissions.status === 'denied') {
        return {
          ok: false,
          installed: true,
          transport,
          version: String(version),
          permissions,
          errorCode: 'GUI_PERMISSION_DENIED',
          error: 'agent-desktop 已安装，但系统权限未授权'
        };
      }
      return {
        ok: true,
        installed: true,
        transport,
        version: String(version),
        permissions,
        errorCode: '',
        error: ''
      };
    }

    const verRes = await runCliCommand(binPath, ['--version'], { timeoutMs: o.timeoutMs, signal: o.signal });
    if (verRes.code !== 0) {
      return {
        ok: false,
        installed: true,
        transport,
        version: null,
        permissions: { status: 'unknown', detail: '版本探测失败' },
        errorCode: 'GUI_PROBE_FAILED',
        error: `agent-desktop 版本探测失败（code=${verRes.code}）`
      };
    }
    const version = String(verRes.stdout || '').trim().split(/\r?\n/)[0].slice(0, 64) || 'unknown';
    let permissions = { status: 'unknown', detail: '' };
    try {
      const pRes = await runCliCommand(binPath, ['permissions'], { timeoutMs: o.timeoutMs, signal: o.signal });
      const parsed = parseJsonSafe(pRes.stdout);
      const parsedPerms = parsePermissionsResponse(parsed);
      if (parsedPerms.status !== 'unknown' || parsedPerms.detail) {
        permissions = parsedPerms;
      } else if (pRes.code !== 0) {
        permissions = { status: 'unknown', detail: '无法读取权限状态' };
      }
    } catch (e) {
      permissions = { status: 'unknown', detail: '权限探测未支持' };
    }
    if (permissions.status === 'denied') {
      return {
        ok: false,
        installed: true,
        transport,
        version,
        permissions,
        errorCode: 'GUI_PERMISSION_DENIED',
        error: 'agent-desktop 已安装，但系统辅助功能/桌面控制权限未授权'
      };
    }
    return { ok: true, installed: true, transport, version, permissions, errorCode: '', error: '' };
  } catch (err) {
    if (err && err.code === 'ENOENT') return defaultNotInstalledResult();
    return {
      ok: false,
      installed: false,
      transport,
      version: null,
      permissions: { status: 'unknown', detail: '探针执行异常' },
      errorCode: (err && err.code) || 'GUI_PROBE_FAILED',
      error: String((err && err.message) || err)
    };
  }
}

async function invokeBackend(op, params, options) {
  const o = options || {};
  const transport = o.transport === 'mcp-stdio' ? 'mcp-stdio' : 'cli';
  if (typeof o.runner === 'function') {
    return o.runner(op, params, o);
  }
  const binPath = findAgentDesktopBinary(o.binPath);
  if (!binPath) {
    const err = new Error('本机未安装 agent-desktop（可选 GUI 执行后端）');
    err.code = 'GUI_BACKEND_NOT_INSTALLED';
    throw err;
  }
  if (transport === 'mcp-stdio') {
    const res = await runMcpStdioCall(binPath, op, params, { timeoutMs: o.timeoutMs, signal: o.signal });
    return parseJsonSafe(res) || res;
  }
  const args = buildCliActionArgs(op, params);
  const r = await runCliCommand(binPath, args, { timeoutMs: o.timeoutMs, signal: o.signal });
  const parsed = parseJsonSafe(r.stdout);
  if (r.code !== 0 || (parsed && parsed.ok === false)) {
    const info = extractErrorInfo(parsed, String(r.stderr || '').trim() || `GUI 操作失败（code=${r.code}）`);
    const err = new Error(info.message || `GUI 操作失败（code=${r.code}）`);
    err.code = info.code || (STALE_REF_RE.test(err.message) ? 'STALE_REF' : 'GUI_ACTION_FAILED');
    throw err;
  }
  return parsed || { ok: true };
}

/**
 * 执行单步 GUI 任务（snapshot -> ref -> 审批校验 -> 单步操作 -> 再 snapshot 验证）。
 * 绝不向日志或返回对象写入原始 snapshot 内容。
 */
async function executeGuiTask(task, options) {
  const o = options || {};
  const guiMode = normalizeGuiMode(o.guiMode);
  const payload = (task && task.payload && typeof task.payload === 'object') ? task.payload : {};
  const guiAction = payload.guiAction;
  const logger = o.logger && typeof o.logger.info === 'function' ? o.logger : null;

  // 1. 先做结构与单步约束校验
  const preCheck = validateGuiApproval(task, guiAction, Object.assign({}, o, { guiMode }));
  if (!preCheck.ok && (preCheck.errorCode === 'INVALID_GUI_ACTION' || preCheck.errorCode === 'MULTI_STEP_NOT_SUPPORTED' || preCheck.errorCode === 'UNSUPPORTED_GUI_ACTION')) {
    return { ok: false, executed: false, errorCode: preCheck.errorCode, error: preCheck.error };
  }

  // 2. 探针检测（未安装直接明确报错）
  const probe = await probeAgentDesktop(o);
  if (!probe.ok) {
    return { ok: false, executed: false, probe, errorCode: probe.errorCode, error: probe.error };
  }

  const action = preCheck.action || String(guiAction.action || '').trim().toLowerCase();
  if (action === 'probe') {
    return {
      ok: true,
      executed: false,
      result: { mode: 'gui-agent-desktop', guiMode, action: 'probe', executed: false, probe }
    };
  }

  if (action === 'snapshot') {
    const snap = await invokeBackend('snapshot', {}, o);
    const snapshotSummary = summarizeSnapshot(snap, guiAction);
    if (logger) logger.info(`GUI snapshot 完成（elements=${snapshotSummary.elementCount}，已脱敏不记录全文）`);
    return {
      ok: true,
      executed: false,
      result: { mode: 'gui-agent-desktop', guiMode, action: 'snapshot', executed: false, snapshotSummary }
    };
  }

  // 3. 交互动作必须通过 observe 门禁与审批卡校验（未通过则零交互调用）
  if (!preCheck.ok) {
    if (logger) logger.info(`GUI 交互动作 ${action} 被拦截：${preCheck.errorCode}`);
    return { ok: false, executed: false, errorCode: preCheck.errorCode, error: preCheck.error };
  }

  // 4. 硬编码重试上限，任何 payload.maxRetries 都不能突破 MAX_GUI_RETRIES
  const attempts = [];
  let retriesUsed = 0;
  let lastPreSummary = null;

  for (let attempt = 0; attempt <= MAX_GUI_RETRIES; attempt++) {
    const preSnap = await invokeBackend('snapshot', {}, o);
    lastPreSummary = summarizeSnapshot(preSnap, guiAction);
    const targetRef = resolveElementRef(preSnap, guiAction);
    if (!targetRef) {
      attempts.push({
        attempt,
        ref: '',
        status: 'target_not_found',
        snapshotElementCount: lastPreSummary.elementCount,
        at: Date.now()
      });
      return {
        ok: false,
        executed: false,
        errorCode: 'TARGET_NOT_FOUND',
        error: '重新 snapshot 后未找到目标元素 ref，已停止操作',
        retriesUsed,
        maxRetries: MAX_GUI_RETRIES,
        attempts,
        preSnapshot: lastPreSummary
      };
    }

    let actionOk = false;
    let staleHit = false;
    let actionErrMsg = '';
    let actionErrCode = '';

    try {
      const actRes = await invokeBackend('action', {
        action,
        ref: targetRef,
        value: guiAction.value
      }, o);
      if (actRes && actRes.ok === false) {
        if (isStaleRefError(actRes)) {
          staleHit = true;
        } else {
          const info = extractErrorInfo(actRes, 'GUI 操作失败');
          actionErrCode = info.code || 'GUI_ACTION_FAILED';
          actionErrMsg = info.message || 'GUI 操作失败';
        }
      } else {
        actionOk = true;
      }
    } catch (err) {
      if (isStaleRefError(err)) {
        staleHit = true;
      } else {
        actionErrCode = String((err && err.code) || 'GUI_ACTION_FAILED');
        actionErrMsg = String((err && err.message) || err).slice(0, 200);
      }
    }

    if (staleHit) {
      const willReSnapshot = attempt < MAX_GUI_RETRIES;
      attempts.push({
        attempt,
        ref: targetRef,
        status: 'stale_ref',
        willReSnapshot,
        snapshotElementCount: lastPreSummary.elementCount,
        at: Date.now()
      });
      if (willReSnapshot) {
        retriesUsed += 1;
        continue; // 必须重新进入循环获取最新 snapshot 与新 ref，绝不复用旧 ref
      }
      return {
        ok: false,
        executed: false,
        errorCode: 'STALE_REF_RETRY_EXHAUSTED',
        error: `元素 ref 连续失效，已按上限（${MAX_GUI_RETRIES} 次）重快照重试后中止`,
        retriesUsed,
        maxRetries: MAX_GUI_RETRIES,
        attempts,
        preSnapshot: lastPreSummary
      };
    }

    if (!actionOk) {
      attempts.push({
        attempt,
        ref: targetRef,
        status: 'failed',
        errorCode: actionErrCode,
        at: Date.now()
      });
      return {
        ok: false,
        executed: false,
        errorCode: actionErrCode,
        error: actionErrMsg || 'GUI 单步操作失败',
        retriesUsed,
        maxRetries: MAX_GUI_RETRIES,
        attempts,
        preSnapshot: lastPreSummary
      };
    }

    // 5. 执行成功后再 snapshot 验证（仅返回脱敏摘要）
    attempts.push({
      attempt,
      ref: targetRef,
      status: 'succeeded',
      snapshotElementCount: lastPreSummary.elementCount,
      at: Date.now()
    });
    let postSummary = null;
    let verified = false;
    try {
      const postSnap = await invokeBackend('snapshot', {}, o);
      postSummary = summarizeSnapshot(postSnap, guiAction);
      verified = true;
    } catch (verifyErr) {
      postSummary = { snapshotId: '', elementCount: 0, hasTargetMatch: false, targetRefFound: false, capturedAt: Date.now(), verifyError: 'POST_SNAPSHOT_FAILED' };
      verified = false;
    }
    if (logger) {
      logger.info(`GUI 单步操作完成（action=${action}, ref=${targetRef}, retries=${retriesUsed}, verified=${verified}，未记录快照全文）`);
    }
    return {
      ok: true,
      executed: true,
      verified,
      result: {
        mode: 'gui-agent-desktop',
        guiMode: GUI_MODES.APPROVED_STEP,
        action,
        refUsed: targetRef,
        verified,
        preSnapshot: lastPreSummary,
        postSnapshot: postSummary,
        retriesUsed,
        maxRetries: MAX_GUI_RETRIES,
        attempts,
        approvalRef: preCheck.approvalRef
      }
    };
  }

  return {
    ok: false,
    executed: false,
    errorCode: 'STALE_REF_RETRY_EXHAUSTED',
    error: `元素 ref 连续失效，已达重试上限（${MAX_GUI_RETRIES}）`,
    retriesUsed,
    maxRetries: MAX_GUI_RETRIES,
    attempts
  };
}

/** 创建供 TaskExecutor 使用的 GUI 处理器 */
function createGuiHandler(options) {
  const baseOpts = Object.assign({}, options || {});
  return async function guiHandler(task, ctx) {
    if (ctx && ctx.signal && ctx.signal.aborted) {
      const err = new Error('executor_shutdown');
      err.code = 'ABORTED';
      throw err;
    }
    const merged = Object.assign({}, baseOpts, {
      signal: ctx && ctx.signal,
      logger: (ctx && ctx.logger) || baseOpts.logger
    });
    const out = await executeGuiTask(task, merged);
    if (!out.ok) {
      const err = new Error(out.error || 'GUI 执行失败');
      err.code = out.errorCode || 'GUI_FAILED';
      err.details = {
        errorCode: out.errorCode,
        retriesUsed: out.retriesUsed,
        maxRetries: out.maxRetries,
        attempts: out.attempts
      };
      throw err;
    }
    return { result: out.result, modelUsage: null };
  };
}

module.exports = {
  GUI_MODES,
  MAX_GUI_RETRIES,
  READONLY_ACTIONS,
  INTERACTIVE_ACTIONS,
  STALE_REF_CODES,
  normalizeGuiMode,
  resolveWindowsNativeBin,
  findAgentDesktopBinary,
  parsePermissionsResponse,
  normalizeSnapshot,
  buildCliActionArgs,
  runCliCommand,
  runMcpStdioCall,
  probeAgentDesktop,
  resolveElementRef,
  summarizeSnapshot,
  validateGuiApproval,
  executeGuiTask,
  createGuiHandler
};

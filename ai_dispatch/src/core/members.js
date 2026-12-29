// AI 成员管理：成员标准化、运行态状态机、接入通道探测
//
// 状态语义（严格区分三种，不可混淆）：
//   接入方式 access —— 官方接口 / 手动交接 / 未配置
//   连接状态 conn   —— 未验证 / 可用 / 连接失败
//   连接来源 source —— 真实探测 / 手动交接 / 模拟测试
//
// 核心约束：只有收到真实执行反馈，才允许把任务状态置为「运行中」。
// 打开客户端进程不算连接成功，也不算执行反馈。
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const {
  ACCESS, CONN, CONN_SOURCE, TASK, MEMBER_TYPE, AGENT_STATE, PERMISSION,
  normalizeMember, zhStatus, expandPath
} = require('./config');
const memberRegistry = require('./member-registry');
const statusDict = require('./status-dict');
const paths = require('../paths');

/** 展开客户端路径占位符（配置里保留 ${HOME} 等原始写法，判定时才展开） */
function resolveClient(p) {
  const ctx = paths.context();
  return expandPath(p, {
    appDir: ctx.appDir || '',
    userDataDir: ctx.userDataDir || '',
    env: process.env
  });
}

// ---------- 运行态（内存态，不落盘） ----------
// 结构： memberName -> { taskId, taskTitle, status, startedAt, updatedAt, result, log }

const runtime = Object.create(null);

function rt(name) {
  if (!runtime[name]) {
    runtime[name] = {
      taskId: null, taskTitle: '', status: TASK.IDLE,
      startedAt: null, updatedAt: null, result: '', log: ''
    };
  }
  return runtime[name];
}

/** 清空运行态（重启或测试用） */
function resetRuntime() {
  for (const k of Object.keys(runtime)) delete runtime[k];
}

/**
 * 外部 AI Agent 展示状态：只按事实推导，不手工指定，不伪造在线。
 * 没有可用的官方授权连接（conn !== 可用）时一律为「未连接」。
 */
function agentStateOf(conn, r) {
  const c = conn || {};
  const state = r || {};
  if (c.conn === CONN.FAILED) return AGENT_STATE.ERROR;
  if (c.conn !== CONN.OK) return AGENT_STATE.UNCONNECTED;
  if (state.status === TASK.RUNNING) return AGENT_STATE.EXECUTING;
  if (state.status === TASK.CONFIRM) return AGENT_STATE.WAITING_AUTH;
  if (state.status === TASK.FAILED) return AGENT_STATE.FAILED;
  return AGENT_STATE.ONLINE;
}

/** 网页入口地址：仅手动交接模式且为 https 地址时可用 */
function webEntryOf(conn) {
  const c = conn || {};
  if (c.mode !== 'manual') return '';
  return /^https:\/\//i.test(c.url || '') ? c.url : '';
}

/**
 * 组装成员对外视图。
 * 这是前端唯一能看到成员信息的入口，保证字段完整且语义一致。
 */
function memberView(name, member, opts) {
  const o = opts || {};
  const r = rt(name);
  const conn = member.connection || {};
  const memberId = memberRegistry.deriveMemberId(member, name);
  const displayName = member.displayName || name;
  const legacyNames = memberRegistry.normalizeLegacyNames(member.legacyNames, displayName);
  const lookupMap = (mapObj, fallback) => {
    if (!mapObj || typeof mapObj !== 'object') return fallback;
    if (mapObj[name] !== undefined) return mapObj[name];
    if (mapObj[memberId] !== undefined) return mapObj[memberId];
    for (const ln of legacyNames) {
      if (mapObj[ln] !== undefined) return mapObj[ln];
    }
    return fallback;
  };
  const st = lookupMap(o.stats, {}) || {};
  return {
    memberId: memberId,
    displayName: displayName,
    legacyNames: legacyNames,
    name: name,
    id: memberId,
    type: member.type || MEMBER_TYPE.WORKER,
    duty: member.duty || member.role || '',
    role: member.role || member.duty || '',
    deliverables: member.deliverables || [],
    capabilities: member.capabilities || [],
    suitableFor: member.suitableFor || [],
    notSuitableFor: member.notSuitableFor || [],
    tools: member.tools || [],
    permission: member.permission || PERMISSION.READONLY,
    accessRole: member.accessRole || 'member',
    workspace: member.workspace || 'shared',
    avatar: member.avatar || '',

    // 接入方式与连接状态（三态分离）
    access: conn.access || ACCESS.MANUAL,
    conn: conn.conn || CONN.UNVERIFIED,
    connSource: conn.source || CONN_SOURCE.MANUAL,
    connDetail: conn.detail || '',
    webUrl: webEntryOf(conn),

    // 外部 Agent 展示状态（未连接 / 在线 / 执行中 / 等待授权 / 执行失败 / 异常）
    agentState: agentStateOf(conn, r),

    // 三维正交状态字典与根因遮罩（配置 > 连接 > 执行，纯运行态不落盘）
    statusDimensions: statusDict.evaluateMember3DStatus(member, r, o.modelProbe || null),

    // 任务执行状态
    status: r.status,
    taskId: r.taskId,
    taskTitle: r.taskTitle,
    startedAt: r.startedAt,
    elapsed: r.startedAt ? Date.now() - r.startedAt : null,
    updatedAt: r.updatedAt,
    result: r.result,
    log: r.log,

    // 任务统计（来自项目任务记录）
    completedCount: st.completed || 0,
    lastRunAt: st.lastRunAt || r.updatedAt || null,

    // 任务历史与结果记录（累积，来自日志模块回填；兼容 memberId / 旧名）
    taskHistory: lookupMap(o.taskHistory, []),
    records: lookupMap(o.records, []),

    client: conn.client || '',
    providerId: conn.providerId || '',
    enabled: member.enabled !== false
  };
}

/**
 * 自定义任务分配规则：任务文本命中成员「不适合派发」关键词时返回命中条目。
 * 与渲染层 ruleHit 保持同一算法，后端在创建/派发任务时强制校验。
 */
function assignmentRuleHit(member, text) {
  const t = String(text || '').toLowerCase().replace(/\s+/g, '');
  const list = (member && member.notSuitableFor) || [];
  for (const p of list) {
    const tokens = String(p).toLowerCase().split(/[\s,，、/]+/).filter(Boolean);
    const cands = [];
    for (const tok of tokens) {
      cands.push(tok);
      const core = tok.replace(/(操作|设计|访问|修改|处理)$/, '');
      if (core.length >= 2) cands.push(core);
    }
    if (cands.some(c => c.length >= 2 && t.indexOf(c) >= 0)) return p;
  }
  return '';
}

/** 删除成员运行态（成员被删除或改名时清理） */
function clearRuntime(name) {
  delete runtime[name];
}

/** 成员改名时迁移运行态 */
function renameRuntime(oldName, newName) {
  if (!oldName || !newName || oldName === newName) return;
  if (runtime[oldName]) {
    runtime[newName] = runtime[oldName];
    delete runtime[oldName];
  }
}

/** 标记任务开始（等待交接，非运行中） */
function markHandoff(name, taskId, taskTitle) {
  const r = rt(name);
  r.status = TASK.HANDOFF;
  r.taskId = taskId;
  r.taskTitle = taskTitle || '';
  r.startedAt = Date.now();
  r.updatedAt = Date.now();
  r.log = '已派发，等待执行反馈';
  return r;
}

/** 收到真实执行反馈后才可置为运行中 */
function markRunning(name, evidence) {
  const r = rt(name);
  if (!evidence) throw new Error('缺少执行反馈证据，不能置为运行中');
  r.status = TASK.RUNNING;
  r.updatedAt = Date.now();
  r.log = evidence;
  return r;
}

/** 标记完成 */
function markDone(name, result) {
  const r = rt(name);
  r.status = TASK.DONE;
  r.result = result || r.result;
  r.updatedAt = Date.now();
  r.log = '执行完成';
  return r;
}

/** 标记失败 */
function markFailed(name, reason) {
  const r = rt(name);
  r.status = TASK.FAILED;
  r.updatedAt = Date.now();
  r.log = String(reason || '执行失败').slice(0, 200);
  return r;
}

/** 标记等待人工确认 */
function markConfirm(name) {
  const r = rt(name);
  r.status = TASK.CONFIRM;
  r.updatedAt = Date.now();
  r.log = '结果已回收，等待人工确认';
  return r;
}

// ---------- 接入通道探测 ----------

/**
 * 查找 WorkBuddy 内置 CLI（codebuddy）。
 * 不写死任何盘符或绝对路径，按以下顺序探测，找到即返回：
 *   1. 环境变量 WORKBUDDY_CLI_PATH 直接指定的 CLI
 *   2. 环境变量 WORKBUDDY_RESOURCES_PATH 指向的 resources 目录（WorkBuddy 运行时注入）
 *   3. 成员配置里 client 路径同级的 versions 目录（配置填 WorkBuddy.exe 时）
 *   4. 环境变量 WORKBUDDY_HOME（安装根目录或 versions 目录）
 *   5. 标准安装位置 %LOCALAPPDATA%\Programs\WorkBuddy(AI)\versions
 * 自定义安装目录的机器：设置 WORKBUDDY_HOME / WORKBUDDY_CLI_PATH 环境变量即可。
 */
function findWBCli(explicitPath) {
  const direct = [];
  const roots = [];
  const ex = resolveClient(explicitPath);
  if (ex) {
    // 仅当显式路径本身指向 codebuddy CLI 脚本/二进制时才加入直连候选，
    // 避免把 WorkBuddy.exe GUI 客户端当作 Node 脚本执行
    if (/^codebuddy(\.(js|cmd|exe))?$/i.test(path.basename(ex))) {
      direct.push(ex);
    }
    const exDir = path.dirname(ex);
    direct.push(path.join(exDir, 'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy'));
    roots.push(path.join(exDir, 'versions'));
    roots.push(exDir);
  }
  if (process.env.WORKBUDDY_CLI_PATH) direct.push(resolveClient(process.env.WORKBUDDY_CLI_PATH));
  if (process.env.WORKBUDDY_RESOURCES_PATH) {
    const res = process.env.WORKBUDDY_RESOURCES_PATH;
    direct.push(path.join(res, 'app.asar.unpacked', 'cli', 'bin', 'codebuddy'));
    roots.push(path.resolve(res, '..', '..'));
  }
  if (process.env.WORKBUDDY_HOME) roots.push(process.env.WORKBUDDY_HOME);
  const localApp = process.env.LOCALAPPDATA ||
    (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local') : '');
  if (localApp) {
    for (const app of ['WorkBuddy', 'WorkBuddyAI']) {
      roots.push(path.join(localApp, 'Programs', app, 'versions'));
      roots.push(path.join(localApp, 'Programs', app));
    }
  }
  // 兜底：部分机器把用户目录整体迁移到了其它盘（如 D:\Users\<用户名>\AppData\Local），
  // 此时 LOCALAPPDATA 仍指向 C 盘。按用户名到其它盘符的同一相对位置再找一遍。
  const userName = path.basename(process.env.USERPROFILE || '');
  if (userName) {
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      for (const app of ['WorkBuddy', 'WorkBuddyAI']) {
        roots.push(letter + ':\\Users\\' + userName + '\\AppData\\Local\\Programs\\' + app + '\\versions');
      }
    }
  }
  for (const p of direct) {
    if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  for (const base of roots) {
    if (!base) continue;
    try {
      const directCli = path.join(base, 'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy');
      if (fs.existsSync(directCli)) return directCli;
      // 版本号大的排前面，多版本共存时优先新版本
      const versions = fs.readdirSync(base).sort().reverse();
      for (const v of versions) {
        const p = path.join(base, v, 'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy');
        if (fs.existsSync(p)) return p;
      }
    } catch (e) { /* 目录不存在则跳过 */ }
  }
  return null;
}

/**
 * 寻找 Node 运行时（用于驱动 CLI）。
 * 候选顺序：环境变量 NODE_BIN_PATH → WorkBuddy 自带的 Node（.workbuddy-ai / .workbuddy）
 * → 当前进程可执行文件（Electron 可借 ELECTRON_RUN_AS_NODE 充当 Node，但版本较旧，仅兜底）。
 * 目录布局兼容 <dir>/versions/<ver>/node.exe 与 <dir>/<ver>/node.exe 两种。
 */
function nodeBin() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const c = [
    process.env.NODE_BIN_PATH,
    path.join(home, '.workbuddy-ai', 'binaries', 'node'),
    path.join(home, '.workbuddy', 'binaries', 'node'),
    process.execPath
  ];
  for (const p of c) {
    if (!p || !fs.existsSync(p)) continue;
    try {
      if (!fs.statSync(p).isDirectory()) return p;
      for (const base of [path.join(p, 'versions'), p]) {
        let entries = [];
        try { entries = fs.readdirSync(base).sort().reverse(); } catch (e) { continue; }
        for (const v of entries) {
          const exe = path.join(base, v, 'node.exe');
          if (fs.existsSync(exe)) return exe;
        }
      }
    } catch (e) { /* 继续尝试下一个候选 */ }
  }
  return null;
}

// 最小子进程环境白名单：仅保留系统运行必需变量与 CLI 官方代理/认证变量，
// 隔离 AI_FARM_* / OPENAI_API_KEY / GITHUB_TOKEN 等无关敏感环境变量。
const CLI_ENV_ALLOWLIST = [
  'PATH', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP',
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ComSpec',
  'LANG', 'LC_ALL', 'NO_COLOR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
  'WORKBUDDY_API_KEY', 'CODEBUDDY_API_KEY',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME'
];
const MAX_CLI_OUTPUT_BYTES = 2 * 1024 * 1024; // 2 MB

function buildCliEnv(asNode) {
  const env = {};
  for (const k of CLI_ENV_ALLOWLIST) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  if (asNode) env.ELECTRON_RUN_AS_NODE = '1';
  else delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { child.kill('SIGKILL'); }
    }
  } catch (e) {
    try { child.kill(); } catch (e2) { /* ignore */ }
  }
}

/** 执行 CLI 并归一化错误语义（最小环境变量白名单 / 独立工作目录 / 进程树超时清理 / 输出上限） */
function runCli(args, timeoutMs, opts) {
  const o = opts || {};
  const cli = findWBCli(o.explicitPath);
  if (!cli) return Promise.reject(new Error('未找到 WorkBuddy CLI'));
  const node = nodeBin();
  if (!node) return Promise.reject(new Error('未找到 Node 运行时'));
  return new Promise((resolve, reject) => {
    const asNode = path.resolve(node) === path.resolve(process.execPath);
    const env = buildCliEnv(asNode);
    const cwd = (o.cwd && fs.existsSync(o.cwd)) ? o.cwd : path.dirname(cli);
    const spawnOpts = {
      cwd,
      env,
      windowsHide: true
    };
    if (process.platform !== 'win32') spawnOpts.detached = true;

    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };

    const child = spawn(node, [cli].concat(args), spawnOpts);
    let out = '', err = '';
    let outBytes = 0, errBytes = 0;

    const timer = setTimeout(() => {
      killProcessTree(child);
      finish(new Error('CLI 超时'));
    }, Math.max(1000, Math.min(300000, Number(timeoutMs) || 90000)));

    child.on('error', e => {
      finish(new Error('CLI 启动失败：' + String((e && e.message) || e).slice(0, 120)));
    });
    child.stdout.on('data', d => {
      const buf = Buffer.isBuffer(d) ? d : Buffer.from(d);
      if (outBytes < MAX_CLI_OUTPUT_BYTES) {
        const slice = buf.slice(0, MAX_CLI_OUTPUT_BYTES - outBytes);
        out += slice.toString('utf8');
        outBytes += slice.length;
      }
    });
    child.stderr.on('data', d => {
      const buf = Buffer.isBuffer(d) ? d : Buffer.from(d);
      if (errBytes < MAX_CLI_OUTPUT_BYTES) {
        const slice = buf.slice(0, MAX_CLI_OUTPUT_BYTES - errBytes);
        err += slice.toString('utf8');
        errBytes += slice.length;
      }
    });
    child.on('close', code => {
      const txt = out + '\n' + err;
      if (/Authentication required|use \/login/i.test(txt)) {
        finish(Object.assign(new Error('CLI 需要独立登录（/login 或 API Key）'), { code: 'AUTH_REQUIRED' }));
        return;
      }
      if (/No mapping found/i.test(txt)) {
        finish(Object.assign(new Error('当前桌面端内置 CLI 不支持该接口'), { code: 'UNSUPPORTED' }));
        return;
      }
      if (code !== 0) {
        finish(new Error((err || out || ('退出码 ' + code)).slice(0, 300)));
        return;
      }
      finish(null, out);
    });
  });
}

/**
 * 探测 WorkBuddy 接入通道（只读探测，不派发任务）。
 * 返回的 source 一律为 REAL —— 这是真实探测的结果。
 */
async function probeWorkBuddy(explicitPath) {
  const cli = findWBCli(explicitPath);
  if (!cli) {
    return {
      access: ACCESS.NONE, conn: CONN.UNVERIFIED, source: CONN_SOURCE.REAL,
      detail: '未找到 WorkBuddy CLI', cli: null
    };
  }
  try {
    const v = await runCli(['--version'], 30000, { explicitPath });
    const ver = (v.match(/\d+\.\d+\.\d+/) || ['未知'])[0];
    return {
      access: ACCESS.MANUAL, conn: CONN.UNVERIFIED, source: CONN_SOURCE.REAL,
      detail: 'CLI 已就绪 ' + ver + '，等待授权', cli
    };
  } catch (e) {
    if (e.code === 'AUTH_REQUIRED') {
      return {
        access: ACCESS.MANUAL, conn: CONN.UNVERIFIED, source: CONN_SOURCE.REAL,
        detail: 'CLI 需 /login 或 API Key', cli
      };
    }
    return {
      access: ACCESS.MANUAL, conn: CONN.UNVERIFIED, source: CONN_SOURCE.REAL,
      detail: '探测失败：' + String(e.message || '').slice(0, 80), cli
    };
  }
}

/**
 * 为每个成员判定接入方式与连接状态。
 * - 配了 API（url + model）→ 接入方式=官方接口，连接状态=未验证（尚未实测）
 * - 配了客户端路径且存在 → 接入方式=手动交接
 * - 都没有 → 接入方式=未配置
 */
function classifyMember(member, detected) {
  const conn = Object.assign({}, member.connection);
  const clientExists = !!conn.client && fs.existsSync(resolveClient(conn.client));
  if (conn.mode === 'api' && conn.url && conn.model) {
    conn.access = ACCESS.API;
    conn.conn = CONN.UNVERIFIED;
    conn.source = CONN_SOURCE.REAL;
    conn.detail = conn.detail || '待验证';
  } else if (clientExists) {
    conn.access = ACCESS.MANUAL;
    conn.conn = CONN.UNVERIFIED;
    conn.source = CONN_SOURCE.MANUAL;
    conn.detail = '手动交接（客户端已就绪）';
  } else if (conn.mode === 'manual' && /^https:\/\//i.test(conn.url || '')) {
    // 网页端 Agent：只提供网页/客户端入口，没有可被程序调用的官方接口。
    // 调度台无法验证用户是否已在对方应用内登录，因此恒为「未验证」，不伪造「可用」。
    conn.access = ACCESS.MANUAL;
    conn.conn = CONN.UNVERIFIED;
    conn.source = CONN_SOURCE.MANUAL;
    conn.detail = '网页端 Agent：无官方接口，需在网页/客户端内人工操作（调度台无法验证登录状态）';
  } else {
    conn.access = ACCESS.NONE;
    conn.conn = CONN.UNVERIFIED;
    conn.source = CONN_SOURCE.MANUAL;
    conn.detail = conn.client ? '客户端路径不存在，请在设置中更正' : '未配置客户端路径';
  }
  return conn;
}

module.exports = {
  rt, resetRuntime, memberView, agentStateOf, webEntryOf, assignmentRuleHit,
  clearRuntime, renameRuntime,
  markHandoff, markRunning, markDone, markFailed, markConfirm,
  findWBCli, nodeBin, runCli, buildCliEnv, probeWorkBuddy, classifyMember, resolveClient,
  normalizeMember, zhStatus
};

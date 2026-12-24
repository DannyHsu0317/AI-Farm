#!/usr/bin/env node
// AI 辅助安装与初始化脚本
//
// 供用户的本机 AI 助理调用：先 check 检查环境，再按用户回答生成 answers.json，用 init 写入用户数据目录。
// 设计约束：
//   - 只写「用户数据目录」，不写源码目录、不改业务代码、不写任何密钥值
//   - 已存在成员配置时默认拒绝覆盖（需显式 --force，且会先备份原文件）
//   - 默认支持 --dry-run 预览，不落盘
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const config = require(path.join(ROOT, 'src', 'core', 'config'));
const modelsMod = require(path.join(ROOT, 'src', 'core', 'models'));
const schedulerMod = require(path.join(ROOT, 'src', 'core', 'scheduler'));
const platformsMod = require(path.join(ROOT, 'src', 'core', 'platforms'));
const templatesMod = require(path.join(ROOT, 'src', 'core', 'templates'));

function defaultUserDataDir(mode, env) {
  const e = env || process.env;
  const appData = e.APPDATA || (process.platform === 'win32'
    ? path.join(e.USERPROFILE || os.homedir(), 'AppData', 'Roaming')
    : path.join(os.homedir(), '.config'));
  const dirName = mode === 'installed' ? 'AI 调度台' : 'AI 调度台-开发';
  return path.join(appData, dirName);
}

function which(cmd) {
  const r = spawnSync(cmd, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) return null;
  return String(r.stdout || r.stderr || '').trim().split('\n')[0];
}

function findOpenssl() {
  if (process.env.OPENSSL_BIN && fs.existsSync(process.env.OPENSSL_BIN)) return process.env.OPENSSL_BIN;
  const r = spawnSync('openssl', ['version'], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status === 0) return String(r.stdout || '').trim() || 'openssl';
  const candidates = [
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    '/usr/bin/openssl',
    '/usr/local/bin/openssl'
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return '';
}

/** 环境检查（不修改任何文件） */
function runCheck(opts) {
  const o = opts || {};
  const userDataDir = o.userDataDir || defaultUserDataDir(o.mode || 'dev');
  const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
  const npmVer = which('npm');
  const gitVer = which('git');
  const openssl = findOpenssl();
  const electronPkg = path.join(ROOT, 'node_modules', 'electron', 'package.json');
  const electronVer = fs.existsSync(electronPkg) ? config.readJSON(electronPkg, {}).version || '' : '';
  const checks = {
    node: { ok: nodeMajor >= 18, version: process.versions.node, note: '需要 Node.js 18+（推荐 20 LTS）' },
    npm: { ok: !!npmVer, version: npmVer || '', note: '用于 npm ci / npm start / npm run dist' },
    dependencies: { ok: !!electronVer, version: electronVer || '', note: electronVer ? 'node_modules 已安装' : '请先在 ai_dispatch 目录运行 npm ci' },
    git: { ok: !!gitVer, version: gitVer || '', note: '可选：用于版本管理' },
    openssl: { ok: !!openssl, version: openssl || '', note: '可选：iOS 监控端 HTTPS 自签证书需要（Windows 可安装 Git for Windows 或设置 OPENSSL_BIN）' }
  };
  return {
    ok: checks.node.ok,
    platform: process.platform,
    arch: process.arch,
    projectRoot: ROOT,
    userDataDir: userDataDir,
    userDataExists: fs.existsSync(userDataDir),
    membersExists: fs.existsSync(path.join(userDataDir, 'data', 'members.json')),
    checks: checks,
    next: checks.node.ok && checks.dependencies.ok
      ? '环境就绪：可运行 npm test，或按 INSTALL_AI.md 收集用户回答后执行 node scripts/ai-bootstrap.js init --input answers.json --dry-run'
      : '请先安装 Node.js 20 并在 ai_dispatch 目录运行 npm ci'
  };
}

const MAX_OCCUPATION_LEN = 80;
const MAX_PRIMARY_WORK_LEN = 200;
const MAX_TOP_TASKS = 10;
const MAX_TASK_TEXT_LEN = 120;
const MAX_SUBSCRIPTIONS = 20;
const MAX_SUB_LEN = 80;

function containsSecretLikeValue(val) {
  if (val === null || val === undefined) return false;
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return false;
    return /\b(sk|pk|rk)[_-][A-Za-z0-9_-]{8,}/i.test(s) ||
      /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/.test(s) ||
      /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.test(s) ||
      /Bearer\s+[A-Za-z0-9._-]{16,}/i.test(s) ||
      /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/.test(s) ||
      /\b[0-9a-f]{40,}\b/i.test(s);
  }
  if (Array.isArray(val)) return val.some(containsSecretLikeValue);
  if (typeof val === 'object') return Object.entries(val).some(([k, v]) => containsSecretLikeValue(k) || containsSecretLikeValue(v));
  return false;
}

/** 基于访谈 profile 生成工作区、本地专属模板、护栏规则、分档建议与隐私模式 */
function buildProfilePlan(rawProfile) {
  const p = (rawProfile && typeof rawProfile === 'object') ? rawProfile : {};
  const occupation = String(p.occupation || '').trim().slice(0, MAX_OCCUPATION_LEN);
  const primaryWork = String(p.primaryWork || '').trim().slice(0, MAX_PRIMARY_WORK_LEN);
  const skippedOccupation = !occupation;
  const topTasks = Array.isArray(p.topRepetitiveTasks)
    ? p.topRepetitiveTasks.map(x => String(x || '').trim().slice(0, MAX_TASK_TEXT_LEN)).filter(Boolean).slice(0, MAX_TOP_TASKS)
    : [];
  const teamSize = Math.max(1, Math.min(50, Math.floor(Number(p.teamSize) || 1)));
  const isolationNeeded = p.isolationNeeded === true || teamSize > 1;
  const budgetLevel = ['low', 'standard', 'high'].includes(String(p.budgetLevel || '').toLowerCase())
    ? String(p.budgetLevel).toLowerCase()
    : 'low';
  const dataSensitivity = ['low', 'medium', 'high'].includes(String(p.dataSensitivity || '').toLowerCase())
    ? String(p.dataSensitivity).toLowerCase()
    : 'medium';
  const privacyMode = dataSensitivity === 'high';
  const existingSubscriptions = Array.isArray(p.existingSubscriptions)
    ? p.existingSubscriptions.map(x => String(x || '').trim().slice(0, MAX_SUB_LEN)).filter(Boolean).slice(0, MAX_SUBSCRIPTIONS)
    : [];
  const devices = Array.isArray(p.devices)
    ? p.devices.map(x => String(x || '').trim()).filter(Boolean)
    : [];
  const needMobileMonitor = p.needMobileMonitor === true;
  const needCloudQueue = privacyMode ? false : (p.needCloudQueue === true);

  const workspaces = isolationNeeded
    ? ['engineering', 'accounting', 'shared']
    : ['shared'];

  const guardrails = [
    '所有关键数据必须可追溯到原始文件位置',
    'AI 只出初稿和异常清单，不做最终审批或确认决定',
    '发现异常只标注不自动修正'
  ];
  if (privacyMode) {
    guardrails.push('高敏感数据默认纯本地处理，禁止未经确认发送至外部云端队列');
  }
  if (!skippedOccupation) {
    guardrails.push(`涉及「${occupation}」领域的关键结论需人工复核后采纳`);
  }

  const tierRecommendations = budgetLevel === 'low'
    ? {
      cheap: '默认档：用于整理、摘要、翻译、初稿与格式转换',
      main: '按需升级：仅在 cheap 失败或复杂处理时使用',
      review: '严格受限：仅重要任务或 cheap/main 均失败时使用'
    }
    : (budgetLevel === 'high'
      ? {
        cheap: '批量草稿与快速初筛',
        main: '日常主力分析与核对任务',
        review: '关键交付物与疑难复核优先使用'
      }
      : {
        cheap: '整理、摘要、初稿与格式转换',
        main: '常规分析与核对任务主力',
        review: '重要任务终审与异常复核'
      });

  const defaultWs = isolationNeeded ? 'engineering' : 'shared';
  const localTemplates = topTasks.map((taskName, idx) => ({
    id: `local-task-${idx + 1}`,
    name: taskName.slice(0, 60),
    workspace: defaultWs,
    defaultTier: idx === 0 ? 'main' : 'cheap',
    description: skippedOccupation
      ? `基于访谈生成的通用重复任务模板：${taskName}`
      : `基于「${occupation}」场景生成的本地专属模板：${taskName}`,
    checks: [
      '确认原始输入文件与版本位置',
      '执行常规整理/核对并标注异常',
      '输出待人工确认事项清单'
    ],
    guardrails,
    outputFormat: '结构化结果清单（项号 / 结果摘要 / 原始文件位置 / 异常说明 / 待人工确认）',
    source: 'local'
  }));

  return {
    occupation: occupation || '通用',
    skippedOccupation,
    primaryWork,
    teamSize,
    isolationNeeded,
    workspaces,
    existingSubscriptions,
    budgetLevel,
    dataSensitivity,
    privacyMode,
    monitorBind: privacyMode ? '127.0.0.1' : 'auto',
    needMobileMonitor,
    needCloudQueue,
    cloudQueueRecommended: !privacyMode && needCloudQueue,
    devices,
    guardrails,
    tierRecommendations,
    localTemplates
  };
}

/** 示例回答模板（给 AI 助理填写，也可复制为 answers.json） */
function answerTemplate() {
  return {
    mode: 'dev',
    includeDefaultExamples: false,
    profile: {
      occupation: '',
      primaryWork: '',
      topRepetitiveTasks: ['资料清单整理', '常规记录核对', '周期摘要汇总'],
      teamSize: 1,
      isolationNeeded: false,
      existingSubscriptions: [],
      budgetLevel: 'low',
      dataSensitivity: 'medium',
      devices: ['windows-desktop'],
      needMobileMonitor: false,
      needCloudQueue: false
    },
    scheduler: {
      coordinator: '调度官',
      parallelLimit: 2,
      autoRecommend: true
    },
    providers: [
      {
        id: 'my_llm',
        name: '我的模型服务',
        baseUrl: 'https://api.example.com/v1/chat/completions',
        apiKeyEnv: 'MY_LLM_API_KEY',
        defaultModel: 'model-name',
        models: ['model-name'],
        capabilities: ['chat', 'function-calling'],
        enabled: false
      }
    ],
    agents: [
      {
        name: '调度官', id: 'coordinator_01', platform: 'OpenAI 兼容 API（自定义）', type: '总指挥',
        role: '任务拆解、分派审核与结果汇总', duty: '任务拆解、分派审核与结果汇总',
        specialties: ['任务拆解', '计划管理'], capabilities: ['任务规划', '结果汇总'],
        taskTypes: ['analyze', 'review', 'approve'], suitableFor: ['拆解', '汇总', '审查'],
        notSuitableFor: ['设备硬件操作'], permission: '管理员', tools: ['search'],
        avatar: 'members/gpt.png', enabled: true, schedulingPriority: 9, maxConcurrency: 2,
        costLimit: { monthlyTokens: 0, maxTokensPerCall: 0 },
        connection: { mode: 'api', providerId: 'my_llm', client: '', url: '', model: '', env: '' }
      },
      {
        name: '写作助手', id: 'writer_01', platform: '手动交接（网页/客户端）', type: '文案',
        role: '技术文档与汇报材料撰写', duty: '技术文档与汇报材料撰写',
        specialties: ['技术写作', '资料整理'], capabilities: ['文档', '资料整理'],
        taskTypes: ['write', 'analyze'], suitableFor: ['文档', '报告', '总结'],
        notSuitableFor: ['代码执行'], permission: '只读', tools: [],
        avatar: 'members/doubao.png', enabled: true, schedulingPriority: 5, maxConcurrency: 1,
        costLimit: { monthlyTokens: 0, maxTokensPerCall: 0 },
        connection: { mode: 'manual', providerId: '', client: '', url: 'https://example.com', model: '', env: '' }
      }
    ],
    schedulingPlan: {
      autoSplit: false,
      autoDispatch: false,
      requireHumanApproval: true,
      notes: '自动拆解/自动派发需用户确认并配置模型接口后才可使用；默认只做规则推荐与人工确认。'
    }
  };
}

/** 校验 answers 并生成配置对象（不写文件） */
function buildFromAnswers(answers, opts) {
  const a = answers || {};
  const o = opts || {};
  const errors = [];
  if (containsSecretLikeValue(a)) {
    errors.push('answers 中检测到疑似 API Key、令牌或私钥值；请移除后仅保留环境变量名');
    return { ok: false, errors, members: {}, providers: [], scheduler: null, profilePlan: null, answers: a };
  }
  let profilePlan = null;
  if (a.profile !== undefined && a.profile !== null) {
    if (typeof a.profile !== 'object' || Array.isArray(a.profile)) {
      errors.push('answers.profile 必须是对象');
    } else {
      const rp = a.profile;
      if (rp.occupation !== undefined && String(rp.occupation || '').trim().length > MAX_OCCUPATION_LEN) {
        errors.push(`profile.occupation 超过长度上限（${MAX_OCCUPATION_LEN} 字符）`);
      }
      if (rp.primaryWork !== undefined && String(rp.primaryWork || '').trim().length > MAX_PRIMARY_WORK_LEN) {
        errors.push(`profile.primaryWork 超过长度上限（${MAX_PRIMARY_WORK_LEN} 字符）`);
      }
      if (Array.isArray(rp.topRepetitiveTasks)) {
        if (rp.topRepetitiveTasks.length > MAX_TOP_TASKS) {
          errors.push(`profile.topRepetitiveTasks 数量超过上限（${MAX_TOP_TASKS} 项）`);
        }
        rp.topRepetitiveTasks.forEach((t, idx) => {
          if (typeof t !== 'string' || t.trim().length > MAX_TASK_TEXT_LEN) {
            errors.push(`profile.topRepetitiveTasks[${idx}] 须为不超过 ${MAX_TASK_TEXT_LEN} 字符的字符串`);
          }
        });
      }
      if (Array.isArray(rp.existingSubscriptions) && rp.existingSubscriptions.length > MAX_SUBSCRIPTIONS) {
        errors.push(`profile.existingSubscriptions 数量超过上限（${MAX_SUBSCRIPTIONS} 项）`);
      }
      if (!errors.length) profilePlan = buildProfilePlan(rp);
    }
  }
  let agentsIn = Array.isArray(a.agents) ? a.agents.slice() : [];
  if (!agentsIn.length && profilePlan && a.includeDefaultExamples !== true) {
    agentsIn = [
      {
        name: '通用助手', id: 'general_01', platform: '手动交接（网页/客户端）', type: '总指挥',
        role: '任务拆解、核对汇总与人工确认前初稿', duty: '任务拆解、核对汇总与人工确认前初稿',
        specialties: ['资料整理', '核对汇总'], capabilities: ['任务规划', '结果汇总'],
        taskTypes: ['analyze', 'write', 'review'], suitableFor: ['整理', '汇总', '初稿'],
        notSuitableFor: ['未经确认的最终决策'], permission: '只读', accessRole: 'admin',
        workspace: profilePlan.isolationNeeded ? 'engineering' : 'shared',
        tools: [], avatar: 'members/gpt.png', enabled: true, schedulingPriority: 8, maxConcurrency: 1,
        costLimit: { monthlyTokens: 0, maxTokensPerCall: 0 },
        connection: { mode: 'manual', providerId: '', client: '', url: '', model: '', env: '' }
      }
    ];
    if (profilePlan.isolationNeeded) {
      agentsIn.push({
        name: '协作助手', id: 'member_01', platform: '手动交接（网页/客户端）', type: '执行',
        role: '受控工作区常规任务初稿与异常清单', duty: '受控工作区常规任务初稿与异常清单',
        specialties: ['清单核对', '异常标注'], capabilities: ['资料整理'],
        taskTypes: ['write', 'analyze'], suitableFor: ['核对', '清单'],
        notSuitableFor: ['跨工作区访问'], permission: '只读', accessRole: 'member',
        workspace: 'accounting',
        tools: [], avatar: 'members/doubao.png', enabled: true, schedulingPriority: 6, maxConcurrency: 1,
        costLimit: { monthlyTokens: 0, maxTokensPerCall: 0 },
        connection: { mode: 'manual', providerId: '', client: '', url: '', model: '', env: '' }
      });
    }
  }
  if (a.includeDefaultExamples === true) {
    const def = config.readJSON(path.join(ROOT, 'config', 'members.default.json'), {});
    for (const k of Object.keys(def)) {
      if (k.charAt(0) === '_') continue;
      if (!agentsIn.some(x => x && x.name === k)) agentsIn.push(def[k]);
    }
  }
  if (!agentsIn.length) errors.push('answers.agents 不能为空（至少配置 1 个 Agent；如想保留默认示例可设 includeDefaultExamples=true）');
  if (agentsIn.length > 100) errors.push('Agent 数量过多（上限 100）');

  const providersIn = Array.isArray(a.providers) ? a.providers : [];
  const providers = [];
  const providerIds = new Set();
  for (let i = 0; i < providersIn.length; i++) {
    const raw = providersIn[i] || {};
    const p = modelsMod.normalizeProvider(raw);
    const v = modelsMod.validateProvider(p);
    if (!v.ok) errors.push('providers[' + i + ']：' + v.errors.join('；'));
    if (providerIds.has(p.id)) errors.push('providers[' + i + ']：服务商 ID 重复 ' + p.id);
    providerIds.add(p.id);
    providers.push(p);
  }

  const members = {};
  const ids = new Set();
  for (let i = 0; i < agentsIn.length; i++) {
    const raw = Object.assign({}, agentsIn[i] || {});
    const name = String(raw.name || '').trim();
    if (!name) { errors.push('agents[' + i + ']：缺少 name'); continue; }
    if (name.length > 40 || /[\u0000-\u001f\u007f\\/:*?"<>|]/.test(name) || name.charAt(0) === '_') {
      errors.push('agents[' + i + ']：名称不合法 ' + name); continue;
    }
    if (members[name]) { errors.push('agents[' + i + ']：名称重复 ' + name); continue; }
    const id = String(raw.id || ('agent_' + (i + 1))).trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) errors.push('agents[' + i + ']（' + name + '）：id 仅支持字母、数字、下划线和连字符');
    if (ids.has(id)) errors.push('agents[' + i + ']（' + name + '）：id 重复 ' + id);
    ids.add(id);
    const connIn = raw.connection || {};
    const conn = {
      mode: connIn.mode === 'api' ? 'api' : 'manual',
      access: config.ACCESS.MANUAL,
      conn: config.CONN.UNVERIFIED,
      source: config.CONN_SOURCE.MANUAL,
      detail: '',
      client: String(connIn.client || ''),
      url: String(connIn.url || ''),
      model: String(connIn.model || ''),
      env: String(connIn.env || ''),
      providerId: String(connIn.providerId || '')
    };
    if (conn.providerId) {
      const pr = providers.find(x => x.id === conn.providerId);
      if (pr) {
        if (!conn.url) conn.url = pr.baseUrl;
        if (!conn.model) conn.model = pr.defaultModel;
        if (!conn.env) conn.env = pr.apiKeyEnv;
      } else if (!providerIds.has(conn.providerId)) {
        errors.push('agents[' + i + ']（' + name + '）：引用了未在 providers 中定义的服务商 ' + conn.providerId);
      }
    }
    if (conn.mode === 'api') {
      if (!/^https:\/\//i.test(conn.url) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(conn.url)) {
        errors.push('agents[' + i + ']（' + name + '）：API 接口地址必须为 https（本机回环可用 http）');
      }
      if (!conn.model) errors.push('agents[' + i + ']（' + name + '）：API 模式必须填写模型名称');
      if (conn.env && config.looksLikeSecret(conn.env)) errors.push('agents[' + i + ']（' + name + '）：env 只能填环境变量名，不能填密钥值');
    }
    if (conn.mode === 'manual' && conn.url && !/^https:\/\//i.test(conn.url)) {
      errors.push('agents[' + i + ']（' + name + '）：网页入口地址必须是 https');
    }
    const avatar = String(raw.avatar || '').trim();
    if (avatar && !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/.test(avatar) &&
      !(/^[A-Za-z0-9_-][A-Za-z0-9_./-]*$/.test(avatar) && avatar.indexOf('..') < 0)) {
      errors.push('agents[' + i + ']（' + name + '）：头像仅支持内置相对路径或 data:image');
    }
    const m = config.normalizeMember(Object.assign({}, raw, {
      name: name, id: id, avatar: avatar,
      role: raw.role || raw.duty || '', duty: raw.duty || raw.role || '',
      connection: conn
    }), name);
    // 进行分类（API 未探测=未验证；客户端路径存在=手动交接；https=网页手动；否则未配置）
    m.connection = classifyConnection(m);
    members[name] = m;
  }

  // 调度配置
  const scIn = a.scheduler || {};
  let coordinator = String(scIn.coordinator || '').trim();
  if (!coordinator) {
    const firstOrch = Object.values(members).find(m => m.type === config.MEMBER_TYPE.ORCHESTRATOR);
    coordinator = firstOrch ? firstOrch.name : Object.keys(members)[0] || '';
  }
  if (coordinator && !members[coordinator]) {
    errors.push('scheduler.coordinator 必须是 agents 中的成员：' + coordinator);
  }
  const scheduler = schedulerMod.normalizeScheduler({
    coordinator: coordinator,
    parallelLimit: scIn.parallelLimit,
    autoRecommend: scIn.autoRecommend
  }, config.readJSON(path.join(ROOT, 'config', 'scheduler.default.json'), schedulerMod.DEFAULT_SCHEDULER));

  return { ok: errors.length === 0, errors: errors, members: members, providers: providers, scheduler: scheduler, profilePlan: profilePlan, answers: a };
}

/** 与 core/members.classifyMember 保持一致的 Node 侧连接分类（不探测网络） */
function classifyConnection(m) {
  const c = Object.assign({}, m.connection);
  if (c.mode === 'api' && c.url && c.model) {
    c.access = config.ACCESS.API;
    c.conn = config.CONN.UNVERIFIED;
    c.source = config.CONN_SOURCE.REAL;
    c.detail = 'API 接口已配置，尚未验证（需在应用内探测或调用确认）';
    return c;
  }
  if (c.mode === 'manual') {
    if (c.client) {
      const expanded = config.expandPath(c.client, { env: process.env });
      if (fs.existsSync(expanded)) {
        c.access = config.ACCESS.MANUAL; c.conn = config.CONN.UNVERIFIED;
        c.source = config.CONN_SOURCE.MANUAL; c.detail = '检测到本机客户端（仅启动，不代表已登录）';
        return c;
      }
      c.access = config.ACCESS.NONE; c.conn = config.CONN.UNVERIFIED;
      c.source = config.CONN_SOURCE.MANUAL; c.detail = '未在本机找到客户端，请安装后修正路径';
      return c;
    }
    if (/^https:\/\//i.test(c.url || '')) {
      c.access = config.ACCESS.MANUAL; c.conn = config.CONN.UNVERIFIED;
      c.source = config.CONN_SOURCE.MANUAL; c.detail = '网页端手动交接（调度台无法验证登录状态）';
      return c;
    }
  }
  c.access = config.ACCESS.NONE; c.conn = config.CONN.UNVERIFIED;
  c.source = config.CONN_SOURCE.MANUAL;
  c.detail = '未配置接口/客户端/网页入口（可稍后在成员管理中编辑）';
  return c;
}

/** 将 answers 生成的配置写入用户数据目录（默认 dry-run 不写） */
function initFromAnswers(answers, opts) {
  const o = opts || {};
  const ans = (answers && typeof answers === 'object') ? answers : {};
  const userDataDir = o.userDataDir || defaultUserDataDir(o.mode || ans.mode || 'dev');
  const dataDir = path.join(userDataDir, 'data');
  const built = buildFromAnswers(answers, o);
  if (!built.ok) return { ok: false, errors: built.errors, dryRun: !!o.dryRun, userDataDir: userDataDir };

  const membersFile = path.join(dataDir, 'members.json');
  const modelsFile = path.join(userDataDir, 'models.json');
  const schedulerFile = path.join(userDataDir, 'scheduler.json');
  const localTemplatesFile = path.join(userDataDir, templatesMod.LOCAL_TEMPLATES_FILE);
  const planFile = path.join(userDataDir, 'scheduling-plan.md');
  const monitorConfigFile = path.join(userDataDir, 'monitor', 'config.json');
  const hasProvidersKey = Array.isArray(ans.providers);
  const hasLocalTemplates = !!(built.profilePlan && built.profilePlan.localTemplates.length > 0);
  const privacyMode = !!(built.profilePlan && built.profilePlan.privacyMode === true);
  const existing = fs.existsSync(membersFile);

  const targetFiles = [membersFile]
    .concat(hasProvidersKey ? [modelsFile] : [])
    .concat(hasLocalTemplates ? [localTemplatesFile] : [])
    .concat(privacyMode ? [monitorConfigFile] : [])
    .concat([schedulerFile, planFile]);
  const existingFiles = targetFiles.filter(f => fs.existsSync(f));

  if (!o.dryRun && existingFiles.length > 0 && !o.force) {
    return {
      ok: false,
      errors: ['目标位置已存在配置（' + existingFiles.join(', ') + '）；为避免覆盖现有数据已停止。确认要覆盖请加 --force（会先备份全部原文件）'],
      dryRun: false,
      existingFiles,
      userDataDir: userDataDir
    };
  }

  const plan = [];
  plan.push('# 调度方案 · 由 ai-bootstrap 生成');
  plan.push('');
  plan.push('- 生成时间：' + new Date().toISOString());
  plan.push('- 用户数据目录：' + userDataDir);
  plan.push('- 总调度官：' + (built.scheduler.coordinator || '（未指定）'));
  plan.push('- 全局并行上限：' + built.scheduler.parallelLimit);
  plan.push('- 规则自动推荐：' + (built.scheduler.autoRecommend ? '开启（仅推荐，需人工确认后写入负责人）' : '关闭'));
  plan.push('- Agent 数量：' + Object.keys(built.members).length + '（动态配置，不限制为六个）');
  plan.push('');
  plan.push('## Agent 清单');
  plan.push('');
  plan.push('| 名称 | 类型 | 平台/渠道 | 专业领域 | 任务类型 | 接入方式 | 优先级 | 并发 | 月度Token上限 |');
  plan.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const m of Object.values(built.members)) {
    plan.push('| ' + [m.name, m.type, m.platform || '—', (m.specialties || []).join('、') || '—',
      (m.taskTypes || []).join('、') || '—', m.connection.access + ' / ' + m.connection.conn,
      m.schedulingPriority, m.maxConcurrency, (m.costLimit && m.costLimit.monthlyTokens) || '不限'].join(' | ') + ' |');
  }
  plan.push('');
  plan.push('## 调度规则');
  plan.push('');
  plan.push(built.scheduler.rulesDoc || schedulerMod.DEFAULT_SCHEDULER.rulesDoc || '');
  plan.push('');
  if (built.profilePlan) {
    const pp = built.profilePlan;
    plan.push('## 用户场景与隐私配置（仅留本机，不上传）');
    plan.push('');
    plan.push('- 场景定位：' + (pp.skippedOccupation ? '通用（已跳过职业填写）' : pp.occupation));
    plan.push('- 工作区划分：' + pp.workspaces.join(' / '));
    plan.push('- 数据敏感程度：' + pp.dataSensitivity + (pp.privacyMode ? '（已启用隐私模式：纯本地，监控仅绑 127.0.0.1，不建议启用云端队列）' : ''));
    plan.push('- 预算档位：' + pp.budgetLevel + '（cheap=' + pp.tierRecommendations.cheap + '；main=' + pp.tierRecommendations.main + '；review=' + pp.tierRecommendations.review + '）');
    plan.push('- 本地专属模板数量：' + pp.localTemplates.length);
    plan.push('');
  }
  plan.push('> 自动拆解 / 自动派发默认不开启：需要模型服务与密钥由用户自行配置并验证后，在界面中手动触发；未接入的平台保持手动交接并如实显示未验证。');
  plan.push('> 密钥不会写入任何生成文件；请按 INSTALL_AI.md 在系统环境变量中设置，重启调度台后生效。');
  const planText = plan.join('\n') + '\n';

  if (o.dryRun) {
    return {
      ok: true, dryRun: true, userDataDir: userDataDir,
      wouldWrite: targetFiles,
      wouldOverwrite: existingFiles.length > 0,
      existingFiles,
      agentCount: Object.keys(built.members).length,
      coordinator: built.scheduler.coordinator,
      profilePlan: built.profilePlan,
      members: built.members, providers: built.providers, scheduler: built.scheduler
    };
  }

  try {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const backups = [];
    if (o.force && existingFiles.length > 0) {
      const ts = Date.now();
      for (const ef of existingFiles) {
        const bak = ef + '.bak-' + ts;
        fs.copyFileSync(ef, bak);
        backups.push(bak);
      }
    }
    // 写成员：直接使用 config.saveMembers（带墓碑清理，保存为应用原生格式）
    const tomb = existing && o.force ? [] : config.loadDeletedMemberNames(membersFile);
    config.saveMembers(membersFile, built.members, tomb);
    if (hasProvidersKey) {
      modelsMod.saveModels(userDataDir, { schemaVersion: 1, providers: built.providers });
    }
    if (hasLocalTemplates) {
      config.writeJSON(localTemplatesFile, {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        templates: built.profilePlan.localTemplates
      });
    }
    if (privacyMode) {
      const monDir = path.dirname(monitorConfigFile);
      if (!fs.existsSync(monDir)) fs.mkdirSync(monDir, { recursive: true, mode: 0o700 });
      const prevMon = fs.existsSync(monitorConfigFile) ? (config.readJSON(monitorConfigFile, {}) || {}) : {};
      const nextMon = Object.assign({}, prevMon, { bind: '127.0.0.1' });
      fs.writeFileSync(monitorConfigFile, JSON.stringify(nextMon, null, 2), { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(monitorConfigFile, 0o600); } catch (e) { /* ignore on Windows */ }
    }
    schedulerMod.saveScheduler(userDataDir, {
      coordinator: built.scheduler.coordinator,
      parallelLimit: built.scheduler.parallelLimit,
      autoRecommend: built.scheduler.autoRecommend
    }, ROOT);
    fs.writeFileSync(planFile, planText, 'utf8');
    return {
      ok: true, dryRun: false, userDataDir: userDataDir,
      written: targetFiles,
      backups,
      agentCount: Object.keys(built.members).length,
      coordinator: built.scheduler.coordinator,
      providerCount: built.providers.length,
      localTemplateCount: hasLocalTemplates ? built.profilePlan.localTemplates.length : 0,
      profilePlan: built.profilePlan,
      note: '成员/模型/调度/本地模板配置已写入用户数据目录；未写入任何密钥；首次启动前请设置所需环境变量。'
    };
  } catch (err) {
    return { ok: false, errors: ['写入配置失败：' + String(err.message || err)], userDataDir: userDataDir };
  }
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--force') args.force = true;
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--stdin') args.stdin = true;
    else if (a === '--input' && argv[i + 1]) args.input = argv[++i];
    else if (a === '--user-data-dir' && argv[i + 1]) args.userDataDir = argv[++i];
    else if (a === '--mode' && argv[i + 1]) args.mode = argv[++i];
    else if (a.startsWith('--')) { args.error = '未知参数：' + a; }
    else args._.push(a);
  }
  return args;
}

function usage() {
  return [
    'AI 调度台 · AI 辅助安装与初始化脚本',
    '',
    '用法：',
    '  node scripts/ai-bootstrap.js check [--mode dev|installed] [--user-data-dir <dir>]',
    '  node scripts/ai-bootstrap.js template',
    '  node scripts/ai-bootstrap.js init --input answers.json [--dry-run] [--force] [--mode dev|installed] [--user-data-dir <dir>]',
    '  node scripts/ai-bootstrap.js init --stdin [--dry-run] [--force]',
    '',
    '说明：',
    '  - mode=dev 对应 npm start 开发运行（%APPDATA%\\AI 调度台-开发）',
    '  - mode=installed 对应安装版（%APPDATA%\\AI 调度台）',
    '  - 脚本永不接收/写入密钥值，只接受 apiKeyEnv 环境变量名',
    '  - answers.json 没有 agents 时默认拒绝；includeDefaultExamples=true 会保留六个默认示例'
  ].join('\n');
}

function main(argv) {
  const args = parseArgs(argv || process.argv.slice(2));
  if (args.help) { console.log(usage()); return 0; }
  if (args.error) { console.error(args.error); console.error(usage()); return 2; }
  const cmd = args._[0] || 'help';
  const opts = { mode: args.mode || 'dev', userDataDir: args.userDataDir, dryRun: !!args.dryRun, force: !!args.force };

  if (cmd === 'help') { console.log(usage()); return 0; }
  if (cmd === 'check') {
    const r = runCheck(opts);
    console.log(JSON.stringify(r, null, 2));
    return r.ok ? 0 : 1;
  }
  if (cmd === 'template') {
    console.log(JSON.stringify(answerTemplate(), null, 2));
    return 0;
  }
  if (cmd === 'init') {
    let text = '';
    try {
      if (args.stdin) text = fs.readFileSync(0, 'utf8');
      else if (args.input) text = fs.readFileSync(path.resolve(args.input), 'utf8');
      else { console.error('缺少 --input answers.json 或 --stdin'); return 2; }
    } catch (e) {
      console.error('读取 answers 失败：' + e.message);
      return 2;
    }
    let answers = null;
    try { answers = JSON.parse(text); } catch (e) {
      console.error('answers 不是合法 JSON：' + e.message);
      return 2;
    }
    if (answers && typeof answers === 'object' && !opts.userDataDir && !args.mode && answers.mode) opts.mode = answers.mode;
    const r = initFromAnswers(answers, opts);
    console.log(JSON.stringify(r.ok ? r : { ok: false, errors: r.errors, dryRun: r.dryRun, userDataDir: r.userDataDir }, null, 2));
    return r.ok ? 0 : 1;
  }
  console.error('未知命令：' + cmd);
  console.error(usage());
  return 2;
}

module.exports = { runCheck, answerTemplate, buildProfilePlan, buildFromAnswers, initFromAnswers, parseArgs, defaultUserDataDir, findOpenssl };

if (require.main === module) process.exit(main());
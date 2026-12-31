#!/usr/bin/env node
/**
 * AI Farm Monitor · iOS ↔ Cloud Server API 数据契约校验（纯云端版）
 *
 * 启动隔离临时目录中的纯 Node 云端队列服务（ai_dispatch/src/server/server.js），
 * 逐一验证 iOS 端 CloudConsoleClient 会调用的全部接口、响应字段、运行时值类型、
 * Swift Optionality / CodingKeys 映射、Model/View 回归以及严格 ATS 配置。
 *
 * 特点：
 *   - 纯云端 HTTPS 架构，不依赖桌面本地监控通道、Tailscale、自签名证书或 OpenSSL；
 *   - 始终在临时目录运行，零副作用，不接触任何真实用户数据；
 *   - 支持 `--require-swift-decode`（macOS CI 具备 swiftc 时强制编译执行 verify_cloud_decode.swift）；
 *   - 无 swiftc 时显式打印 SKIP（不计入通过）并列出保证范围边界。
 *
 * 用法：node ios/tools/api_contract_check.js [--fixture] [--cloud-only] [--require-swift-decode]
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const TOOLS = __dirname;
const IOS_DIR = path.dirname(TOOLS);
const PROJ = path.dirname(IOS_DIR);
const APP_DIR = path.join(PROJ, 'ai_dispatch');
const { createCloudServer } = require(path.join(APP_DIR, 'src', 'server', 'server.js'));

const CLOUD_ONLY = process.argv.includes('--cloud-only');
const REQUIRE_SWIFT_DECODE = process.argv.includes('--require-swift-decode');

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  OK   ' + name);
  } else {
    fail++;
    const info = extra === undefined ? '' : ' :: ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 260);
    failures.push(name + info);
    console.log('  FAIL ' + name + info);
  }
}

function section(title) {
  console.log('\n--- ' + title + ' ---');
}

const isStr = v => typeof v === 'string';
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isBool = v => typeof v === 'boolean';
const isArr = v => Array.isArray(v);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function validateObject(prefix, obj, spec) {
  const bad = [];
  if (!isObj(obj)) return [prefix + ' 不是对象'];
  for (const key of Object.keys(spec)) {
    const rule = spec[key];
    const optional = rule.endsWith('?');
    const type = optional ? rule.slice(0, -1) : rule;
    const v = obj[key];
    if (v === undefined || v === null) {
      if (!optional) bad.push(prefix + '.' + key + (v === null ? ' 为 null' : ' 缺失'));
      continue;
    }
    if (type === 'string' && !isStr(v)) bad.push(prefix + '.' + key + ' 应为 string，实际 ' + typeof v);
    else if (type === 'number' && !isNum(v)) bad.push(prefix + '.' + key + ' 应为 number，实际 ' + JSON.stringify(v));
    else if (type === 'bool' && !isBool(v)) bad.push(prefix + '.' + key + ' 应为 bool，实际 ' + JSON.stringify(v));
    else if (type === 'array' && !isArr(v)) bad.push(prefix + '.' + key + ' 应为 array');
    else if (type === 'object' && !isObj(v)) bad.push(prefix + '.' + key + ' 应为 object');
  }
  return bad;
}

const CLOUD_SPEC = {
  health: {
    ok: 'bool', status: 'string', uptimeSec: 'number', now: 'number',
    memberId: 'string', accessRole: 'string', workspace: 'string',
    dispatchMode: 'string', openAlerts: 'number', queue: 'object'
  },
  queueCounts: {
    total: 'number', pending: 'number', claimed: 'number', running: 'number',
    done_unverified: 'number', verified: 'number', failed: 'number', cancelled: 'number'
  },
  ticketRequired: {
    ticketId: 'string', taskId: 'string', sessionId: 'string', workdirKey: 'string',
    targetExecutor: 'string', workspace: 'string', priority: 'number',
    tier: 'string', createdAt: 'number'
  },
  routingBase: {
    mode: 'string', status: 'string', actionable: 'bool', actionableReason: 'string',
    allowlisted: 'bool', wouldDispatch: 'bool', dispatchEligible: 'bool',
    targetExecutor: 'string', requestedPriority: 'number', priority: 'number',
    blockReason: 'string', decidedAt: 'number'
  },
  watchdogFlagRequired: {
    kind: 'string', flaggedAt: 'number', reason: 'string', requiresHumanAction: 'bool'
  },
  alertRequired: {
    id: 'string', kind: 'string', severity: 'string', status: 'string',
    taskId: 'string', workspace: 'string', workerId: 'string', ticketId: 'string',
    sideEffectTask: 'bool', autoRerunBlocked: 'bool', requiresHumanAction: 'bool',
    reason: 'string', message: 'string', createdAt: 'number'
  },
  screenEntry: {
    id: 'string', executorId: 'string?', workspace: 'string?', sha256: 'string?',
    sizeBytes: 'number?', taskId: 'string?', captureTarget: 'string?',
    capturedAt: 'number?', uploadedAt: 'number?'
  },
  screenExecutor: {
    executorId: 'string', workspace: 'string?', consecutiveSameHash: 'number?',
    count: 'number?', latest: 'object?', history: 'array?'
  },
  screensResp: {
    ok: 'bool?', ocrMode: 'string?', ocrAvailable: 'bool?',
    maxPerExecutor: 'number?', executors: 'array?'
  },
  errorBody: {
    error: 'string'
  }
};

function cloudRequest(baseUrl, urlPath, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl + urlPath);
    const body = o.body !== undefined ? JSON.stringify(o.body) : '';
    const headers = Object.assign({
      Accept: o.accept || 'application/json',
      'User-Agent': 'AIFarmConsole-iOS'
    }, o.headers || {});
    if (o.token) headers.Authorization = 'Bearer ' + o.token;
    if (body) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: o.method || 'GET',
      headers
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        if ((res.headers['content-type'] || '').includes('json') || o.accept !== 'image/jpeg') {
          try { json = JSON.parse(buf.toString('utf8')); } catch (e) { /* keep null */ }
        }
        resolve({ status: res.statusCode, headers: res.headers, json, buffer: buf });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function stripSwiftComments(src) {
  let out = '';
  let i = 0;
  let inStr = false;
  let inMultiStr = false;
  while (i < src.length) {
    const c = src[i];
    const c2 = src.substr(i, 2);
    const c3 = src.substr(i, 3);
    if (inMultiStr) {
      out += c;
      if (c === '\\' && i + 1 < src.length) { out += src[i + 1]; i += 2; continue; }
      if (c3 === '"""') { out += '""'; inMultiStr = false; i += 3; continue; }
      i++; continue;
    }
    if (inStr) {
      out += c;
      if (c === '\\' && i + 1 < src.length) { out += src[i + 1]; i += 2; continue; }
      if (c === '"') inStr = false;
      i++; continue;
    }
    if (c2 === '//') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c2 === '/*') {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        const n2 = src.substr(i, 2);
        if (n2 === '/*') { depth++; i += 2; }
        else if (n2 === '*/') { depth--; i += 2; }
        else { if (src[i] === '\n') out += '\n'; i++; }
      }
      continue;
    }
    if (c3 === '"""') { out += c3; inMultiStr = true; i += 3; continue; }
    if (c === '"') { out += c; inStr = true; i++; continue; }
    out += c;
    i++;
  }
  return out;
}

function jsonValueKind(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  const t = typeof v;
  if (t === 'boolean') return 'bool';
  if (t === 'string') return 'string';
  if (t === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if (t === 'object') return 'object';
  return t;
}

function collectValueKinds(bucket, obj) {
  if (!isObj(obj)) return;
  for (const k of Object.keys(obj)) {
    if (!bucket.has(k)) bucket.set(k, new Set());
    bucket.get(k).add(jsonValueKind(obj[k]));
  }
}

function parseSwiftType(rawType) {
  const cleaned = String(rawType || '').trim();
  const isOptional = cleaned.endsWith('?') || /^Optional<.+>$/.test(cleaned);
  let baseType = cleaned;
  if (baseType.endsWith('?')) baseType = baseType.slice(0, -1).trim();
  else {
    const om = /^Optional<(.+)>$/.exec(baseType);
    if (om) baseType = om[1].trim();
  }
  return { type: cleaned, baseType, isOptional };
}

function extractSwiftStructContract(swiftSource, structName) {
  const clean = stripSwiftComments(swiftSource);
  const re = new RegExp('\\bstruct\\s+' + structName + '\\b[^{]*\\{');
  const m = re.exec(clean);
  if (!m) return null;
  const openIdx = m.index + m[0].length - 1;
  let depth = 0;
  let bodyEnd = -1;
  const topLines = [];
  let line = '';
  let codingKeysBody = null;
  let inCodingKeys = false;
  let codingKeysStartDepth = -1;
  let ckBuf = '';

  const flushLine = text => {
    const t = text.trim();
    if (t) topLines.push(t);
  };

  for (let i = openIdx; i < clean.length; i++) {
    const ch = clean[i];
    if (inCodingKeys) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === codingKeysStartDepth) {
          codingKeysBody = ckBuf;
          inCodingKeys = false;
          ckBuf = '';
          continue;
        }
      }
      ckBuf += ch;
      continue;
    }
    if (ch === '{') {
      if (depth === 1) {
        if (/^enum\s+CodingKeys\b/.test(line.trim())) {
          inCodingKeys = true;
          codingKeysStartDepth = 1;
          ckBuf = '';
          depth++;
          line = '';
          continue;
        }
        flushLine(line + ' {');
        line = '';
      }
      depth++;
      continue;
    }
    if (ch === '}') {
      depth--;
      if (depth === 0) { bodyEnd = i; break; }
      line = '';
      continue;
    }
    if (depth === 1) {
      if (ch === '\n' || ch === ';') {
        flushLine(line);
        line = '';
      } else {
        line += ch;
      }
    }
  }
  if (depth !== 0 || bodyEnd < 0) return null;

  const storedProps = new Map();
  let hasCustomDecode = false;
  for (const tl of topLines) {
    if (/\binit\s*\(\s*from\s+\w+\s*:\s*(?:any\s+)?Decoder\b/.test(tl)) {
      hasCustomDecode = true;
      continue;
    }
    if (tl.includes('{')) continue;
    const pm = /^(?:(private(?:\(set\))?|fileprivate|internal|public)\s+)?(let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^=]+?)(?:\s*=.*)?$/.exec(tl);
    if (!pm) continue;
    const mod = pm[1] || '';
    const isPrivate = mod === 'private' || mod === 'fileprivate';
    const propName = pm[3];
    const parsedType = parseSwiftType(pm[4]);
    storedProps.set(propName, {
      propName,
      type: parsedType.type,
      baseType: parsedType.baseType,
      isOptional: parsedType.isOptional,
      isPrivate
    });
  }

  const codingKeys = codingKeysBody === null ? null : new Map();
  if (codingKeysBody !== null) {
    const ckLines = codingKeysBody.split(/[\n;]+/);
    for (const rawLine of ckLines) {
      const t = rawLine.trim();
      if (!t.startsWith('case ')) continue;
      for (const part of t.slice(5).split(',')) {
        const seg = part.trim();
        if (!seg) continue;
        const eq = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]+)"$/.exec(seg);
        if (eq) {
          codingKeys.set(eq[2], eq[1]);
        } else {
          const nm = /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(seg);
          if (nm) codingKeys.set(nm[1], nm[1]);
        }
      }
    }
  }

  const codingKeyErrors = [];
  const decodableWireMap = new Map();
  if (codingKeys !== null) {
    const mappedProps = new Set(codingKeys.values());
    if (!hasCustomDecode) {
      for (const [propName, info] of storedProps.entries()) {
        if (!info.isPrivate && !mappedProps.has(propName)) {
          codingKeyErrors.push(`${structName}.${propName} 未出现在 CodingKeys`);
        }
      }
    }
    for (const [wireKey, propName] of codingKeys.entries()) {
      const propInfo = storedProps.get(propName);
      if (propInfo) {
        decodableWireMap.set(wireKey, Object.assign({}, propInfo, { virtual: false }));
      } else if (hasCustomDecode) {
        decodableWireMap.set(wireKey, { propName, type: 'Any', baseType: 'Any', isOptional: true, virtual: true });
      } else {
        codingKeyErrors.push(`${structName}.CodingKeys.${propName} ("${wireKey}") 无对应存储属性`);
      }
    }
  } else {
    for (const [propName, info] of storedProps.entries()) {
      if (!info.isPrivate) {
        decodableWireMap.set(propName, Object.assign({}, info, { virtual: false }));
      }
    }
  }

  return {
    structName,
    storedProps,
    codingKeys,
    hasCustomDecode,
    codingKeyErrors,
    decodableWireMap
  };
}

function isKindCompatibleWithSwiftType(kind, propInfo, expectedNestedType) {
  if (propInfo.virtual) return { ok: true };
  if (kind === 'null') {
    return propInfo.isOptional
      ? { ok: true }
      : { ok: false, reason: `运行时出现 null，但 Swift 属性为非可选 ${propInfo.type}` };
  }
  const base = propInfo.baseType;
  if (kind === 'string') {
    return base === 'String'
      ? { ok: true }
      : { ok: false, reason: `运行时为 string，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'bool') {
    return base === 'Bool'
      ? { ok: true }
      : { ok: false, reason: `运行时为 bool，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'int') {
    return (base === 'Int' || base === 'Double')
      ? { ok: true }
      : { ok: false, reason: `运行时为 int，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'float') {
    return base === 'Double'
      ? { ok: true }
      : { ok: false, reason: `运行时为 float，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'array') {
    return (/^\[.+\]$/.test(base) || base === 'CloudJSONValue')
      ? { ok: true }
      : { ok: false, reason: `运行时为 array，Swift 类型为 ${propInfo.type}` };
  }
  if (kind === 'object') {
    const primitives = new Set(['String', 'Int', 'Double', 'Bool']);
    if (primitives.has(base)) {
      return { ok: false, reason: `运行时为 object，Swift 类型为基本类型 ${propInfo.type}` };
    }
    if (expectedNestedType && base !== expectedNestedType) {
      return { ok: false, reason: `运行时为 object，预期嵌套类型为 ${expectedNestedType}，实际为 ${propInfo.type}` };
    }
    return { ok: true };
  }
  return { ok: false, reason: `未知运行时值类型 ${kind}` };
}

function checkRuntimeAgainstSwiftStruct(structName, contract, observedKindMap, opts) {
  const o = opts || {};
  const requireAllKeys = o.requireAllKeys !== false;
  const nestedTypes = o.nestedTypes || {};
  const errors = [];
  if (!contract) return { ok: false, errors: [`未能解析结构体 ${structName}`] };
  for (const e of contract.codingKeyErrors) errors.push(e);
  for (const [wireKey, kinds] of observedKindMap.entries()) {
    const propInfo = contract.decodableWireMap.get(wireKey);
    if (!propInfo) {
      if (requireAllKeys) {
        errors.push(`${structName} 缺少可解码 wire key "${wireKey}"`);
      }
      continue;
    }
    const expectedNested = nestedTypes[wireKey];
    for (const kind of kinds) {
      const res = isKindCompatibleWithSwiftType(kind, propInfo, expectedNested);
      if (!res.ok) {
        errors.push(`${structName}["${wireKey}"] -> ${propInfo.propName}: ${res.reason}`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

async function main() {
  const modeLabel = CLOUD_ONLY
    ? '--cloud-only'
    : (process.argv.includes('--fixture') ? '--fixture' : 'default（纯云端隔离夹具）');
  console.log(`契约校验模式：${modeLabel}（纯云端 Cloud Server ↔ iOS Swift 模型）`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-farm-cloud-contract-'));
  const swiftFixtureDir = path.join(tmpDir, 'swift-fixtures');
  fs.mkdirSync(swiftFixtureDir, { recursive: true });
  const writeSwiftFixture = (filename, payload) => {
    fs.writeFileSync(path.join(swiftFixtureDir, filename), JSON.stringify(payload, null, 2), 'utf8');
  };

  let clock = Date.now();
  const admTok = 'ct-adm-' + crypto.randomBytes(20).toString('hex');
  const engTok = 'ct-eng-' + crypto.randomBytes(20).toString('hex');
  const accTok = 'ct-acc-' + crypto.randomBytes(20).toString('hex');
  const exeTok = 'ct-exe-' + crypto.randomBytes(20).toString('hex');
  const cloudSrv = await createCloudServer({
    token: admTok,
    memberTokens: {
      [engTok]: { memberId: 'member-eng', accessRole: 'member', workspace: 'engineering' },
      [accTok]: { memberId: 'member-acc', accessRole: 'member', workspace: 'accounting' },
      [exeTok]: { memberId: 'win-eng-01', accessRole: 'executor', workspace: 'engineering' }
    },
    dataDir: tmpDir,
    host: '127.0.0.1',
    port: 0,
    dispatchMode: 'auto',
    autoDispatchAllowlist: ['admin'],
    sweepMs: 60000,
    now: () => clock
  });
  console.log('临时云端服务（隔离夹具）：' + cloudSrv.url);

  const observedKinds = {
    health: new Map(),
    queueCounts: new Map(),
    task: new Map(),
    ticket: new Map(),
    routing: new Map(),
    watchdogFlag: new Map(),
    alert: new Map(),
    screensResp: new Map(),
    screenExecutor: new Map(),
    screenEntry: new Map()
  };

  try {
    // 1. /healthz + 核心生命周期（先产出全部 9 组真实 JSON 夹具供 Swift JSONDecoder 实测）
    section('1. Cloud Server 核心契约（ticketId / blockReason / watchdogFlag）');
    const hz = await cloudRequest(cloudSrv.url, '/healthz', { token: admTok });
    writeSwiftFixture('healthz.json', hz.json);
    collectValueKinds(observedKinds.health, hz.json);
    collectValueKinds(observedKinds.queueCounts, hz.json && hz.json.queue);
    let bad = validateObject('health', hz.json, CLOUD_SPEC.health);
    if (hz.json && hz.json.queue) bad.push(...validateObject('health.queue', hz.json.queue, CLOUD_SPEC.queueCounts));
    check('Cloud GET /healthz 匹配 CloudHealthResponse / CloudQueueCounts', hz.status === 200 && bad.length === 0, bad);

    // 场景 A: pending_approval -> blockReason + plannedTicket.ticketId
    const cPending = await cloudRequest(cloudSrv.url, '/api/tasks', {
      method: 'POST',
      token: engTok,
      body: {
        title: '契约测试-待审批任务',
        workspace: 'engineering',
        priority: 4,
        payload: { description: '验证 blockReason 与 plannedTicket.ticketId', idempotent: false }
      }
    });
    writeSwiftFixture('pending_approval.json', cPending.json);
    const pendingTask = cPending.json && cPending.json.task;
    const pRouting = pendingTask && pendingTask.routing;
    const pTicket = pRouting && pRouting.plannedTicket;
    collectValueKinds(observedKinds.task, pendingTask);
    collectValueKinds(observedKinds.routing, pRouting);
    collectValueKinds(observedKinds.ticket, pTicket);
    bad = validateObject('pending.routing', pRouting, CLOUD_SPEC.routingBase)
      .concat(validateObject('pending.plannedTicket', pTicket, CLOUD_SPEC.ticketRequired));
    check('场景 A：pending_approval 返回 routing.blockReason="creator_not_in_allowlist" 且无旧 reason 字段',
      cPending.status === 201 && bad.length === 0 &&
      pRouting.status === 'pending_approval' &&
      pRouting.blockReason === 'creator_not_in_allowlist' &&
      pRouting.reason === undefined &&
      /^TKT-Q-\d+-\d+$/.test(pTicket.ticketId) &&
      pTicket.id === undefined,
      bad.length ? bad : { status: cPending.status, routing: pRouting });

    // 场景 B: approve -> ticket.ticketId & routing.ticket.ticketId
    const appRes = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(pendingTask.id)}/approve`, {
      method: 'POST',
      token: admTok,
      body: { forceActionable: false }
    });
    writeSwiftFixture('approved.json', appRes.json);
    const appTask = appRes.json && appRes.json.task;
    const appRouting = appTask && appTask.routing;
    collectValueKinds(observedKinds.task, appTask);
    collectValueKinds(observedKinds.routing, appRouting);
    collectValueKinds(observedKinds.ticket, appTask && appTask.ticket);
    collectValueKinds(observedKinds.ticket, appRouting && appRouting.ticket);
    bad = validateObject('approved.routing', appRouting, CLOUD_SPEC.routingBase)
      .concat(validateObject('approved.task.ticket', appTask && appTask.ticket, CLOUD_SPEC.ticketRequired))
      .concat(validateObject('approved.routing.ticket', appRouting && appRouting.ticket, CLOUD_SPEC.ticketRequired));
    check('场景 B：approve 后 task.ticket / routing.ticket 均含 ticketId（匹配 plannedTicket）且 blockReason 清空',
      appRes.status === 200 && bad.length === 0 &&
      appRouting.status === 'dispatched' &&
      appRouting.blockReason === '' &&
      appRouting.approvedBy === 'admin' &&
      isNum(appRouting.approvedAt) &&
      appTask.ticket.ticketId === pTicket.ticketId &&
      appRouting.ticket.ticketId === pTicket.ticketId &&
      appTask.ticket.id === undefined &&
      appRouting.ticket.id === undefined,
      bad.length ? bad : { status: appRes.status, routing: appRouting, ticket: appTask && appTask.ticket });

    // 场景 C: Watchdog lease expiry -> task.watchdogFlag + CloudAlertItem.ticketId
    const claimA = await cloudRequest(cloudSrv.url, '/api/tasks/claim', {
      method: 'POST',
      token: exeTok,
      body: { workerId: 'win-eng-01', leaseMs: 1000 }
    });
    check('场景 C 前置：executor 成功领取已批准任务并拿到 leaseToken',
      claimA.status === 200 && claimA.json && claimA.json.task &&
      claimA.json.task.id === pendingTask.id && isStr(claimA.json.task.leaseToken),
      claimA.json);

    clock += 2000;
    const detA = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(pendingTask.id)}`, { token: admTok });
    const listA = await cloudRequest(cloudSrv.url, '/api/tasks?limit=100&detail=1', { token: admTok });
    writeSwiftFixture('lease_expired_detail.json', detA.json);
    writeSwiftFixture('tasks_list.json', listA.json);
    const detTaskA = detA.json && detA.json.task;
    const listTaskA = listA.json && Array.isArray(listA.json.tasks)
      ? listA.json.tasks.find(t => t.id === pendingTask.id)
      : null;
    collectValueKinds(observedKinds.task, detTaskA);
    collectValueKinds(observedKinds.queueCounts, listA.json && listA.json.counts);
    collectValueKinds(observedKinds.watchdogFlag, detTaskA && detTaskA.watchdogFlag);
    bad = validateObject('leaseExpired.detail.watchdogFlag', detTaskA && detTaskA.watchdogFlag, CLOUD_SPEC.watchdogFlagRequired)
      .concat(validateObject('leaseExpired.list.watchdogFlag', listTaskA && listTaskA.watchdogFlag, CLOUD_SPEC.watchdogFlagRequired));
    const wfA = detTaskA && detTaskA.watchdogFlag;
    check('场景 C：租约过期后 GET 详情/列表均返回完整 watchdogFlag（kind/flaggedAt/reason/requiresHumanAction）且无旧字段',
      detA.status === 200 && listA.status === 200 && bad.length === 0 &&
      detTaskA.status === 'failed' && listTaskA && listTaskA.status === 'failed' &&
      wfA.kind === 'lease_expired' &&
      wfA.reason === 'lease_expired_non_idempotent' &&
      wfA.requiresHumanAction === true &&
      wfA.alertId === undefined && wfA.message === undefined && wfA.autoRerunBlocked === undefined,
      bad.length ? bad : { detailStatus: detTaskA && detTaskA.status, wfA });

    const alertsRes = await cloudRequest(cloudSrv.url, '/api/alerts?status=open', { token: admTok });
    writeSwiftFixture('alerts_open.json', alertsRes.json);
    const alertA = alertsRes.json && Array.isArray(alertsRes.json.alerts)
      ? alertsRes.json.alerts.find(a => a.taskId === pendingTask.id)
      : null;
    collectValueKinds(observedKinds.alert, alertA);
    bad = validateObject('alertA', alertA, CLOUD_SPEC.alertRequired);
    check('场景 C：开放告警含 ticketId / workerId / reason / requiresHumanAction 且 ticketId 与工单一致',
      alertsRes.status === 200 && bad.length === 0 &&
      alertA.ticketId === appTask.ticket.ticketId &&
      alertA.workerId === 'win-eng-01' &&
      alertA.requiresHumanAction === true &&
      alertA.autoRerunBlocked === true,
      bad.length ? bad : alertA);

    // 场景 D: Watchdog worker_abnormal_exit -> second watchdogFlag path
    const cAdmin = await cloudRequest(cloudSrv.url, '/api/tasks', {
      method: 'POST',
      token: admTok,
      body: {
        title: '契约测试-异常退出任务',
        workspace: 'engineering',
        priority: 5,
        payload: { description: '验证 abnormalExit watchdogFlag', idempotent: false }
      }
    });
    const adminTask = cAdmin.json && cAdmin.json.task;
    collectValueKinds(observedKinds.task, adminTask);
    collectValueKinds(observedKinds.ticket, adminTask && adminTask.ticket);
    const claimD = await cloudRequest(cloudSrv.url, '/api/tasks/claim', {
      method: 'POST',
      token: exeTok,
      body: { workerId: 'win-eng-01', leaseMs: 60000 }
    });
    const tokD = claimD.json && claimD.json.task && claimD.json.task.leaseToken;
    const startD = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(adminTask.id)}/start`, {
      method: 'POST',
      token: exeTok,
      body: { workerId: 'win-eng-01', leaseToken: tokD }
    });
    const failD = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(adminTask.id)}/result`, {
      method: 'POST',
      token: exeTok,
      body: {
        workerId: 'win-eng-01',
        leaseToken: tokD,
        status: 'failed',
        error: 'executor_shutdown',
        abnormalExit: true
      }
    });
    writeSwiftFixture('abnormal_exit.json', failD.json);
    const wfD = failD.json && failD.json.task && failD.json.task.watchdogFlag;
    collectValueKinds(observedKinds.task, failD.json && failD.json.task);
    collectValueKinds(observedKinds.watchdogFlag, wfD);
    bad = validateObject('abnormalExit.watchdogFlag', wfD, CLOUD_SPEC.watchdogFlagRequired);
    check('场景 D：worker_abnormal_exit 返回完整 watchdogFlag（kind/flaggedAt/reason/requiresHumanAction）',
      cAdmin.status === 201 && claimD.status === 200 && startD.status === 200 && failD.status === 200 &&
      bad.length === 0 &&
      wfD.kind === 'worker_abnormal_exit' &&
      wfD.reason === 'executor_shutdown' &&
      wfD.requiresHumanAction === true,
      bad.length ? bad : { failStatus: failD.status, wfD });

    // 场景 E: observe_mode blockReason + releaseObserved releasedBy/releasedAt
    const swObs = await cloudRequest(cloudSrv.url, '/api/dispatch-mode', {
      method: 'POST',
      token: admTok,
      body: { mode: 'observe' }
    });
    const cObs = await cloudRequest(cloudSrv.url, '/api/tasks', {
      method: 'POST',
      token: admTok,
      body: {
        title: '契约测试-observe 放行',
        workspace: 'engineering',
        priority: 3,
        payload: { description: '验证 observe_mode blockReason 与 releaseObserved' }
      }
    });
    writeSwiftFixture('observed.json', cObs.json);
    const obsTask = cObs.json && cObs.json.task;
    const obsRouting = obsTask && obsTask.routing;
    collectValueKinds(observedKinds.task, obsTask);
    collectValueKinds(observedKinds.routing, obsRouting);
    collectValueKinds(observedKinds.ticket, obsRouting && obsRouting.plannedTicket);
    bad = validateObject('observe.routing', obsRouting, CLOUD_SPEC.routingBase)
      .concat(validateObject('observe.plannedTicket', obsRouting && obsRouting.plannedTicket, CLOUD_SPEC.ticketRequired));
    check('场景 E1：observe 模式返回 blockReason="observe_mode" 与 plannedTicket.ticketId',
      swObs.status === 200 && cObs.status === 201 && bad.length === 0 &&
      obsRouting.status === 'observed' &&
      obsRouting.blockReason === 'observe_mode' &&
      /^TKT-Q-\d+-\d+$/.test(obsRouting.plannedTicket.ticketId),
      bad.length ? bad : obsRouting);

    const swAuto = await cloudRequest(cloudSrv.url, '/api/dispatch-mode', {
      method: 'POST',
      token: admTok,
      body: { mode: 'auto', releaseObserved: true }
    });
    const relRes = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(obsTask.id)}`, { token: admTok });
    writeSwiftFixture('released_detail.json', relRes.json);
    const relTask = relRes.json && relRes.json.task;
    const relRouting = relTask && relTask.routing;
    collectValueKinds(observedKinds.task, relTask);
    collectValueKinds(observedKinds.routing, relRouting);
    collectValueKinds(observedKinds.ticket, relTask && relTask.ticket);
    bad = validateObject('released.routing', relRouting, CLOUD_SPEC.routingBase)
      .concat(validateObject('released.ticket', relTask && relTask.ticket, CLOUD_SPEC.ticketRequired));
    check('场景 E2：releaseObserved 放行后 blockReason 清空、含 releasedBy/releasedAt 与 task.ticket.ticketId',
      swAuto.status === 200 && relRes.status === 200 && bad.length === 0 &&
      relRouting.status === 'dispatched' &&
      relRouting.blockReason === '' &&
      isStr(relRouting.releasedBy) && relRouting.releasedBy.length > 0 &&
      isNum(relRouting.releasedAt) &&
      relTask.ticket.ticketId === obsRouting.plannedTicket.ticketId,
      bad.length ? bad : { swAuto: swAuto.status, relRouting });

    // 2. 其余纯云端接口契约（所有模式一律执行：取消 / 告警确认 / 画面监测 / 鉴权隔离 / 严格 ATS）
    section('2. 取消任务 / 告警确认 / 画面监测 / 鉴权隔离 / 严格 ATS');
    const cReject = await cloudRequest(cloudSrv.url, '/api/tasks', {
      method: 'POST',
      token: engTok,
      body: {
        title: 'iOS 契约待拒绝任务',
        workspace: 'engineering',
        priority: 2,
        payload: { description: '用于校验取消接口' }
      }
    });
    const rejRes = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(cReject.json.task.id)}/cancel`, {
      method: 'POST',
      token: admTok,
      body: { reason: 'rejected_from_ios_console' }
    });
    writeSwiftFixture('cancelled.json', rejRes.json);
    check('POST /api/tasks/:id/cancel 返回 CloudActionResponse 且状态转 cancelled',
      cReject.status === 201 && rejRes.status === 200 && rejRes.json && rejRes.json.ok === true &&
      rejRes.json.task && rejRes.json.task.status === 'cancelled',
      rejRes.json);

    const createdAlert = cloudSrv.queue.watchdog.recordAlert({
      kind: 'screen_stalled',
      taskId: pendingTask.id,
      workspace: 'engineering',
      sideEffectTask: false,
      autoRerunBlocked: true,
      reason: 'consecutive_same_hash',
      message: '连续 3 帧画面一致（契约校验）'
    });
    const ackRes = await cloudRequest(cloudSrv.url, `/api/alerts/${encodeURIComponent(createdAlert.id)}/ack`, {
      method: 'POST',
      token: admTok,
      body: { note: 'iOS 遥控台已确认' }
    });
    writeSwiftFixture('alert_ack.json', ackRes.json);
    bad = ackRes.json && ackRes.json.alert ? validateObject('ack.alert', ackRes.json.alert, CLOUD_SPEC.alertRequired) : ['alert 缺失'];
    check('POST /api/alerts/:id/ack 匹配 CloudAlertAckResponse',
      ackRes.status === 200 && ackRes.json.ok === true && bad.length === 0 && ackRes.json.alert.status === 'acknowledged',
      bad);

    const fakeJpeg = Buffer.concat([
      Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]),
      Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0contract-test-frame'),
      Buffer.from([0xFF, 0xD9])
    ]);
    await cloudSrv.screenMonitor.ingest({
      executorId: 'win-eng-01',
      workspace: 'engineering',
      jpegBuffer: fakeJpeg,
      taskId: pendingTask.id,
      captureTarget: 'window:AI Farm'
    });
    const scList = await cloudRequest(cloudSrv.url, '/api/screenshots', { token: admTok });
    writeSwiftFixture('screens_list.json', scList.json);
    collectValueKinds(observedKinds.screensResp, scList.json);
    bad = validateObject('screensResp', scList.json, CLOUD_SPEC.screensResp);
    (scList.json && scList.json.executors || []).forEach((ex, i) => {
      collectValueKinds(observedKinds.screenExecutor, ex);
      bad.push(...validateObject(`executors[${i}]`, ex, CLOUD_SPEC.screenExecutor));
      if (ex.latest) {
        collectValueKinds(observedKinds.screenEntry, ex.latest);
        bad.push(...validateObject(`executors[${i}].latest`, ex.latest, CLOUD_SPEC.screenEntry));
      }
      (ex.history || []).forEach((h, j) => {
        collectValueKinds(observedKinds.screenEntry, h);
        bad.push(...validateObject(`executors[${i}].history[${j}]`, h, CLOUD_SPEC.screenEntry));
      });
    });
    check('GET /api/screenshots 匹配 CloudScreensListResponse / CloudScreenExecutor / CloudScreenEntry',
      scList.status === 200 && bad.length === 0 && scList.json.executors.length === 1,
      bad);

    const scImg = await cloudRequest(cloudSrv.url, '/api/screenshots/win-eng-01/latest', { token: admTok, accept: 'image/jpeg' });
    check('GET /api/screenshots/win-eng-01/latest 返回合法 JPEG（FF D8 FF）且带元数据头',
      scImg.status === 200 &&
      String(scImg.headers['content-type'] || '').startsWith('image/jpeg') &&
      scImg.buffer.length >= 4 && scImg.buffer[0] === 0xFF && scImg.buffer[1] === 0xD8 && scImg.buffer[2] === 0xFF &&
      !!scImg.headers['x-screenshot-id'],
      { status: scImg.status, ct: scImg.headers['content-type'], len: scImg.buffer.length });

    const unauth = await cloudRequest(cloudSrv.url, '/healthz', { token: 'invalid-token-0000' });
    writeSwiftFixture('error_401.json', unauth.json);
    check('错误令牌返回 401 且匹配 ErrorBody',
      unauth.status === 401 && validateObject('error401', unauth.json, CLOUD_SPEC.errorBody).length === 0,
      unauth.status);
    const crossWs = await cloudRequest(cloudSrv.url, `/api/tasks/${encodeURIComponent(pendingTask.id)}`, { token: accTok });
    check('跨工作区读取任务返回 403 且匹配 ErrorBody',
      crossWs.status === 403 && validateObject('error403', crossWs.json, CLOUD_SPEC.errorBody).length === 0,
      crossWs.status);
    const notFound = await cloudRequest(cloudSrv.url, '/api/tasks/Q-999999', { token: admTok });
    check('不存在任务返回 404 且匹配 ErrorBody',
      notFound.status === 404 && validateObject('error404', notFound.json, CLOUD_SPEC.errorBody).length === 0,
      notFound.status);
    const queryTok = await cloudRequest(cloudSrv.url, '/api/tasks?token=' + admTok, {});
    check('URL query 携带 token 被拒绝（400/401）', queryTok.status === 400 || queryTok.status === 401, queryTok.status);

    const serverCfgSwift = fs.readFileSync(path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Services', 'ServerConfig.swift'), 'utf8');
    const infoPlist = fs.readFileSync(path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Resources', 'Info.plist'), 'utf8');
    check('ServerConfig.swift 默认指向 https://farm.dannyhsu.top 且不含 Tailscale / allowInsecure / server.cer',
      serverCfgSwift.includes('defaultCloudURL = "https://farm.dannyhsu.top"') &&
      !/tailscale|allowInsecure|server\.cer/i.test(serverCfgSwift));
    check('Info.plist 移除 NSAllowsLocalNetworking / NSLocalNetworkUsageDescription，保持严格 HTTPS ATS',
      !infoPlist.includes('NSAllowsLocalNetworking') &&
      !infoPlist.includes('NSLocalNetworkUsageDescription') &&
      !infoPlist.includes('NSAppTransportSecurity') &&
      infoPlist.includes('com.aifarm.monitor'));

    // 本地夹具完成两条任务，用真实云端端点验证手机端复核和工作区权限。
    section('结果复核契约');
    const reviewFixture = title => {
      const task = cloudSrv.queue.create({ title, workspace: 'engineering', createdBy: 'admin' }).task;
      const claim = cloudSrv.queue.claim({ taskId: task.id, workerId: 'win-eng-01' }).task;
      cloudSrv.queue.complete(task.id, {
        workerId: 'win-eng-01',
        leaseToken: claim.leaseToken,
        status: 'done_unverified',
        result: { content: '本地契约夹具产物' }
      });
      return '/api/tasks/' + encodeURIComponent(task.id) + '/verify';
    };
    const reviewPath = reviewFixture('iOS 复核通过夹具');
    const rejectPath = reviewFixture('iOS 退回复核夹具');
    const approve = { method: 'POST', body: { verdict: 'approve' } };
    const executorReview = await cloudRequest(cloudSrv.url, reviewPath, { ...approve, token: exeTok });
    const otherWorkspaceReview = await cloudRequest(cloudSrv.url, reviewPath, { ...approve, token: accTok });
    check('复核接口拒绝执行器及其他工作区身份',
      executorReview.status === 403 && otherWorkspaceReview.status === 403);
    const approvedReview = await cloudRequest(cloudSrv.url, reviewPath, { ...approve, token: engTok });
    check('同工作区成员复核通过，结果更新为 verified',
      approvedReview.status === 200 && approvedReview.json?.task?.status === 'verified');
    const rejectedReview = await cloudRequest(cloudSrv.url, rejectPath, { method: 'POST', token: admTok, body: { verdict: 'reject' } });
    check('管理员退回复核，任务回到 pending',
      rejectedReview.status === 200 && rejectedReview.json?.task?.status === 'pending');

    // 3. Runtime JSON wire keys + value types + Optionality + CodingKeys ↔ Swift struct cross-check
    section('3. Swift 结构体类型 / Optional / CodingKeys 静态匹配与负向自测');
    const modelsPath = path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Models', 'CloudConsoleModels.swift');
    const modelsSrc = fs.readFileSync(modelsPath, 'utf8');
    const screenModelsPath = path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Models', 'ScreenMonitorModels.swift');
    const screenModelsSrc = fs.readFileSync(screenModelsPath, 'utf8');

    const structSpecs = [
      { src: modelsSrc, name: 'CloudQueueCounts', kinds: observedKinds.queueCounts, requireAllKeys: true },
      { src: modelsSrc, name: 'CloudTicketInfo', kinds: observedKinds.ticket, requireAllKeys: true },
      { src: modelsSrc, name: 'CloudRoutingInfo', kinds: observedKinds.routing, requireAllKeys: true, nestedTypes: { plannedTicket: 'CloudTicketInfo', ticket: 'CloudTicketInfo' } },
      { src: modelsSrc, name: 'CloudWatchdogFlag', kinds: observedKinds.watchdogFlag, requireAllKeys: true },
      { src: modelsSrc, name: 'CloudAlertItem', kinds: observedKinds.alert, requireAllKeys: true },
      { src: modelsSrc, name: 'CloudTaskItem', kinds: observedKinds.task, requireAllKeys: false, nestedTypes: { routing: 'CloudRoutingInfo', ticket: 'CloudTicketInfo', watchdogFlag: 'CloudWatchdogFlag' } },
      { src: modelsSrc, name: 'CloudHealthResponse', kinds: observedKinds.health, requireAllKeys: false, nestedTypes: { queue: 'CloudQueueCounts' } },
      { src: modelsSrc, name: 'ErrorBody', kinds: new Map([['error', new Set(['string'])]]), requireAllKeys: true },
      { src: screenModelsSrc, name: 'CloudScreenEntry', kinds: observedKinds.screenEntry, requireAllKeys: true },
      { src: screenModelsSrc, name: 'CloudScreenExecutor', kinds: observedKinds.screenExecutor, requireAllKeys: true, nestedTypes: { latest: 'CloudScreenEntry' } },
      { src: screenModelsSrc, name: 'CloudScreensListResponse', kinds: observedKinds.screensResp, requireAllKeys: false }
    ];
    for (const sc of structSpecs) {
      const contract = extractSwiftStructContract(sc.src, sc.name);
      const res = checkRuntimeAgainstSwiftStruct(sc.name, contract, sc.kinds, {
        requireAllKeys: sc.requireAllKeys,
        nestedTypes: sc.nestedTypes
      });
      check(`Swift ${sc.name} 类型/Optional/CodingKeys 与运行时匹配（${sc.kinds.size} 个字段${sc.requireAllKeys ? '，严格全键' : '，已建模键'}）`,
        sc.kinds.size > 0 && res.ok,
        res.ok ? undefined : res.errors);
    }

    const negWrongType = extractSwiftStructContract('struct NegWF: Codable { let flaggedAt: String? }', 'NegWF');
    const negWrongTypeRes = checkRuntimeAgainstSwiftStruct('NegWF', negWrongType, new Map([['flaggedAt', new Set(['int'])]]));
    check('契约校验器负向自测：捕获 Swift 类型失配（String? vs int）', !negWrongTypeRes.ok, negWrongTypeRes.errors);

    const negBadCK = extractSwiftStructContract('struct NegTkt: Codable { let ticketId: String?; enum CodingKeys: String, CodingKey { case ticketId = "ticket_id" } }', 'NegTkt');
    const negBadCKRes = checkRuntimeAgainstSwiftStruct('NegTkt', negBadCK, new Map([['ticketId', new Set(['string'])]]));
    check('契约校验器负向自测：捕获 CodingKeys 映射失配（"ticket_id" vs "ticketId"）', !negBadCKRes.ok, negBadCKRes.errors);

    const negNonOpt = extractSwiftStructContract('struct NegRt: Codable { let approvedAt: Double }', 'NegRt');
    const negNonOptRes = checkRuntimeAgainstSwiftStruct('NegRt', negNonOpt, new Map([['approvedAt', new Set(['null'])]]));
    check('契约校验器负向自测：捕获非可选属性收到 null（Double vs null）', !negNonOptRes.ok, negNonOptRes.errors);

    // 4. Swift Model / View 静态回归检查
    const modelsClean = stripSwiftComments(modelsSrc);
    const consoleViewClean = stripSwiftComments(
      fs.readFileSync(path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Views', 'ConsoleView.swift'), 'utf8')
    );
    const detailViewClean = stripSwiftComments(
      fs.readFileSync(path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'Views', 'CloudTaskDetailView.swift'), 'utf8')
    );
    check('CloudConsoleModels.swift 使用 c.contains 校验新字段键存在性且移除 effectiveRequiresHumanAction',
      modelsClean.includes('c.contains(.ticketId)') &&
      modelsClean.includes('c.contains(.targetExecutor)') &&
      modelsClean.includes('c.contains(.blockReason)') &&
      modelsClean.includes('c.contains(.reason)') &&
      !modelsClean.includes('effectiveRequiresHumanAction'));
    check('ConsoleView.swift 使用 effectiveBlockReason 且不再读取失效 routing?.reason',
      consoleViewClean.includes('routing?.effectiveBlockReason') && !/routing\?\.reason\b/.test(consoleViewClean));
    check('CloudTaskDetailView.swift 使用 effectiveTicketId / effectiveBlockReason / effectiveReason / requiresHumanAction 且不再推导或读取旧字段',
      detailViewClean.includes('current.effectiveTicketId') &&
      detailViewClean.includes('r.effectiveBlockReason') &&
      detailViewClean.includes('flag.effectiveReason') &&
      detailViewClean.includes('flag.requiresHumanAction') &&
      !/\br\.reason\b/.test(detailViewClean) &&
      !/\bflag\.message\b/.test(detailViewClean) &&
      !/effectiveRequiresHumanAction/.test(detailViewClean));

    const farmStoreClean = stripSwiftComments(
      fs.readFileSync(path.join(IOS_DIR, 'AIFarmMonitor', 'AIFarmMonitor', 'App', 'FarmStore.swift'), 'utf8')
    );
    check('ConsoleView.swift 保留历史 done 状态筛选（与 done_unverified / verified 并存）',
      consoleViewClean.includes('("done",'));
    check('FarmStore.swift 执行器在线判定基于当前时间与截图时效 isRecent(nowMs:)（不使用过期 cloudHealth?.now）',
      farmStoreClean.includes('isRecent(nowMs:') &&
      !farmStoreClean.includes('isOnline: sc.latest != nil') &&
      !farmStoreClean.includes('cloudHealth?.now') &&
      farmStoreClean.includes('Date().timeIntervalSince1970 * 1000.0'));

    // 5. 真实 Swift JSONDecoder 解码验证
    section('4. 真实 Swift JSONDecoder 解码验证（swiftc）');
    const swiftProbe = spawnSync('swiftc', ['--version'], { encoding: 'utf8' });
    const hasSwiftc = !swiftProbe.error && swiftProbe.status === 0;
    if (hasSwiftc) {
      const verifierSwift = path.join(IOS_DIR, 'tools', 'verify_cloud_decode.swift');
      const binPath = path.join(tmpDir, process.platform === 'win32' ? 'verify_cloud_decode.exe' : 'verify_cloud_decode');
      const comp = spawnSync('swiftc', ['-parse-as-library', modelsPath, screenModelsPath, verifierSwift, '-o', binPath], {
        encoding: 'utf8'
      });
      if (comp.status !== 0) {
        check('Swift JSONDecoder 真实解码验证（swiftc 编译）', false, (comp.stderr || comp.stdout || '').trim());
      } else {
        const runBin = spawnSync(binPath, [swiftFixtureDir], { encoding: 'utf8' });
        if (runBin.stdout) process.stdout.write(runBin.stdout);
        if (runBin.stderr) process.stderr.write(runBin.stderr);
        check('Swift JSONDecoder 真实解码实测（13 组云端响应 + 优先级/语义边界/截图时效夹具）',
          runBin.status === 0,
          runBin.status === 0 ? undefined : `exit=${runBin.status}`);
      }
    } else if (REQUIRE_SWIFT_DECODE) {
      check('Swift JSONDecoder 真实解码实测（--require-swift-decode）', false, '未找到 swiftc，无法执行真实 Swift 解码验证');
    } else {
      console.log('  SKIP Swift JSONDecoder 真实解码实测（当前环境无 swiftc，未计入通过）');
      console.log('  --- 保证范围（Guarantee Scope） ---');
      console.log('  已保证（本机已执行）：真实 createCloudServer HTTP 字段与值类型、Swift 存储属性类型/Optional/CodingKeys 静态匹配、负向自测、Model/View 键存在与解耦回归');
      console.log('  未保证（需 macOS swiftc）：Swift 编译器 + Foundation JSONDecoder 真实执行 init(from:) 键存在优先级、round-trip 编码与 DecodingError；须在 macOS CI 执行 --cloud-only --require-swift-decode 与 xcodebuild archive');
    }
  } finally {
    await cloudSrv.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  console.log('\n========================================');
  console.log('契约校验结果：' + pass + ' 通过，' + fail + ' 失败');
  if (fail) {
    console.log('失败项：');
    failures.forEach(f => console.log('  - ' + f));
  }
  console.log('========================================');
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('契约校验异常：', err);
  process.exit(3);
});

'use strict';

/**
 * 成员唯一注册中心（P0）。
 *
 * 契约：
 *   1. memberId 一经生成不可变（ASCII 小写字母/数字/下划线/连字符）；
 *   2. displayName 供界面展示，改名时保留原 memberId 并把旧 name 记入 legacyNames[]；
 *   3. 兼容旧任务 owner、旧项目 disabledMembers 中存旧 name 或新 memberId；
 *   4. 禁止任何密钥值或内嵌 URL 凭据进入成员注册表；
 *   5. 运行态字段与持久化配置严格分离，落盘前统一剥离。
 */

const crypto = require('crypto');

const BUILTIN_MEMBER_IDS = Object.freeze({
  'GPT': 'gpt',
  'WorkBuddy': 'workbuddy',
  'Gemini': 'gemini',
  'Antigravity': 'antigravity',
  '豆包': 'doubao',
  'Meta Muse': 'meta_muse'
});

const MEMBER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

/** 仅限内存/视图的运行态字段，严禁写入 members.json */
const RUNTIME_ONLY_FIELDS = Object.freeze([
  'status',
  'currentTask',
  'lastUpdated',
  'startedAt',
  'elapsed',
  'result',
  'log',
  'agentState',
  'taskHistory',
  'records',
  'statusDimensions',
  'taskId',
  'taskTitle',
  'updatedAt',
  'completedCount',
  'lastRunAt'
]);

/** 禁止出现在成员配置对象中的密钥类字段名（只允许 connection.env 存环境变量名） */
const FORBIDDEN_SECRET_KEYS = Object.freeze([
  'apiKey',
  'api_key',
  'apiKeyEnc',
  'secret',
  'clientSecret',
  'accessToken',
  'refreshToken',
  'bearerToken',
  'token',
  'password'
]);

function looksLikeSecretValue(value) {
  const v = String(value || '').trim();
  if (!v) return false;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) return true;
  return /^(sk|pk|ghp|xoxb|AKIA|AIza)[_-]?/i.test(v);
}

function hasUrlCredentials(url) {
  const s = String(url || '').trim();
  if (!s) return false;
  return /^[a-z][a-z0-9+.-]*:\/\/[^/@]+@/i.test(s);
}

/** 校验并归一化不可变 memberId */
function normalizeMemberId(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (!MEMBER_ID_RE.test(s)) return '';
  return s;
}

/** 为成员生成确定性不可变 memberId（优先显式 memberId/id → 内置映射 → 稳定哈希 slug） */
function deriveMemberId(raw, fallbackName) {
  const explicit = normalizeMemberId((raw && (raw.memberId || raw.id)) || '');
  if (explicit) return explicit;
  const name = String((raw && (raw.displayName || raw.name)) || fallbackName || '').trim();
  if (name && BUILTIN_MEMBER_IDS[name]) return BUILTIN_MEMBER_IDS[name];
  const asciiSlug = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  if (asciiSlug && /^[a-z0-9]/.test(asciiSlug) && asciiSlug.length >= 2) return asciiSlug;
  const hash = crypto.createHash('sha256').update(name || 'member', 'utf8').digest('hex').slice(0, 8);
  return 'mem_' + hash;
}

/** 归一化 legacyNames（去重、去除当前展示名与空值） */
function normalizeLegacyNames(list, currentName) {
  const cur = String(currentName || '').trim();
  const out = [];
  const seen = new Set();
  for (const item of (Array.isArray(list) ? list : [])) {
    const s = String(item || '').trim();
    if (!s || s === cur || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** 在成员改名时保留旧 name 进入 legacyNames，同时确保 memberId 不可变 */
function recordRenameLegacyName(member, oldName, newName) {
  const m = member || {};
  const prev = Array.isArray(m.legacyNames) ? m.legacyNames.slice() : [];
  const oldS = String(oldName || '').trim();
  const newS = String(newName || '').trim();
  if (oldS && oldS !== newS) prev.push(oldS);
  return normalizeLegacyNames(prev, newS);
}

/** 判断某成员对象是否匹配给定引用（支持 memberId / id / displayName / name / legacyNames） */
function matchesMemberRef(member, ref) {
  const q = String(ref || '').trim();
  if (!q || !member || typeof member !== 'object') return false;
  const qLow = q.toLowerCase();
  const mid = String(member.memberId || member.id || '').trim().toLowerCase();
  if (mid && mid === qLow) return true;
  if (String(member.displayName || '').trim() === q) return true;
  if (String(member.name || '').trim() === q) return true;
  if (Array.isArray(member.legacyNames) && member.legacyNames.some(n => String(n || '').trim() === q)) return true;
  return false;
}

/** 在 membersMap 中按 memberId → id → displayName/name → legacyNames 唯一解析成员条目 */
function resolveMemberEntry(membersMap, ref) {
  const q = String(ref || '').trim();
  if (!q || !membersMap || typeof membersMap !== 'object') return null;
  const qLow = q.toLowerCase();
  const keys = Object.keys(membersMap).filter(k => k.charAt(0) !== '_');

  for (const key of keys) {
    const m = membersMap[key];
    if (!m || typeof m !== 'object') continue;
    const mid = String(m.memberId || '').trim().toLowerCase();
    if (mid && mid === qLow) return { key, member: m, memberId: mid, matchedBy: 'memberId' };
  }
  for (const key of keys) {
    const m = membersMap[key];
    if (!m || typeof m !== 'object') continue;
    const id = String(m.id || '').trim().toLowerCase();
    if (id && id === qLow) return { key, member: m, memberId: String(m.memberId || id).toLowerCase(), matchedBy: 'id' };
  }
  for (const key of keys) {
    const m = membersMap[key];
    if (!m || typeof m !== 'object') continue;
    if (key === q || m.displayName === q || m.name === q) {
      return { key, member: m, memberId: deriveMemberId(m, key), matchedBy: 'name' };
    }
  }
  for (const key of keys) {
    const m = membersMap[key];
    if (!m || typeof m !== 'object') continue;
    if (Array.isArray(m.legacyNames) && m.legacyNames.some(n => String(n || '').trim() === q)) {
      return { key, member: m, memberId: deriveMemberId(m, key), matchedBy: 'legacyName' };
    }
  }
  return null;
}

/** 兼容检查成员在项目中是否被停用（disabledMembers 可能存旧 name 或新 memberId） */
function isMemberDisabledInProject(proj, memberOrRef, membersMap) {
  if (!proj || !Array.isArray(proj.disabledMembers) || proj.disabledMembers.length === 0) return false;
  const dis = proj.disabledMembers.map(x => String(x || '').trim()).filter(Boolean);
  if (!dis.length) return false;

  let memberObj = null;
  let refStr = '';
  if (memberOrRef && typeof memberOrRef === 'object') {
    memberObj = memberOrRef;
    refStr = String(memberObj.displayName || memberObj.name || memberObj.memberId || '').trim();
  } else {
    refStr = String(memberOrRef || '').trim();
    if (membersMap) {
      const hit = resolveMemberEntry(membersMap, refStr);
      if (hit) memberObj = hit.member;
    }
  }

  if (refStr && dis.includes(refStr)) return true;
  if (memberObj) {
    for (const d of dis) {
      if (matchesMemberRef(memberObj, d)) return true;
    }
  }
  return false;
}

/** 严禁将真实密钥值或 URL 凭据写入成员注册表 */
function assertNoSecretsInMember(raw, memberName) {
  const obj = (raw && typeof raw === 'object') ? raw : {};
  const label = String(memberName || obj.displayName || obj.name || obj.memberId || '未知成员');
  const conn = (obj.connection && typeof obj.connection === 'object') ? obj.connection : {};

  for (const k of FORBIDDEN_SECRET_KEYS) {
    const val = obj[k] !== undefined ? obj[k] : conn[k];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return { ok: false, error: `成员「${label}」禁止写入密钥字段 ${k}，密钥仅限 safeStorage 加密区或环境变量` };
    }
  }
  const envVal = conn.env !== undefined ? conn.env : obj.env;
  if (envVal && looksLikeSecretValue(envVal)) {
    return { ok: false, error: `成员「${label}」的 env 字段仅允许填写环境变量名，检测到疑似密钥值` };
  }
  const urlVal = conn.url !== undefined ? conn.url : obj.url;
  if (urlVal && hasUrlCredentials(urlVal)) {
    return { ok: false, error: `成员「${label}」的连接 URL 禁止内嵌账号或密码凭据` };
  }
  return { ok: true };
}

/** 剥离所有运行态字段和禁入密钥字段（持久化前强制调用） */
function stripRuntimeAndSecretFields(obj) {
  const src = (obj && typeof obj === 'object') ? obj : {};
  const out = Object.assign({}, src);
  for (const k of RUNTIME_ONLY_FIELDS) delete out[k];
  for (const k of FORBIDDEN_SECRET_KEYS) delete out[k];
  return out;
}

module.exports = {
  BUILTIN_MEMBER_IDS,
  MEMBER_ID_RE,
  RUNTIME_ONLY_FIELDS,
  FORBIDDEN_SECRET_KEYS,
  normalizeMemberId,
  deriveMemberId,
  normalizeLegacyNames,
  recordRenameLegacyName,
  matchesMemberRef,
  resolveMemberEntry,
  isMemberDisabledInProject,
  assertNoSecretsInMember,
  stripRuntimeAndSecretFields,
  looksLikeSecretValue
};

// AI Farm Cloud Server · 按令牌识别身份与权限（crypto.timingSafeEqual）
//
// 安全约束：
//   - 令牌只从环境变量 AI_FARM_MEMBER_TOKENS / AI_FARM_TOKEN 或启动参数传入，绝不硬编码
//   - 比较前统一做 SHA-256 摘要，保证定长 Buffer，避免泄露令牌长度信息
//   - 鉴权时遍历全部已登记令牌摘要（不提前 return），减少时序侧信道
//   - 错误信息绝不回显原始令牌值
'use strict';

const crypto = require('crypto');

const VALID_ROLES = new Set(['admin', 'member', 'executor']);
const VALID_WORKSPACES = new Set(['engineering', 'accounting', 'shared']);
const MIN_TOKEN_LENGTH = 32;
const MEMBER_ID_AUTH_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function isPlaceholderToken(value) {
  const v = String(value || '').trim();
  if (!v) return true;
  if (/replace[-_]?with/i.test(v)) return true;
  if (/^<.+>$/.test(v)) return true;
  const lower = v.toLowerCase();
  if (lower === 'changeme' || lower === 'change-me' || lower === 'your-token-here') return true;
  return false;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function timingSafeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!provided || !expected) return false;
  return crypto.timingSafeEqual(sha256(provided), sha256(expected));
}

function extractBearerToken(req) {
  const header = String((req && req.headers && req.headers['authorization']) || '');
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : '';
}

function verifyBearerRequest(req, expectedToken) {
  const provided = extractBearerToken(req);
  if (!timingSafeTokenEqual(provided, expectedToken)) {
    return { ok: false, providedPresent: !!provided };
  }
  return { ok: true, providedPresent: true };
}

/**
 * 解析成员令牌注册表：
 *   - AI_FARM_MEMBER_TOKENS：JSON 对象，映射 <token> -> { memberId, accessRole, workspace }
 *   - AI_FARM_TOKEN（向后兼容）：映射为 admin 身份（memberId='admin', accessRole='admin', workspace='shared'）
 * 两者都为空时抛出启动错误。
 */
function parseMemberTokens(rawMemberTokens, legacyAdminToken) {
  const entries = [];
  const seenDigests = new Set();
  const seenMemberIds = new Set();

  function addEntry(token, info, indexLabel) {
    const t = String(token || '').trim();
    if (!t) throw new Error(`令牌配置无效（${indexLabel}）：令牌不能为空`);
    if (isPlaceholderToken(t)) {
      throw new Error(`令牌配置无效（${indexLabel}）：不能使用模板占位符，请使用随机生成的令牌`);
    }
    if (t.length < MIN_TOKEN_LENGTH) {
      throw new Error(`令牌配置无效（${indexLabel}）：令牌长度至少 ${MIN_TOKEN_LENGTH} 个字符`);
    }
    const digest = sha256(t);
    const hex = digest.toString('hex');
    if (seenDigests.has(hex)) {
      throw new Error(`令牌配置冲突（${indexLabel}）：存在重复的令牌`);
    }
    const memberId = String((info && info.memberId) || '').trim();
    if (!memberId) throw new Error(`令牌配置无效（${indexLabel}）：缺少 memberId`);
    if (!MEMBER_ID_AUTH_RE.test(memberId)) {
      throw new Error(`令牌配置无效（${indexLabel}）：memberId 仅允许字母、数字、点、下划线和连字符（不得使用可变展示名）`);
    }
    if (seenMemberIds.has(memberId)) {
      throw new Error(`令牌配置冲突（${indexLabel}）：存在重复的 memberId（${memberId}）`);
    }
    const rawRole = String((info && info.accessRole) || '').trim().toLowerCase();
    if (!rawRole || !VALID_ROLES.has(rawRole)) {
      throw new Error(`令牌配置无效（${indexLabel}）：accessRole 必须是 admin、member 或 executor`);
    }
    const rawWs = String((info && info.workspace) || '').trim().toLowerCase();
    if (!rawWs || !VALID_WORKSPACES.has(rawWs)) {
      throw new Error(`令牌配置无效（${indexLabel}）：workspace 必须是 engineering、accounting 或 shared`);
    }
    seenDigests.add(hex);
    seenMemberIds.add(memberId);
    entries.push({
      digest,
      principal: Object.freeze({
        memberId,
        accessRole: rawRole,
        workspace: rawWs,
        allowAutoDispatch: info && info.allowAutoDispatch === true
          ? true
          : (info && info.allowAutoDispatch === false ? false : null),
        legacy: info && info.legacy === true
      })
    });
  }

  if (rawMemberTokens !== undefined && rawMemberTokens !== null && String(rawMemberTokens).trim() !== '') {
    let parsed = null;
    if (typeof rawMemberTokens === 'string') {
      try {
        parsed = JSON.parse(rawMemberTokens);
      } catch (e) {
        throw new Error('AI_FARM_MEMBER_TOKENS 不是合法的 JSON 对象');
      }
    } else if (typeof rawMemberTokens === 'object' && !Array.isArray(rawMemberTokens)) {
      parsed = rawMemberTokens;
    } else {
      throw new Error('AI_FARM_MEMBER_TOKENS 必须是 JSON 对象');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('AI_FARM_MEMBER_TOKENS 必须是 JSON 对象');
    }
    const keys = Object.keys(parsed);
    for (let i = 0; i < keys.length; i++) {
      addEntry(keys[i], parsed[keys[i]], `member #${i + 1}`);
    }
  }

  const legacy = String(legacyAdminToken || '').trim();
  if (legacy) {
    const legacyDigestHex = sha256(legacy).toString('hex');
    if (!seenDigests.has(legacyDigestHex)) {
      addEntry(legacy, { memberId: 'admin', accessRole: 'admin', workspace: 'shared', legacy: true }, 'AI_FARM_TOKEN');
    }
  }

  if (entries.length === 0) {
    throw new Error('缺少访问令牌：请至少设置环境变量 AI_FARM_MEMBER_TOKENS 或 AI_FARM_TOKEN');
  }
  return entries;
}

/**
 * 校验原始 Bearer 令牌并返回对应身份（供 HTTP 与 OAuth 授权页复用）。
 * 始终遍历全部条目并使用 timingSafeEqual，避免提前返回造成时序泄露。
 */
function authenticateToken(rawToken, tokenEntries) {
  const provided = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!provided || !Array.isArray(tokenEntries) || tokenEntries.length === 0) {
    return { ok: false, providedPresent: !!provided, principal: null };
  }
  const providedDigest = sha256(provided);
  let matched = null;
  for (const entry of tokenEntries) {
    if (entry && Buffer.isBuffer(entry.digest) && crypto.timingSafeEqual(providedDigest, entry.digest)) {
      matched = entry.principal;
    }
  }
  if (!matched) {
    return { ok: false, providedPresent: true, principal: null };
  }
  return { ok: true, providedPresent: true, principal: matched };
}

/**
 * 校验请求 Bearer 令牌并返回对应身份。
 * 始终遍历全部条目并使用 timingSafeEqual，避免提前返回造成时序泄露。
 */
function authenticateRequest(req, tokenEntries) {
  return authenticateToken(extractBearerToken(req), tokenEntries);
}

module.exports = {
  MIN_TOKEN_LENGTH,
  isPlaceholderToken,
  sha256,
  timingSafeTokenEqual,
  extractBearerToken,
  verifyBearerRequest,
  parseMemberTokens,
  authenticateToken,
  authenticateRequest
};

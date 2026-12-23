// AI Farm Cloud Server · Bearer 令牌校验（使用 crypto.timingSafeEqual）
//
// 安全约束：
//   - 令牌只从环境变量 AI_FARM_TOKEN 或启动参数传入，绝不硬编码
//   - 比较前统一做 SHA-256 摘要，保证定长 Buffer，避免泄露令牌长度信息
'use strict';

const crypto = require('crypto');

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

module.exports = {
  sha256,
  timingSafeTokenEqual,
  extractBearerToken,
  verifyBearerRequest
};

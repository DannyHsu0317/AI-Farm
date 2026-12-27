// AI Farm Cloud Server · OAuth 2.1 Minimal Authorization Server for MCP Bridge
//
// Security properties:
//   - RFC 9728 Protected Resource Metadata & RFC 8414 Authorization Server Metadata
//   - RFC 7591 Dynamic Client Registration (https or loopback http only; no fragments/userinfo)
//   - Authorization Code + PKCE (S256 ONLY; plain/missing rejected)
//   - Single-use CSRF tokens and authorization codes (burned on first token attempt)
//   - Existing member/admin tokens authenticate via POST /oauth/authorize form (executor rejected 403)
//   - Short-lived revocable opaque Bearer access tokens stored solely by SHA-256 digest
//   - Strictly rejects tokens in URL query parameters (400) and never logs/echoes tokens
'use strict';

const crypto = require('crypto');
const querystring = require('querystring');

const { authenticateToken, extractBearerToken } = require('./auth');

const MAX_CLIENTS = 200;
const MAX_CODES = 500;
const MAX_CSRF = 500;
const MAX_TOKENS = 1000;
const MAX_OAUTH_BODY_BYTES = 64 * 1024;
const CODE_TTL_MS = 120 * 1000;
const CSRF_TTL_MS = 300 * 1000;
const DEFAULT_ACCESS_TOKEN_TTL_SEC = 3600;
const MIN_ACCESS_TOKEN_TTL_SEC = 60;
const MAX_ACCESS_TOKEN_TTL_SEC = 86400;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const SCOPE_DEFAULT = 'mcp:tools';

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"
};

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function sha256Base64Url(value) {
  return crypto.createHash('sha256').update(String(value), 'ascii').digest('base64url');
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hasUrlTokenParam(searchParams) {
  for (const key of searchParams.keys()) {
    const lk = String(key).toLowerCase();
    if (lk === 'token' || lk === 'access_token') return true;
  }
  return false;
}

function isValidRedirectUri(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) return false;
  let u;
  try { u = new URL(trimmed); } catch (e) { return false; }
  if (u.hash || u.username || u.password) return false;
  const isLoopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === '[::1]';
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:' && isLoopback) return true;
  return false;
}

function timingSafeHexEqual(aHex, bHex) {
  if (typeof aHex !== 'string' || typeof bHex !== 'string') return false;
  if (aHex.length !== bHex.length || !aHex) return false;
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

function timingSafeBase64UrlEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function sendJson(res, status, obj, extraHeaders) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(obj);
  res.writeHead(
    status,
    Object.assign({}, JSON_HEADERS, extraHeaders || {}, { 'Content-Length': Buffer.byteLength(body) })
  );
  res.end(body);
}

function sendHtml(res, status, html) {
  if (res.headersSent || res.writableEnded) return;
  const body = Buffer.from(html, 'utf8');
  res.writeHead(status, Object.assign({}, HTML_HEADERS, { 'Content-Length': body.length }));
  res.end(body);
}

function sendRedirect(res, location) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(302, {
    Location: location,
    'Cache-Control': 'no-store',
    'Pragma': 'no-cache',
    'Referrer-Policy': 'no-referrer'
  });
  res.end();
}

function clampTtlSec(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_ACCESS_TOKEN_TTL_SEC;
  return Math.max(MIN_ACCESS_TOKEN_TTL_SEC, Math.min(MAX_ACCESS_TOKEN_TTL_SEC, Math.floor(n)));
}

function parseBodyByType(contentType, rawText) {
  const ct = String(contentType || '').toLowerCase();
  const text = String(rawText || '').trim();
  if (!text) return {};
  if (ct.includes('application/x-www-form-urlencoded')) {
    return querystring.parse(text);
  }
  if (ct.includes('application/json') || text.startsWith('{')) {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Request body must be a JSON object');
    }
    return parsed;
  }
  return querystring.parse(text);
}

class OAuthServer {
  /**
   * @param {object} options
   * @param {Array} options.tokenEntries parsed AI_FARM_MEMBER_TOKENS / AI_FARM_TOKEN entries
   * @param {string} [options.publicBaseUrl] canonical HTTPS issuer URL (env AI_FARM_PUBLIC_URL)
   * @param {number} [options.accessTokenTtlSec=3600] short-lived Bearer token lifetime (60..86400s)
   * @param {() => number} [options.now] clock provider
   */
  constructor(options) {
    const o = options || {};
    this.tokenEntries = Array.isArray(o.tokenEntries) ? o.tokenEntries : [];
    const rawPublic = String(o.publicBaseUrl || process.env.AI_FARM_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    this.publicBaseUrl = rawPublic;
    this.accessTokenTtlSec = clampTtlSec(
      o.accessTokenTtlSec !== undefined ? o.accessTokenTtlSec : process.env.AI_FARM_MCP_TOKEN_TTL_SEC
    );
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();

    this.clients = new Map(); // clientId -> { clientId, clientName, redirectUris, authMethod, secretHash, createdAt }
    this.csrfTokens = new Map(); // csrfHex -> { clientId, redirectUri, codeChallenge, state, scope, expiresAt }
    this.codes = new Map(); // codeHash -> { clientId, redirectUri, codeChallenge, scope, principal, expiresAt }
    this.accessTokens = new Map(); // tokenHash -> { principal, clientId, scope, issuedAt, expiresAt }
  }

  resolveIssuer(req) {
    if (this.publicBaseUrl) return this.publicBaseUrl;
    const remote = String((req && req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    const isLoopback = remote === '127.0.0.1' || remote === '::1';
    let proto = 'http';
    if (isLoopback && req && req.headers && req.headers['x-forwarded-proto']) {
      const fwd = String(req.headers['x-forwarded-proto']).split(',')[0].trim().toLowerCase();
      if (fwd === 'https' || fwd === 'http') proto = fwd;
    }
    const hostHeader = String((req && req.headers && req.headers.host) || '127.0.0.1').trim();
    return `${proto}://${hostHeader}`.replace(/\/+$/, '');
  }

  pruneExpired(ts) {
    const now = Number.isFinite(ts) ? ts : this.now();
    for (const [k, v] of this.csrfTokens.entries()) {
      if (!v || v.expiresAt <= now) this.csrfTokens.delete(k);
    }
    for (const [k, v] of this.codes.entries()) {
      if (!v || v.expiresAt <= now) this.codes.delete(k);
    }
    for (const [k, v] of this.accessTokens.entries()) {
      if (!v || v.expiresAt <= now) this.accessTokens.delete(k);
    }
  }

  buildWwwAuthenticate(req) {
    const issuer = this.resolveIssuer(req);
    return `Bearer realm="ai-farm-mcp", resource_metadata="${issuer}/.well-known/oauth-protected-resource"`;
  }

  authenticateAccessToken(req, url) {
    if (url && hasUrlTokenParam(url.searchParams)) {
      return {
        ok: false,
        status: 400,
        error: 'Tokens must not be passed in URL query parameters'
      };
    }
    const provided = extractBearerToken(req);
    if (!provided) {
      return {
        ok: false,
        status: 401,
        error: 'Unauthorized: Bearer access token required',
        wwwAuthenticate: this.buildWwwAuthenticate(req)
      };
    }
    const now = this.now();
    this.pruneExpired(now);
    const providedHash = sha256Hex(provided);
    let matched = null;
    for (const [hash, rec] of this.accessTokens.entries()) {
      if (timingSafeHexEqual(providedHash, hash)) {
        matched = rec;
      }
    }
    if (!matched || matched.expiresAt <= now) {
      return {
        ok: false,
        status: 401,
        error: 'Unauthorized: Invalid or expired access token',
        wwwAuthenticate: this.buildWwwAuthenticate(req)
      };
    }
    if (matched.principal.accessRole === 'executor') {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: executor tokens cannot access MCP endpoints'
      };
    }
    return {
      ok: true,
      principal: matched.principal,
      clientId: matched.clientId,
      scope: matched.scope
    };
  }

  _renderAuthorizePage({ csrfToken, clientName, redirectUri, scope, errorMsg }) {
    const errBlock = errorMsg
      ? `<p role="alert" style="color:#b42318;background:#fee4e2;padding:8px 12px;border-radius:6px;margin:12px 0">${escHtml(errorMsg)}</p>`
      : '';
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize MCP Client | AI Farm</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;background:#f7f4ec;color:#2b2a26;margin:0;padding:32px}
main{max-width:440px;margin:0 auto;background:#fff;border:1px solid #e2ddd0;border-radius:12px;padding:24px;box-shadow:0 4px 16px rgba(0,0,0,.06)}
h1{font-size:20px;margin:0 0 12px}
label{display:block;font-size:13px;color:#57534a;margin:12px 0 6px}
input[type=password]{width:100%;box-sizing:border-box;padding:10px;border:1px solid #c9c3b4;border-radius:8px;font-size:14px}
.meta{font-size:13px;color:#57534a;background:#f5f2ea;padding:10px 12px;border-radius:8px;word-break:break-all}
.actions{display:flex;gap:10px;margin-top:16px}
button{padding:10px 16px;border-radius:8px;border:1px solid #c9c3b4;background:#fff;cursor:pointer;font-size:14px}
button.primary{background:#0a84ff;border-color:#0a84ff;color:#fff}
</style>
</head>
<body>
<main>
  <h1>Authorize MCP Access</h1>
  <div class="meta">
    <div><strong>Client:</strong> ${escHtml(clientName)}</div>
    <div><strong>Redirect:</strong> ${escHtml(redirectUri)}</div>
    <div><strong>Scope:</strong> ${escHtml(scope)}</div>
  </div>
  ${errBlock}
  <form method="post" action="/oauth/authorize">
    <input type="hidden" name="csrf_token" value="${escHtml(csrfToken)}">
    <label for="member_token">Existing member or admin Bearer token</label>
    <input id="member_token" name="member_token" type="password" autocomplete="off" required>
    <div class="actions">
      <button type="submit" name="decision" value="approve" class="primary">Authorize</button>
      <button type="submit" name="decision" value="deny" formnovalidate>Deny</button>
    </div>
  </form>
</main>
</body>
</html>`;
  }

  _buildErrorRedirect(redirectUri, error, state) {
    const u = new URL(redirectUri);
    u.searchParams.set('error', error);
    if (state) u.searchParams.set('state', state);
    return u.toString();
  }

  async handleRequest(req, res, url, helpers) {
    const pathname = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();
    const { readRawBody, authFailLimiter, clientIp } = helpers || {};

    // RFC 9728 Protected Resource Metadata
    if (pathname === '/.well-known/oauth-protected-resource') {
      if (method !== 'GET') return sendJson(res, 405, { error: 'method_not_allowed' }), true;
      const issuer = this.resolveIssuer(req);
      sendJson(res, 200, {
        resource: `${issuer}/mcp`,
        authorization_servers: [issuer],
        bearer_methods_supported: ['header'],
        scopes_supported: [SCOPE_DEFAULT]
      });
      return true;
    }

    // RFC 8414 Authorization Server Metadata
    if (pathname === '/.well-known/oauth-authorization-server') {
      if (method !== 'GET') return sendJson(res, 405, { error: 'method_not_allowed' }), true;
      const issuer = this.resolveIssuer(req);
      sendJson(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/oauth/authorize`,
        token_endpoint: `${issuer}/oauth/token`,
        registration_endpoint: `${issuer}/oauth/register`,
        revocation_endpoint: `${issuer}/oauth/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        scopes_supported: [SCOPE_DEFAULT]
      });
      return true;
    }

    // RFC 7591 Dynamic Client Registration
    if (pathname === '/oauth/register') {
      if (method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' }), true;
      this.pruneExpired();
      if (this.clients.size >= MAX_CLIENTS) {
        return sendJson(res, 429, { error: 'too_many_clients', error_description: 'Client registration limit reached' }), true;
      }
      let body;
      try {
        const raw = await readRawBody(req, MAX_OAUTH_BODY_BYTES);
        body = parseBodyByType(req.headers['content-type'], raw);
      } catch (err) {
        return sendJson(res, err.status || 400, { error: 'invalid_client_metadata', error_description: err.message }), true;
      }
      const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
      if (redirectUris.length === 0 || redirectUris.length > 10 || !redirectUris.every(isValidRedirectUri)) {
        return sendJson(res, 400, {
          error: 'invalid_redirect_uri',
          error_description: 'redirect_uris must be 1-10 valid https or loopback http URIs without fragments or userinfo'
        }), true;
      }
      const cleanUris = redirectUris.map(u => String(u).trim());
      const clientName = String(body.client_name || 'MCP Client').replace(/[\r\n\u0000-\u001f]+/g, ' ').trim().slice(0, 120) || 'MCP Client';
      const rawAuthMethod = String(body.token_endpoint_auth_method || 'none').trim();
      if (rawAuthMethod !== 'none' && rawAuthMethod !== 'client_secret_post') {
        return sendJson(res, 400, {
          error: 'invalid_client_metadata',
          error_description: 'token_endpoint_auth_method must be none or client_secret_post'
        }), true;
      }
      const now = this.now();
      const clientId = 'mcp_cli_' + crypto.randomBytes(12).toString('hex');
      let clientSecret = '';
      let secretHash = '';
      if (rawAuthMethod === 'client_secret_post') {
        clientSecret = 'mcp_sec_' + crypto.randomBytes(24).toString('hex');
        secretHash = sha256Hex(clientSecret);
      }
      this.clients.set(clientId, {
        clientId,
        clientName,
        redirectUris: cleanUris,
        authMethod: rawAuthMethod,
        secretHash,
        createdAt: now
      });
      const resp = {
        client_id: clientId,
        client_id_issued_at: Math.floor(now / 1000),
        client_name: clientName,
        redirect_uris: cleanUris,
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: rawAuthMethod
      };
      if (clientSecret) {
        resp.client_secret = clientSecret;
        resp.client_secret_expires_at = 0;
      }
      sendJson(res, 201, resp);
      return true;
    }

    // Authorization Endpoint (GET renders consent form; POST validates member/admin token)
    if (pathname === '/oauth/authorize') {
      if (hasUrlTokenParam(url.searchParams)) {
        return sendJson(res, 400, {
          error: 'invalid_request',
          error_description: 'Tokens must not be passed in URL query parameters'
        }), true;
      }

      if (method === 'GET') {
        this.pruneExpired();
        const q = url.searchParams;
        const responseType = String(q.get('response_type') || '').trim();
        const clientId = String(q.get('client_id') || '').trim();
        const redirectUri = String(q.get('redirect_uri') || '').trim();
        const codeChallenge = String(q.get('code_challenge') || '').trim();
        const codeChallengeMethod = String(q.get('code_challenge_method') || '').trim();
        const state = String(q.get('state') || '').slice(0, 256);
        const scope = String(q.get('scope') || SCOPE_DEFAULT).trim().slice(0, 128) || SCOPE_DEFAULT;

        const client = this.clients.get(clientId);
        if (!client) {
          return sendJson(res, 400, { error: 'invalid_client', error_description: 'Unknown client_id' }), true;
        }
        if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
          return sendJson(res, 400, { error: 'invalid_redirect_uri', error_description: 'redirect_uri mismatch' }), true;
        }
        if (responseType !== 'code') {
          return sendJson(res, 400, { error: 'unsupported_response_type', error_description: 'response_type must be code' }), true;
        }
        if (!codeChallenge || codeChallengeMethod !== 'S256') {
          return sendJson(res, 400, { error: 'invalid_request', error_description: 'PKCE code_challenge with method S256 is required' }), true;
        }
        if (this.csrfTokens.size >= MAX_CSRF) {
          return sendJson(res, 429, { error: 'temporarily_unavailable', error_description: 'Too many pending authorization requests' }), true;
        }
        const csrfToken = crypto.randomBytes(24).toString('hex');
        this.csrfTokens.set(csrfToken, {
          clientId,
          redirectUri,
          codeChallenge,
          state,
          scope,
          expiresAt: this.now() + CSRF_TTL_MS
        });
        sendHtml(res, 200, this._renderAuthorizePage({
          csrfToken,
          clientName: client.clientName,
          redirectUri,
          scope,
          errorMsg: ''
        }));
        return true;
      }

      if (method === 'POST') {
        this.pruneExpired();
        let body;
        try {
          const raw = await readRawBody(req, MAX_OAUTH_BODY_BYTES);
          body = parseBodyByType(req.headers['content-type'], raw);
        } catch (err) {
          return sendJson(res, err.status || 400, { error: 'invalid_request', error_description: err.message }), true;
        }
        const csrfToken = String(body.csrf_token || '').trim();
        const pending = this.csrfTokens.get(csrfToken);
        if (csrfToken) this.csrfTokens.delete(csrfToken); // Single-use CSRF token
        if (!pending || pending.expiresAt <= this.now()) {
          return sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid or expired authorization session' }), true;
        }
        const client = this.clients.get(pending.clientId);
        if (!client) {
          return sendJson(res, 400, { error: 'invalid_client', error_description: 'Unknown client_id' }), true;
        }
        if (String(body.decision || '').trim().toLowerCase() === 'deny') {
          sendRedirect(res, this._buildErrorRedirect(pending.redirectUri, 'access_denied', pending.state));
          return true;
        }
        const rawMemberToken = String(body.member_token || '').trim();
        const auth = authenticateToken(rawMemberToken, this.tokenEntries);
        if (!auth.ok) {
          const ip = typeof clientIp === 'function' ? clientIp(req) : 'unknown';
          if (authFailLimiter && !authFailLimiter.consume(ip)) {
            return sendJson(res, 429, { error: 'too_many_requests', error_description: 'Too many failed authorization attempts' }, { 'Retry-After': '60' }), true;
          }
          const newCsrf = crypto.randomBytes(24).toString('hex');
          this.csrfTokens.set(newCsrf, Object.assign({}, pending, { expiresAt: this.now() + CSRF_TTL_MS }));
          sendHtml(res, 401, this._renderAuthorizePage({
            csrfToken: newCsrf,
            clientName: client.clientName,
            redirectUri: pending.redirectUri,
            scope: pending.scope,
            errorMsg: 'Invalid token. Please enter a valid member or admin Bearer token.'
          }));
          return true;
        }
        if (auth.principal.accessRole === 'executor') {
          sendHtml(res, 403, this._renderAuthorizePage({
            csrfToken: '',
            clientName: client.clientName,
            redirectUri: pending.redirectUri,
            scope: pending.scope,
            errorMsg: 'Executor tokens are not permitted to authorize MCP access.'
          }));
          return true;
        }
        if (this.codes.size >= MAX_CODES) {
          return sendJson(res, 429, { error: 'temporarily_unavailable', error_description: 'Too many active authorization codes' }), true;
        }
        const code = 'mcp_code_' + crypto.randomBytes(24).toString('hex');
        const codeHash = sha256Hex(code);
        this.codes.set(codeHash, {
          clientId: pending.clientId,
          redirectUri: pending.redirectUri,
          codeChallenge: pending.codeChallenge,
          scope: pending.scope,
          principal: auth.principal,
          expiresAt: this.now() + CODE_TTL_MS
        });
        const redir = new URL(pending.redirectUri);
        redir.searchParams.set('code', code);
        if (pending.state) redir.searchParams.set('state', pending.state);
        sendRedirect(res, redir.toString());
        return true;
      }

      return sendJson(res, 405, { error: 'method_not_allowed' }), true;
    }

    // Token Endpoint (Authorization Code + PKCE S256)
    if (pathname === '/oauth/token') {
      if (method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' }), true;
      this.pruneExpired();
      let body;
      try {
        const raw = await readRawBody(req, MAX_OAUTH_BODY_BYTES);
        body = parseBodyByType(req.headers['content-type'], raw);
      } catch (err) {
        return sendJson(res, err.status || 400, { error: 'invalid_request', error_description: err.message }), true;
      }
      const grantType = String(body.grant_type || '').trim();
      if (grantType !== 'authorization_code') {
        return sendJson(res, 400, { error: 'unsupported_grant_type', error_description: 'Only authorization_code is supported' }), true;
      }
      const code = String(body.code || '').trim();
      const redirectUri = String(body.redirect_uri || '').trim();
      const clientId = String(body.client_id || '').trim();
      const codeVerifier = String(body.code_verifier || '').trim();
      if (!code || !redirectUri || !clientId || !codeVerifier) {
        return sendJson(res, 400, { error: 'invalid_request', error_description: 'Missing required token parameters' }), true;
      }

      // Single-use: consume immediately even if subsequent PKCE or client validation fails
      const codeHash = sha256Hex(code);
      const codeRec = this.codes.get(codeHash);
      if (codeRec) this.codes.delete(codeHash);
      if (!codeRec || codeRec.expiresAt <= this.now()) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired authorization code' }), true;
      }
      const client = this.clients.get(clientId);
      if (!client || codeRec.clientId !== clientId) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Client mismatch' }), true;
      }
      if (client.authMethod === 'client_secret_post') {
        const providedSecret = String(body.client_secret || '').trim();
        if (!providedSecret || !timingSafeHexEqual(sha256Hex(providedSecret), client.secretHash)) {
          return sendJson(res, 401, { error: 'invalid_client', error_description: 'Invalid client credentials' }), true;
        }
      }
      if (codeRec.redirectUri !== redirectUri) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' }), true;
      }
      if (!PKCE_VERIFIER_RE.test(codeVerifier)) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid PKCE code_verifier format' }), true;
      }
      const computedChallenge = sha256Base64Url(codeVerifier);
      if (!timingSafeBase64UrlEqual(computedChallenge, codeRec.codeChallenge)) {
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' }), true;
      }
      if (codeRec.principal.accessRole === 'executor') {
        return sendJson(res, 403, { error: 'access_denied', error_description: 'Executor tokens cannot obtain MCP tokens' }), true;
      }
      if (this.accessTokens.size >= MAX_TOKENS) {
        return sendJson(res, 429, { error: 'temporarily_unavailable', error_description: 'Active token limit reached' }), true;
      }

      const now = this.now();
      const accessToken = 'mcp_at_' + crypto.randomBytes(32).toString('hex');
      this.accessTokens.set(sha256Hex(accessToken), {
        principal: codeRec.principal,
        clientId,
        scope: codeRec.scope || SCOPE_DEFAULT,
        issuedAt: now,
        expiresAt: now + this.accessTokenTtlSec * 1000
      });

      sendJson(res, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: this.accessTokenTtlSec,
        scope: codeRec.scope || SCOPE_DEFAULT
      });
      return true;
    }

    // RFC 7009 Token Revocation Endpoint
    if (pathname === '/oauth/revoke') {
      if (method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' }), true;
      let body;
      try {
        const raw = await readRawBody(req, MAX_OAUTH_BODY_BYTES);
        body = parseBodyByType(req.headers['content-type'], raw);
      } catch (err) {
        return sendJson(res, err.status || 400, { error: 'invalid_request', error_description: err.message }), true;
      }
      const token = String(body.token || '').trim();
      if (token) {
        this.accessTokens.delete(sha256Hex(token));
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    return false;
  }
}

module.exports = {
  OAuthServer,
  MAX_CLIENTS,
  MAX_CODES,
  MAX_TOKENS,
  MAX_OAUTH_BODY_BYTES,
  DEFAULT_ACCESS_TOKEN_TTL_SEC,
  isValidRedirectUri,
  hasUrlTokenParam,
  sha256Base64Url
};

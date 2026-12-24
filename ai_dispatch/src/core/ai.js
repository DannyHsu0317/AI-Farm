// AI 调用封装：OpenAI 兼容的 Chat Completions 通道
//
// 关键约束：
//   1. 密钥只从环境变量读取，绝不写进配置文件
//   2. 与 models.js 共用 net-guard 校验 URL 与 apiKeyEnv
//   3. 响应体大小上限 5 MB
//   4. CLI 默认只读/确认权限模式（acceptEdits 需显式开启 allowEdits: true）
'use strict';

const https = require('https');
const http = require('http');
const { validateApiUrl, validateApiKeyEnv, validateProviderHost } = require('./net-guard');

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB

/** 判断地址是否合规（委托给共享 net-guard，本机 http 同样要求显式 opt-in） */
function isAllowedUrl(url, opts) {
  return validateApiUrl(url, opts || { allowLocalHttp: false, requireLocalOptIn: true }).ok;
}

/**
 * 调用 AI 接口。
 * agent: { name, mode, url, model, env, providerId?, allowLocalHttp?, allowCustomHost? }
 */
function ask(agent, prompt) {
  return new Promise((resolve, reject) => {
    const a = agent || {};
    if (a.mode !== 'api') {
      reject(Object.assign(new Error(a.name + ' 尚未配置 API，请使用手动交接'), { code: 'NOT_CONFIGURED' }));
      return;
    }
    const url = String(a.url || '').replace(/\/+$/, '');
    if (!url || !a.model) {
      reject(Object.assign(new Error('请先配置接口地址和模型'), { code: 'NOT_CONFIGURED' }));
      return;
    }
    const uv = validateApiUrl(url, { allowLocalHttp: a.allowLocalHttp === true, requireLocalOptIn: true });
    if (!uv.ok) {
      reject(Object.assign(new Error(uv.error), { code: 'UNSAFE_URL' }));
      return;
    }
    const ev = validateApiKeyEnv(a.env || '', a.providerId || '');
    if (!ev.ok) {
      reject(Object.assign(new Error(ev.error), { code: 'UNSAFE_ENV' }));
      return;
    }
    const hv = validateProviderHost(url, a.providerId || '', a.env || '', { allowCustomHost: a.allowCustomHost === true });
    if (!hv.ok) {
      reject(Object.assign(new Error(hv.error), { code: 'UNSAFE_HOST' }));
      return;
    }
    const key = a.env ? (process.env[a.env] || '') : '';
    if (a.env && !key) {
      reject(Object.assign(new Error('未找到环境变量 ' + a.env), { code: 'NO_CREDENTIAL' }));
      return;
    }

    const body = JSON.stringify({
      model: a.model,
      messages: [{ role: 'user', content: prompt }]
    });
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body)
    };
    if (key) headers['Authorization'] = 'Bearer ' + key;

    const u = new URL(uv.url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(url + '/chat/completions', {
      method: 'POST', headers, timeout: 120000
    }, res => {
      const chunks = [];
      let total = 0;
      let tooBig = false;
      res.on('data', c => {
        if (tooBig) return;
        total += c.length;
        if (total > MAX_RESPONSE_BYTES) {
          tooBig = true;
          req.destroy(Object.assign(new Error('响应体超过大小上限'), { code: 'RESPONSE_TOO_LARGE' }));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => {
        if (tooBig) return;
        const data = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) {
          reject(Object.assign(new Error('接口返回 HTTP ' + res.statusCode), { code: 'HTTP_' + res.statusCode }));
          return;
        }
        try {
          const j = JSON.parse(data);
          const content = j.choices && j.choices[0] && j.choices[0].message
            ? j.choices[0].message.content : '';
          resolve(content);
        } catch (e) {
          reject(Object.assign(new Error('接口返回格式错误'), { code: 'BAD_FORMAT' }));
        }
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('接口超时'), { code: 'TIMEOUT' })));
    req.on('error', e => reject(Object.assign(e, { code: e.code || 'NETWORK' })));
    req.end(body);
  });
}

/**
 * 通过 WorkBuddy CLI 派发任务（默认只读/需确认模式，acceptEdits 需用户显式开启 allowEdits: true）。
 */
async function dispatchViaCli(runCli, prompt, opts) {
  const o = opts || {};
  const permMode = o.allowEdits === true ? 'acceptEdits' : 'default';
  const args = ['-p', prompt, '--output-format', 'json', '--permission-mode', permMode];
  const out = await runCli(args, o.timeout || 180000, {
    cwd: typeof o.cwd === 'string' ? o.cwd : '',
    explicitPath: typeof o.explicitPath === 'string' ? o.explicitPath : ''
  });
  let payload = null;
  try { payload = JSON.parse(out); } catch (e) { /* 非 JSON 也接受原始文本 */ }
  return { raw: out, payload };
}

module.exports = { ask, dispatchViaCli, isAllowedUrl, MAX_RESPONSE_BYTES };

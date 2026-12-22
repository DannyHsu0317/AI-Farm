// AI 调用封装：OpenAI 兼容的 Chat Completions 通道
//
// 沿用项目初始版本既有的调用方式，未新增任何 AI 服务接口。
// 关键约束：
//   1. 密钥只从环境变量读取，绝不写进配置文件
//   2. 仅允许 HTTPS 或本机回环地址（http://localhost / http://127.0.0.1）
//   3. API 调用只发送文本，不具备本机文件访问能力
'use strict';

const https = require('https');
const http = require('http');

/** 允许的地址前缀 */
const LOCAL_PREFIXES = ['http://localhost:', 'http://127.0.0.1:'];

/** 判断地址是否合规 */
function isAllowedUrl(url) {
  if (!url) return false;
  if (url.startsWith('https://')) return true;
  return LOCAL_PREFIXES.some(p => url.startsWith(p));
}

/**
 * 调用 AI 接口。
 * agent: { name, mode, url, model, env }
 * 失败时抛出带 code 的错误，便于上层区分「未配置 / 未授权 / 网络失败」。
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
    if (!isAllowedUrl(url)) {
      reject(Object.assign(new Error('请使用 HTTPS 或本机接口'), { code: 'UNSAFE_URL' }));
      return;
    }
    // 密钥只从环境变量取，配置文件里只有变量名
    const key = a.env ? (process.env[a.env] || '') : '';
    if (a.env && !key) {
      reject(Object.assign(new Error('未找到环境变量 ' + a.env), { code: 'NO_CREDENTIAL' }));
      return;
    }

    const body = JSON.stringify({
      model: a.model,
      messages: [{ role: 'user', content: prompt }]
    });
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers['Authorization'] = 'Bearer ' + key;

    const lib = url.startsWith('https://') ? https : http;
    const req = lib.request(url + '/chat/completions', {
      method: 'POST', headers, timeout: 120000
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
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
 * 通过 WorkBuddy CLI 派发任务（仅在 CLI 已授权时可用）。
 * 未授权会返回 AUTH_REQUIRED，由上层如实展示，不做任何伪装。
 */
async function dispatchViaCli(runCli, prompt, opts) {
  const o = opts || {};
  const out = await runCli(
    ['-p', prompt, '--output-format', 'json', '--permission-mode', 'acceptEdits'],
    o.timeout || 180000
  );
  let payload = null;
  try { payload = JSON.parse(out); } catch (e) { /* 非 JSON 也接受原始文本 */ }
  return { raw: out, payload };
}

module.exports = { ask, dispatchViaCli, isAllowedUrl };

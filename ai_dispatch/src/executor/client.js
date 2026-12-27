// AI Farm Windows 执行器 · 纯 Node HTTP/HTTPS 队列客户端
'use strict';

const http = require('http');
const https = require('https');

class QueueClientError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'QueueClientError';
    this.status = status || 0;
    this.body = body || null;
  }
}

class QueueClient {
  constructor(options) {
    const o = options || {};
    this.serverUrl = String(o.serverUrl || '').replace(/\/+$/, '');
    this.token = String(o.token || '').trim();
    this.timeoutMs = Number(o.timeoutMs) || 15000;
    if (!this.serverUrl) throw new Error('QueueClient 缺少 serverUrl');
    if (!this.token) throw new Error('QueueClient 缺少 token');
  }

  request(method, apiPath, body) {
    return new Promise((resolve, reject) => {
      const u = new URL(this.serverUrl + apiPath);
      const lib = u.protocol === 'https:' ? https : http;
      const payload = body !== undefined ? JSON.stringify(body) : '';
      const headers = {
        Authorization: 'Bearer ' + this.token,
        Accept: 'application/json'
      };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }

      const req = lib.request({
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        headers,
        timeout: this.timeoutMs
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* keep null */ }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(json || {});
          } else {
            const msg = (json && json.error) ? json.error : `HTTP ${res.statusCode}`;
            reject(new QueueClientError(msg, res.statusCode, json));
          }
        });
      });

      req.on('timeout', () => {
        req.destroy(new QueueClientError('请求超时', 0));
      });
      req.on('error', err => {
        if (err instanceof QueueClientError) return reject(err);
        reject(new QueueClientError(err.message || '网络错误', 0));
      });

      if (payload) req.write(payload);
      req.end();
    });
  }

  healthz() {
    return this.request('GET', '/healthz');
  }

  claim({ workerId, leaseMs, workspace, owner }) {
    const body = { workerId };
    if (leaseMs) body.leaseMs = leaseMs;
    if (workspace) body.workspace = workspace;
    if (owner) body.owner = owner;
    return this.request('POST', '/api/tasks/claim', body);
  }

  start(taskId, { workerId, leaseToken, leaseMs }) {
    return this.request('POST', `/api/tasks/${encodeURIComponent(taskId)}/start`, {
      workerId,
      leaseToken,
      leaseMs
    });
  }

  heartbeat(taskId, { workerId, leaseToken, leaseMs }) {
    return this.request('POST', `/api/tasks/${encodeURIComponent(taskId)}/heartbeat`, {
      workerId,
      leaseToken,
      leaseMs
    });
  }

  reportResult(taskId, { workerId, leaseToken, status, result, error, modelUsage, abnormalExit }) {
    const body = { workerId, leaseToken, status };
    if (result !== undefined) body.result = result;
    if (error !== undefined) body.error = error;
    if (modelUsage !== undefined) body.modelUsage = modelUsage;
    if (abnormalExit === true) body.abnormalExit = true;
    return this.request('POST', `/api/tasks/${encodeURIComponent(taskId)}/result`, body);
  }

  release(taskId, { workerId, leaseToken, reason }) {
    return this.request('POST', `/api/tasks/${encodeURIComponent(taskId)}/release`, {
      workerId,
      leaseToken,
      reason: reason || 'executor_shutdown'
    });
  }

  uploadScreenshot(jpegBuffer, meta) {
    if (!Buffer.isBuffer(jpegBuffer) || jpegBuffer.length === 0) {
      return Promise.reject(new QueueClientError('截图内容为空', 400));
    }
    if (jpegBuffer.length > 512000) {
      return Promise.reject(new QueueClientError('截图超过 500KB 上限', 413));
    }
    const m = meta || {};
    return new Promise((resolve, reject) => {
      const u = new URL(this.serverUrl + '/api/screenshots');
      const lib = u.protocol === 'https:' ? https : http;
      const headers = {
        Authorization: 'Bearer ' + this.token,
        Accept: 'application/json',
        'Content-Type': 'image/jpeg',
        'Content-Length': jpegBuffer.length
      };
      if (m.taskId) headers['X-Task-Id'] = String(m.taskId).replace(/[\r\n\t]/g, ' ').slice(0, 64);
      if (m.captureTarget) headers['X-Capture-Target'] = String(m.captureTarget).replace(/[\r\n\t]/g, ' ').slice(0, 80);
      if (m.capturedAt) headers['X-Captured-At'] = String(Math.floor(Number(m.capturedAt)));

      const req = lib.request({
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method: 'POST',
        headers,
        timeout: this.timeoutMs
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* keep null */ }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(json || {});
          } else {
            const msg = (json && json.error) ? json.error : `HTTP ${res.statusCode}`;
            reject(new QueueClientError(msg, res.statusCode, json));
          }
        });
      });

      req.on('timeout', () => {
        req.destroy(new QueueClientError('截图上传超时', 0));
      });
      req.on('error', err => {
        if (err instanceof QueueClientError) return reject(err);
        reject(new QueueClientError(err.message || '网络错误', 0));
      });

      req.write(jpegBuffer);
      req.end();
    });
  }
}

module.exports = { QueueClient, QueueClientError };

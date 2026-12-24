// AI Farm Monitor · 极简 WebSocket 服务端（RFC 6455 子集）
//
// 安全加固：
//   - 服务端强制校验客户端帧 mask（RFC 6455），未掩码帧以 1002 关闭
//   - 限制最大并发连接数（maxClients），超限返回 503
//   - 慢客户端背压检测（writableLength > maxBufferedBytes），主动断开
//   - 支持回显经鉴权选中的 Sec-WebSocket-Protocol
'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 1024 * 1024;           // 单帧上限 1MB
const DEFAULT_MAX_CLIENTS = 32;            // 最大并发 WS 连接数
const DEFAULT_MAX_BUFFERED = 512 * 1024;   // 慢客户端背压阈值 512KB

function encodeFrame(opcode, payload, maskKey) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  const len = data.length;
  const masked = !!(maskKey && Buffer.isBuffer(maskKey) && maskKey.length === 4);
  const maskBit = masked ? 0x80 : 0x00;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, maskBit | len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!masked) return Buffer.concat([header, data]);
  const out = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) out[i] = data[i] ^ maskKey[i & 3];
  return Buffer.concat([header, maskKey, out]);
}

/** 解析缓冲区里的完整帧，返回 { frames, rest } */
function decodeFrames(buf) {
  const frames = [];
  let off = 0;
  while (buf.length - off >= 2) {
    const b0 = buf[off];
    const b1 = buf[off + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let p = off + 2;
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (buf.length - p < 8) break;
      const big = buf.readBigUInt64BE(p);
      if (big > BigInt(MAX_PAYLOAD)) throw new Error('帧过大');
      len = Number(big);
      p += 8;
    }
    if (len > MAX_PAYLOAD) throw new Error('帧过大');
    let mask = null;
    if (masked) {
      if (buf.length - p < 4) break;
      mask = buf.slice(p, p + 4);
      p += 4;
    }
    if (buf.length - p < len) break;
    let payload = buf.slice(p, p + len);
    if (mask) {
      const out = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
      payload = out;
    }
    frames.push({ fin: fin, opcode: opcode, masked: masked, payload: payload });
    off = p + len;
  }
  return { frames: frames, rest: buf.slice(off) };
}

class WsConnection extends EventEmitter {
  constructor(socket, opts) {
    super();
    const o = opts || {};
    this.socket = socket;
    this.closed = false;
    this.buffer = Buffer.alloc(0);
    this.fragments = null;
    this.lastSeen = Date.now();
    this.remoteAddress = (socket.remoteAddress || '').replace(/^::ffff:/, '');
    this.maxBufferedBytes = Number.isFinite(Number(o.maxBufferedBytes))
      ? Math.max(1024, Number(o.maxBufferedBytes))
      : DEFAULT_MAX_BUFFERED;

    socket.on('data', chunk => this._onData(chunk));
    socket.on('close', () => this._finish());
    socket.on('error', () => this._finish());
  }

  _finish() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }

  _onData(chunk) {
    if (this.closed) return;
    this.lastSeen = Date.now();
    this.buffer = Buffer.concat([this.buffer, chunk]);
    let parsed;
    try {
      parsed = decodeFrames(this.buffer);
    } catch (e) {
      this.close(1009, 'message too big');
      return;
    }
    this.buffer = parsed.rest;
    for (const f of parsed.frames) {
      // RFC 6455：客户端发往服务端的帧必须掩码
      if (!f.masked) {
        this.close(1002, 'unmasked client frame');
        return;
      }
      this._onFrame(f);
      if (this.closed) return;
    }
  }

  _onFrame(f) {
    if (f.opcode === 0x8) {
      this._sendRaw(encodeFrame(0x8, f.payload.slice(0, 2)));
      try { this.socket.end(); } catch (e) { /* ignore */ }
      this._finish();
      return;
    }
    if (f.opcode === 0x9) {
      this._sendRaw(encodeFrame(0xA, f.payload));
      return;
    }
    if (f.opcode === 0xA) {
      this.emit('pong');
      return;
    }
    if (f.opcode === 0x1 || f.opcode === 0x2) {
      if (f.fin) {
        this._deliver(f.opcode, f.payload);
      } else {
        this.fragments = { opcode: f.opcode, chunks: [f.payload], size: f.payload.length };
      }
      return;
    }
    if (f.opcode === 0x0 && this.fragments) {
      const fr = this.fragments;
      fr.chunks.push(f.payload);
      fr.size += f.payload.length;
      if (fr.size > MAX_PAYLOAD) { this.close(1009, 'message too big'); return; }
      if (f.fin) {
        const full = Buffer.concat(fr.chunks);
        const op = fr.opcode;
        this.fragments = null;
        this._deliver(op, full);
      }
    }
  }

  _deliver(opcode, payload) {
    if (opcode === 0x1) this.emit('message', payload.toString('utf8'));
    else this.emit('binary', payload);
  }

  _sendRaw(buf) {
    if (this.closed || this.socket.destroyed) return false;
    if ((this.socket.writableLength || 0) > this.maxBufferedBytes) {
      this.terminate();
      return false;
    }
    try {
      this.socket.write(buf);
      return true;
    } catch (e) {
      return false;
    }
  }

  send(obj) {
    return this._sendRaw(encodeFrame(0x1, JSON.stringify(obj)));
  }

  ping() {
    return this._sendRaw(encodeFrame(0x9, Buffer.from('ping')));
  }

  close(code, reason) {
    if (this.closed) return;
    const r = Buffer.from(reason || '', 'utf8');
    const payload = Buffer.alloc(2 + r.length);
    payload.writeUInt16BE(code || 1000, 0);
    r.copy(payload, 2);
    this._sendRaw(encodeFrame(0x8, payload));
    try { this.socket.end(); } catch (e) { /* ignore */ }
    this._finish();
  }

  terminate() {
    try { this.socket.destroy(); } catch (e) { /* ignore */ }
    this._finish();
  }
}

/**
 * 把 WebSocket 升级请求挂到 http/https 服务上。
 * options: { path, maxClients, maxBufferedBytes, verify(req, url), onConnection(conn, req, url, extra) }
 */
function attachWebSocket(server, options) {
  const o = options || {};
  const wsPath = o.path || '/ws/monitor';
  const maxClients = Number.isFinite(Number(o.maxClients)) ? Math.max(1, Number(o.maxClients)) : DEFAULT_MAX_CLIENTS;
  let activeClients = 0;

  server.on('upgrade', (req, socket) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (e) {
      socket.destroy();
      return;
    }
    if (url.pathname !== wsPath) {
      reject(socket, 404, 'Not Found');
      return;
    }
    if (activeClients >= maxClients) {
      reject(socket, 503, 'Service Unavailable');
      return;
    }
    const key = req.headers['sec-websocket-key'];
    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    if (!key || upgrade !== 'websocket') {
      reject(socket, 400, 'Bad Request');
      return;
    }
    let check = { ok: true };
    try {
      check = o.verify ? o.verify(req, url) : { ok: true };
    } catch (e) {
      check = { ok: false, status: 500, body: 'Internal Error' };
    }
    if (!check || !check.ok) {
      reject(socket, (check && check.status) || 401, (check && check.body) || 'Unauthorized');
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    const headLines = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Accept: ' + accept,
      'X-Content-Type-Options: nosniff',
      'Cache-Control: no-store'
    ];
    if (check.protocol) {
      headLines.push('Sec-WebSocket-Protocol: ' + check.protocol);
    }
    headLines.push('', '');
    socket.write(headLines.join('\r\n'));
    try { socket.setNoDelay(true); } catch (e) { /* ignore */ }
    activeClients += 1;
    const conn = new WsConnection(socket, { maxBufferedBytes: o.maxBufferedBytes });
    conn.req = req;
    conn.url = url;
    conn.on('close', () => {
      activeClients = Math.max(0, activeClients - 1);
    });
    if (o.onConnection) o.onConnection(conn, req, url, check);
  });
}

function reject(socket, status, body) {
  const text = body || 'Error';
  try {
    socket.write('HTTP/1.1 ' + status + ' ' + text + '\r\n' +
      'Connection: close\r\nContent-Type: text/plain; charset=utf-8\r\n' +
      'Content-Length: ' + Buffer.byteLength(text) + '\r\n\r\n' + text);
  } catch (e) { /* ignore */ }
  try { socket.destroy(); } catch (e) { /* ignore */ }
}

module.exports = {
  attachWebSocket, WsConnection, encodeFrame, decodeFrames,
  MAX_PAYLOAD, DEFAULT_MAX_CLIENTS, DEFAULT_MAX_BUFFERED
};

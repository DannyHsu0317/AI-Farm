// AI Farm Monitor · 极简 WebSocket 服务端（RFC 6455 子集）
//
// 只实现监控推送需要的部分：握手、文本帧、分片重组、ping/pong、close。
// 不引入第三方依赖，保持运行时零依赖。
'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 1024 * 1024;   // 单帧上限 1MB（客户端消息很小）

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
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
    frames.push({ fin: fin, opcode: opcode, payload: payload });
    off = p + len;
  }
  return { frames: frames, rest: buf.slice(off) };
}

class WsConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.closed = false;
    this.buffer = Buffer.alloc(0);
    this.fragments = null;      // { opcode, chunks }
    this.lastSeen = Date.now();
    this.remoteAddress = (socket.remoteAddress || '').replace(/^::ffff:/, '');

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
      this._onFrame(f);
      if (this.closed) return;
    }
  }

  _onFrame(f) {
    // 控制帧
    if (f.opcode === 0x8) {           // close
      this._sendRaw(encodeFrame(0x8, f.payload.slice(0, 2)));
      try { this.socket.end(); } catch (e) { /* ignore */ }
      this._finish();
      return;
    }
    if (f.opcode === 0x9) {           // ping → pong
      this._sendRaw(encodeFrame(0xA, f.payload));
      return;
    }
    if (f.opcode === 0xA) {           // pong
      this.emit('pong');
      return;
    }
    // 数据帧（文本 / 二进制 / 续帧）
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
    try {
      this.socket.write(buf);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** 发送 JSON 文本消息 */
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
 *   server   : http.Server / https.Server
 *   options  : { path, verify(req, url) → { ok, status?, body?, client? } , onConnection(conn, req, url, extra) }
 */
function attachWebSocket(server, options) {
  const o = options || {};
  const wsPath = o.path || '/ws/monitor';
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
    const head = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Accept: ' + accept,
      'X-Content-Type-Options: nosniff',
      'Cache-Control: no-store',
      '', ''
    ].join('\r\n');
    socket.write(head);
    try { socket.setNoDelay(true); } catch (e) { /* ignore */ }
    const conn = new WsConnection(socket);
    conn.req = req;
    conn.url = url;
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

module.exports = { attachWebSocket, WsConnection, encodeFrame, decodeFrames, MAX_PAYLOAD };

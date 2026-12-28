'use strict';

/**
 * iPad 同 Wi-Fi 只读监看服务。
 *
 * 安全边界：
 *   1. 默认关闭（running=false）；开启必须显式传入 confirmed===true。
 *   2. 仅绑定具体本机/局域网 IPv4 地址（绝不绑定 0.0.0.0）。
 *   3. 每次开启生成全新 32 位随机访问码，关闭立即清空并断开所有连接。
 *   4. 严格只读：仅允许 GET，其他方法一律返回 405 Method Not Allowed（无任何写接口）。
 *   5. /api/readonly/status 强制 Bearer 令牌校验（SHA-256 + timingSafeEqual），且剔除全部密钥字段。
 */

const http = require('http');
const os = require('os');
const crypto = require('crypto');

const SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none';"
});

function sha256Buf(v) {
  return crypto.createHash('sha256').update(String(v || ''), 'utf8').digest();
}

function isPrivateLanIPv4(ip) {
  if (!/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(ip)) return false;
  const p = ip.split('.').map(Number);
  if (p.some(x => x < 0 || x > 255)) return false;
  if (p[0] === 10) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  return false;
}

function detectLanHosts() {
  const hosts = ['127.0.0.1'];
  const nics = os.networkInterfaces();
  for (const name of Object.keys(nics)) {
    for (const info of nics[name] || []) {
      if (info && info.family === 'IPv4' && !info.internal && isPrivateLanIPv4(info.address)) {
        if (!hosts.includes(info.address)) hosts.push(info.address);
      }
    }
  }
  return hosts;
}

function sanitizeSnapshot(raw) {
  const r = raw || {};
  const members = Array.isArray(r.members) ? r.members.map(m => ({
    name: String((m && m.name) || ''),
    role: String((m && m.role) || ''),
    status: String((m && m.status) || '空闲'),
    conn: String((m && m.conn) || '未验证'),
    enabled: m ? m.enabled !== false : true,
    taskId: String((m && m.taskId) || '')
  })) : [];

  const projList = Array.isArray(r.projects) ? r.projects.map(p => ({
    id: String((p && p.id) || ''),
    name: String((p && p.name) || ''),
    archived: Boolean(p && p.archived),
    tasks: Array.isArray(p && p.tasks) ? p.tasks.map(t => ({
      id: String((t && t.id) || ''),
      title: String((t && t.title) || ''),
      owner: String((t && t.owner) || ''),
      status: String((t && t.status) || '空闲'),
      review: String((t && t.review) || '待确认'),
      workspace: String((t && t.workspace) || 'shared'),
      updatedAt: (t && t.updatedAt) || null
    })) : []
  })) : [];

  const events = Array.isArray(r.events) ? r.events.slice(0, 30).map(ev => ({
    at: (ev && ev.at) || null,
    type: String((ev && ev.type) || ''),
    content: String((ev && ev.content) || '').slice(0, 200)
  })) : [];

  return {
    ok: true,
    readOnly: true,
    serverTime: Date.now(),
    members,
    projects: projList,
    events
  };
}

function renderIpadHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="light dark">
<title>AI 调度台 · 只读监看</title>
<style>
  :root{--bg:#FDFBF6;--card:#FFFFFF;--text:#2B2A26;--sub:#6E6A60;--line:rgba(90,84,66,.14);--accent:#0A84FF;--green:#34C759;--orange:#FF9F0A;--red:#FF3B30}
  @media(prefers-color-scheme:dark){:root{--bg:#1D1C19;--card:#282722;--text:#F4F1E8;--sub:#9C978A;--line:rgba(255,255,255,.1)}}
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif;background:var(--bg);color:var(--text);padding:16px;line-height:1.5}
  .wrap{max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:12px}
  .head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
  .badge{font-size:12px;padding:3px 10px;border-radius:999px;background:rgba(52,199,89,.16);color:var(--green);font-weight:600}
  .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}
  input{padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text);font-size:14px;min-width:220px}
  button{padding:8px 14px;border-radius:8px;border:none;background:var(--accent);color:#fff;font-size:14px;font-weight:500;cursor:pointer}
  button.sec{background:transparent;color:var(--sub);border:1px solid var(--line)}
  table{width:100%;border-collapse:collapse;font-size:13px;margin-top:6px}
  th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line)}
  th{color:var(--sub);font-weight:500}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}
  .mcard{border:1px solid var(--line);border-radius:10px;padding:10px;background:var(--bg)}
  .err{color:var(--red);font-size:13px;margin-top:6px}
  .muted{color:var(--sub);font-size:12px}
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <div><h1>AI 调度台 · iPad 只读监看</h1><div class="muted">同 Wi-Fi 局域网只读视图 · 禁止任何写入操作</div></div>
    <span class="badge">GET ONLY</span>
  </div>
  <div class="card" id="authBox">
    <div style="margin-bottom:8px">请输入桌面端显示的访问码（仅保存在当前会话 sessionStorage，不入 URL）：</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <input id="tokInput" type="password" placeholder="访问码" autocomplete="off">
      <button id="unlockBtn">连接监看</button>
    </div>
    <div class="err" id="errBox"></div>
  </div>
  <div id="dash" style="display:none;flex-direction:column;gap:12px">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <span class="muted" id="updAt">—</span>
      <div style="display:flex;gap:8px"><button class="sec" id="refreshBtn">刷新</button><button class="sec" id="logoutBtn">退出</button></div>
    </div>
    <div class="card"><h3>成员状态</h3><div class="grid" id="membersGrid" style="margin-top:8px"></div></div>
    <div class="card"><h3>项目任务</h3><div id="projectsWrap"></div></div>
    <div class="card"><h3>最近事件</h3><table><thead><tr><th>时间</th><th>类型</th><th>内容</th></tr></thead><tbody id="eventsBody"></tbody></table></div>
  </div>
</div>
<script>
const KEY='aifarm-readonly-token';
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let timer=null;
async function load(){
  const tok=sessionStorage.getItem(KEY)||'';
  if(!tok){$('authBox').style.display='block';$('dash').style.display='none';return;}
  try{
    const res=await fetch('/api/readonly/status',{headers:{Authorization:'Bearer '+tok}});
    if(res.status===401){sessionStorage.removeItem(KEY);$('errBox').textContent='访问码无效或已失效';$('authBox').style.display='block';$('dash').style.display='none';return;}
    const d=await res.json();
    $('authBox').style.display='none';$('dash').style.display='flex';$('errBox').textContent='';
    $('updAt').textContent='最后更新：'+new Date(d.serverTime||Date.now()).toLocaleTimeString();
    $('membersGrid').innerHTML=(d.members||[]).map(m=>'<div class="mcard"><b>'+esc(m.name)+'</b><div class="muted">'+esc(m.role)+' · '+esc(m.status)+'</div><div class="muted">'+esc(m.conn)+'</div></div>').join('')||'<div class="muted">无成员</div>';
    $('projectsWrap').innerHTML=(d.projects||[]).map(p=>'<div style="margin-top:8px"><b>'+esc(p.name)+'</b><table><thead><tr><th>编号</th><th>任务</th><th>负责人</th><th>状态</th></tr></thead><tbody>'+(p.tasks||[]).map(t=>'<tr><td>'+esc(t.id)+'</td><td>'+esc(t.title)+'</td><td>'+esc(t.owner)+'</td><td>'+esc(t.status)+'</td></tr>').join('')+'</tbody></table></div>').join('')||'<div class="muted">无项目</div>';
    $('eventsBody').innerHTML=(d.events||[]).map(e=>'<tr><td>'+esc(e.at?new Date(e.at).toLocaleTimeString():'—')+'</td><td>'+esc(e.type)+'</td><td>'+esc(e.content)+'</td></tr>').join('');
  }catch(e){$('errBox').textContent='连接失败或服务已关闭';}
}
$('unlockBtn').onclick=()=>{const v=$('tokInput').value.trim();if(!v)return;sessionStorage.setItem(KEY,v);$('tokInput').value='';load();if(timer)clearInterval(timer);timer=setInterval(load,5000);};
$('refreshBtn').onclick=load;
$('logoutBtn').onclick=()=>{sessionStorage.removeItem(KEY);if(timer){clearInterval(timer);timer=null;}load();};
if(sessionStorage.getItem(KEY)){load();timer=setInterval(load,5000);}
</script>
</body>
</html>`;
}

class ReadonlyLanMonitor {
  constructor() {
    this.running = false;
    this.token = '';
    this.tokenDigest = null;
    this.servers = [];
    this.urls = [];
    this.port = 0;
    this.startedAt = null;
  }

  _checkAuth(req) {
    if (!this.tokenDigest) return false;
    const h = String((req.headers && req.headers.authorization) || '');
    const m = /^Bearer\s+(.+)$/i.exec(h);
    if (!m) return false;
    const provided = sha256Buf(m[1].trim());
    return provided.length === this.tokenDigest.length && crypto.timingSafeEqual(provided, this.tokenDigest);
  }

  getPublicStatus() {
    return {
      ok: true,
      running: this.running,
      urls: this.urls.slice(),
      port: this.port,
      startedAt: this.startedAt,
      hasToken: Boolean(this.token),
      maskedToken: this.token ? '••••••••' : ''
    };
  }

  async start(opts) {
    const o = opts || {};
    if (o.confirmed !== true) {
      return { ok: false, error: '需人工确认后才能开启局域网只读监看' };
    }
    if (this.running) {
      return Object.assign(this.getPublicStatus(), { accessToken: this.token });
    }
    const rawHosts = Array.isArray(o.hosts) && o.hosts.length ? o.hosts : detectLanHosts();
    const hosts = rawHosts.map(h => String(h || '').trim()).filter(h => h && h !== '0.0.0.0' && h !== '::');
    if (hosts.length === 0) {
      return { ok: false, error: '未检测到可用的本机或局域网 IPv4 地址（拒绝绑定 0.0.0.0）' };
    }
    const getSnapshot = typeof o.getSnapshot === 'function' ? o.getSnapshot : () => ({});
    const desiredPort = Number.isFinite(Number(o.port)) ? Math.max(0, Math.floor(Number(o.port))) : 8765;

    const token = crypto.randomBytes(16).toString('hex');
    const tokenDigest = sha256Buf(token);
    const htmlBuf = Buffer.from(renderIpadHtml(), 'utf8');

    const handler = (req, res) => {
      if (req.method !== 'GET') {
        const body = JSON.stringify({ ok: false, error: '只读监看服务禁止写入操作' });
        res.writeHead(405, Object.assign({}, SECURITY_HEADERS, {
          Allow: 'GET',
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body)
        }));
        res.end(body);
        return;
      }
      let pathname = '/';
      try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (e) { pathname = '/'; }

      if (pathname === '/' || pathname === '/index.html') {
        res.writeHead(200, Object.assign({}, SECURITY_HEADERS, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': htmlBuf.length
        }));
        res.end(htmlBuf);
        return;
      }

      if (pathname === '/api/readonly/status') {
        if (!this._checkAuth(req)) {
          const body = JSON.stringify({ ok: false, error: 'Unauthorized: 缺少或无效的访问码' });
          res.writeHead(401, Object.assign({}, SECURITY_HEADERS, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(body)
          }));
          res.end(body);
          return;
        }
        const payload = JSON.stringify(sanitizeSnapshot(getSnapshot()));
        res.writeHead(200, Object.assign({}, SECURITY_HEADERS, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(payload)
        }));
        res.end(payload);
        return;
      }

      const nf = JSON.stringify({ ok: false, error: '接口不存在' });
      res.writeHead(404, Object.assign({}, SECURITY_HEADERS, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(nf)
      }));
      res.end(nf);
    };

    const startedServers = [];
    const urls = [];
    let actualPort = desiredPort;

    try {
      for (let i = 0; i < hosts.length; i++) {
        const host = hosts[i];
        const srv = http.createServer(handler);
        await new Promise((resolve, reject) => {
          const onErr = err => { srv.removeListener('listening', onOk); reject(err); };
          const onOk = () => { srv.removeListener('error', onErr); resolve(); };
          srv.once('error', onErr);
          srv.once('listening', onOk);
          srv.listen(i === 0 ? desiredPort : actualPort, host);
        });
        const addr = srv.address();
        if (i === 0 && addr && typeof addr === 'object') actualPort = addr.port;
        startedServers.push(srv);
        urls.push(`http://${host}:${actualPort}/`);
      }
    } catch (err) {
      for (const s of startedServers) {
        try { if (typeof s.closeAllConnections === 'function') s.closeAllConnections(); s.close(); } catch (e) { /* ignore */ }
      }
      return { ok: false, error: '启动只读监看服务失败：' + String((err && err.message) || err) };
    }

    this.token = token;
    this.tokenDigest = tokenDigest;
    this.servers = startedServers;
    this.urls = urls;
    this.port = actualPort;
    this.startedAt = Date.now();
    this.running = true;

    return Object.assign(this.getPublicStatus(), { accessToken: token });
  }

  async stop() {
    const list = this.servers.slice();
    this.servers = [];
    this.running = false;
    this.token = '';
    this.tokenDigest = null;
    this.urls = [];
    this.port = 0;
    this.startedAt = null;
    for (const s of list) {
      await new Promise(resolve => {
        try {
          if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
          s.close(() => resolve());
          const t = setTimeout(resolve, 600);
          if (t.unref) t.unref();
        } catch (e) { resolve(); }
      });
    }
    return this.getPublicStatus();
  }
}

module.exports = {
  ReadonlyLanMonitor,
  detectLanHosts,
  isPrivateLanIPv4,
  sanitizeSnapshot
};

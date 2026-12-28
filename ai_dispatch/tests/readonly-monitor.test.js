'use strict';

// iPad 同 Wi-Fi 只读监看服务单元测试

const http = require('http');
const { ReadonlyLanMonitor } = require('../src/core/readonly-monitor');

let pass = 0;
let fail = 0;

function ok(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('  [PASS] ' + name);
  } else {
    fail += 1;
    console.error('  [FAIL] ' + name, detail !== undefined ? JSON.stringify(detail) : '');
  }
}

function req(url, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const o = opts || {};
    const r = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: o.method || 'GET',
      headers: o.headers || {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* ignore */ }
        resolve({ status: res.statusCode, text, json, headers: res.headers });
      });
    });
    r.on('error', reject);
    r.end();
  });
}

async function main() {
  const mon = new ReadonlyLanMonitor();

  ok('默认关闭且无令牌', mon.getPublicStatus().running === false && !mon.getPublicStatus().hasToken);

  const denied = await mon.start({ hosts: ['127.0.0.1'], port: 0 });
  ok('未传入 confirmed:true 拒绝开启', denied.ok === false && mon.getPublicStatus().running === false);

  const wildcardDenied = await mon.start({ confirmed: true, hosts: ['0.0.0.0'], port: 0 });
  ok('拒绝绑定 0.0.0.0', wildcardDenied.ok === false);

  const started = await mon.start({
    confirmed: true,
    hosts: ['127.0.0.1'],
    port: 0,
    getSnapshot: () => ({
      members: [{ name: 'GPT', role: '总指挥', status: '空闲', conn: '未验证', env: 'SECRET_ENV_DO_NOT_LEAK', apiKey: 'sk-secret' }],
      projects: [{ id: 'p1', name: '示例项目', tasks: [{ id: 'T-001', title: '测试任务', owner: 'GPT', status: '空闲' }] }],
      events: [{ at: Date.now(), type: '启动', content: 'ready' }]
    })
  });
  ok('确认后开启成功并返回访问地址与一次性 accessToken',
    started.ok && started.running && started.urls.length === 1 && /^[a-f0-9]{32}$/.test(started.accessToken), started);

  const pub = mon.getPublicStatus();
  ok('getPublicStatus 不返回明文访问码', !('accessToken' in pub) && pub.maskedToken === '••••••••', pub);

  const base = started.urls[0].replace(/\/$/, '');
  const htmlRes = await req(base + '/');
  ok('GET / 返回 iPad 只读 HTML 页面（含 CSP）',
    htmlRes.status === 200 && htmlRes.text.includes('只读监看') && Boolean(htmlRes.headers['content-security-policy']));

  const noAuth = await req(base + '/api/readonly/status');
  ok('无令牌访问状态接口返回 401', noAuth.status === 401);

  const badAuth = await req(base + '/api/readonly/status', { headers: { Authorization: 'Bearer wrong-token' } });
  ok('错误令牌返回 401', badAuth.status === 401);

  const okAuth = await req(base + '/api/readonly/status', { headers: { Authorization: 'Bearer ' + started.accessToken } });
  const okStr = JSON.stringify(okAuth.json || {});
  ok('有效令牌返回 200 只读快照且不含密钥字段',
    okAuth.status === 200 && okAuth.json.readOnly === true &&
    !okStr.includes('SECRET_ENV_DO_NOT_LEAK') && !okStr.includes('sk-secret'), okAuth.json);

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const wr = await req(base + '/api/readonly/status', {
      method,
      headers: { Authorization: 'Bearer ' + started.accessToken }
    });
    ok(`${method} 写操作被拒（405）`, wr.status === 405 && wr.headers.allow === 'GET', { method, status: wr.status });
  }

  await mon.stop();
  const afterStop = mon.getPublicStatus();
  ok('stop() 关闭服务并清空令牌', afterStop.running === false && !afterStop.hasToken && afterStop.urls.length === 0);

  let connRefused = false;
  try { await req(base + '/'); } catch (e) { connRefused = true; }
  ok('关闭后端口拒绝连接', connRefused);

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('readonly-monitor.test.js 异常:', err);
  process.exit(1);
});

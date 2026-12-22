// AI Farm Monitor · 调度台心跳写入（由 Electron 主进程调用）
//
// 每 5 秒写一次 data/monitor-heartbeat.json，监控服务据此判断
// 「调度服务是否在运行」；退出时删除自己写的心跳文件。
// 写失败不影响调度台主流程（静默忽略）。
'use strict';

const fs = require('fs');
const path = require('path');

/**
 * 启动心跳。
 * opts: { dataDir, version, intervalMs }
 * 返回 { stop() }
 */
function start(opts) {
  const o = opts || {};
  if (!o.dataDir) return { stop: function () {} };
  const file = path.join(o.dataDir, 'monitor-heartbeat.json');
  const intervalMs = Math.max(1000, Number(o.intervalMs) || 5000);
  const startedAt = Date.now();
  const version = String(o.version || '');

  function write() {
    try {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({
        pid: process.pid, at: Date.now(), startedAt: startedAt, version: version, app: 'AI 调度台'
      }), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) { /* 心跳失败不阻塞主流程 */ }
  }

  write();
  const timer = setInterval(write, intervalMs);
  if (timer.unref) timer.unref();

  return {
    file: file,
    stop: function () {
      try { clearInterval(timer); } catch (e) { /* ignore */ }
      try {
        const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (cur && cur.pid === process.pid) fs.unlinkSync(file);
      } catch (e) { /* ignore */ }
    }
  };
}

module.exports = { start };

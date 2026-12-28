// AI Farm Cloud Server · CLI 启动入口
//
// 用法：
//   AI_FARM_TOKEN=<your-token> AI_FARM_DATA_DIR=/var/lib/ai-farm node src/server/index.js
'use strict';

const { createCloudServer } = require('./server');

async function main() {
  const srv = await createCloudServer({
    onOAuthLog: evt => {
      const cid = evt.clientId ? ` client=${evt.clientId}` : '';
      process.stdout.write(`[oauth] ${evt.method} ${evt.path} -> ${evt.status} (${evt.event})${cid}\n`);
    }
  });
  const wdStatus = srv.queue.watchdog.getSelfTestStatus();
  process.stdout.write([
    'AI Farm Cloud Queue Server 已启动',
    `  监听地址：${srv.url}`,
    `  数据目录：${srv.dataDir}`,
    `  队列文件：${srv.queueFile}`,
    `  执行日志：${srv.logFile}`,
    `  告警存储：${srv.alertsFile}`,
    `  Watchdog 自测：${wdStatus.status}（enabled=${wdStatus.enabled}，日志 ${wdStatus.logFile}）`,
    `  画面监测：OCR=${srv.screenMonitor.ocrMode}（单图上限 ${Math.round(srv.screenMonitor.maxBytes / 1024)}KB，每执行器保留 ${srv.screenMonitor.maxPerExecutor} 张）`,
    `  调度模式：${srv.dispatchMode}（默认 observe，仅记录不真派发）`,
    `  已加载令牌身份数：${srv.principalCount}`,
    '  鉴权方式：Authorization: Bearer <token>（按 AI_FARM_MEMBER_TOKENS / AI_FARM_TOKEN 识别身份，不打印令牌）',
    '  MCP 桥：POST /mcp（Streamable HTTP + OAuth 2.1 PKCE S256，发现端点 /.well-known/oauth-authorization-server）',
    ''
  ].join('\n'));

  let stopping = false;
  const shutdown = async sig => {
    if (stopping) return;
    stopping = true;
    process.stdout.write(`收到 ${sig}，正在优雅关闭...\n`);
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch(err => {
  process.stderr.write(`[启动失败] ${err && err.message ? err.message : err}\n`);
  process.exit(1);
});

// AI Farm Cloud Server · CLI 启动入口
//
// 用法：
//   AI_FARM_TOKEN=<your-token> AI_FARM_DATA_DIR=/var/lib/ai-farm node src/server/index.js
'use strict';

const { createCloudServer } = require('./server');

async function main() {
  const srv = await createCloudServer();
  process.stdout.write([
    'AI Farm Cloud Queue Server 已启动',
    `  监听地址：${srv.url}`,
    `  数据目录：${srv.dataDir}`,
    `  队列文件：${srv.queueFile}`,
    '  鉴权方式：Authorization: Bearer <AI_FARM_TOKEN>（令牌已从环境变量读取，不在日志中打印）',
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

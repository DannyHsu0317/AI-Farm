// AI Farm Windows 执行器 · CLI 启动入口
//
// 用法：
//   AI_FARM_SERVER_URL=https://farm.dannyhsu.top AI_FARM_EXECUTOR_TOKEN=<token> node src/executor/index.js
'use strict';

const path = require('path');
const bridge = require('../core/bridge');
const { loadExecutorConfig } = require('./config');
const { createDefaultHandler, createEchoHandler } = require('./handlers');
const { TaskExecutor } = require('./executor');

async function main() {
  const config = loadExecutorConfig(process.env);
  const dataDir = bridge.resolveUserDataDir();
  const appDir = path.join(__dirname, '..', '..');
  const handler = config.handlerMode === 'echo'
    ? createEchoHandler()
    : createDefaultHandler({ dataDir, appDir });

  const executor = new TaskExecutor({ config, handler });

  let shuttingDown = false;
  const shutdown = async sig => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`[executor] 收到 ${sig}，正在优雅退出（停止领取新任务）...\n`);
    await executor.stop(5000);
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await executor.start();
}

main().catch(err => {
  process.stderr.write(`[执行器启动失败] ${err && err.message ? err.message : err}\n`);
  process.exit(1);
});

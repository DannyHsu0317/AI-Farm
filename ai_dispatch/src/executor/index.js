// AI Farm Windows 执行器 · CLI 启动入口
//
// 用法：
//   AI_FARM_SERVER_URL=https://farm.example.com AI_FARM_EXECUTOR_TOKEN=<token> node src/executor/index.js
'use strict';

const path = require('path');
const bridge = require('../core/bridge');
const { loadExecutorConfig } = require('./config');
const { createDefaultHandler, createEchoHandler } = require('./handlers');
const { probeAgentDesktop, createGuiHandler } = require('./gui-agent-desktop');
const { QueueClient } = require('./client');
const { ScreenCaptureAgent } = require('./screen-capture');
const { TaskExecutor } = require('./executor');

async function main() {
  const config = loadExecutorConfig(process.env);
  const dataDir = bridge.resolveUserDataDir();
  const appDir = path.join(__dirname, '..', '..');
  const workdirBase = config.workdirBase || path.join(dataDir, 'executor-workdirs');

  let handler;
  if (config.handlerMode === 'echo') {
    handler = createEchoHandler();
  } else if (config.handlerMode === 'gui') {
    const probe = await probeAgentDesktop({
      transport: config.guiTransport,
      binPath: config.guiBin
    });
    if (!probe.ok) {
      throw new Error(`GUI 后端探测未通过（${probe.errorCode}）：${probe.error}`);
    }
    process.stdout.write(
      `[executor] GUI 后端就绪：agent-desktop ${probe.version}（mode=${config.guiMode}, transport=${config.guiTransport}, permissions=${probe.permissions.status}）\n`
    );
    handler = createGuiHandler({
      guiMode: config.guiMode,
      transport: config.guiTransport,
      binPath: config.guiBin
    });
  } else {
    handler = createDefaultHandler({
      dataDir,
      appDir,
      allowAgyDirect: config.allowAgyDirect,
      agyBin: config.agyBin,
      agyTimeoutSec: config.agyTimeoutSec,
      geminiMonthlyCapHkd: config.geminiMonthlyCapHkd
    });
    const hasArkEnv = Boolean(process.env.ARK_API_KEY || process.env.VOLCENGINE_ARK_API_KEY || process.env.DOUBAO_API_KEY);
    const hasGemEnv = Boolean(process.env.GEMINI_API_KEY);
    const hasAdaptionEnv = Boolean(process.env.ADAPTION_API_KEY);
    const hasAmdEnv = Boolean(process.env.AMD_API_KEY || process.env.AMD_TOKENLAB_API_KEY);
    const hasGroqEnv = Boolean(process.env.GROQ_API_KEY);
    process.stdout.write(
      `[executor] 处理器就绪：mode=default（真执行） · allowAgyDirect=${config.allowAgyDirect} · adaptionKey=${hasAdaptionEnv} · arkKey=${hasArkEnv} · amdKey=${hasAmdEnv} · groqKey=${hasGroqEnv} · geminiKey=${hasGemEnv}\n`
    );
  }

  const client = new QueueClient({
    serverUrl: config.serverUrl,
    token: config.token,
    timeoutMs: config.timeoutMs
  });
  const screenStateFile = config.screenStateFile || path.join(dataDir, 'executor-screen-state.json');
  const screenAgent = new ScreenCaptureAgent({
    enabled: config.screenMonitorEnabled,
    client,
    executorId: config.workerId || '',
    stateFile: screenStateFile,
    intervalMs: config.screenIntervalMs,
    windowTitle: config.screenWindowTitle,
    mode: config.screenMode,
    fallbackFullscreen: config.screenFallbackFullscreen,
    jpegQuality: config.screenJpegQuality,
    getCurrentTaskId: () => (executor && executor.current && executor.current.taskId) || ''
  });
  const executor = new TaskExecutor({ config, handler, client, screenAgent, workdirBase });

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

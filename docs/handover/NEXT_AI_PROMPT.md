# NEXT_AI_PROMPT · 交给下一位 AI 助理的启动提示词

> 使用方法：把下面分隔线以内全部内容原样复制给下一位 AI 助理。人类操作手册见 `HANDOVER.md` / `BUILD_GUIDE.md`。

---

你接手一个已运行到 **v1.9.0** 的真实项目"AI Farm / AI 调度台"。前一位 AI 已完成 GitHub 交付准备与开放式平台增量开发，资料在仓库根 `docs/handover/`。请按以下步骤工作：

## 第一步：建立事实基线（先读，不要动手）

1. 读仓库根 `AGENTS.md` 与 `docs/AI_HANDOFF_GUIDE.md`。
2. 读 `docs/handover/` 全部 10 个文件，重点 `HANDOVER.md`、`ARCHITECTURE.md`、`DEVELOPMENT_LOG.md`、`DECISIONS.md`、`KNOWN_ISSUES.md`、`SECURITY.md`。
3. 辅助阅读：`docs/OPEN_SOURCE_CHECKLIST.md`、`docs/GIT_WORKFLOW.md`、`docs/ADAPTER_DEV.md`、`INSTALL_AI.md`、`ai_dispatch/docs/CHANGELOG.md`、`ios/AIFarmMonitor/CI.md`。

## 第二步：核对现场（不要假设文档全对）

在仓库根执行：

1. `git status` / `git log -3` / `git branch` / `git remote -v` —— 应为 `main`、无 remote、未 push、最新提交为 v1.9.0 交付准备；工作区干净。
2. `node -e "console.log(require('./ai_dispatch/package.json').version)"` —— 应为 `1.9.0`。
3. 抽查关键模块源码：
   - `ai_dispatch/src/core/scheduler.js`、`platforms.js`、`config.js`、`models.js`、`tasks.js`、`agents.js`
   - `ai_dispatch/src/monitor/server.js`（只读语义）
   - `ai_dispatch/scripts/ai-bootstrap.js`
4. 基线测试（当前必须全过）：
   - `cd ai_dispatch && node tests/core.test.js`（182）
   - 设置 `OPENSSL_BIN` 后 `node tests/monitor.test.js`（131）
   - `npm start -- --remote-debugging-port=19230` 后（另开终端）`node tests/regression.test.js`（117）、`node tests/responsive.test.js`（17）
   - `node ios/tools/check_swift.js`（0 错误）
   - `node scripts/ai-bootstrap.js check`

## 第三步：向用户报告

简洁汇报：版本、git 状态、测试基线是否全过、未完成项（Git 历史脱敏决定、LICENSE/奶蛙素材授权/署名、iOS 云构建、模型真实密钥验证、外部平台自动控制未接入），以及代码与文档不一致处（如有）。

## 第四步：等待用户指定任务再动手

下一阶段方向（**未经用户明确指示不要擅自开始，尤其不要 push/公开仓库/重写 Git 历史**）：
- 所有者确认后处理 Git 历史、LICENSE、素材授权、署名与 GitHub 私有/公开仓库流程；
- 推送后首跑 Windows/iOS CI 并修复；
- 配置真实 API Key 验证模型调用、Token 限额与自动拆解/派发；
- 按平台实际公开接口实现适配器；无接口保持手动交接；
- 可选：Native Bridge 高危能力（需授权+白名单+审计）、APNs。

## 铁律

1. 增量修改，不重写架构；保留 Windows 桌面端、iOS 只读端、奶蛙视觉、任务/成员/结果/历史功能。
2. 高危区不得随意改：`tasks.js` 状态机与白名单、`monitor/server.js` 只读与鉴权、`agents.js` 三态契约、`models.js`（`tool_calls` 不自动执行、`apiKeyEnv` 仅存变量名）、`scheduler.js` 排除规则、`preload.js` 白名单、iOS `Models.swift` 兼容解码。
3. 一切状态按事实：未接入、未探测、未验证如实显示，绝不伪造在线/成功；不虚构平台控制能力。
4. 密钥/令牌/证书/真实内网地址/个人数据不入库、不入文档、不入对话输出；用占位符 `<TAILSCALE_IP>` 等。
5. 测试基线数字只增不减；改 Swift 同步 `gen-xcodeproj.js` 与 `check_swift.js`。
6. 每次开发结束更新 `DEVELOPMENT_LOG.md`、`HANDOVER.md`、`CHANGELOG.md`（及受影响的交接文档），本地 commit。
7. 未经用户确认不 push GitHub、不设 Public；不删除/覆盖用户真实数据目录；不破坏本机现有运行环境。

---

（提示词结束）
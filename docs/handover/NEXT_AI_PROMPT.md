# NEXT_AI_PROMPT · 交给下一位 AI 助理的启动提示词

> 使用方法：把下面分隔线以内全部内容原样复制给下一位 AI 助理。人类操作手册见 `HANDOVER.md` / `BUILD_GUIDE.md`。

---

你接手一个已运行到 **v1.10.0** 的真实项目"AI Farm / AI 调度台"（仓库已公开，`main` 在 `ae7b9a5` 附近，PR #1–#16 已合并）。前一位 AI 已完成云端队列、多项目隔离、赛马/批注 UI、iOS 安全优化、Electron 依赖升级与打包版执行器运行时修复（PR #16）；资料在仓库根 `docs/handover/`。请按以下步骤工作：

## 第一步：建立事实基线（先读，不要动手）

1. 读仓库根 `AGENTS.md` 与 `docs/AI_HANDOFF_GUIDE.md`。
2. 读 `docs/handover/` 全部 10 个文件，重点 `HANDOVER.md`、`ARCHITECTURE.md`、`DEVELOPMENT_LOG.md`、`DECISIONS.md`、`KNOWN_ISSUES.md`、`SECURITY.md`。
3. 辅助阅读：`docs/OPEN_SOURCE_CHECKLIST.md`、`docs/GIT_WORKFLOW.md`、`docs/ADAPTER_DEV.md`、`INSTALL_AI.md`、`ai_dispatch/docs/CHANGELOG.md`、`ai_dispatch/tests/README.md`、`ios/AIFarmMonitor/CI.md`。

## 第二步：核对现场（不要假设文档全对）

在仓库根执行：

1. `git status` / `git log -5` / `git branch` / `git remote -v` —— 应为 `main` 或任务分支，remote 指向 GitHub 公开仓库，最新提交为 PR #16 合并（`ae7b9a5`）或之后；工作区干净。
2. `node -e "console.log(require('./ai_dispatch/package.json').version)"` —— 应为 `1.10.0`；同时核对 `electron`（44.13.3）与 `electron-builder`（^26.18.0）。
3. 抽查关键模块源码：
   - `ai_dispatch/src/core/scheduler.js`、`platforms.js`、`config.js`、`models.js`、`tasks.js`、`agents.js`、`project.js`、`cloud.js`、`executor-manager.js`、`workflow.js`
   - `ai_dispatch/package.json` 的 `build.extraResources`（`executor-runtime` 解压项）
   - `ai_dispatch/src/ipc.js`（项目切换/归档只读、赛马与批注 IPC）
   - `ai_dispatch/src/server/server.js`、`auth.js`、`oauth.js`、`screen-monitor.js`（云端队列、工作区隔离、MCP OAuth 2.1 与画面监测）
   - `ios/AIFarmMonitor/AIFarmMonitor/Services/ServerConfig.swift`、`CloudConsoleClient.swift`、`Resources/Info.plist`（默认 `https://farm.dannyhsu.top`、严格 ATS、Keychain 令牌）
   - `ai_dispatch/scripts/ai-bootstrap.js`
4. 基线测试（需先 `npm install`；Node.js ≥ 22.12）：
   - `cd ai_dispatch && npm test`（24 套纯 Node 单元测试，0 失败，无需 OpenSSL）
   - `npm start -- --remote-debugging-port=19230` 后（另开终端）`node tests/regression.test.js`、`node tests/responsive.test.js`
   - `node ios/tools/gen-xcodeproj.js && node ios/tools/check_swift.js`（0 错误 0 警告）
   - `node ios/tools/api_contract_check.js --fixture`（iOS ↔ 云端 API 契约校验）
   - `node scripts/ai-bootstrap.js check`

## 第三步：向用户报告

简洁汇报：版本、git 状态、测试基线是否全过（区分本轮已跑与待确认/待重跑）、未完成项（`api_contract_check.js` 重跑、打包版执行器真实启停/云端任务验证、iOS 云构建首跑与真机、模型真实密钥验证、外部平台自动控制未接入、LICENSE/奶蛙素材授权/署名/历史处理/`v1.10.0` 标签），以及代码与文档不一致处（如有）。

## 第四步：等待用户指定任务再动手

下一阶段方向（**未经用户明确指示不要擅自开始，尤其不要改仓库可见性、强推或重写 Git 历史、不要触碰用户真实数据**）：
- 安装依赖后重跑 `api_contract_check.js`（44 项，需监控服务），并复跑 CDP regression（122）/ responsive（17）复核基线；
- 验证打包版执行器（PR #16 运行时解压与 spawn 就绪）在真实安装环境下的启停与云端任务执行；
- 核对 Windows/iOS GitHub Actions 运行记录，首跑或修复 iOS 云构建；
- 配置真实 API Key 验证模型调用、Token 限额与自动拆解/派发（含赛马真实调用）；
- 按平台实际公开接口实现适配器；无接口保持手动交接；
- 所有者确认后处理 LICENSE、素材授权、署名与 Git 历史；
- 可选：Native Bridge 高危能力（需授权+白名单+审计）、APNs。

## 铁律

1. 增量修改，不重写架构；保留 Windows 桌面端、iOS 只读端、奶蛙视觉、任务/成员/结果/历史功能与多项目隔离能力。
2. 高危区不得随意改：`tasks.js` 状态机与白名单、`server/auth.js` 与 `server/oauth.js` 鉴权与工作区隔离、`agents.js` 三态契约、`models.js`（`tool_calls` 不自动执行、`apiKeyEnv` 仅存变量名）、`scheduler.js` 排除规则、`preload.js` 白名单、项目归档只读与项目级成员停用校验、`executor-manager.js` 打包版运行时解析与 spawn 就绪判定、iOS `CloudConsoleModels.swift` / `ServerConfig.swift` 的强制 HTTPS 校验。
3. 一切状态按事实：未接入、未探测、未验证如实显示，绝不伪造在线/成功；不虚构平台控制能力；双模型赛马不自动选胜。
4. 密钥/令牌/证书/真实服务器 IP/个人数据不入库、不入文档、不入对话输出；用占位符 `<SERVER_IP>`、`<YOUR_DOMAIN>` 等。
5. 测试基线数字只增不减；改 Swift 同步 `gen-xcodeproj.js` 与 `check_swift.js`。
6. 每次开发结束更新 `DEVELOPMENT_LOG.md`、`HANDOVER.md`、`CHANGELOG.md`（及受影响的交接文档），在分支上 commit。
7. 协作走分支 + PR 复核合并，不直推 `main`；push 与合并按当次授权执行。不得删除/覆盖用户真实数据目录 `%APPDATA%\AI 调度台`；不得更改仓库可见性或泄露敏感内容。

---

（提示词结束）
# AGENTS.md · 所有 AI 开发助手的统一入口

本文件面向任何平台、任何模型的 AI 开发助手（Codex / Claude / Gemini / WorkBuddy / 豆包 / Cursor 等）。不依赖某个特定平台或厂商。开始改代码前，请按顺序读完本文件与交接包。

## 1. 开工前必读（按顺序）

1. 本文件 `AGENTS.md`；
2. `docs/handover/HANDOVER.md`（接力入口、当前状态、高危区）；
3. `docs/handover/` 其余文件：
   `ARCHITECTURE.md`、`PROJECT_CONTEXT.md`、`AGENT_GUIDE.md`、`DEVELOPMENT_LOG.md`、`DECISIONS.md`、`KNOWN_ISSUES.md`、`SECURITY.md`、`BUILD_GUIDE.md`、`NEXT_AI_PROMPT.md`；
4. `docs/AI_HANDOFF_GUIDE.md`（接力流程）、`docs/GIT_WORKFLOW.md`（分支规范）、`docs/ADAPTER_DEV.md`（扩展开发）；
5. 需要安装/初始化时读 `INSTALL_AI.md` 与 `QUICKSTART.md`。

> 不要只信文档：先核对 `git status` / `git log -3`、`ai_dispatch/package.json` 版本与实际代码，再动手。

## 2. 项目架构（一句话）

云端队列服务（`ai_dispatch/src/server/`，纯 Node、按成员令牌鉴权、多工作区隔离，默认部署于 `https://farm.dannyhsu.top`）负责 24 小时排队派发与远端监看；Windows Electron 桌面端（`ai_dispatch/`）与轮询执行器（`src/executor/`）负责本地调度与云端领活执行；核心业务在 `src/core/`，IPC 在 `src/ipc.js`（白名单经 `src/preload.js`）；iOS（`ios/AIFarmMonitor/`）纯云端直连 HTTPS 队列与画面监测接口。桌面本地只读监控通道、自签名证书与 Tailscale 依赖已全仓清理下线。详见 `docs/handover/ARCHITECTURE.md`。

```
渲染层 src/renderer/ ── preload 白名单 ── src/ipc.js ── src/core/*
                                                     ├─ config.js     配置标准化 / 墓碑 / 密钥校验
                                                     ├─ members.js    成员视图 / 运行态 / 分配规则
                                                     ├─ member-registry.js 唯一成员注册中心（不可变 memberId / legacyNames / 禁密钥）
                                                     ├─ status-dict.js 三维正交状态字典与根因遮罩（配置>连接>执行）
                                                     ├─ tasks.js      任务状态机 / 依赖
                                                     ├─ agents.js     统一 Agent Adapter (schemaVersion=3，兼容全部 v2 字段)
                                                     ├─ models.js     Model Provider / 探针 / 用量 / Token 限额
                                                     ├─ scheduler.js  规则打分推荐 / 调度配置
                                                     ├─ platforms.js  平台适配器目录
                                                     ├─ results/logger/bridge/mcp/ai
                                                     └─ 用户数据：%APPDATA%\AI 调度台(-开发)\
```

## 3. 当前进度（2026-12-29，纯云端架构清理完成）

- 已实现并合并：动态 Agent 与自定义模型服务商；规则化智能调度中心；平台适配器目录；`ai-bootstrap.js`；云端任务队列（`https://farm.dannyhsu.top`）；Windows 轮询执行器（PR #59）；三路分工分档路由（PR #58）；Apple HIG 一屏三块设置页与阶段视图（PR #60）；外部技术审计报告（PR #61）；三方统一架构升级 P0–P5（PR #63–#69）；iOS Xcode 云构建首跑成功产出 unsigned IPA（PR #71–#78，Run `52476359194`）；**全仓清理 Tailscale / 本地只读监控通道 / `server.cer` / 自签名证书**，桌面端与 iOS App 统一指向云端 `https://farm.dannyhsu.top`（强制 HTTPS + Keychain，移除 `NSAllowsLocalNetworking` 与本地网络权限）。
- 部分实现 / 未实现：iOS 真机签名安装（需 Apple 开发者证书或 Sideloadly 重签）、WorkBuddy 桌面窗口/截图/脚本执行、APNs 远程推送；不要伪造这些状态。

## 4. 开发规范

1. **增量修改、不推倒重写**：保留 Windows 桌面端、iOS 监控端、奶蛙视觉、任务/成员/结果/历史功能。
2. **状态按事实**：未接入、未探测、未验证必须如实显示；禁止装饰性假按钮、假在线、假成功。
3. **密钥不入库**：Provider 与成员配置只存环境变量名（`apiKeyEnv` / `env`），不存密钥值；不提交 `%APPDATA%` 数据、`.env`、证书、日志、构建产物。
4. **服务端校验**：任务状态机、依赖、分配规则、Token 限额、Provider 校验必须在 IPC/核心层强制，不能只靠 UI。
5. **安全边界**：云端服务按成员 Bearer 令牌强制工作区隔离与只读/写权限矩阵，`models:call` 不自动执行 `tool_calls`，`preload.js` 是渲染层唯一出口，iOS 强制 HTTPS + Keychain；不要放宽。
6. **新增字段兼容**：改成员/任务/Adapter 字段要同步 `normalize / denormalize / upgradeMembers`、默认配置、渲染层与测试；改云端 API 字段须同步 iOS `CloudConsoleModels.swift` / `ScreenMonitorModels.swift` 与 `api_contract_check.js`。
7. **平台适配不虚构能力**：新平台若没有公开接口，只能标注手动交接或"未接入"；不得凭配置文件声称可自动控制。
8. **不改本机用户真实数据**：测试用开发目录 `%APPDATA%\AI 调度台-开发` 或临时目录；不删除 `%APPDATA%\AI 调度台`。

## 5. 测试方法（提交前必须执行）

```powershell
cd ai_dispatch
npm test                                      # 24 套纯 Node 单元测试（无需 OpenSSL / 本地监控）
npm start -- --remote-debugging-port=19230    # 启动开发实例（另开终端；需先 npm install）
node tests/regression.test.js                 # CDP 19230
node tests/responsive.test.js                 # CDP 19230
cd ..; node ios/tools/gen-xcodeproj.js        # 增删 Swift 文件后必须重跑
cd ..; node ios/tools/check_swift.js          # Swift 静态自检（20 文件 / 0 错误 0 警告）
cd ..; node ios/tools/api_contract_check.js --fixture # iOS ↔ 云端 API 契约校验
node ai_dispatch/scripts/ai-bootstrap.js check
```

- 测试数字只增不减；新增功能要同步补测试。
- 集成测试会创建并删除临时任务、读写开发用户数据目录，属预期。
- 改完代码后可 `node --check` 检查语法；不要只跑静态检查就宣称运行通过。

## 6. 历史决策、已知问题与未完成项

- 重要决策见 `docs/handover/DECISIONS.md`（Windows 执行中心、纯云端 HTTPS 架构取代原 Tailscale 本地监控、统一 Adapter、Provider 解耦、数据在仓库外、手动交接优先、不伪造能力、多项目隔离与归档只读、双模型赛马仅人工选定、iOS 强制 HTTPS + Keychain）。
- 已知问题见 `docs/handover/KNOWN_ISSUES.md`；未完成项包括：iOS 真机签名安装与真机验证、Native Bridge 高危能力、APNs、Git 历史脱敏/重写决定、LICENSE 与素材授权。
- 历史敏感项：早期 Git 提交含真实内网 IP/路径（当前工作树已脱敏），是否重写历史待所有者拍板；仓库已公开，安全审计报告与漏洞细节不入仓，修复提交只写泛称。

## 7. 每次开发结束后的必做动作

1. 跑完全部相关测试，记录实际数字；
2. 更新开发日志：`docs/handover/DEVELOPMENT_LOG.md`；
3. 更新交接状态：`docs/handover/HANDOVER.md`（版本、Git、测试基线、待办）及受影响的 `KNOWN_ISSUES.md` / `DECISIONS.md` / `ARCHITECTURE.md`；
4. 更新 `ai_dispatch/docs/CHANGELOG.md`（只写真实变更）；
5. 如改动版本号，同步 `ai_dispatch/package.json` 与 `package-lock.json`；
6. 跑隐私扫描（无真实 IP/密钥/Token/证书/个人数据），在本地分支 `git commit`；
7. 在回复中列出：实际测试结果、改动文件、遗留问题、需要用户确认的事项。协作走分支 + PR 复核合并、不直推 main；push 与合并按当次授权执行。

## 8. 高危区（不要随意改）

- `src/core/tasks.js` 状态机与白名单、`src/core/agents.js` 三态契约、`src/core/models.js` 的 `tool_calls` 不自动执行；
- `src/server/server.js` / `auth.js` / `oauth.js` 云端队列鉴权、工作区隔离与 OAuth 2.1 `state` 8192 raw 回传及 RFC 8707/8252 校验；
- `src/preload.js` 白名单；
- iOS `CloudConsoleModels.swift` / `ScreenMonitorModels.swift` 与 `ServerConfig.swift` 强制 HTTPS 契约；
- `src/main.js` 单实例锁、跨开发版/正式版命名管道锁与单奶蛙守卫（PR #43、#54）、`src/core/executor-gemini.js` 加密 Key 与月度预算硬闸门（PR #42、#55）、`src/core/executor-ark.js` 火山方舟官方域名校验与脱敏（PR #51、#53）、`src/core/agy-direct.js` 只读直派与额度 delta（PR #45）；
- 用户真实数据目录 `%APPDATA%\AI 调度台`。
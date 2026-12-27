# HANDOVER · 交接核心文件（最重要）

> 更新：2026-12-27（`main` @ `44e6c6c`；PR #19、#21、#22、#23 已合并，PR #17 已回滚；PR #20、#24、#25 仍开放未合并；仓库已公开，云端队列此前已部署，桌面端 1.10.0 已在 Electron 44 升级后重新打包、覆盖安装并启动验证通过（PR #19/#21/#23 合并后尚未重新打包）；打包版执行器启动问题由 PR #16 修复）· 所有信息已对仓库实际状态核实
> **新 AI 助理：请从本文件"接力入口"开始；统一入口另见仓库根 `AGENTS.md`。**

## 1. 当前项目版本

- **v1.10.0**（`ai_dispatch/package.json` = 1.10.0；PR #19/#21/#22/#23 合并后版本号未变；2026-12-24 已打包 Windows 安装包并覆盖安装验证，含云端队列面板与执行器启停管理（PR #9）；2026-12-25 在 PR #14 升级 Electron 44.13.3 / electron-builder ^26.18.0 后已重新打包、覆盖安装并启动验证通过；打包版执行器启动 `spawn ENOENT` 问题由 PR #16 修复；`v1.10.0` 标签待确认，当前仅有 `v1.9.0` 标签；面向 1.11.0 的版本升级 PR #25 仍开放未合并）

## 2. 目录

- 仓库根：`AI-Farm`
- Windows 子项目：`ai_dispatch/`（Electron 桌面端 + 监控服务 + 测试 + `scripts/ai-bootstrap.js`）
- iOS 子项目：`ios/AIFarmMonitor/`；工具：`ios/tools/`
- 交接文档：`docs/handover/`；对外入口文档：根 `README.md`、`AGENTS.md`、`INSTALL_AI.md`、`QUICKSTART.md`、`docs/*.md`

## 3. Git 状态（`main` @ `44e6c6c`，2026-12-27）

- 发行目录：`AI-Farm`（独立于原始开发目录，原始项目与原始 Git 历史完整保留未改动）
- 已合并：PR #1–#10、#12–#16、#18、#19、#21、#22、#23（含 PR #4 安全加固、PR #5 安装访谈 profile、PR #6 协作闭环 workflow-loop、PR #7 执行器空闲退出修复、PR #8 backlog 修复、PR #9 桌面端云端队列面板与执行器启停管理、PR #10 项目文件夹切换器与多项目隔离、PR #12 iOS 监控安全与体验优化、PR #13 文档状态同步、PR #14 Electron 依赖升级、PR #15 文档状态同步、PR #16 打包版执行器运行时解压与 spawn 时机修复、PR #18 状态文档修正、PR #19 任务流转层与可选 GUI 通道、PR #21 桌面端云端告警/审批/调度模式 UI、PR #22 `agent-desktop` Windows 只读评估报告、PR #23 `agent-desktop 1.4.1` CLI/嵌套 Schema/Windows 原生可执行文件适配）。PR #11 的双模型赛马与段落批注提交 `e22a4c2` 已在 `main` 历史中，但其 GitHub PR 状态为 closed 而非 merged；PR #17 已 revert（`d8d3b8e`）；`v1.9.0` 标签仍为 `3a15c8c` 未动，`v1.10.0` 标签待确认。
- 仍开放未合并（不在 `main`）：PR #20 `feat/mcp-bridge`（Streamable HTTP MCP bridge + OAuth 2.1 PKCE S256）、PR #24 `feat/ios-console`（iOS 云端远程控制台 v1）、PR #25 `chore/release-1.11.0`（桌面端版本升至 1.11.0）。以上分支内容不计入当前 `main` 状态。
- 当前 `main` 验证基线（2026-12-27）：单元 **12 套 767 项**通过 / 0 失败（core 231 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 21 / ipc-contract 70 / e2e 8 / onboarding 27 / workflow 40 / superagent-gui 39，其中 `superagent-gui` 为 PR #23 实测 34→39，其余按 2026-12-27 在 `main` 的逐套重跑记录）；`check_swift.js` 0 错误 0 警告（19 个 Swift 文件、100 个类型声明；2026-12-27 重跑）；CDP 回归（regression）**123** / 响应式（responsive）**17**（2026-12-27 PR #21 在 Electron 44.13.3 开发实例实测通过；PR #23 与本次文档同步未重跑 CDP）；`api_contract_check.js` 44 项本轮未重跑；`ai-bootstrap.js check` 返回 `ok: true`（本机未安装 `node_modules`，`dependencies.ok=false`）。
- 已合入 `main` 的新增能力：Router/Worker 两级路由（默认 `observe`）、白名单准入与 `pending_approval` 人工批准、Watchdog 告警（心跳超时 / 租约过期 / 尝试耗尽 / worker 异常退出；非幂等任务绝不自动重跑）、算存分离（`queue.json` / `queue-logs.json` / `queue-alerts.json`）、可选 `agent-desktop` GUI 后端（CLI / MCP stdio、探针、默认 `observe` 仅 `snapshot`、审批后单步、脱敏摘要、`STALE_REF` 重快照上限 2 次）；桌面端「云端队列」页新增告警确认、待审批任务批准/拒绝、管理员调度模式切换（PR #21）；`agent-desktop 1.4.1` Windows 只读评估报告（PR #22）与 1.4.1 CLI/嵌套 Schema/Windows 原生 `.exe` 适配（PR #23，`superagent-gui` 测试 34→39，真实二进制仅做只读 `probe`、脱敏 `snapshot` 元数据与 `observe` 拦截验证）。
- 已知边界：真实交互点击/输入回归仍未接入（保持默认 `observe`、审批单步、快照脱敏与 `shell: false` 边界）；WorkBuddy 窗口操作等 GUI 通道仍未接线。

> **⚠️ 升级必读（已有云端部署）**：升级到含 PR #19 的版本前，已有部署**必须先**在 env 文件（如 `/etc/ai-farm/ai-farm.env`）中设置 `AI_FARM_DISPATCH_MODE=auto` 并配置 `AI_FARM_AUTO_DISPATCH_ALLOWLIST`（允许自动派发的创建者 `memberId` 白名单）；否则升级后默认进入 `observe` 模式，任务只记录路由判定而不派发，会导致**队列停摆**。**新部署默认保持 `observe` 不变**。
- 远程：`https://github.com/DannyHsu0317/AI-Farm.git`（公开仓库；协作走分支 + PR 复核合并，不直推 main）
- `.gitignore` 排除依赖、构建产物、运行数据、密钥证书、日志、个人助手记忆、旧备份

## 4. 当前运行状态

- 云端任务队列此前已部署（`deploy/deploy.sh`，systemd + Caddy，Bearer 令牌鉴权）；`deploy/proxy.sh` 为可选网络代理安装脚本；具体地址与凭据不写入文档。PR #19 合并后线上服务是否已重新部署升级未在本轮验证；若升级已有部署，先按上方升级必读设置 `AI_FARM_DISPATCH_MODE=auto` 与白名单。
- 桌面端 `1.10.0` 已于 2026-12-24 在 Windows 打包并覆盖安装验证，原有用户数据完整（已备份），含云端队列面板与执行器启停管理（PR #9）；2026-12-25 在 PR #14 将 Electron 升级至 44.13.3 / electron-builder ^26.18.0 后，已重新打包、覆盖安装并启动验证通过（含 PR #10 项目切换器、PR #11 赛马/批注 UI）；打包版执行器启动 `spawn ENOENT` 问题已由 PR #16 修复（运行时解压到 `resources/executor-runtime/`，`spawn` 事件后才报告 running）。执行器空闲退出问题已由 PR #7 修复并合并。PR #19/#21 合并后尚未重新打包或覆盖安装；PR #21 的 CDP 回归 123 / 响应式 17 已在 Electron 44.13.3 开发实例实测通过（2026-12-27）。
- 2026-12-27 验证基线：单元 12 套 767 项通过（0 失败，`ipc-contract` 70、`superagent-gui` 39；其中 PR #23 实测 `superagent-gui` 34→39，其余继承同日 `main` 762 项逐套重跑记录），`check_swift.js` 0 错误 0 警告；CDP regression 123 / responsive 17 由 PR #21 实测通过（PR #23 后与本轮仅改文档，未重跑）；`api_contract_check.js` 44 项未重跑。
- 未配置真实模型 API Key，未执行真实模型网络调用；执行器默认 API messages 通道可用；可选 `agent-desktop` GUI 后端已合入（PR #19 骨架 + PR #23 的 1.4.1 CLI/嵌套 Schema/Windows 原生 `.exe` 适配，真实二进制仅只读探针/脱敏快照/`observe` 拦截验证），真实交互点击/输入回归未接入。
- iOS 云构建尚未首跑，无 Apple Secrets，未真机验证；PR #12 的 ATS 收紧、旧令牌迁移 Keychain 与后台隐私遮罩仅通过 Swift 静态检查（0 错误 0 警告）。

## 5. 历史阶段验证记录（`feat/cloud-ready`，2026-12-23，当时测试数字）

> 以下数字为当时分支实测记录，当前测试基线见 §3 / §4（2026-12-27：单元 12 套 767 项，CDP regression 123 / responsive 17〔PR #21 实测〕，`check_swift.js` 0 错误 0 警告）。

| 项目 | 验证方式 |
| --- | --- |
| 优先级 1：云端化地基（`bridge.js` 去 Electron、`src/server/` 纯 Node 队列服务、Bearer `timingSafeEqual`、JSON 原子写与租约超时、systemd/Caddy 示例与 README 部署说明） | `core.test.js` + `server.test.js`（当时 38 项） |
| 优先级 2：三档模型路由（`src/core/router.js`、`cheap/main/review` 升级链、估算成本与 `GET /api/monitor/usage`） | `routing.test.js`（20 项，含 HTTP 只读校验） |
| 优先级 3：多成员工作区隔离与 4 个内置通用模板（`workspaces.js`、`templates.js`、冻结的 3 条通用护栏规则 `GUARDRAIL_RULES`） | `workspaces.test.js` |
| 优先级 4：单任务独立工作目录（`task-workdir.js`）、双模型赛马并排对比（`race.js`）、逐段批注打回修订（`annotations.js`） | `advanced.test.js`（10 项） |
| 稳定性修复：`monitor.test.js` 启动前刷新心跳、`monitor-cert.js` `findOpenssl()` 去重与 `stdio`/15s 超时 | `monitor.test.js`（当时 131 项） |
| 当时测试基线 | core 185 / monitor 131 / server 38 / routing 20 / workspaces 30 / advanced 10 / Swift 静态 0 错误 |

## 6. 尚未完成 / 未验证（不要当作已完成）

1. **授权与署名**：LICENSE 未选定；奶蛙素材公开授权或替换待项目所有者确认；`package.json` 现有 `author` 与 `appId` 字段未改动，去留/中性化待确认（见 `docs/OPEN_SOURCE_CHECKLIST.md`）。
2. **Git 历史处理**：早期 Git 提交含真实内网 IP/路径（当前工作树已脱敏），是否重写历史待项目所有者拍板；公开仓库安全审计报告与漏洞细节不入仓。
3. **iOS 云构建/真机**：工作流未首跑，未配置 Apple Secrets，未真机验证；PR #12 的 ATS 收紧、令牌迁移、后台隐私遮罩与外部链接校验仅通过 Swift 静态检查。
4. **模型真实调用**：当前未配置真实 API Key，探针/调用网络路径、自动拆解/自动派发未真实验证。
5. **自动执行**：平台适配器目前为配置级目录 + 既有手动/CLI/API 路径；未新增真实外部平台自动控制；WorkBuddy 桌面/截图/脚本仍"未接入"；APNs 未实现；可选 `agent-desktop` GUI 后端已由 PR #23 完成 1.4.1 CLI/嵌套 Schema/Windows 原生 `.exe` 适配，但真实交互点击/输入回归未接入。
6. **开放 PR 未合并**：PR #20（MCP bridge）、PR #24（iOS 云端远程控制台）、PR #25（1.11.0 版本升级）均开放未合并，不计入当前 `main`；合并前需复核。
7. **打包与部署复核**：PR #19/#21/#23 合并后尚未重新打包、覆盖安装并验证安装版；PR #19 后线上云端服务是否已升级部署未验证。
> 2026-12-25 更新：Electron 44.13.3 / electron-builder ^26.18.0 升级后的打包、覆盖安装与启动验证，以及 CDP regression / responsive 已实测通过（PR #21 于 2026-12-27 实测为 123 / 17），不再是未完成项；打包版执行器启动 `spawn ENOENT` 问题由 PR #16 修复。2026-12-27 更新：PR #19/#21/#22/#23 已合并，单元基线升至 12 套 767 项，但合并后的打包/安装版验证仍待补。

## 7. 下一阶段待办

1. 复核开放 PR：#20（MCP bridge）、#24（iOS 远程控制台）、#25（1.11.0 版本升级）。PR #23 已合入 `agent-desktop 1.4.1` 适配（`superagent-gui` 39 项、只读探针/脱敏快照/`observe` 拦截验证），但真实交互点击/输入回归仍未接入，勿宣称已支持无人值守点击。
2. 核对 GitHub Actions 实际运行状态（Windows `desktop-ci.yml` 运行记录待确认；iOS `ios-build.yml` 云构建尚未首跑），并修复 iOS 编译问题（如有）。
3. 安装依赖后重新执行 `api_contract_check.js`（需监控服务运行，44 项未重跑）与 CDP `regression.test.js`（123 项）/ `responsive.test.js`（17 项）复核基线；本同步轮仅改 `.md` 未重跑 CDP。
4. 在 Electron 44.13.3 下重新打包桌面端（含 PR #19/#21/#23），覆盖安装验证云端队列告警确认/审批卡/调度模式切换 UI 与打包版执行器（PR #16 运行时解压与 spawn 就绪；PR #23 运行时目录含更新后的 `gui-agent-desktop.js`）。
5. 如需升级云端部署：先配置 `AI_FARM_DISPATCH_MODE=auto` 与 `AI_FARM_AUTO_DISPATCH_ALLOWLIST`，再部署并验证 `observe`/`auto` 切换、待审批任务批准、告警与日志清理。
6. 配置真实模型环境变量，验证探针/调用/Token 限额/自动拆解链路。
7. 按真实平台接口逐步实现适配器（先有 API 再接；无接口保持手动）。
8. 可选：Native Bridge 高危能力（需授权+白名单+审计设计）、APNs。
9. 项目所有者确认 LICENSE、奶蛙素材授权、作者署名/appId、`v1.10.0` 标签与 Git 历史处理方案（仓库已公开，相关事项仍待确认）。

## 8. 改代码前检查

- 改 Windows 核心前跑全量测试基线：`npm test` 12 套 767 项、CDP regression 123 / responsive 17（2026-12-27 PR #21 实测；需 CDP 19230 与已安装依赖；PR #23 后与本轮文档同步均未重跑）、`check_swift.js` 0 错误 0 警告。
- 改 Swift 前：`node ios/tools/check_swift.js`（0 错误 0 警告基线）；增删文件重跑 `gen-xcodeproj.js`；`api_contract_check.js` 需监控服务运行（44 项，本轮未跑）。
- 跑 regression/responsive 先启动开发实例 `npm start -- --remote-debugging-port=19230`；不要用真实数据目录做写入测试。
- 涉及删除/覆盖用户数据、公开仓库内容、push：必须先获用户同意。

## 9. 高危区（不要随意修改）

| 区域 | 原因 |
| --- | --- |
| `src/core/tasks.js` 状态机/白名单 | 桌面端、监控端、iOS 契约；改坏会破坏大量测试 |
| `src/monitor/server.js` 只读语义与鉴权 | 安全边界；禁止写接口、禁止放宽预览白名单 |
| `src/core/agents.js` 三态契约 | iOS 契约测试按字段断言 |
| `src/core/models.js` `tool_calls` 不自动执行、`apiKeyEnv` 仅存变量名 | 安全边界 |
| `src/core/scheduler.js` 排除规则与 IPC 强制校验 | 防止绕过禁用/规则/并发/额度 |
| `src/preload.js` 白名单 | 渲染层唯一出口 |
| iOS `Models.swift` 兼容解码 | 破坏兼容会导致旧端崩溃 |
| `%APPDATA%\AI 调度台` 真实数据 | 含真实令牌/证书，绝不入库/删除 |

## 10. 接力入口（按顺序）

1. 读 `AGENTS.md` → `docs/AI_HANDOFF_GUIDE.md`
2. 读 `docs/handover/` 全部 10 份
3. `git status && git log -3` 核对状态
4. 抽查关键模块源码并跑基线测试
5. 向用户报告状态，等用户指定任务（未指定前不要擅自改代码/推送）

> 可直接复制给下一位 AI 的开场指令见 `NEXT_AI_PROMPT.md`。
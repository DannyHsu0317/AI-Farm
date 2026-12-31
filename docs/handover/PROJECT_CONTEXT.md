# PROJECT_CONTEXT · AI Farm 项目背景

> 交接文件 · 更新于 2026-12-25（v1.10.0，`main` @ `ae7b9a5`）· 依据实际代码核实
> 仓库根：`AI-Farm`；Windows 子项目 `ai_dispatch/`；iOS 子项目 `ios/AIFarmMonitor/`

## 一、项目目标

开放式多 AI 协作平台：任何用户都可以自行安装、配置成员与模型、扩展平台并调度协作；**Windows 负责执行与调度，iPhone 只读监督**。

- Windows 桌面端（Electron）：动态 Agent 管理、规则化智能调度、任务派发/拆解/转交/重试/汇总、手动交接与结果审核、模型服务商、云端队列面板与执行器启停、本机能力（Native Bridge）中心。
- 云端队列服务（纯 Node + Caddy HTTPS，默认 `https://farm.dannyhsu.top`）：24 小时任务排队派发、Watchdog 告警、画面监测与 MCP OAuth 2.1 接入。
- iOS 原生 App：纯云端 HTTPS 遥控台与画面监测（强制 HTTPS + Keychain，零本地监控与零私有组网依赖）。
- AI 安装与接力：`AGENTS.md`、`INSTALL_AI.md`、`QUICKSTART.md`、`scripts/ai-bootstrap.js`、`docs/handover/`。

## 二、当前版本与发展历程

- **v1.10.0**（2026-12-24，基于 v1.9.0；2026-12-25 更新）：云端任务队列（按成员令牌鉴权、多工作区隔离、租约、用量聚合）、三档模型路由、Windows 轮询执行器、协作闭环 workflow-loop、云端队列面板与执行器启停管理（PR #9）、项目文件夹切换器与多项目隔离/归档只读（PR #10）、双模型赛马与段落批注桌面 UI（PR #11）、iOS ATS/Keychain/隐私遮罩/URL 校验加固（PR #12）、Electron 44.13.3 / electron-builder ^26.18.0 升级（PR #14，已重新打包、覆盖安装并启动验证通过）、打包版执行器运行时解压与 spawn 时机修复（PR #16）；仓库已公开于 GitHub，PR #1–#16 均已合并。
- **v1.9.0**（2026-12-22）：动态 Agent + 自定义模型服务商 + 智能调度中心 + 平台适配器目录 + AI 自主安装脚本 + 隐私脱敏 + 开源交付文档；已作为公开仓库的干净发行起点（全新 Git 历史）。
- v1.8.0：统一 Agent Adapter、六个成员工作台、模型服务层、任务取消/依赖。
- v1.7.0：早期监控与 iOS 工程骨架（2026-12-29 已升级为纯云端 HTTPS 架构）。
- v1.6.0：新增第 6 名成员 Meta Muse、分配规则、工作台折叠窗。
- v1.5.0：基线整理与缺陷修复。

详细见 `ai_dispatch/docs/CHANGELOG.md` 与 `docs/handover/DEVELOPMENT_LOG.md`。

## 三、Windows 桌面端、云端队列与 iOS 的关系

- 桌面端、执行器与 iOS App 统一对接云端 HTTPS 队列服务（默认 `https://farm.dannyhsu.top`）。
- 桌面端承担本地项目（`T-xxx`）与执行器出站轮询领活；iOS 端负责云端任务（`Q-xxx`）遥控、审批、Watchdog 告警确认与执行器画面只读查看。
- 鉴权与工作区隔离统一由云端 `src/server/auth.js` 强制执行，桌面端本地只读监控通道已全面下线。

## 四、成员模型（v1.9.0 起不再固定 6 个）

- 默认 6 个示例成员（`config/members.default.json`）：GPT（总指挥）、WorkBuddy（执行）、Gemini（审查）、Antigravity（执行）、豆包（文案）、Meta Muse（外部 AI Agent）。
- 用户可新增/编辑/删除/启用停用任意数量 Agent；每个 Agent 可独立配置名称、头像、平台、角色、专业领域、能力标签、任务类型、适合/不适合规则、权限、连接方式、调度优先级、并发上限、月度/单次 Token 限制、模型服务商绑定。
- 默认 6 个成员当前均为手动交接配置（无 API Key/url/model）；删除后由墓碑记录防止被默认配置补回；有进行中任务的成员拒绝删除。
- 平台/模型扩展说明见 `docs/ADAPTER_DEV.md`，成员详情见 `AGENT_GUIDE.md`。

## 五、技术栈

| 层 | 技术 |
| --- | --- |
| Windows 桌面端 | Electron 44.13.3 + 原生 JavaScript/CSS（CommonJS），运行期零第三方依赖 |
| 云端队列服务 | Node 内置模块 + Caddy HTTPS（Let's Encrypt） |
| iOS | Swift 5 + SwiftUI（iOS 16+），零第三方依赖，强制 HTTPS + Keychain |
| 测试 | 纯 Node 断言 + CDP 连接真实 Electron 实例 |
| 构建 | electron-builder ^26.18.0（NSIS + 便携版）；iOS 用 GitHub Actions（`macos-latest` + Xcode） |

## 六、开发/运行环境

- Node.js ≥ 22.12（Electron 44 依赖要求）、npm；Windows 10/11；无需 OpenSSL。
- 安装版用户数据：`%APPDATA%\AI 调度台\`；开发版：`%APPDATA%\AI 调度台-开发\`；均不在仓库内。
- 用户数据文件：`data/members.json`、`data/projects.json`、`data/history.json`、`data/mcp.json`、`data/model-usage.json`、`models.json`、`scheduler.json`、`scheduling-plan.md`、`platforms.json`（可选用户扩展）、`dispatch-ledger.json`、`cloud-panel.json`（safeStorage 加密令牌）、`logs/`、`projects/`、`backups/`。
- 本机无 macOS/Xcode；桌面端 1.10.0 于 2026-12-24 打包安装（PR #9 后）；2026-12-25 在 PR #14 升级 Electron 44.13.3 / electron-builder ^26.18.0 后已重新打包、覆盖安装并启动验证通过；打包版执行器启动 `spawn ENOENT` 问题由 PR #16 修复。

## 七、核心设计原则（新 AI 必须遵守）

1. 先检查再修改；先保留再扩展——不重写、不另起项目。
2. 一切状态按事实推导——未探测写"未探测"，未接入写"未接入"，绝不伪造在线/成功。
3. 只读边界在服务端。
4. 所有按钮必须有真实功能；未实现必须标注"未接入"并说明原因。
5. 统一数据、双端展示：新能力先进 `src/core`，再经 Adapter/监控 API 输出。
6. 密钥不入库：只存环境变量名。
7. 高风险操作需授权 + 审计；服务端强制校验（状态机、分配规则、Token 限额、Provider 校验）。
8. 平台接入按实际开放接口实现，不虚构自动控制能力。

## 八、待确认事项（仓库已公开）

LICENSE、奶蛙素材授权、署名/`appId`、Git 历史重写、backup/legacy 去留、`v1.10.0` 标签、`api_contract_check.js` 重跑、iOS 云构建首跑与真机——详见 `docs/OPEN_SOURCE_CHECKLIST.md` 与 `KNOWN_ISSUES.md`。
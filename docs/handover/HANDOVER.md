# HANDOVER · 交接核心文件（最重要）

> 更新：2026-12-24（`main` @ `c2ec29c`，cloud-ready 已合并）· 所有信息已对仓库实际状态核实
> **新 AI 助理：请从本文件"接力入口"开始；统一入口另见仓库根 `AGENTS.md`。**

## 1. 当前项目版本

- **v1.9.0**（`ai_dispatch/package.json` = 1.9.0；2026-12-24 已用合并后 main 重新打包并覆盖安装，版本号待下个发行版 bump）

## 2. 目录

- 仓库根：`AI-Farm`
- Windows 子项目：`ai_dispatch/`（Electron 桌面端 + 监控服务 + 测试 + `scripts/ai-bootstrap.js`）
- iOS 子项目：`ios/AIFarmMonitor/`；工具：`ios/tools/`
- 交接文档：`docs/handover/`；对外入口文档：根 `README.md`、`AGENTS.md`、`INSTALL_AI.md`、`QUICKSTART.md`、`docs/*.md`

## 3. Git 状态（`main` @ `c2ec29c`，2026-12-24）

- 发行目录：`AI-Farm`（独立于原始开发目录，原始项目与原始 Git 历史完整保留未改动）
- PR #1 `feat/cloud-ready` 已合并（merge `17cc1aa`，含修复 `94f7078`），远端分支已删；PR #2 `fix/desktop-regression` 已合并（补齐 build.files 白名单 15 个模块），`main` 最终 `c2ec29c`；`v1.9.0` 标签仍为 `3a15c8c` 未动
- 分支保全：`feat/workflow-loop` 已 rebase 至最新 `main`（`5e6c1ff`）并完成 PR #6 修复轮（协作闭环、台账损坏隔离 fail-closed、状态门禁与并发冲突丢弃、桌面 IPC 单操作者口径标注、三路目录与档位校验、渲染层转交/返工对齐；单元 693 / CDP 回归 117 / Swift 静态 0 错误），待复核合并；已移除旧临时进度/会话文档。
- 远程：`https://github.com/DannyHsu0317/AI-Farm.git`（公开仓库；协作走分支 + PR，不直推 main）
- `.gitignore` 排除依赖、构建产物、运行数据、密钥证书、日志、个人助手记忆、旧备份

## 4. 当前运行状态

- cloud-ready 全部阶段已合并进 main；2026-12-24 全量验证：单元 485 + CDP 回归 117 + 响应式 17 全绿，新版桌面端已覆盖安装并启动，原有数据完整（已备份）
- 2026-12-24 完成独立安全审计（报告不入公开仓库）；P0+P1 安全加固及两轮外部复核修复在分支 `fix/security-p0-p1` 完成待合并（单元 603 / CDP 回归 117 / 响应式 17 全绿，`check_swift.js` 0 错误），合并前不部署 VPS。P2 待办：Electron 大版本升级、Git 历史敏感串处理决策、iOS 细节打磨
- 未配置真实模型 API Key，未执行真实模型网络调用；VPS 与域名已备好但队列服务未部署；执行器 GUI 通道未接线（API messages 通道可用）
- iOS 云构建尚未首跑，无 Apple Secrets，未真机验证

## 5. 本轮（`feat/cloud-ready`，2026-12-23）已完成并验证

| 项目 | 验证方式 |
| --- | --- |
| 优先级 1：云端化地基（`bridge.js` 去 Electron、`src/server/` 纯 Node 队列服务、Bearer `timingSafeEqual`、JSON 原子写与租约超时、systemd/Caddy 示例与 README 部署说明） | `core.test.js` + `server.test.js`（38 项） |
| 优先级 2：三档模型路由（`src/core/router.js`、`cheap/main/review` 升级链、估算成本与 `GET /api/monitor/usage`） | `routing.test.js`（20 项，含 HTTP 只读校验） |
| 优先级 3：多成员工作区隔离与 4 个内置通用模板（`workspaces.js`、`templates.js`、冻结的 3 条通用护栏规则 `GUARDRAIL_RULES`） | `workspaces.test.js` |
| 优先级 4：单任务独立工作目录（`task-workdir.js`）、双模型赛马并排对比（`race.js`）、逐段批注打回修订（`annotations.js`） | `advanced.test.js`（10 项） |
| 稳定性修复：`monitor.test.js` 启动前刷新心跳、`monitor-cert.js` `findOpenssl()` 去重与 `stdio`/15s 超时 | `monitor.test.js`（131 项） |
| 测试基线（实测） | core 185 / monitor 131 / server 38 / routing 20 / workspaces 30 / advanced 10 / Swift 静态 0 错误 |

## 6. 尚未完成 / 未验证（不要当作已完成）

1. **GitHub 上传**：仓库已可推送，等待所有者登录/授权后在 GitHub 创建 **Private** 仓库 `AI-Farm` 并推送 `main` 与 tag `v1.9.0`；不得推送原仓库历史、不得设为 Public。
2. **授权与署名**：LICENSE 未选定；奶蛙素材公开授权或替换待所有者确认；`package.json` 现有 `author` 与 `appId` 字段未改动，去留/中性化待确认（见 `docs/OPEN_SOURCE_CHECKLIST.md`）。
3. **iOS 云构建/真机**：工作流未首跑，未配置 Apple Secrets，未真机验证。
4. **模型真实调用**：无 API Key，探针/调用网络路径、自动拆解/自动派发未真实验证。
5. **自动执行**：平台适配器目前为配置级目录 + 既有手动/CLI/API 路径；未新增真实外部平台自动控制；WorkBuddy 桌面/截图/脚本仍"未接入"；APNs 未实现。
6. **安装版打包**：v1.9.0 未重新生成安装包；首次打包前退出旧实例。

## 7. 下一阶段待办

1. 所有者登录/授权 GitHub，创建 Private 仓库 `AI-Farm` 并推送 `main` 与 tag `v1.9.0`。
2. 首跑 Windows / iOS Actions；修复 iOS 编译问题（如有）。
3. 配置真实模型环境变量验证探针/调用/Token 限额/自动拆解链路。
4. 按真实平台接口逐步实现适配器（先有 API 再接；无接口保持手动）。
5. 可选：Native Bridge 高危能力（需授权+白名单+审计设计）、APNs。
6. 所有者确认 LICENSE、奶蛙素材授权、作者署名/appId 后，再评估是否转为 Public。

## 8. 改代码前检查

- 改 Windows 核心前跑全量测试基线：core 182 / monitor 131 / regression 117（需 CDP 19230）/ responsive 17。
- 改 Swift 前：`node ios/tools/check_swift.js`（0 错误基线）；增删文件重跑 `gen-xcodeproj.js`；`api_contract_check.js` 需监控服务运行（本轮未跑）。
- 跑 regression/responsive 先启动开发实例 `npm start -- --remote-debugging-port=19230`；不要用真实数据目录做写入测试。
- 涉及删除/覆盖用户数据、公开仓库、push：必须先获用户同意。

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
5. 向用户报告状态，等用户指定任务（未指定前不要擅自改代码/公开仓库）

> 可直接复制给下一位 AI 的开场指令见 `NEXT_AI_PROMPT.md`。
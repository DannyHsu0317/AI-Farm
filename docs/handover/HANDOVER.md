# HANDOVER · 交接核心文件（最重要）

> 更新：2026-12-25（`main` @ `518c6bb`，PR #1–#14 已全部合并；仓库已公开，云端队列已部署，桌面端 1.10.0 已打包安装；PR #14 升级 Electron 后重新打包安装待确认）· 所有信息已对仓库实际状态核实
> **新 AI 助理：请从本文件"接力入口"开始；统一入口另见仓库根 `AGENTS.md`。**

## 1. 当前项目版本

- **v1.10.0**（`ai_dispatch/package.json` = 1.10.0；2026-12-24 已重新打包 Windows 安装包并覆盖安装验证，含只读云端队列面板与执行器启停管理（PR #9）；后续 PR #10–#14 已合并，其中 PR #14 将依赖升级至 Electron 44.13.3 / electron-builder ^26.18.0；升级后是否重新打包/安装验证**待确认**）

## 2. 目录

- 仓库根：`AI-Farm`
- Windows 子项目：`ai_dispatch/`（Electron 桌面端 + 监控服务 + 测试 + `scripts/ai-bootstrap.js`）
- iOS 子项目：`ios/AIFarmMonitor/`；工具：`ios/tools/`
- 交接文档：`docs/handover/`；对外入口文档：根 `README.md`、`AGENTS.md`、`INSTALL_AI.md`、`QUICKSTART.md`、`docs/*.md`

## 3. Git 状态（`main` @ `518c6bb`，2026-12-25）

- 发行目录：`AI-Farm`（独立于原始开发目录，原始项目与原始 Git 历史完整保留未改动）
- 已合并：PR #1–#14 全部合并（含 PR #4 安全加固、PR #5 安装访谈 profile、PR #6 协作闭环 workflow-loop、PR #7 执行器空闲退出修复、PR #8 backlog 修复、PR #9 桌面端云端队列面板与执行器启停管理、PR #10 项目文件夹切换器与多项目隔离、PR #11 双模型赛马与段落批注 UI、PR #12 iOS 监控安全与体验优化、PR #14 Electron 依赖升级）；`v1.9.0` 标签仍为 `3a15c8c` 未动，`v1.10.0` 标签待确认。
- 当前分支状态：`main` 为默认分支；主线测试基线为单元 11 套 722 / `check_swift.js` 0 错误 0 警告（2026-12-25 实测）；CDP 回归 117 / 响应式 17 为 2026-12-24 上次实测值，PR #10/#11 新增回归用例后待重跑。
- 远程：`https://github.com/DannyHsu0317/AI-Farm.git`（公开仓库；协作走分支 + PR 复核合并，不直推 main）
- `.gitignore` 排除依赖、构建产物、运行数据、密钥证书、日志、个人助手记忆、旧备份

## 4. 当前运行状态

- 云端任务队列已部署（`deploy/deploy.sh`，systemd + Caddy，Bearer 令牌鉴权）；`deploy/proxy.sh` 为可选网络代理安装脚本；具体地址与凭据不写入文档。
- 桌面端 `1.10.0` 已于 2026-12-24 在 Windows 打包并覆盖安装验证，原有用户数据完整（已备份），含云端队列面板与执行器启停管理（PR #9）；PR #10 项目切换器、PR #11 赛马/批注 UI、PR #14 Electron 44.13.3 / electron-builder ^26.18.0 升级之后尚未重新打包安装验证（待确认）。执行器空闲退出问题已由 PR #7 修复并合并。
- 2026-12-25 验证基线：`npm test` 11 套 722 项通过（0 失败），`check_swift.js` 0 错误 0 警告；CDP regression / responsive 本轮未重跑（`node_modules` 未安装；上次基线 117 / 17），PR #10/#11 新增用例后的实测数字待确认（PR #1–#14 均已合并）。
- 未配置真实模型 API Key，未执行真实模型网络调用；执行器 GUI 通道未接线（API messages 通道可用）。
- iOS 云构建尚未首跑，无 Apple Secrets，未真机验证；PR #12 的 ATS 收紧、旧令牌迁移 Keychain 与后台隐私遮罩仅通过 Swift 静态检查（0 错误 0 警告）。

## 5. 历史阶段验证记录（`feat/cloud-ready`，2026-12-23，当时测试数字）

> 以下数字为当时分支实测记录，当前测试基线见 §3 / §4（2026-12-25：单元 11 套 722 项，`check_swift.js` 0 错误 0 警告）。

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
5. **自动执行**：平台适配器目前为配置级目录 + 既有手动/CLI/API 路径；未新增真实外部平台自动控制；WorkBuddy 桌面/截图/脚本仍"未接入"；APNs 未实现。
6. **Electron 升级后的打包与安装**：PR #14 将依赖升级至 Electron 44.13.3 / electron-builder ^26.18.0（仅改 `package.json` / `package-lock.json`），升级后重新打包、覆盖安装与启动验证**待确认**。
7. **桌面交互回归**：PR #10 项目文件夹切换器与 PR #11 双模型赛马/段落批注 UI 的单元与 IPC 契约测试已通过（`npm test` 722 项）；CDP regression / responsive 本轮未重跑，实测结果**待确认**。

## 7. 下一阶段待办

1. 核对 GitHub Actions 实际运行状态（Windows `desktop-ci.yml` 运行记录待确认；iOS `ios-build.yml` 云构建尚未首跑），并修复 iOS 编译问题（如有）。
2. 安装依赖后重跑 CDP `regression.test.js` / `responsive.test.js` 并记录 PR #10/#11 新增用例后的实际数字；重新执行 `api_contract_check.js`（需监控服务运行）。
3. 验证 PR #14 升级 Electron 44.13.3 / electron-builder ^26.18.0 后的 `npm run build` / 覆盖安装 / 启动与数据兼容性。
4. 配置真实模型环境变量，验证探针/调用/Token 限额/自动拆解链路。
5. 按真实平台接口逐步实现适配器（先有 API 再接；无接口保持手动）。
6. 可选：Native Bridge 高危能力（需授权+白名单+审计设计）、APNs。
7. 项目所有者确认 LICENSE、奶蛙素材授权、作者署名/appId 与 Git 历史处理方案（仓库已公开，相关事项仍待确认）。

## 8. 改代码前检查

- 改 Windows 核心前跑全量测试基线：`npm test` 11 套 722 项、CDP regression 117（上次实测，需 CDP 19230 与已安装依赖）、responsive 17（上次实测）、`check_swift.js` 0 错误 0 警告。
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
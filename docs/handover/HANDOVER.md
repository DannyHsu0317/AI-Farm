# HANDOVER · 交接核心文件（最重要）

> 更新：2026-12-31（分支 `chore/remove-tailscale-cloud-only`，已合入 `main` @ `0b36acc` / PR #81）· 所有信息已对仓库实际状态核实
> **新 AI 助理：请从本文件"接力入口"开始；统一入口另见仓库根 `AGENTS.md`。**

## 当前开发分支 · 双端工作入口与复核

- 本地分支 `feature/simplify-desktop-ios` 基于已合入 PR #80 的 `main` `1bc6859`。版本仍为 `1.16.0`。
- Windows 主导航为本地任务、云端队列、画面监测、成员、设置。原有页面从所属分组进入。本地任务清单、阶段、卡片三种视图互斥，本地审核和云端待处理分别计数。
- iOS 主标签为任务、画面、设置。任务分全部任务和待处理，支持按工作区筛选。Windows 和 iOS 均可在任务详情读取结果，再经确认复核通过或退回队列。
- 本地任务拆解会继承工作区、模板约束和输入文件，保留每一步的验收标准与执行方式。前置结论经审核后，下游交接会附上可见依赖的结果摘要和文件引用。
- 隔离验证基线：Node 25 套 896 项、桌面回归 133 项、响应式 17 项，均通过。另实测 Windows 确认通过后转 `verified`，确认退回后转 `pending`，两种操作在确认前都保持原状态。Swift 静态检查 20 个文件、0 错误、0 警告，云端契约 `--fixture` 与 `--cloud-only` 各 41 项通过。
- Windows 已生成未签名目录包，并核对包内应用和执行器资源。交互验收在隔离开发实例执行。
- 合成工单已验证两段流程。本地两位成员串行交接并汇总证据。云端成员提案由管理员批准后，Windows 轮询执行器领取并通过测试处理器写出临时产物，由独立成员复核。待验项包括本地结果自动转入云端、真实 AI 与共享资料连接、macOS 编译、iOS 签名和真机操作。

## 1. 当前项目版本

- **v1.16.0**（`ai_dispatch/package.json` = 1.16.0；当前纯云端清理 PR #80 分支 `chore/remove-tailscale-cloud-only` 已合入 `main` @ `0b36acc` / PR #81）

## 2. 目录

- 仓库根：`AI-Farm`
- Windows 子项目：`ai_dispatch/`（Electron 桌面端 + 云端队列服务 + 执行器 + 测试 + `scripts/ai-bootstrap.js`；原桌面本地监控 `src/monitor/` 与 `readonly-monitor.js` 已全仓清理移除）
- iOS 子项目：`ios/AIFarmMonitor/`（纯云端 HTTPS 3 标签）；工具：`ios/tools/`
- 交接文档：`docs/handover/`；对外入口文档：根 `README.md`、`AGENTS.md`、`INSTALL_AI.md`、`QUICKSTART.md`、`docs/*.md`

## 3. Git 状态（`release/1.13.0`，基于 `main` @ `dedb76a`，2026-12-28）

- 发行目录：`AI-Farm`（独立于原始开发目录，原始项目与原始 Git 历史完整保留未改动）；本地仓库目录统一建议使用不带版本号的 **`AI-Farm`**，用户数据独立保存在 `%APPDATA%\AI 调度台\`，改目录不影响数据（PR #47）。
- 已合并：PR #1–#16、#18–#25、#27–#30、#33–#47（含 PR #33 奶蛙抠图版；PR #34 文档同步；PR #35 四项诚实门禁；PR #36 奶蛙悬浮窗；PR #37 高密度 UI；PR #38 修复 iOS 契约脚本 RFC6455 客户端帧掩码；PR #39 iPad 同 Wi-Fi 只读监看；PR #40 可配置分档任务路由；PR #41 四张边缘探头 WebP；PR #42 实时模型供应商面板、加密 Gemini Key 配置与档位联动；PR #43 Electron 单实例锁加固；PR #45 agy 只读直派与额度 delta；PR #46 云端升级预检与 Caddy MCP 路由；PR #47 目录与 README 版本同步）；PR #17 已 revert，#26 / #32 已关闭未合并；`v1.9.0` 标签为 `3a15c8c`，本次发布新建 `v1.13.0` 标签与 GitHub Release。
- 当前分支状态：`release/1.13.0`（基于 `origin/main` @ `dedb76a`，版本号已升至 `1.13.0`，`CHANGELOG.md` 已定版，待 PR 合入 `main` 并打 `v1.13.0` 标签建 Release）。

> **⚠️ 升级必读（已有云端部署）**：合入并升级前，已有部署**必须先**在 env 文件（如 `/etc/ai-farm/ai-farm.env`）中设置 `AI_FARM_DISPATCH_MODE=auto` 并配置 `AI_FARM_AUTO_DISPATCH_ALLOWLIST`（允许自动派发的创建者 `memberId` 白名单）；否则升级后默认进入 `observe` 模式，任务只记录路由判定而不派发，会导致**队列停摆**。**新部署默认保持 `observe` 不变**。
- 远程：`https://github.com/DannyHsu0317/AI-Farm.git`（公开仓库；协作走分支 + PR 复核合并，不直推 main）
- `.gitignore` 排除依赖、构建产物、运行数据、密钥证书、日志、个人助手记忆、旧备份

## 4. 当前运行状态

- 云端任务队列已部署（`deploy/deploy.sh`，systemd + Caddy，Bearer 令牌鉴权）；`deploy/proxy.sh` 为可选网络代理安装脚本；具体地址与凭据不写入文档。
- 桌面端 `1.10.0` 已于 2026-12-24 在 Windows 打包并覆盖安装验证，原有用户数据完整（已备份），含云端队列面板与执行器启停管理（PR #9）；2026-12-25 在 PR #14 将 Electron 升级至 44.13.3 / electron-builder ^26.18.0 后，已重新打包、覆盖安装并启动验证通过（含 PR #10 项目切换器、PR #11 赛马/批注 UI）；打包版执行器启动 `spawn ENOENT` 问题已由 PR #16 修复（运行时解压到 `resources/executor-runtime/`，`spawn` 事件后才报告 running）。执行器空闲退出问题已由 PR #7 修复并合并。
- 2026-12-31 验证基线（`feat/executor-real-handler-no-fake-done` PR #82 P0/P1 加固，基于 `main` @ `1bc6859`）：
  - `npm test`：**25 套 902 项 / 0 失败**（含 `TEXT_FALLBACK`/缺 `status` 拒绝、服务端默认禁 `echo`/`FAIL`/`TEXT_FALLBACK`、远端 `ALLOWED_REMOTE_MODES` 白名单、原子产物落盘失败显式抛错）；
  - `node ai_dispatch/scripts/verify-executor-live.js`：**11/11 通过**（零 mock 实调本机 `agy` 1.6.7 只读端到端 + 真实服务端 HTTP 400 拒 `echo` 负向实测）；
  - `ios/tools/check_swift.js`：**20 个纯云端 Swift 文件 / 64 个类型 / G1–G5 审计 56 类型 / 0 错误 / 0 警告**；
  - `ios/tools/api_contract_check.js`：纯云端 `--fixture` **38/0**（Windows 无 `swiftc` 显式 `SKIP`）；macOS CI 执行 `--fixture --require-swift-decode`；
  - 隐私扫描：0 命中。
- iOS 云构建：已于 `main` @ `8692694` 首跑成功（Run `52476359194`），本 PR 触发最新云构建产出纯云端 unsigned IPA（需经 Apple 签名或 Sideloadly 重签方可真机安装）。

## 5. 历史阶段验证记录（`feat/cloud-ready`，2026-12-23，当时测试数字）

> 以下数字为当时分支实测记录，当前测试基线见 §3 / §4（2026-12-25：单元 11 套 725 项，CDP regression 122 / responsive 17，`check_swift.js` 0 错误 0 警告）。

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
5. **自动执行**：平台适配器目前为配置级目录 + 既有手动/CLI/API 路径；新增 `agy` 只读直派（PR #45），但未新增真实外部平台自动控制；WorkBuddy 桌面/截图/脚本仍"未接入"；APNs 未实现。
> 2026-12-28 更新：`api_contract_check.js` 已达到 **44/44**；**v1.13.0** 已完成版本号切换、全量测试、打包与静默覆盖安装验证（数据 `6/1/9`、面板、奶蛙悬浮窗均已实测通过）。

## 7. 下一阶段待办（按优先级）

1. **iOS 云构建与真机**：核对 GitHub Actions `desktop-ci.yml` 运行记录；首次运行 `ios-build.yml` 并修复编译问题；配置 Apple Secrets、安装到大屏 iPhone 验证。
2. **真实模型与直派验证**：配置真实模型环境变量（含 Gemini Key）验证探针/调用/Token 限额/自动拆解链路，并在真实 `agy` 登录态下验证只读直派额度 delta。
3. **按真实平台接口逐步实现适配器**（先有 API 再接；无接口保持手动）；可选 Native Bridge 高危能力与 APNs。
4. 项目所有者确认 LICENSE、奶蛙素材授权、作者署名/appId 与 Git 历史处理方案（仓库已公开，相关事项仍待确认）。

## 8. 改代码前检查

- 改 Windows 核心前跑全量测试基线：`npm test` **24 套 869 项**、CDP regression **132** / responsive **17**（2026-12-29 实测，需 CDP 19230 与已安装依赖）、`check_swift.js` **20 文件 / 64 类型 / 0 错误 0 警告**、`api_contract_check.js --fixture` **19/19**。
- 改 Swift 前：`node ios/tools/check_swift.js`（0 错误 0 警告基线）；增删文件重跑 `gen-xcodeproj.js`；`api_contract_check.js --fixture` 自带隔离临时云端服务。
- 跑 regression/responsive 先启动开发实例 `npm start -- --remote-debugging-port=19230`；不要用真实数据目录做写入测试。
- 涉及删除/覆盖用户数据、公开仓库内容、push：必须先获用户同意。

## 9. 高危区（不要随意修改）

| 区域 | 原因 |
| --- | --- |
| `src/core/tasks.js` 状态机/白名单 | 桌面端核心契约；改坏会破坏大量测试 |
| `src/server/server.js` / `auth.js` / `oauth.js` | 云端队列鉴权、工作区隔离与 OAuth 2.1 `state` 8192 raw 回传 |
| `src/core/agents.js` 三态契约 | 桌面工作台与调度中心字段契约 |
| `src/core/models.js` `tool_calls` 不自动执行、`apiKeyEnv` 仅存变量名 | 安全边界 |
| `src/core/scheduler.js` 排除规则与 IPC 强制校验 | 防止绕过禁用/规则/并发/额度 |
| `src/preload.js` 白名单 | 渲染层唯一出口 |
| iOS `CloudConsoleModels.swift` / `ServerConfig.swift` / `Info.plist` | 纯云端 HTTPS 契约与标准严格 ATS（无本地网络例外） |
| `src/main.js` 单实例锁与奶蛙悬浮窗单例（PR #43） | 破坏会导致升级重复安装/双开与重复悬浮窗 |
| `src/core/executor-gemini.js` 加密 Key 与月度预算硬闸门（PR #42） | 密钥不落明文、超额不发起网络请求 |
| `src/core/agy-direct.js` 只读直派与额度 delta（PR #45） | 只允许只读 `agy -p`，额度缺失标 `UNMEASURED` |
| `src/core/member-registry.js` 唯一成员注册中心（PR #64） | 不可变 `memberId`、`legacyNames` 兼容与禁密钥入库边界 |
| `src/core/status-dict.js` 三维状态字典与根因遮罩（PR #65） | `config > connection > execution` 遮罩与 `FAIL > UNMEASURED > PASS` 诚实门禁 |
| `src/renderer/topbar-engine.js` 顶栏异常优先引擎（PR #66） | 本地/云端拆分信号、6s 防抖与优先级顺序 |
| `%APPDATA%\AI 调度台` 真实数据 | 含真实令牌/证书，绝不入库/删除 |

## 10. 接力入口（按顺序）

1. 读 `AGENTS.md` → `docs/AI_HANDOFF_GUIDE.md`
2. 读 `docs/handover/` 全部 10 份
3. `git status && git log -3` 核对状态
4. 抽查关键模块源码并跑基线测试
5. 向用户报告状态，等用户指定任务（未指定前不要擅自改代码/推送）

> 可直接复制给下一位 AI 的开场指令见 `NEXT_AI_PROMPT.md`。

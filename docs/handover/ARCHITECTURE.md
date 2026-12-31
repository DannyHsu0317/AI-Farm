# ARCHITECTURE · 架构说明

> 交接文件 · 与仓库实际代码核对（2026-12-29，纯云端 HTTPS 架构，桌面本地只读监控与 Tailscale 已全仓下线）

## 一、整体架构

```mermaid
flowchart LR
    subgraph Windows["Windows 桌面端与执行器"]
        UI["Electron 桌面端\nai_dispatch/src/main + renderer"]
        CORE["业务核心层\nsrc/core (config/members/tasks/results/logger/agents/models/cloud/bridge/mcp/ai)"]
        IPC["IPC 层\nsrc/ipc.js + src/preload.js (白名单)"]
        EXEC["轮询执行器\nsrc/executor/index.js"]
        DATA[("用户数据\n%APPDATA%\\AI 调度台\ndata/*.json + logs + projects + cloud-panel.json")]
    end
    subgraph Cloud["云端队列服务（默认 https://farm.dannyhsu.top）"]
        CADDY["Caddy TLS 终结\nLet's Encrypt HTTPS"]
        SRV["纯 Node HTTP 服务\nai_dispatch/src/server/server.js"]
        QDATA[("云端数据\nqueue / alerts / logs / screenshots")]
    end
    subgraph iPhone["iPhone（纯云端 HTTPS）"]
        APP["AIFarmMonitor.app\nSwiftUI（任务 / 画面 / 设置）"]
    end
    UI --> IPC --> CORE
    CORE --> DATA
    UI -- "HTTPS Bearer (经主进程 cloud.js)" --> CADDY
    EXEC -- "HTTPS Bearer 出站轮询领活" --> CADDY
    APP -- "HTTPS Bearer (/healthz /api/tasks /api/alerts /api/screenshots)" --> CADDY
    CADDY --> SRV --> QDATA
```

关键点：桌面端与 iOS App 全部通过标准公开 HTTPS 域名（默认 `https://farm.dannyhsu.top`）连接云端队列服务，彻底移除本地只读监控通道（`src/monitor/`、`readonly-monitor.js`）、自签名证书与 Tailscale 依赖。

## 二、Windows 桌面端结构（`ai_dispatch/`）

| 文件/目录 | 职责 |
| --- | --- |
| `main.js` | Electron 主进程：窗口/托盘/折叠小窗/心跳写入（`appMain.win` 等导出给 ipc.js） |
| `src/ipc.js` | 全部 ipcMain.handle（共 78 个通道）；`data:load` 是渲染层唯一数据入口；任务状态机、项目归档只读、项目级成员停用与依赖校验在 handler 层强制 |
| `src/preload.js` | `contextBridge.exposeInMainWorld('api', {...})` 白名单桥——渲染层唯一出海口 |
| `src/project.js` | 项目与任务持久化：`projects.json` 的 `currentProjectId`、项目字段 `archived/archivedAt/disabledMembers/lastTaskSeq/updatedAt`、项目级成员停用与归档状态维护 |
| `src/core/config.js` | 状态常量（TASK/AGENT_STATE/PERMISSION_SCOPE/STATUS_ZH）、成员标准化（normalize/denormalize/upgrade）、导入导出密钥清洗、原子写 JSON |
| `src/core/members.js` | 成员运行时（内存态 rt）、agentStateOf、memberView、WorkBuddy CLI 探测/执行（runCli）、classifyMember、客户端探测 |
| `src/core/tasks.js` | 任务模板/编号/白名单补丁/状态机/依赖检查/交接提示词；兼容 `annotationRounds` |
| `src/core/results.js` | 结果回收/审核流转/recordsByOwner |
| `src/core/logger.js` | 双写日志：history.json（事件流）+ logs/app-YYYYMMDD.log（运行日志） |
| `src/core/agents.js` | **统一 Agent Adapter**（schemaVersion=2）：buildAgentView / 三态状态 / permissionScope |
| `src/core/models.js` | **Model Provider 层**：注册表/探针/调用（OpenAI 兼容协议）/用量审计/档位与 Provider 校验 |
| `src/core/router.js` | 三档模型路由（cheap / main / review 与升级链、估算成本） |
| `src/core/scheduler.js` | 规则打分推荐与调度配置；排除停用/不适合/并发已满/额度超限；结合项目级成员停用 |
| `src/core/platforms.js` | 平台适配器目录（配置级扩展，只允许真实 `connectionType`） |
| `src/core/workspaces.js` / `templates.js` | 多成员工作区隔离、通用任务模板与冻结护栏 `GUARDRAIL_RULES` |
| `src/core/workflow.js` | 协作闭环：执行方式判定、交接上下文、派发台账 `dispatch-ledger.json`（按项目隔离） |
| `src/core/task-workdir.js` / `race.js` / `annotations.js` | 单任务独立工作目录、双模型赛马并排对比（不自动选胜）、逐段批注拆分与修订提示词 |
| `src/core/cloud.js` / `executor-manager.js` | 云端队列只读面板（令牌经 safeStorage 加密写入 userData/cloud-panel.json）与执行器子进程启停管理；PR #16 起 `resolveExecutorRuntime` 在打包版优先使用 `resources/executor-runtime`，校验运行目录与入口，`spawn` 事件后才置 `running`，失败标 `crashed` 不假报运行中 |
| `src/core/bridge.js` | Native Bridge：文件读写（assertWritable 白名单）/目录列举/启动客户端/systemInfo/客户端探测 |
| `src/core/mcp.js` | MCP 能力登记 |
| `src/core/ai.js` | 成员 CLI 派发封装（dispatchViaCli） |
| `src/core/net-guard.js` | URL / 域名 / 私网地址校验（Provider 与外部链接防护） |
| `src/renderer/` | pages.js（12 页渲染，含云端队列）/ app.js（状态与事件、项目切换器、赛马与批注弹窗）/ components.js（成员卡/标签）/ styles.css |
| `index.html` | 布局：标题栏 + 侧栏 12 分区（含项目文件夹切换器）+ 内容区 + 折叠小窗 + 通用弹窗 |
| `src/server/` | 云端任务队列 HTTP 服务（纯 Node，按成员 Bearer 令牌鉴权、多工作区、租约/释放、用量聚合） |
| `src/executor/` | Windows 轮询执行器（claim → start → heartbeat → result，默认走三档模型路由，未接线 GUI 通道如实报错） |

### 双端复核路径

Windows 队列清单只使用任务摘要，任务详情通过 `cloud:taskDetail` 按需读云端详情。preload 暴露单一白名单方法，IPC 沿用可信主窗校验，云端 API 负责工作区权限。桌面详情只返回界面需要的字段，并对已配置令牌脱敏。

iOS 的任务、画面、设置使用系统标签栏。两端复核都使用既有 `POST /api/tasks/:id/verify`，执行器提交 `done_unverified` 后由授权人员复核，服务器维护 `verified` 或退回 `pending` 的状态流转。

## 三、云端队列服务（`ai_dispatch/src/server/`）

> 注：原桌面本地只读监控服务（`src/monitor/`、`readonly-monitor.js`、自签名证书脚本）已全仓移除，全部远端观测与派活收敛至云端队列服务。

| 文件 | 职责 |
| --- | --- |
| `server.js` | `createCloudServer()`：HTTPS 背后（Caddy 反代）的纯 Node HTTP 服务；`/healthz`、`/api/tasks*`、`/api/alerts*`、`/api/screenshots*`、`/api/usage`、`/api/dispatch*`、`/mcp`、`/oauth/*` |
| `auth.js` | 按成员签发的 Bearer 令牌鉴权（SHA-256 + `timingSafeEqual`）、不可变 `memberId` 与工作区隔离 |
| `queue.js` / `router.js` / `watchdog.js` | 队列持久化（原子写 0600）、Router/Worker 路由、租约/重试与 Watchdog 守卫告警 |
| `screen-monitor.js` | 执行器 JPEG 画面接收（≤500KB，每节点保留 20 张）、卡死与待确认检测、按工作区只读查看 |
| `oauth.js` / `mcp.js` | OAuth 2.1（PKCE S256、8192 raw state、RFC 8707/8252）与 MCP Streamable HTTP 桥 |

## 四、iOS SwiftUI 项目（`ios/AIFarmMonitor/`）

```
AIFarmMonitor/
├── AIFarmMonitorApp.swift      入口（前台刷新 / 后台暂停与隐私遮罩 / aifarm:// 深链）
├── App/   FarmStore(全局云端状态) RootView(3标签: 任务/画面/设置) Theme(明暗语义色) Components(卡片/奶蛙形象)
├── Models/ CloudConsoleModels.swift(含 ErrorBody) ScreenMonitorModels.swift FarmLiveActivityAttributes.swift
├── Services/ APIError.swift CloudConsoleClient.swift(HTTPS+Bearer) ServerConfig.swift(默认 https://farm.dannyhsu.top + Keychain 令牌) Formatters.swift LocalAlertNotifier.swift LiveActivityManager.swift
├── Views/  ConsoleView CloudTaskDetailView CreateTaskSheet ScreenMonitorView SettingsView(含 SetupView/SettingsTabView) FarmLiveActivityWidget
└── Resources/ Info.plist（标准严格 ATS，无 NSAllowsLocalNetworking / 本地网络权限）+ Assets.xcassets
Config/*.xcconfig               Bundle ID com.aifarm.monitor / iOS 16 / Swift 5
tools/  gen-xcodeproj.js(生成pbxproj) check_swift.js(静态自检 + G1–G5) build_assets.py api_contract_check.js(云端契约校验)
```

## 五、Agent Adapter（`src/core/agents.js`）

- `buildAgentView(name, member, opts)` → 统一结构：
  标识（agentId/displayName/type/role）+ 能力（capabilities/availableTools/supportedTaskTypes）
  + **三态状态**（connectionStatus/modelStatus/executionEnvironmentStatus）
  + 运行态（currentTask/heartbeatAt/lastError/lastCompletedTask）
  + usageStatistics（来自任务记录）+ permissionScope + schemaVersion=2。
- 消费方：桌面工作台（`data:load.adapters`）与规则调度中心。

## 六、Model Provider（`src/core/models.js`）

- 注册表：`config/models.default.json`（glm/deepseek/openai/gemini，OpenAI 兼容端点，
  `apiKeyEnv` 只存环境变量名）。用户数据 `models.json` 可覆盖。
- `probeProvider`：无密钥→"未配置密钥"（不发请求）；网络/鉴权/限流分别映射中文状态。
- `callModel`：messages/tools(仅声明 function-calling 的 provider 透传)/temperature/maxTokens；
  重试按 provider.retry；**tool_calls 原样上报，不自动执行**。
- 用量：`data/model-usage.json`（JSON 行：ts/providerId/model/ok/latency/tokens/error）。
- IPC：`models:list/probe/call/save/usage`；UI：桌面端"模型服务"页。

## 七、任务调度机制

- 状态机（`src/core/tasks.js`）：
  空闲→等待交接→运行中→已完成/失败；等待人工确认→已完成/失败；
  任意未完成态→已取消；已取消→等待交接/运行中（可重派）。
- 写入唯一入口 `applyPatch`（PATCHABLE 白名单 + status 中文归一 + finishedAt 自动维护）。
- 派发路径：`handoff:prompt`（生成提示词→落盘交接记录）→ `handoff:mark`（置等待交接）
  或 `member:dispatch`（CLI 官方派发，未授权则如实失败）；
- 串行拆解继承父任务工作区和输入。交接上下文筛选显式依赖，只携带本工作区或共享工作区已审核成果的引用与摘要。新回收的结果文件引用记录在派发台账中，旧条目可以缺少该字段。
  三处入口都强制 `dependenciesReady` 与 `canTransition` 校验。
- 交接闭环：导入结果（`result:import`，可写输出目录+authRecord）→ `result:review`（已确认/退回）。
- 双模型赛马：`models:race` 并行调用最多 2 个候选并排展示；`task:raceSelect` 仅在人工点选后写入胜者结果，进入「等待人工确认」并记录 `raceHistory` 与台账；系统绝不自动选胜。
- 逐段批注：`task:annotateReturn` 将上轮结果按段拆分并记录「同意/质疑/改写要求」批注；任务在「等待人工确认」且有台账待审核时退回「等待交接」，否则保存批注并生成修订提示词；`annotationRounds` 保留最近 20 轮。
- 多项目隔离：`currentProjectId` 决定当前项目；任务、运行态、事件、workflow 台账按项目隔离；归档项目只读（拒绝全部写操作），项目级 `disabledMembers` 在创建/改派/转交/派发/调度中心强制校验。

## 八、数据与文件存储（"数据库"=JSON 文件 + 原子写）

```
%APPDATA%\AI 调度台\
├── data\
│   ├── members.json        成员扁平配置（连接方式/能力/规则；env 只存变量名）
│   ├── projects.json       项目 + 任务记录（含 currentProjectId、archived/archivedAt、disabledMembers、lastTaskSeq、updatedAt；任务含 raceHistory、annotationRounds 等字段）
│   ├── history.json        事件流（logger.record 双写源之一）
│   ├── mcp.json            MCP 能力登记
│   └── model-usage.json    模型调用/用量（JSON 行）
├── logs\app-YYYYMMDD.log   运行日志（与 history.json 双写）
├── projects\<项目>\        01_原件_只读 / 02_输出_可写 / 03_交接记录 / 04_待确认
├── backups\                完整备份
├── cloud-panel.json        云端队列面板配置（safeStorage 加密的管理员/执行器令牌；mode 0600）
├── dispatch-ledger.json    协作闭环派发台账（按项目隔离）
├── models.json             用户模型服务商配置（可覆盖默认；只存环境变量名）
├── scheduler.json          调度中心配置
├── scheduling-plan.md      调度方案
└── platforms.json          用户级平台适配器扩展（可选）
```

> 注：`dispatch-ledger.json`、`platforms.json`、`models.json`、`scheduler.json`、`scheduling-plan.md`、`cloud-panel.json` 位于用户数据根目录（与 `data/` 同级）。

## 九、Native Bridge（`src/core/bridge.js`）——能力边界

已实现：文件读写（仅项目白名单目录，assertWritable 拒绝原件目录与穿越）、目录列举、
launchClient（启动成员客户端）、systemInfo（系统/Node/Electron 信息）、detectClients（探测本机已装客户端）。
**未实现**：桌面状态/窗口列表/前台窗口/任务栏/托盘/截图/PowerShell·Python 脚本执行/服务管理。
工作台对应按钮均已标注"未接入"。

## 十、权限控制

- 桌面端：`PERMISSION_SCOPE`（READ/ANALYZE/EXECUTE/APPROVE）由 permission 推导；
  `models:call` 等审计日志（logger.record ACTION/WARN）。
- 监控端：Bearer 令牌 + 只读（无写路由）+ 文件预览白名单 + 失败限流。
- iOS 端：无控制入口（UI 层），只读真正由服务端强制。
- 渲染层：preload 白名单，无 Node 能力泄漏。

## 十一、v1.9.0 增量架构（动态 Agent / 调度 / 平台 / 安装引导）

- `src/core/config.js`：`normalizeMember / denormalizeMember / upgradeMembers` 新增 `providerId / platform / specialties / taskTypes / schedulingPriority / maxConcurrency / costLimit`；成员删除用墓碑（`_deleted`）记录，默认配置不再补回被删默认成员；导出 `looksLikeSecret` 供 Provider 校验。
- `src/core/scheduler.js` + `config/scheduler.default.json`：调度配置（`coordinator / parallelLimit / autoRecommend`）存用户目录 `scheduler.json`；`recommend(ms, task, ctx)` 返回 `{name, eligible, score, reasons, hits, active, maxConcurrency}`；排除停用/命中不适合规则/并发已满/月度 Token 超限/并行上限满。
- `src/core/platforms.js` + `config/platforms.default.json`：平台适配器目录，支持用户级 `platforms.json` 合并；只允许已实现 `connectionType`（openai-compatible-api / workbuddy-cli / local-client / web-manual / manual），未知协议拒绝。
- `src/core/models.js`：用户可自定义 Provider 增删改（`models:save`），被 Agent 引用时拒绝删除；`models:call` 应用成员 `costLimit`（月度 Token 上限拦截、单次 `maxTokens` 截断）；用量汇总 `byMember / monthlyTokensByMember`。
- `src/core/members.js`：`assignmentRuleHit` 服务端强制校验（创建/拆解/转交/派发）；`renameRuntime / clearRuntime`；`memberView` 输出 `providerId / enabled` 等。
- `src/core/agents.js`：Adapter 视图新增 `platform / specialties / taskTypes / schedulingPriority / maxConcurrency / costLimit / providerId`。
- `src/ipc.js` / `src/preload.js`：新增 `member:create/update/delete/pickAvatar`、`models:save`（扩展）、`scheduler:get/save/recommend`、`task:split/transfer/retry`、`project:aggregate`、`platforms:list/add`。
- `scripts/ai-bootstrap.js`：`check` 环境检查、`template` 生成问答模板、`init` 生成用户配置（成员/服务商/调度/`scheduling-plan.md`），不写密钥、默认拒绝覆盖、`--force` 自动备份。
- 渲染层：成员页新增/编辑/删除/启停与头像选择；模型服务页自定义 Provider 增删改；设置页调度中心；派发区智能分配/新建任务/拆解/转交/重试/汇总项目结果。
- 用户数据目录新增文件：`data/members.json`（含墓碑文件）、`models.json`、`scheduler.json`、`scheduling-plan.md`、可选 `platforms.json`。

## 十二、v1.10.0 增量架构（PR #9–#16，2026-12-24/25）

- **云端队列面板与执行器管理（PR #9）**：`src/core/cloud.js`（`safeStorage` 加密令牌写入 `cloud-panel.json`，只读查询 `/healthz`、`/api/tasks`、`/api/usage`，错误如实展示，令牌不出现在 IPC 返回值或日志）与 `src/core/executor-manager.js`（`ELECTRON_RUN_AS_NODE=1` 启动执行器、令牌仅经环境变量注入、防重入、崩溃标 `crashed` 不自动重启、退出优雅停止）；侧栏新增「云端队列」页。PR #16 起打包版执行器改由 `resolveExecutorRuntime` 解析 `resources/executor-runtime/` 真实目录并在 `spawn` 事件后才标记 `running`（见下）。
- **多项目文件夹切换器（PR #10）**：`project.js` 持久化 `currentProjectId` 与项目字段 `archived / archivedAt / disabledMembers / lastTaskSeq / updatedAt`；`project:rename / archive / setMemberEnabled` 等 IPC；归档项目 `assertProjectWritable` 拒绝写操作；任务、运行态、成员统计、历史事件、workflow 台账按项目隔离；`disabledMembers` 在创建/改派/转交/派发/调度中心强制校验。
- **双模型赛马与段落批注 UI（PR #11）**：赛马侧 `models:race` 并行对比最多 2 个候选、`task:raceSelect` 人工选胜写入结果并记录 `raceHistory`；`task:annotateReturn` 逐段批注（同意/质疑/改写要求）持久化 `annotationRounds`（最近 20 轮）并在有待审核台账时退回「等待交接」；`annotations.js` 新增 `KIND_LABELS / normalizeKind`。
- **iOS 监控优化（PR #12）**：`Info.plist` 仅保留 `NSAllowsLocalNetworking`（移除 `NSAllowsArbitraryLoads`），默认强制 HTTPS/WSS；`ServerConfig.swift` 旧明文令牌迁移 Keychain 并清除 UserDefaults、本地/局域网主机白名单、`normalizeBaseURL` 与 `validateExternalWebURL` 校验；`AIFarmMonitorApp.swift` 非活跃状态隐私遮罩；`FarmStore.swift` 令牌缺失提示。
- **依赖升级（PR #14）**：`electron` 44.13.3、`electron-builder` ^26.18.0（Node ≥ 22.12）；仅依赖清单与锁文件变更，2026-12-25 已在该依赖组合下重新打包、覆盖安装并启动验证通过。
- **文档状态同步（PR #15）**：2026-12-25 仅改 `.md`，补记项目文件夹切换器、赛马/批注 UI、iOS 安全优化与 Electron 升级（`electron` 44.13.3 / `electron-builder` ^26.18.0），并把部署/代理描述改为通用说法（不记录服务器地址与凭据）。
- **打包版执行器运行时修复（PR #16）**：`package.json` 的 `build.extraResources` 新增 `src/executor`、`src/core`、`src/paths.js`、`config/models.default.json` → `executor-runtime/...`（打包版落到 `resources/executor-runtime/`）；`src/core/executor-manager.js` 新增 `resolveExecutorRuntime`（优先 `resourcesPath/executor-runtime`，开发版回退 `appDir`，启动前校验运行目录与 `src/executor/index.js` 存在），ENOENT 报错含 `cwd` 并直接标 `crashed` 不自动重启；子进程触发 `spawn` 事件后才置 `state='running'` 并记录启动日志，`getStatus().running` 仅在 `running` 时为 true；`src/ipc.js` 传入 `resourcesPath`；`ipc-contract.test.js` 新增 3 项断言（64→67）。

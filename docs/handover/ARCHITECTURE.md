# ARCHITECTURE · 架构说明

> 交接文件 · 与仓库实际代码核对（2026-12-22）

## 一、整体架构

```mermaid
flowchart LR
    subgraph Windows["Windows 主机（执行中心）"]
        UI["Electron 桌面端\nai_dispatch/src/main + renderer"]
        CORE["业务核心层\nsrc/core (config/members/tasks/results/logger/agents/models/bridge/mcp/ai)"]
        IPC["IPC 层\nsrc/ipc.js + src/preload.js (白名单)"]
        MON["只读监控服务\nsrc/monitor/server.js (HTTPS/WSS :8443)"]
        STORE["只读数据层\nsrc/monitor/store.js"]
        DATA[("用户数据\n%APPDATA%\\AI 调度台\ndata/*.json + logs + projects + monitor")]
        HB["心跳\nmonitor-heartbeat.json (5s)"]
    end
    subgraph iPhone["iPhone（同一 Tailscale 内网）"]
        APP["AIFarmMonitor.app\nSwiftUI 只读"]
    end
    UI --> IPC --> CORE
    CORE --> DATA
    UI --> HB
    MON --> STORE --> DATA
    APP -- "REST GET /api/v1/monitor/*" --> MON
    APP -- "WSS /ws/monitor (hello+snapshot+事件)" --> MON
    MON -. "只读：非 GET 405 / 白名单预览" .-> DATA
```

关键点：**监控服务不经过 Electron**，直接读用户数据文件（与桌面端共享同一份事实）；
桌面端通过心跳文件声明"自己在运行"，监控服务据此判定调度状态。

## 二、Windows 桌面端结构（`ai_dispatch/`）

| 文件/目录 | 职责 |
| --- | --- |
| `main.js` | Electron 主进程：窗口/托盘/折叠小窗/心跳写入（`appMain.win` 等导出给 ipc.js） |
| `src/ipc.js` | 全部 ipcMain.handle（40+ handler）；`data:load` 是渲染层唯一数据入口；任务状态机与依赖校验在 handler 层强制 |
| `src/preload.js` | `contextBridge.exposeInMainWorld('api', {...})` 白名单桥——渲染层唯一出海口 |
| `src/core/config.js` | 状态常量（TASK/AGENT_STATE/PERMISSION_SCOPE/STATUS_ZH）、成员标准化（normalize/denormalize/upgrade）、导入导出密钥清洗、原子写 JSON |
| `src/core/members.js` | 成员运行时（内存态 rt）、agentStateOf、memberView、WorkBuddy CLI 探测/执行（runCli）、classifyMember、客户端探测 |
| `src/core/tasks.js` | 任务模板/编号/白名单补丁/状态机/依赖检查/交接提示词 |
| `src/core/results.js` | 结果回收/审核流转/recordsByOwner |
| `src/core/logger.js` | 双写日志：history.json（事件流）+ logs/app-YYYYMMDD.log（运行日志） |
| `src/core/agents.js` | **统一 Agent Adapter**（schemaVersion=2）：buildAgentView / 三态状态 / permissionScope |
| `src/core/models.js` | **Model Provider 层**：注册表/探针/调用（OpenAI 兼容协议）/用量审计 |
| `src/core/bridge.js` | Native Bridge：文件读写（assertWritable 白名单）/目录列举/启动客户端/systemInfo/客户端探测 |
| `src/core/mcp.js` | MCP 能力登记 |
| `src/core/ai.js` | 成员 CLI 派发封装（dispatchViaCli） |
| `src/renderer/` | pages.js（11 页渲染）/ app.js（状态与事件）/ components.js（成员卡/标签）/ styles.css |
| `index.html` | 布局：标题栏 + 侧栏 11 分区 + 内容区 + 折叠小窗 + 通用弹窗 |

## 三、Windows 后台服务（`ai_dispatch/src/monitor/`）

| 文件 | 职责 |
| --- | --- |
| `server.js` | createMonitorServer()（可被测试直接调用）；HTTPS/WSS；Bearer 鉴权（常量时间比较）+ 限流；只读强制；v1 路由；WS 会话管理（1s 轮询指纹 → 增量广播） |
| `store.js` | MonitorStore：_readCore（缓存）+ overview/agents/adapters/agentById/tasks/taskDetail/logs/history/system/results/filePreview；心跳文件与进程双检测 |
| `ws.js` | RFC6455 帧编解码（encodeFrame/decodeFrames），无第三方依赖 |
| `config.js` | 令牌生成/加载（48 hex）、TLS 加载（缺证书 NO_CERT 拒绝启动）、bind 解析（127.0.0.1/Tailscale/LAN） |
| `heartbeat.js` | 心跳文件写入器（供 main.js 集成） |

REST 端点：`/api/monitor/*`（旧）与 `/api/v1/monitor/*`（版本化，响应带
apiVersion/schemaVersion/featureFlags）——同实现双路径。
WS 协议：连接即鉴权 → `hello`（版本协商）→ `snapshot` 全量 → `event`（overview/agent/task/log/system）
增量 → `heartbeat`；客户端可发 `ping`（→pong）与 `resync`（→重发 hello+snapshot）。

## 四、iOS SwiftUI 项目（`ios/AIFarmMonitor/`）

```
AIFarmMonitor/
├── AIFarmMonitorApp.swift      入口（前台恢复/后台断开）
├── App/   FarmStore(全局状态) RootView(6页+自定义TabBar) Theme(明暗语义色) Components(卡片/头像/奶蛙形象)
├── Models/Models.swift         全部 Codable（与监控 API 一一对应，兼容旧字段）
├── Services/ APIClient(REST+getV1) WebSocketClient(重连/心跳/看门狗) ServerConfig(Keychain) Formatters
├── Views/  Overview Agents(+Detail) Tasks(+Detail) Logs Results FilePreview System Settings
└── Resources/ Info.plist + Assets.xcassets(奶蛙 AppIcon/头像/状态)
Config/*.xcconfig               Bundle ID com.aifarm.monitor / iOS 16 / Swift 5
tools/  gen-xcodeproj.js(生成pbxproj) check_swift.js(静态自检) build_assets.py api_contract_check.js
```

## 五、Agent Adapter（`src/core/agents.js`）

- `buildAgentView(name, member, opts)` → 统一结构：
  标识（agentId/displayName/type/role）+ 能力（capabilities/availableTools/supportedTaskTypes）
  + **三态状态**（connectionStatus/modelStatus/executionEnvironmentStatus）
  + 运行态（currentTask/heartbeatAt/lastError/lastCompletedTask）
  + usageStatistics（来自任务记录）+ permissionScope + schemaVersion=2。
- 消费方：桌面工作台（`data:load.adapters`）、监控 API（`/api/v1/monitor/agents*`）、iOS。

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
  三处入口都强制 `dependenciesReady` 与 `canTransition` 校验。
- 交接闭环：导入结果（`result:import`，可写输出目录+authRecord）→ `result:review`（已确认/退回）。

## 八、数据与文件存储（"数据库"=JSON 文件 + 原子写）

```
%APPDATA%\AI 调度台\
├── data\
│   ├── members.json        成员扁平配置（连接方式/能力/规则；env 只存变量名）
│   ├── projects.json       项目 + 任务记录（任务字段见 tasks.taskTemplate）
│   ├── history.json        事件流（logger.record 双写源之一）
│   ├── mcp.json            MCP 能力登记
│   └── model-usage.json    模型调用/用量（JSON 行）
├── logs\app-YYYYMMDD.log   运行日志（与 history.json 双写）
├── monitor\config.json     监控令牌与 TLS 配置（**敏感**）
├── monitor\certs\          server.crt/key/cer（**敏感**）
├── monitor\access.log      访问日志（token 已清洗）
├── projects\<项目>\        01_原件_只读 / 02_输出_可写 / 03_交接记录 / 04_待确认
└── backups\                完整备份
```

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

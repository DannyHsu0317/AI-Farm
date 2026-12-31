# DEVELOPMENT_LOG · 完整开发日志

> 交接文件 · 依据 git 历史（commit `1cbf1bc`）与当日开发记录整理
> 每个阶段的文件清单均已与仓库实际路径核对

---

## 2026-12-31 · 执行器真执行切换与防假完成门禁（`feat/executor-real-handler-no-fake-done`，基于 `main` @ `1bc6859`）

- **问题根因**：
  1. `src/executor/handlers.js` 误调用不存在的 `agyDirectMod.runAgyDirect`（真实导出为 `runAgyDirectTask`）；
  2. `buildTaskMessages` 未读取 iOS/MCP 投递的 `payload.description` / `task.description`；
  3. `src/core/models.js` 的 `postJson` 不支持 HTTPS 代理 `CONNECT` 隧道，且错误文本未脱敏 API Key；
  4. 远端队列允许配置/保存/启动 `echo` 回显处理器，`done_unverified` 上报前缺少产出非空与防假完成校验。
- **改动文件**：`src/core/{agy-direct,models,cloud,executor-manager}.js`、`src/executor/{config,handlers,executor,index}.js`、`src/ipc.js`、`src/renderer/pages.js`、`tests/{agy-direct,executor,ipc-contract}.test.js`、`scripts/verify-executor-live.js`、`ai_dispatch/docs/CHANGELOG.md`、`docs/handover/{HANDOVER,DEVELOPMENT_LOG}.md`。
- **验证结果**：25 套 `npm test` **902/0**；真实 `agy.exe` 1.6.7 端到端脚本 `verify-executor-live.js` **11/11**（`conversationId=128e2141-a3c5-4afd-b00d-4cf7fe2a3fba`、`contentSha256=aa6b90c3a00bcf491a85c8c779ca8accd0834ef27ba6d452081adfa9bd6d0a9b`、`totalTokens=15182`，含真实服务端默认 HTTP 400 拒 `echo`）；`check_swift.js` **0/0**；`api_contract_check.js --fixture` **38/0**；隐私扫描 **0 命中**。
- **PR #82 P0/P1 加固（独立提交）**：关闭 `TEXT_FALLBACK` / 缺 `status` 假完成漏洞（`agy-direct.js` + `handlers.js`），服务端 `queue.js` / `server.js` 默认禁收 `echo`/`FAIL`/`TEXT_FALLBACK`，`executor.js` 增加远端 `ALLOWED_REMOTE_MODES` 白名单与 `executed=true` 校验，`config.js` / `cloud.js` 委托 `netGuard.isLoopbackHost`，`writeExecutionArtifacts` 原子落盘且失败显式告警抛错。
- **待复核与未验项**：PR #82 与 PR #83（`feature/simplify-desktop-ios`）均待 **Gemini 复审**与用户批准合并；未带真实 Ark/Gemini API Key 做线上实时调用；未部署 VPS、未重新打包 Windows NSIS 安装包。

---

## v1.6.0（2026-12-22，交接起点之前的原始版本）

**主题：新增第 6 名成员 Meta Muse（外部 AI Agent）**

- 成员配置新字段：`id / capabilities / suitableFor / notSuitableFor`，
  `config.js` 的 `normalizeMember / denormalizeMember / upgradeMembers` 全链路兼容旧配置。
- 展示状态 `AGENT_STATE`（未连接/在线/执行中/等待授权/执行失败/异常）+ `agentStateOf()`：
  按事实推导，绝不伪造在线。Meta Muse 无公开 API，恒为"未连接"。
- 任务记录新字段：`assignedAt / finishedAt / failReason / authRecord`。
- 分配规则（适合/不适合 + 新建任务拦截）、网页入口（仅 https）。
- 文件：`src/core/{config,members,tasks}.js`、`src/ipc.js`、`src/preload.js`、
  `src/main.js`（折叠窗）、`src/renderer/{app,components,pages,styles}.*`、
  `config/members.default.json`、`assets/naiwa/members/meta_muse.png`。
- 测试基线：单元 112 + 集成 70 + 视觉 17 = 199。

## v1.7.0（2026-12-22）

**主题：只读监控服务 + iOS 原生端骨架**

**为什么做**：任务书要求"Windows 执行、iPhone 只读监督"。选择在现有 Electron 项目内
新增独立监控服务（而不是把 Electron 暴露到网络），是因为：a) 不依赖 Electron 就能跑
（Node 单进程，可开机自启）；b) 从进程层面保证只读（服务代码里根本没有写接口）；
c) 用户数据目录只读访问，避免与桌面端写锁冲突。

**新增模块与文件**：
- `src/monitor/config.js` —— 监控配置（令牌自动生成、TLS 加载、bind 解析）
- `src/monitor/ws.js` —— 手写 RFC6455 帧（encode/decode），不引第三方库
- `src/monitor/store.js` —— 只读数据访问层：复用 `src/core` 的语义读成员/项目/历史，
  生成 overview/agents/tasks/logs/history/results/system 视图；数据新鲜度四态判定
- `src/monitor/server.js` —— HTTPS/WSS 服务：Bearer 令牌（常量时间比较）、失败限流、
  只读强制（非 GET 405）、文件预览（白名单目录 + realpath 防穿越）
- `src/monitor/heartbeat.js` —— 供 Electron 主进程写心跳文件（5s）
- `scripts/monitor-cert.js` —— 自签名证书（SAN 含 Tailscale/LAN IP/主机名），缺证书拒绝启动
- `scripts/monitor-autostart.ps1` —— 开机自启（startup 模式 VBS / task 模式计划任务）
- `start-monitor.bat` —— 免安装启动（自动找 Node）
- `main.js / ipc.js` —— 集成心跳写入（启动写、5s 刷、退出清理）
- **iOS 工程** `ios/AIFarmMonitor/`：SwiftUI 19 文件（6 页面 + 详情 + 预览 + 设置）、
  Assets.xcassets（AppIcon/头像/状态形象）、Info.plist、Config/*.xcconfig、
  ExportOptions-*.plist、README.md；`ios/tools/` 三个工具
  （`gen-xcodeproj.js` 手写 pbxproj 生成器、`build_assets.py` 资源生成、`check_swift.js` 静态自检）
- `package.json` —— 打包清单加入 monitor 相关文件；`extraResources: monitor-src/`

**技术决策**：iOS 端不做证书绕过（依赖系统安装并信任 server.cer）；
监控 TLS 缺证书直接拒绝启动，绝不回退明文。

**测试**：新增 `tests/monitor.test.js` 117 项（真实 HTTP/HTTPS/WS）；iOS 契约校验 35 项。

**遗留**：iOS 未编译（无 Xcode）；自启脚本 task 模式未实测。

## v1.8.0（2026-12-22，AI Farm 2.0，历史版本）

**主题：统一 Agent Adapter · 六个成员工作台 · 模型服务层 · 版本化 API**

### 阶段 1 项目审查
- 新增 `ai_dispatch/docs/18_AI Farm 2.0 项目审查报告与实施计划.md`。
- **修正**：该文档对 GPT 的接入描述（"官方接口，有 url+model"）与实际默认配置不符——
  实际上 6 名成员默认全部 `mode=manual`、无任何 API 配置。以本交接 AGENT_GUIDE 为准。

### 阶段 2 统一数据架构
- **新增 `src/core/agents.js`**：统一 Agent Adapter（schemaVersion=2）。
  设计原因：三种状态不能合并成一个"在线"——模型服务可用性、平台连接、执行环境
  各自独立判定（`modelStatusOf / connectionTypeOf / executionEnvironmentStatusOf`），
  权限范围 `permissionScopeOf` 由 permission（只读/可编辑/管理员）推导出
  READ/ANALYZE/EXECUTE/APPROVE。
- `src/core/config.js`：TASK 增加 `CANCELLED`；新增 `PERMISSION_SCOPE`。
- `src/core/tasks.js`：`taskType / parentTaskId / dependsOn` 进 PATCHABLE 白名单；
  `dependenciesReady()` 依赖检查；取消状态流转规则。
- `src/ipc.js`：`task:update` 服务端强制状态机校验；`handoff:mark` / `member:dispatch`
  派发前强制依赖检查——**放在服务端而不是 UI，是防止渲染层绕过**。

### 阶段 3 六个成员工作台
- `src/renderer/pages.js`：`renderWorkbench()`（14 类信息区块）+ `WB_BUTTONS` 按钮表
  （`kind:'real'` 真实功能 / `kind:'na'` 未接入 + 原因文案）；`renderModels()`。
- `src/renderer/app.js`：工作台动作（智能分配/并行管理/协作关系/返工/报告生成/
  决策记录/授权记录/跟进/轨迹/成员切换）+ 模型页交互；`DATA.adapters`。
- `index.html`：导航新增两页；`styles.css`：`.btn.na` + `.nabadge`（灰色虚线 + 未接入徽标）。
- 设计原因：任务书禁止"装饰性假按钮"——所有未实现能力必须可见、可点击、如实说明原因。

### 阶段 4 版本化监控 API
- `src/monitor/server.js`：`/api/v1/monitor/*` 路由（复用旧实现，响应注入
  `apiVersion/schemaVersion/featureFlags`）；`agents/{id}` 与 `agents/{id}/capabilities`；
  WS hello 附版本信息；旧路径保持兼容（不注入版本字段）。
- `src/monitor/store.js`：`adapters()` / `agentById()`（引用 `src/core/agents.js`，
  安装包内 `resources/monitor-src/core/` 同步包含）。
- `tests/monitor.test.js`：新增第 14 节 14 项。

### 阶段 5 iOS 同步升级
- `ios/AIFarmMonitor/Models/Models.swift`：`AgentAdapter / UsageStatistics /
  CapabilitiesResponse / FeatureFlags`；`Agent` 增加三态字段；`FarmTask` 增加
  taskType/parentTaskId/dependsOn；`TaskCounts` 自定义解码兼容两种统计命名
  （summarize 原始命名 vs overview 归一化命名——这是踩坑点）。
- `Services/APIClient.swift`：`getV1`（`/api/v1/monitor` 前缀）+ `agentDetailV1 / capabilities`。
- `App/FarmStore.swift`：hello 解析 schemaVersion/featureFlags。
- `Views/*`：三态状态展示、已取消状态、成员详情权限范围、任务详情父子/依赖行。
- `ios/tools/gen-xcodeproj.js` 重新生成 pbxproj；`check_swift.js` 0 错误；
  `api_contract_check.js` 扩到 44 项（v1 + hello 协商 + 旧路径兼容断言）。

### 阶段 6 模型服务层
- **新增 `src/core/models.js` + `config/models.default.json`**：
  Provider 注册表（glm/deepseek/openai/gemini 官方地址，`apiKeyEnv` 只存环境变量名）；
  `probeProvider`（无密钥→"未配置密钥"，不发网络请求；401/403→"密钥无效"）；
  `callModel`（超时/重试/OpenAI 兼容协议）；用量审计 `data/model-usage.json`；
  **Function Calling 只透传 tools、只上报 tool_calls，绝不自动执行**——
  执行权归调度中心/人工，这是安全边界。
- `src/ipc.js`：`models:list/probe/call/save/usage`；`agents:adapter`。
- `src/preload.js`：对应 6 个白名单方法。
- 设计原因：模型可切换（业务不写死模型名）；GLM 是开发辅助模型不是第 7 个 Agent；
  密钥只存环境变量名与既有成员配置（env 字段）约定一致。

### 阶段 7 双端联调（真实环境实测）
- 安装版 1.8.0 启动 → 心跳文件 → 监控服务 →
  `https://<TAILSCALE_IP>:8443` v1 REST 200（farm=ok / dispatch.running=true / stale=false）；
  WSS 握手 101 → hello（schemaVersion=2）→ snapshot。

### 阶段 8 打包交付
- 版本 1.8.0；electron-builder 重新打包；静默安装并核验 asar；
  归档 zip、配置备份 v1.8.0、docs/17、CHANGELOG/README.txt/DELIVERY/tests/README 更新。
- 踩坑记录：NSIS 升级需先退应用（自启会锁 exe/asar 导致覆盖跳过）；
  旧卸载注册表项损坏会 exit=2；PowerShell 5.1 中文 .ps1 需 UTF-8 BOM、VBS 需 Unicode 编码；
  回归测试基线断言改为相对比较，避免测试残留数据互相污染。

## 测试结果（v1.8.0 时期基线，全部实测通过）

| 套件 | 数量 |
| --- | --- |
| core.test.js | 182（v1.9.0 更新；v1.8.0 为 143） |
| regression.test.js（CDP 集成，28 组） | 117（v1.9.0 更新；v1.8.0 为 99） |
| responsive.test.js | 17 |
| monitor.test.js（含 v1 API） | 131 |
| ios/tools/api_contract_check.js（契约） | 44（需监控服务运行，v1.9.0 本轮未重跑） |
| ios/tools/check_swift.js（静态自检） | 0 错误 0 警告 |

## v1.9.0（2026-12-22，开源交付准备与开放式多 AI 平台增量）

**主题：动态 Agent · 自定义模型服务商 · 智能调度中心 · 平台适配器目录 · AI 自主安装 · 隐私脱敏 · 交付文档**

**为什么做**：项目从个人专用六成员调度台升级为任何用户可自行安装、配置、扩展的开源协作平台；先完成 GitHub 交付准备，保留现有桌面端/iOS/奶蛙视觉与任务、成员、结果、历史功能，不做推倒重写。

**主要改动**：
- 动态 Agent：`config.js` 新增 `providerId / specialties / taskTypes / platform / schedulingPriority / maxConcurrency / costLimit` 标准化与删除墓碑 `_deleted`；`project.js` 持久化墓碑；`ipc.js` 新增 `member:create/update/delete/pickAvatar`（改名迁移任务负责人、删除有活动任务拒绝、头像仅内置路径或 ≤300KB 受限 data URL）；`preload.js` 暴露；渲染层成员页/设置页新增新增/编辑/删除/启停 UI。`members.default.json` 六成员补齐新字段作为默认示例。
- 模型服务商：`models.js` 空 `providers: []` 不再回退默认；新增 `validateProvider`（https/本机回环 http、`apiKeyEnv` 拒绝疑似密钥值且不回显、ID 校验）；`models:save` 支持新增/编辑/删除（被 Agent 引用拒绝删除）；`models:call` 强制成员月度 Token 限额与单次 `maxTokens` 截断；用量记录增加成员维度。渲染层「模型服务」支持 Provider 新增/编辑/删除，只填环境变量名。
- 智能调度中心：新增 `src/core/scheduler.js` + `config/scheduler.default.json`；规则打分（任务类型/专业领域/能力标签/适合任务/优先级/总调度官/当前负载），排除停用、命中 `notSuitableFor`、并发已满、月度 Token 超限、全局并行上限满；新增 `scheduler:get/save/recommend` IPC 与设置页「调度中心」；派发区「智能分配」改为调用规则推荐。
- 任务能力：`task:split`（串行链式依赖/并行、可自动推荐负责人、可为总调度官生成汇总子任务）、`task:transfer`（校验目标/规则，活动任务重置空闲）、`task:retry`（失败/取消→空闲并累加 `retryCount`）、`project:aggregate`（只读生成汇总 Markdown 到 `02_输出_可写`）；派发区 UI 增加汇总/拆解/转交/重试入口。
- 平台扩展：新增 `src/core/platforms.js` + `config/platforms.default.json`（内置 openai-compatible-api / workbuddy-cli / local-client / web-manual / manual；只允许真实 `connectionType`，未知协议拒绝；支持用户级 `%APPDATA%\AI 调度台(-开发)\platforms.json`）；新增 `platforms:list/add` IPC 与 preload。
- AI 自主安装：新增 `ai_dispatch/scripts/ai-bootstrap.js`（`check` / `template` / `init`，支持 `--input|--stdin`、`--dry-run`、`--force`、`--mode dev|installed`、`--user-data-dir`），校验环境、生成成员/服务商/调度配置与 `scheduling-plan.md`，不写密钥，已有配置默认拒绝覆盖，force 时备份。`package.json` 升 1.9.0 并增加 `bootstrap:*`、`test:*`、`swift`、`gen:xcodeproj` 脚本。
- 隐私与清理：工作区 19 个文件 48 处真实内网 IP/主机名/用户名替换为占位符；测试监控 IP 改为测试专用地址；移除遗留运行数据 `ai_dispatch/agents.json`、`ai_dispatch/projects.json` 与 `main.js` 根目录迁移逻辑；取消跟踪 `.miora` 与 `.workbuddy/`；`.gitignore` 增补 `*.miora`、`.workbuddy/`。
- CI：新增 `.github/workflows/desktop-ci.yml`（windows-latest 跑 core/monitor/Swift 静态检查，手动触发打包）；保留 `ios-build.yml`。
- 文档：新增根 `README.md`、`AGENTS.md`、`INSTALL_AI.md`、`QUICKSTART.md` 与 `docs/{COLLEAGUE_GUIDE,FIRST_RUN_SETUP,AI_HANDOFF_GUIDE,GIT_WORKFLOW,OPEN_SOURCE_CHECKLIST,ADAPTER_DEV}.md`；更新本交接包与 `CHANGELOG.md`。
- 测试：core 新增动态 Agent/调度/平台目录/bootstrap 用例（182 通过）；regression 新增第 27 组动态 Agent/Provider/调度/拆解/转交/重试/汇总与第 28 组页面入口（117 通过）；monitor 131 通过；responsive 17 通过；check_swift 0 错误。

**后续状态**：GitHub 仓库已公开（`DannyHsu0317/AI-Farm`），桌面端已升级至 1.10.0 并打包安装；仍需跟进：Git 历史早期提交含脱敏前真实内网地址文本（需项目所有者决定是否重建历史）、LICENSE、奶蛙素材公开授权、署名/appId 待确认、iOS 云构建未首跑、无真实模型 Key（自动拆解/自动派发与模型网络调用未真实验证）。

## 已知遗留问题

见 `docs/handover/KNOWN_ISSUES.md`（iOS 编译/真机未验证、模型无密钥未验证、
Native Bridge 能力未实现、Meta Muse 平台不可达、自启 task 模式未实测、
docs/18 存在一处与实际配置不符的描述）。

## v1.9.0 干净发行版本整理（2026-12-22）

- 原始项目与原始 Git 历史完整保留、未修改；另建独立目录 `AI-Farm`，从工作区复制经筛选的 v1.9.0 源代码、iOS 工程、测试、配置默认值、运行所需奶蛙素材与文档入口。
- 排除：个人用户数据、旧运行项目资料 `ai_dispatch/projects/`、旧备份 `ai_dispatch/backup/` 与 `legacy/`、运行日志 `ai_dispatch/logs/`、旧内部文档 `ai_dispatch/docs/00–18` / `DELIVERY.md` / `README.txt` / `ASSETS_DELIVERY.md`、`.workbuddy/`、构建产物、`dist/`、归档 zip、原始素材合集与来源清单。
- 脱敏：文档路径统一为 `AI-Farm`，示例项目重命名为「示例项目」(`sample-project`)，移除文档中的组织标识/历史残留（`package.json` 的 author/appId 保留待所有者确认）；移除构建清单中对不随发行版分发的 README.txt / source_manifest.xlsx 的引用。
- 使用全新 `git init` 建立独立仓库，分支 `main`，单一 v1.9.0 提交并打标签 `v1.9.0`；不继承旧历史。
- 发行版本重新运行自动化测试（结果见 `HANDOVER.md`）；未配置真实模型 API Key，iOS 云构建与真机仍未验证。

## feat/cloud-ready（2026-12-23，基于 v1.9.0）

**主题：云端化地基 · 三档模型路由 · 双成员工作区隔离与模板 · 独立工作目录/赛马/逐段批注**

- **分支与保护**：基于 `3a15c8c` 新建分支 `feat/cloud-ready`；`main` 与 `v1.9.0` 标签未改动；未 push。`main` 上原有的 2026-12-23 workflow-loop 未提交变更已通过 `git stash push -u` 安全暂存为 `stash@{0}`。
- **优先级 1（云端化地基）**：`src/core/bridge.js` 去 Electron 依赖（优先 `AI_FARM_DATA_DIR`，Electron 保持原行为，缺省 `cwd/data`）；新增 `src/server/{auth,queue,server,index}.js`（纯 Node HTTP 队列服务、`timingSafeEqual` Bearer 鉴权、JSON 原子写落盘、6 态状态机与租约超时自动回 `pending`）；新增 `deploy/{systemd/ai-farm.service,caddy/Caddyfile.example,ai-farm.env.example}`；更新 `README.md` 克隆地址与 Debian VPS 部署说明；新增 `tests/server.test.js`（38 项）。
- **优先级 2（三档模型路由）**：新增 `src/core/router.js`（`cheap`/`main`/`review` 严格升级规则与估算成本）；更新 `config/models.default.json`、`src/core/models.js`、`src/core/tasks.js`；监控服务新增只读 `GET /api/monitor/usage` 并在 `overview`/`system` 附带本月 `modelUsage`；新增 `tests/routing.test.js`（20 项）。
- **优先级 3（多成员隔离与模板）**：新增 `src/core/workspaces.js` 与 `src/core/templates.js`（资料清单状态跟踪、清单条目核对、月度任务包 4 模块、申报审核四查与冻结的 3 条通用护栏规则 `GUARDRAIL_RULES`，保留旧 ID 别名映射）；`config.js`/`members.js`/`tasks.js`/`server/server.js`/`monitor/{store,server}.js` 增量兼容 `accessRole`/`workspace`/`templateId` 与过滤；新增 `tests/workspaces.test.js`。
- **优先级 4（进阶能力）**：新增 `src/core/task-workdir.js`、`src/core/race.js`、`src/core/annotations.js` 与 `tests/advanced.test.js`（10 项）。
- **稳定性修复**：`tests/monitor.test.js` 启动前刷新心跳；`scripts/monitor-cert.js` `findOpenssl()` 去重路径并使用 `stdio: ['ignore', 'pipe', 'pipe']` 与 15s 超时。
- **测试结果**：core 185 / monitor 131 / server 38 / routing 20 / workspaces 30 / advanced 10（总计 414 通过，0 失败）；`check_swift.js` 0 错误；未做真实 VPS 部署与真实 API Key 调用。

## feat/cloud-ready 第二轮（2026-12-24，阶段 0–5）

- **阶段 0（保全 stash）**：`git stash branch feat/workflow-loop 'stash@{0}'` 恢复全部 16 个文件，通过 core 211 / monitor 131，提交为 WIP `1d145f5`。
- **阶段 1（按成员令牌鉴权）**：`src/server/auth.js` / `server.js` / `queue.js` / `index.js` 实现 `AI_FARM_MEMBER_TOKENS`（SHA-256 + `timingSafeEqual` 全量遍历），保留 `AI_FARM_TOKEN` 兼容 `admin`；越权/伪造参数返回 403；更新 `deploy/ai-farm.env.example` 与 `README.md`；`tests/server.test.js` 扩至 53 项。
- **阶段 2（Windows 执行器客户端）**：新增 `src/executor/{config,client,handlers,executor,index}.js` 与 `tests/executor.test.js`（10 项），`package.json` 新增 `start:executor`。
- **阶段 3（桌面 IPC/UI 集成）**：`src/ipc.js` / `src/preload.js` / `src/renderer/{pages,app}.js` 接入模板、档位、工作区过滤、本月各通道用量及 `models:race` / `task:annotate` IPC；新增 `tests/ipc-contract.test.js`（15 项）；本机未装 `node_modules/electron`，CDP 回归/响应式未跑。
- **阶段 4（iOS 用量展示）**：`Models.swift` / `APIClient.swift` / `FarmStore.swift` / `OverviewView.swift` 增量解码并展示本月各通道用量；`check_swift.js` 0 错误 / 0 警告。
- **阶段 5（E2E 与文档）**：新增 `tests/e2e.test.js`（`npm run test:e2e`），更新 `README.md`、`CHANGELOG.md`、`HANDOVER.md` 与本日志。
## 合并、安装与安全审计（2026-12-24）

- PR #1 `feat/cloud-ready` 合并（`17cc1aa`，含合并前修复 `94f7078`：leaseToken 不外泄、令牌强度校验、损坏队列 fail-fast、release 端点、云端 `/api/usage`、cancel 限创建者/admin）；独立复核全量 483 项测试通过后批准合并。
- PR #2 `fix/desktop-regression` 合并（`main` 最终 `c2ec29c`）：补齐 `build.files` 白名单缺失的 15 个运行时模块并新增覆盖断言测试。
- 全量验证：单元 485 + CDP 回归 117 + 响应式 17 全绿；用户数据备份后静默覆盖安装新版桌面端并启动验证，数据完整；版本号当时仍显示 1.9.0，后续已升至 1.10.0。
- 完成独立安全审计（云端队列 / 桌面监控 / 核心模块 / iOS·依赖·仓库卫生四面，报告不入公开仓库）。P0+P1 安全加固分支 `fix/security-p0-p1` 经外部复核后已合并（PR #4）；VPS 部署随后已完成。P2：Electron 大版本升级、Git 历史处理决策、iOS 细节。
- 后续顺序（均已完成）：安全加固合并 → VPS 部署（Caddy + 双成员令牌 + 执行器令牌）→ `feat/workflow-loop` rebase 单独 PR。

## fix/security-p0-p1 复核修复（2026-12-24）

- 按外部复核意见完成 19 项安全加固与健壮性修复（覆盖云端队列与鉴权、执行器生命周期、监控隔离、桌面核心校验与示例文案通用化），并补充对应回归测试。
- 全量测试结果：单元 9 套共 584 通过 / 0 失败（core 202 / monitor 149 / server 104 / routing 20 / workspaces 40 / advanced 10 / executor 18 / ipc-contract 33 / e2e 8），CDP 回归 117 通过 / 0 失败，响应式校验通过（exit 0），`ios/tools/check_swift.js` 0 错误 0 警告。
- 提交推送至 PR #4（后已合并；当次未部署）。

## fix/security-p0-p1 复核轮二（2026-12-24）

- 按第二轮外部复核意见完成 18 项边界加固与体验修复（监控跨项目键与成员过滤、服务端/执行器护栏与短租约心跳、桌面端本地模型开关/域名绑定/导入确认 UI/模板下拉与文案通用化），并补充对应回归测试。
- 全量测试结果：单元 9 套共 603 通过 / 0 失败（core 206 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 20 / ipc-contract 38 / e2e 8），CDP 回归 117 通过 / 0 失败，响应式 17 通过 / 0 失败，`ios/tools/check_swift.js` 0 错误 0 警告。
- 提交推送至 PR #4（后已合并；当次未部署）。

## feat/workflow-loop rebase（2026-12-24）

- **协作闭环嫁接**：基于 `origin/main`（`5e6c1ff`）完成 `feat/workflow-loop` rebase，保留 `main` 侧 sender 中央校验、工作区鉴权、通用模板与 `GUARDRAIL_RULES`、本地模板加载、成员 `enabled`/路由上限、导入确认与目录校验、中性命名；嫁接 `src/core/workflow.js`、`dispatch-ledger.json` 持久化幂等台账、交接上下文组装、result 回收进入「等待人工确认」与退回再派发、`pages.js` 协作入口；清理含本机路径/旧术语的临时交接文档。
- **权限与边界加固**：`workflow:get`、`handoff:prompt`、`handoff:mark`、`member:dispatch`、`result:import`、`result:review` 统一经 sender 校验包装并校验工作区归属、停用状态与路由上限（普通 `member` 不可派发 `review` 档位）；`handoff:prompt` 与 `result:import` 对越界 `handoffDir` 硬拒绝，受控工作区/模板任务强制注入 `GUARDRAIL_RULES`。
- **测试结果**：`npm test` 11 套共 674 通过 / 0 失败（core 229 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 20 / ipc-contract 42 / e2e 8 / onboarding 27 / workflow 17）；CDP `regression.test.js` 117 通过 / 0 失败、`responsive.test.js` 17 通过 / 0 失败；`ios/tools/check_swift.js` 0 错误 0 警告。
- **状态**：推送更新 `feat/workflow-loop` 并单开 PR（后作为 PR #6 合并）。

## PR #6 workflow-loop 修复轮（2026-12-24）

- **身份口径与视图过滤（第 1 项）**：明确桌面端 IPC 为单操作者本机可信模型，`payload.viewer` 仅用于本地 UI 工作区视图过滤与规则提示，不作多用户安全鉴权（真实隔离在云端队列/监控 Bearer 令牌）；`review` 档位校验补齐到 `handoff:prompt`、`handoff:mark`、`member:dispatch` 三路；`data:load` 支持可选 `viewer` 过滤 `workflow` 列表并返回台账异常字段 `ledgerError`。
- **目录与状态门禁（第 2–4 项及小项）**：新增 `project.assertHandoffDirSafe`（拒空串与指向根目录），统一用于 `handoff:prompt`、`member:dispatch`（记台账前及 await 后）与 `result:import`，`results.importResult` 同步拒绝空值与根目录；防重范围覆盖 `已派发 + 待审核`；`handoff:mark` / `member:dispatch` / `result:import` 启用严格状态白名单（终态禁复活、未派发/待审核禁重复导入、拒绝空内容与成员不一致）；`result:review` 仅限「等待人工确认」且存在待审核台账条目；新增 `task:reopen` 用于显式重开终态；`task:update` 禁止未经 `result:review` 直达已完成；`closeActive` 关闭全部在途条目，截断超过 `MAX_ENTRIES` 时保留全部在途条目。
- **台账 fail-closed 与并发复核（第 5–7 项）**：`loadLedger` 区分文件缺失与解析/schema 非法，损坏时改名备份并落 `.quarantine` 隔离标记，持续拒绝派发与覆盖写；`member:dispatch` 在 `await` 后重读项目/任务/台账并核验负责人与 `attempt` 一致，冲突或任务已删除时丢弃结果且不写旧快照/不复活孤儿台账；`task:update` 改 `owner` 在存在在途派发或活跃状态时拒绝并引导走 `task:transfer`，渲染层智能指派与工作台返工入口同步对齐。
- **测试结果**：`npm test` 11 套共 693 通过 / 0 失败（core 229 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 20 / ipc-contract 42 / e2e 8 / onboarding 27 / workflow 36）；CDP `regression.test.js` 117 通过 / 0 失败；`ios/tools/check_swift.js` 0 错误 0 警告。
- **状态**：提交推送更新 PR #6（后已合并）。

## fix/backlog-2026-12-24（2026-12-24，基于历史提交 `00ced67`，PR #8 已合并）

- **执行器空闲存活回归测试**：在 `tests/executor.test.js` 新增用例，注入 `claim` 恒返回 `{ task: null }` 的假 client，验证多轮 poll 循环持续存活且 `stop()` 干净退出（覆盖 PR #7 修复）。
- **`task:update` 终态离开清除 `review`**：离开 `已完成 / 失败 / 已取消` 时强制将 `review` 置为 `待确认`，阻止 `已完成 → 等待交接 → 已完成` 跳过复核直达终态；`已取消 → 等待交接` 重派路径保持可用。
- **任务 ID 单调递增不复用**：`tasks.parseTaskSeq` / `nextTaskId(tasks, { lastSeq, extraIds })` 与 `ipc.js` `allocateTaskId` 结合持久化 `lastTaskSeq` 及派发台账历史，并在 `task:delete` / `projects:save` 维护最大值，防止删最高编号后新建任务复用 ID 导致旧台账串话。
- **文档与注释同步**：更新 `README.md`、`AGENTS.md`、`HANDOVER.md`、`CHANGELOG.md`（云端队列已部署、`deploy/deploy.sh`、`deploy/proxy.sh`、桌面端 1.10.0 已打包安装、PR #7 已合并、测试基线更新）；`ipc.js` 分区注释由「工作区隔离」改为「工作区视图过滤」。
- **当时测试结果**：`npm test` 11 套共 698 通过 / 0 失败（较此前 694 基线 +4：`executor` 21、`workflow` 40）；`ios/tools/check_swift.js` 0 错误 0 警告；当前主线基线已更新为 706（见下）。

## feat/desktop-cloud-panel（2026-12-24，基于 `b6495f0`，PR #9 已合并）

- **阶段一（只读云端状态与加密配置）**：新增 `src/core/cloud.js`，管理员令牌与执行器令牌分离经 Electron `safeStorage` 加密写入 `userData/cloud-panel.json`（mode `0600`），`safeStorage` 不可用时拒绝明文落盘；只读查询 `/healthz`、`/api/tasks`、`/api/usage` 并如实展示错误（不伪造数据），令牌不出现在任何 IPC 返回值或日志中。
- **阶段二（执行器子进程启停管理）**：新增 `src/core/executor-manager.js`，通过 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 启动 `src/executor/index.js`，令牌仅经环境变量注入并剔除 `AI_FARM_TOKEN` / `AI_FARM_MEMBER_TOKENS`；支持 `default` / `echo` 选择、防重入、日志脱敏、崩溃标 `crashed` 不自动重启、`before-quit` 优雅 `SIGTERM` 停止。
- **界面与契约测试**：新增侧栏「云端队列」页面与设置页「云端队列与执行器配置」卡片；`ipc-contract.test.js` 新增 8 项验证（preload 白名单、未授权拒绝、加密落盘、真实本地队列服务查询、401 不泄漏、真实 echo 子进程启停防重入、崩溃不自动重启、`safeStorage` 不可用拒写）。
- **测试结果**：`npm test` 11 套共 706 通过 / 0 失败（`ipc-contract` 42→50）；CDP `regression.test.js` 117 通过 / 0 失败、`responsive.test.js` 17 通过 / 0 失败；`ios/tools/check_swift.js` 0 错误 0 警告。
- **合并与交付**：PR #9 已合并至 `main`（`9ca067e`）；桌面端 1.10.0 已打包安装，含云端队列面板与执行器启停管理。

## docs/status-refresh-2026-12-24（2026-12-24，基于 `9ca067e`）

- **文档状态同步（仅修改 `.md` 文档）**：按当前事实核对并修正过时状态——仓库已公开（`https://github.com/DannyHsu0317/AI-Farm`）、版本 1.10.0、云端队列已部署（`deploy/deploy.sh`，Bearer 令牌鉴权）、可选网络代理脚本 `deploy/proxy.sh`、桌面端 1.10.0 已打包安装并含云端队列面板与执行器启停管理、PR #1–#9 全部合并、协作方式为分支 + PR 复核合并、测试基线单元 11 套 706 / CDP regression 117 / responsive 17。
- **涉及文档**：`README.md`、`AGENTS.md`、`docs/handover/HANDOVER.md`、`docs/handover/DEVELOPMENT_LOG.md`、`ai_dispatch/docs/CHANGELOG.md`、`docs/OPEN_SOURCE_CHECKLIST.md`。
- **验证**：`git diff --name-only` 仅 `.md` 文件；文档全文扫描无令牌/密码样式字符串、无个人关系措辞；未改动代码与测试。

## PR #10 项目文件夹切换器与多项目隔离（2026-12-24，`f864b56`，已合并）

- **项目切换与持久化**：侧栏项目文件夹切换器（`index.html` / `renderer/pages.js` / `renderer/app.js`），`projects.json` 持久化 `currentProjectId`，`currentProject()` 优先读取持久化 ID 并回退首个未归档项目。
- **项目字段与 IPC**：项目新增 `archived / archivedAt / disabledMembers / lastTaskSeq / updatedAt`；新增 IPC/preload `project:rename`、`project:archive`、`project:setMemberEnabled`，`data:load` 返回 `projectArchived`、`projectDisabledMembers`。
- **归档只读与隔离**：归档项目经 `assertProjectWritable` 拒绝任务创建/更新/删除/拆解/转交/重试/重开/汇总/交接/派发/导入结果/审核/写文件等写操作，提示「已归档项目为只读，请先恢复后再操作」；运行态 `hydrateRuntime`、成员统计、历史事件、workflow 台账按当前项目隔离；项目级停用成员在创建/改派/转交/派发/调度中心均校验。
- **测试**：`ipc-contract.test.js` 新增多项目切换与项目级隔离断言，`regression.test.js` 新增第 29 节项目文件夹切换器；当前单元基线由 PR #11 一并更新为 722（见下）。

## PR #11 双模型赛马与段落批注界面（2026-12-24，`e22a4c2`，已合并）

- **双模型赛马 UI**：派发页与审核页新增「双模型赛马」按钮；可按服务商或档位选两个候选（至少需 2 个已启用服务商），并行调用 `models:race` 并排展示结果、耗时、Token、费用估算；界面明确系统不自动选胜，只能人工点击「选为胜者并写入结果」（`task:raceSelect`），写入结果进入「等待人工确认」并记录 `raceHistory`、`actualProvider/actualModel` 与台账；`models:race` 增加工作区访问校验、候选上限 2 个与档位映射。
- **段落批注 UI**：审核页新增「段落批注」按钮；粘贴/编辑上轮结果，按空行拆分 `P1..Pn`，逐段选择「同意 / 质疑 / 改写要求」并填写批注与总体意见；`task:annotateReturn` 持久化 `annotationRounds`（保留最近 20 轮）；任务在「等待人工确认」且有台账待审核时退回「等待交接」，否则保存批注并生成修订提示词；至少需一条批注或总体意见；归档项目只读。
- **相关模块**：`annotations.js` 新增 `KIND_LABELS` / `normalizeKind`，`tasks.js` 兼容 `annotationRounds`，preload 暴露 `taskRaceSelect` / `taskAnnotateReturn`。
- **测试**：core / ipc-contract / regression 新增用例；`npm test` 11 套 722 通过 / 0 失败（core 231 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 21 / ipc-contract 64 / e2e 8 / onboarding 27 / workflow 40）。

## PR #12 iOS 监控优化（2026-12-24，`8484700`，已合并）

- **ATS 收紧**：`Info.plist` 移除 `NSAllowsArbitraryLoads`，仅保留 `NSAllowsLocalNetworking`；应用默认强制 HTTPS/WSS。
- **令牌与地址校验**：`ServerConfig.swift` 的 `migrateLegacyTokenIfNeeded()` 将旧版 UserDefaults 及旧配置 JSON 中的明文令牌迁移到 Keychain 并立即清除 UserDefaults 明文；`isLocalOrLanHost` 仅 localhost / `.local` / `::1` / RFC1918 / Tailscale CGNAT 主机在调试开关下允许 HTTP；`normalizeBaseURL` 拒绝空白/控制字符、userinfo、fragment；新增 `validateExternalWebURL`，外部链接必须 HTTPS 且拒绝回环/私网/链路本地/CGNAT/保留/元数据地址。
- **隐私与提示**：`AIFarmMonitorApp.swift` 在 `scenePhase != .active` 时覆盖隐私遮罩，避免任务切换器快照泄露任务标题与用量；`FarmStore.swift` 加载时迁移旧令牌，并在有地址但 Keychain 缺失令牌时提示重新填写；`AgentsView` 外部链接改用 `validateExternalWebURL`。
- **验证**：`node ios/tools/check_swift.js` 0 错误 0 警告（19 个 Swift 文件，100 个类型声明）；未执行 xcodebuild 云构建与真机验证。

## PR #14 Electron 依赖升级（2026-12-24，`84bcb94`，已合并）

- `ai_dispatch/package.json` 与 `package-lock.json` 将 `electron` 升级至 `44.13.3`、`electron-builder` 升级至 `^26.18.0`（锁文件解析 electron-builder 26.18.0，electron 包 engines 要求 Node >= 22.12.0）。
- 未改动业务代码与版本号（仍为 1.10.0）；升级后重新打包、覆盖安装与启动验证待确认。

## feat/superagent-gui-channel（2026-12-26，基于 `d8d3b8e`，待 PR 复核，未合并）

- **任务流转层（仅借鉴设计思路，未引入外部代码与新依赖）**：
  - 新增 `src/server/log-store.js`（算存分离：执行日志独立落盘 `queue-logs.json`，原子写 mode `0600` + 损坏备份恢复，支持独立清理不影响 `queue.json`，兼容旧内嵌 `history` 迁移）。
  - 新增 `src/server/watchdog.js`（Watchdog 告警独立存储 `queue-alerts.json`：心跳超时、租约过期、尝试次数耗尽、worker 异常退出自动标记与告警，非幂等任务绝不自动重跑）。
  - 新增 `src/server/router.js`（Router/Worker 两级路由判定、全局 `observe`/`auto` 开关默认 `observe`、创建者白名单 `allowlist` 拦截非白名单至 `pending_approval`、生成工单 `ticket` 与 `workdirKey`）。
  - 集成至 `src/server/{auth,queue,server,index}.js`：新增 `/api/dispatch-mode`、`/api/tasks/:id/approve`、`/api/alerts`、`/api/alerts/:id/ack`、`/api/tasks/:id/logs`、`/api/logs/prune`，`/healthz` 返回 `dispatchMode` 与 `openAlerts`；执行器在独立 `task-workdirs/<workdirKey>` 目录运行并回传 `abnormalExit`。
- **可选 `agent-desktop` GUI 后端（`src/executor/gui-agent-desktop.js`）**：
  - 支持 CLI / MCP stdio 通道与探针检测（未安装明确报 `GUI_BACKEND_NOT_INSTALLED`，不静默）；默认 `observe` 仅 `snapshot`，点击/输入须通过人工审批卡单步执行（拒多步）；快照全文脱敏不入日志不回传云端；`STALE_REF` 强制重新 `snapshot` 后再解析新 `ref`，硬编码重试上限 `MAX_GUI_RETRIES = 2`。
  - 未引入 DeepSeek Harness、未引入 `danger-full-access` 全盘权限、无 agent 独立 GitHub 账号、无外部消息监听自动开工、无无人值守点击。
- **验证**：新增 `tests/superagent-gui.test.js`（34 项）并纳入 `npm test` 与 `build.files`；`npm test` 12 套 **759** 通过 / 0 失败（core 231 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 21 / ipc-contract 67 / e2e 8 / onboarding 27 / workflow 40 / superagent-gui 34）；`node ios/tools/check_swift.js` 0 错误 0 警告；`ai-bootstrap.js check` 通过；`build.files` 覆盖 33 个本地模块。

## docs/status-refresh-2026-12-25（2026-12-25，基于 `518c6bb`）

- **文档状态同步（仅修改 `.md` 文档）**：按当前事实更新 PR #10（项目文件夹切换器/多项目隔离/归档只读/项目级成员停用）、PR #11（双模型赛马 UI 与人工选胜、段落批注与退回）、PR #12（iOS ATS 收紧、旧令牌迁移 Keychain、后台隐私遮罩、外部 URL 校验）、PR #14（Electron 44.13.3 / electron-builder ^26.18.0，重打包安装待确认）；PR 范围更新为 #1–#14；部署/代理描述改为通用说法，不记录服务器地址与凭据。
- **涉及文档**：`README.md`、`AGENTS.md`、`docs/handover/{HANDOVER,KNOWN_ISSUES,DEVELOPMENT_LOG,ARCHITECTURE,BUILD_GUIDE,NEXT_AI_PROMPT,PROJECT_CONTEXT,SECURITY,DECISIONS}.md`、`ai_dispatch/docs/CHANGELOG.md`、`ai_dispatch/tests/README.md`、`docs/{OPEN_SOURCE_CHECKLIST,GIT_WORKFLOW,COLLEAGUE_GUIDE}.md`、`QUICKSTART.md`、`INSTALL_AI.md`、`ios/AIFarmMonitor/{README,CI}.md`。
- **验证**：`npm test` 11 套 722 通过 / 0 失败；`node ios/tools/check_swift.js` 0 错误 0 警告；CDP regression/responsive 与 `api_contract_check.js` 本轮未重跑（依赖未安装/未启动服务），实测数字待确认；`git diff --name-only` 仅 `.md` 文件；未改动代码、依赖或版本号。

## PR #15 文档状态同步（2026-12-25，`308e644` 合并，仅改 `.md`）

- 仅修改 `.md` 文档：补记 PR #10 项目文件夹切换器/多项目隔离、PR #11 双模型赛马与段落批注 UI、PR #12 iOS 安全优化、PR #14 Electron 依赖升级；PR 范围更新为 #1–#14，部署/代理描述改为通用说法（不记录服务器地址与凭据）。

## PR #16 打包版执行器运行时解压与 spawn 时机修复（2026-12-25，`e320723`，`ae7b9a5` 合并）

- **问题**：打包版 Electron 的 `appDir` 指向 `app.asar` 文件，不能作为执行器子进程 `spawn` 的 `cwd`，执行器源码也未解压到真实目录，启动打包版执行器报 `spawn ENOENT`；且原实现在 `spawn()` 调用后立即置 `running`，未等待子进程真实启动。
- **`ai_dispatch/package.json`**：`build.extraResources` 新增将 `src/executor`、`src/core`、`src/paths.js`、`config/models.default.json` 解压为 `resources/executor-runtime/…`（`executor-runtime/src/executor`、`executor-runtime/src/core`、`executor-runtime/src/paths.js`、`executor-runtime/config/models.default.json`）。
- **`ai_dispatch/src/core/executor-manager.js`**：新增并导出 `resolveExecutorRuntime()`，优先使用 `resourcesPath/executor-runtime`，开发版回退 `appDir`，启动前校验运行目录与 `src/executor/index.js` 存在；`spawn` 使用解析后的真实目录与入口；仅在子进程触发 `spawn` 事件后才置 `state='running'` 并记录启动日志（`pid`）；ENOENT 等错误信息包含 `cwd` 并直接标 `crashed`、不自动重启；`getStatus().running` 仅在 `state === 'running'` 时为 true。
- **`ai_dispatch/src/ipc.js`**：向执行器管理器传入 `resourcesPath`。
- **测试**：`ai_dispatch/tests/ipc-contract.test.js` 新增 3 项断言（`extraResources` 解压项目、打包版运行时解析、`spawn` 触发后才报告 running），`ipc-contract` 64→67；`npm test` 11 套 725 通过 / 0 失败。

## docs/status-correction-2026-12-25（2026-12-25，基于 `ae7b9a5`，仅改 `.md`）

- **文档状态修正（仅修改 `.md` 文档）**：同步 2026-12-25 实测事实与 PR #16 修复——CDP regression 122 项 / responsive 17 项已实测通过；单元测试 725 项（`ipc-contract` 64→67）；Electron 44.13.3 / electron-builder ^26.18.0 升级后已重新打包、覆盖安装并启动验证通过；打包版执行器 `spawn ENOENT` 已由 PR #16 修复（`extraResources` 解压 `resources/executor-runtime`、`spawn` 事件后才报 running）；PR 范围更新为 #1–#16，`main` 最新提交 `ae7b9a5`。
- **涉及文档**：`README.md`、`AGENTS.md`、`QUICKSTART.md`、`docs/OPEN_SOURCE_CHECKLIST.md`、`docs/handover/{HANDOVER,KNOWN_ISSUES,DEVELOPMENT_LOG,ARCHITECTURE,BUILD_GUIDE,NEXT_AI_PROMPT,PROJECT_CONTEXT,DECISIONS,SECURITY}.md`、`ai_dispatch/docs/CHANGELOG.md`、`ai_dispatch/tests/README.md`。
- **保留待确认**：`api_contract_check.js` 44 项本轮未重跑；iOS 云构建未首跑/真机未验证；GitHub Actions 实际运行记录待核对；`v1.10.0` 标签待确认；LICENSE、奶蛙素材授权、署名/`appId`、Git 历史处理待所有者决定。
- **验证**：`npm test` 11 套 725 通过 / 0 失败；`node ios/tools/check_swift.js` 0 错误 0 警告；CDP regression 122 / responsive 17 按 2026-12-25 实测记录同步；`git diff --name-only` 仅 `.md` 文件；未改动代码、依赖或版本号。

## PR #23 `agent-desktop` 1.4.1 Windows 适配修复（2026-12-27，`44e6c6c` 合并）

- 修复 `ai_dispatch/src/executor/gui-agent-desktop.js` 对 `agent-desktop 1.4.1` Windows 的 3 项适配差异：
  1. 移除 CLI `--json` 参数并按 1.4.1 子命令/位置参数构造（`permissions`、`snapshot`、`click`/`double-click`/`right-click`/`type` 等），支持嵌套对象错误信封（`{ ok: false, error: { code, message } }`）。
  2. `parsePermissionsResponse` 与 `normalizeSnapshot` 同时兼容 1.4.1 嵌套结构（`data.accessibility.state`、`data.{snapshot_id,ref_count,tree,complete}`）和旧版扁平结构；内存 DFS 防环展平，摘要继续严格脱敏不泄漏 `tree`/`elements`/文本。
  3. Windows 支持 `AI_FARM_AGENT_DESKTOP_BIN` 直指原生 `.exe`（缺失 fail-closed）以及 `.cmd`/`.bat`/`.ps1` shim 自动解析同级原生 `.exe`，保持 `shell: false`。
- 测试与实测：`tests/superagent-gui.test.js` 34→39，全量 `npm test` 12 套 **767** 通过 / 0 失败，`check_swift.js` 0 错误 0 警告；真实 `agent-desktop 1.4.1` 二进制仅执行只读 `probe`（`granted`）、脱敏 `snapshot` 元数据（`elementCount=112, complete=true`）与 `observe` 拦截验证（未留存快照原文、未执行点击）。

## PR #20 MCP Streamable HTTP 桥、OAuth 2.1 与隐私示例清理（2026-12-27，`d3901ba` 合并）

- **MCP Streamable HTTP 桥（`src/server/mcp.js`）**：纯 Node 实现（无新依赖），支持 `POST /mcp`（`GET` 405、`DELETE` 204）、JSON-RPC 2.0（`initialize` 版本协商、`notifications/initialized`、`ping`、`tools/list`、`tools/call`、标准错误码）；5 个英文工具（`farm_health`、`farm_create_task`、`farm_list_tasks`、`farm_get_task`、`farm_cancel_task`）复用既有工作区隔离与护栏（提取 `createEnforcedTask`），`farm_cancel_task` 严格仅限创建者本人，审计日志不含 token 与任务全文。
- **OAuth 2.1 最小授权服务器（`src/server/oauth.js`）**：RFC 9728 / 8414 元数据、RFC 7591 动态客户端注册（仅 `https` 或回环 `http` 回调，禁 fragment/userinfo）、授权码 + PKCE（仅 `S256`）、一次性 CSRF 与授权码防重放、授权页复用现有 `member`/`admin` 令牌验身份（`executor` 拒绝 403）、短期可撤销 Bearer access token（SHA-256 存储，默认 3600s）、禁用 URL query 传 token（400）。
- **验证与清理**：新增 `tests/mcp.test.js`（17 项）并纳入 `npm test` 与 `build.files`；`npm test` 13 套 **784** 通过 / 0 失败；`node ios/tools/check_swift.js` 0 错误 0 警告；清理示例域名与硬编码公网 IP。

## PR #28 画面监测（2026-12-27，`3ab7b14` 合并）

- **服务端（`src/server/screen-monitor.js`、`watchdog.js`、`server.js`、`index.js`）**：新增 `POST /api/screenshots`（仅 `executor`，JPEG 魔数与 ≤500KB 校验，mode `0600` 原子写，按 `executorId` 保留最近 20 张自动清理）、`GET /api/screenshots` 与 `GET /api/screenshots/:executorId/{latest,:id}`（仅 `member`/`admin`，工作区隔离，`executor` 互不可见）；新增 `screen_stalled`（连续 3 次同哈希 + `running` 超 10 分钟）与 `screen_waiting_confirm`（可配置词表 + 本地 OCR，`tesseract` CLI / Windows WinRT `OcrEngine`，无引擎诚实降级 `degraded_hash_only`），均按 10 分钟去重；截图与 OCR 原文不写日志、不落盘、不进任务结果。
- **执行器（`src/executor/{config,client,screen-capture,executor,index}.js`）**：新增默认关闭的 Windows 采集模块（PowerShell + `.NET System.Drawing` + Win32，`shell: false`，环境变量传参），默认每 60 秒按窗口关键词 `Antigravity` 或全屏采集 JPEG ≤500KB 上报，截不到跳过，异常完全隔离不影响主任务循环；状态写入 `executor-screen-state.json`。
- **桌面端（`src/core/cloud.js`、`src/ipc.js`、`src/preload.js`、`src/renderer/{pages,app,styles}.*`）**：新增 `cloud:screenshots`、`cloud:screenshotImage`、`cloud:localScreenState`（渲染层不接触令牌）；云端面板新增「画面监测」区（缩略图、更新时间、原生 `<dialog closedby="any">` 大图灯箱、手动刷新、最近 20 张历史时间轴）与告警图标区分。
- **验证**：新增 `tests/screen-monitor.test.js`（16 项）并纳入 `npm test` 与 `build.files`；`npm test` 14 套 **801** 通过 / 0 失败（`ipc-contract` 70→71）；CDP `regression.test.js` **124** 通过 / 0 失败；`responsive.test.js` **17** 通过 / 0 失败；`node ios/tools/check_swift.js` 0 错误 0 警告。

## PR #24 iOS 云端遥控台 v1（2026-12-27，`94e26da` 合并）

- 升级 `ios/AIFarmMonitor/` 为云端遥控台 v1（保留原有只读监控视图与 `Models.swift` 向后兼容）：
  - 新增 `Models/CloudConsoleModels.swift`、`Services/CloudConsoleClient.swift`、`Views/ConsoleView.swift`、`Views/CreateTaskSheet.swift`、`Views/CloudTaskDetailView.swift`。
  - 扩展 `Services/ServerConfig.swift`（`CloudServerConfig`、Keychain `cloud-console-token`、HTTPS 强制校验 `normalizeCloudURL`）、`App/FarmStore.swift`、`App/RootView.swift`（新增「遥控」Tab 与角标）、`Views/SettingsView.swift`（「云端遥控台（HTTPS）」设置卡片）。
  - 同步运行 `node ios/tools/gen-xcodeproj.js`（24 个 Swift 文件）与 `node ios/tools/check_swift.js`（0 错误 0 警告，121 个类型声明）；`npm test` 14 套 **801** 通过 / 0 失败。
  - 如实标注：Windows 本机无 Xcode，未执行 macOS 编译与真机签名验证。

## PR #25 v1.11.0 版本发布（2026-12-27，`1fd87a4` 合并）

- 同步版本号 `1.10.0` → `1.11.0`（`ai_dispatch/package.json`、`package-lock.json`、`README.md`、`CHANGELOG.md`、`HANDOVER.md`、`DEVELOPMENT_LOG.md`），涵盖已合并的 PR #19–#24、#27–#28。
- 打包产物不入仓库；本地先备份 `%APPDATA%\AI 调度台` 与 `%APPDATA%\AI 调度台-开发` 后静默覆盖安装并核验启动、云面板、告警/审批卡渲染与数据条数不变。

## PR #29 iOS 画面监测与本地轮询通知占位（2026-12-27，`e31033a` 合并）

- 新增 `Models/ScreenMonitorModels.swift`、`Services/LocalAlertNotifier.swift`、`Views/ScreenMonitorView.swift`，扩展 `Services/CloudConsoleClient.swift`、`App/FarmStore.swift`、`Views/CloudTaskDetailView.swift`、`Views/ConsoleView.swift`、`Views/SettingsView.swift`。
- 实现任务详情「画面」入口（最新截图、更新时间、下拉刷新、最近 20 张历史左右滑动与时间轴跳转、点击大图预览，强制 HTTPS + Bearer + `no-store` + JPEG 魔数校验）、告警列表区分 `screen_stalled` / `screen_waiting_confirm` 图标，以及 `UNUserNotificationCenter` 前台 30s 轮询本地通知占位（明确标注远程推送需 APNs 证书）。
- 同步运行 `node ios/tools/gen-xcodeproj.js`（27 个 Swift 文件）与 `node ios/tools/check_swift.js`（0 错误 0 警告，127 个类型声明）；`npm test` 14 套 **801** 通过 / 0 失败。Windows 本机无 Xcode，未执行 macOS 编译与真机签名验证。

## PR #30 桌面端 UI 改版、奶蛙吉祥物系统与 iOS 灵动岛（2026-12-27，`14a44ad` 合并）

- **桌面端 UI 改版（功能/数据格式/API/IPC 契约零变更）**：
  - 新增根目录 `DESIGN.md`（基于 `ui-ux-pro-max` 生成令牌并融合 Linear / Apple HIG 原则，浅色默认/深色可选，系统字体栈与 `line-height: 1.5`）。
  - `ai_dispatch/index.html`、`src/renderer/{styles,pages,app}.*`：固定左导航 5 核心入口（任务 / 云端 / 画面监测 / 告警 / 设置，含红点与数量徽标并保留既有二级页）、顶部全局状态栏 `#globalStatusBar`、任务队列状态色左边框、云端三栏摘要卡片、独立 `screen`「画面监测」页（复用 PR #28 组件）、统一 `alerts`「告警」页（开放/已忽略/历史页签，本地忽略/恢复，区分图标）、设置页分组卡片（`#mascotSettingsCard`，令牌永不明文）。
- **奶蛙吉祥物系统（`ai_dispatch/src/renderer/mascot.js`）**：
  - 纯自绘分层 SVG（`24,038 B`，零新增外部位图资源）：黄梨形身体、奶油圆肚子身份锚点永不被遮挡、绿眼与独立图层；7 套服装（含完成西装 2s 与夜间星星睡袍）；0.42s 转身换装、灵动岛胶囊状态气泡、慢呼吸与事件驱动动作；合成器属性动画 + `prefers-reduced-motion`；关闭时零 DOM/零定时器/零监听；已加入 `package.json` `build.files`。
- **iOS 灵动岛 / Live Activity（`ios/AIFarmMonitor/`）**：
  - 新增 `FarmLiveActivityAttributes.swift`、`LiveActivityManager.swift`、`FarmLiveActivityWidget.swift`（`#if canImport(WidgetKit) && canImport(ActivityKit)` 保护），更新 `Info.plist`（`NSSupportsLiveActivities` 与 `aifarm://` Scheme）、`AIFarmMonitorApp.swift`、`RootView.swift`、`FarmStore.swift`、`ConsoleView.swift`、`SettingsView.swift` 并重跑 `gen-xcodeproj.js`。
  - 如实标注：Apple 不支持灵动岛直接审批确认（点击深链 `aifarm://console/confirm` 打开遥控台）；无 APNs 证书暂为前台 30s 轮询占位；需在 macOS Xcode 添加 Widget Extension Target 并真机验证。
- **验证与体积**：
  - `npm test` 14 套 **801** 通过 / 0 失败（core 231 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 21 / ipc-contract 71 / e2e 8 / onboarding 27 / workflow 40 / superagent-gui 39 / mcp 17 / screen-monitor 16）；
  - CDP `regression.test.js` **125** 通过 / 0 失败（含新增 §32）；CDP `responsive.test.js` **17** 通过 / 0 失败；
  - `node ios/tools/check_swift.js` **30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**；
  - 桌面渲染层 + `DESIGN.md` 较 `origin/main` 净增 `+61,066 B`（`+59.63 KB`），新增 iOS Swift 文件 `11,983 B`（`11.70 KB`）；隐私扫描 0 命中。

## v1.12.0 版本发布（2026-12-27，`chore/release-1.12.0`，`8f2cf31` 合并）

- 同步版本号 `1.11.0` → `1.12.0`（`ai_dispatch/package.json`、`package-lock.json`、`README.md`、`CHANGELOG.md`、`HANDOVER.md`、`DEVELOPMENT_LOG.md`），涵盖已合并的 PR #29–#30。
- 打包产物不入仓库；本地先备份 `%APPDATA%\AI 调度台` 与 `%APPDATA%\AI 调度台-开发`（核对文件数一致）后静默覆盖安装并核验启动、新 UI 5 入口、奶蛙 7 套服装与圆肚子锚点、浅色/深色主题切换、成员/项目/任务数据条数一致。
- 测试基线：单元 14 套 **801** 通过 / 0 失败；CDP regression **125** / responsive **17**；`check_swift.js` **30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**。

## feat/mascot-3d（2026-12-27，基于 `8f2cf31`，PR #33 待复核，未合并）

- **停用 Blender 建模并切换生成图抠图**：删除 `ai_dispatch/assets/naiwa/3d/`（代码拼球体无法还原圆润感）与旧 `base_front.webp`；新增纯 Pillow + NumPy 抠图脚本 `ai_dispatch/scripts/extract-mascot-assets.py`，从 `docs/mascot/` 抠出 10 张 512×512 透明底 WebP（`base`、`base_side`、`home`、`cloud`、`screen`、`alerts`、`settings`、`celebrate`、`night`、`melancholic`，共 `205,898 B` / `201.1 KB` `< 2 MB`），对称补全被相邻合影遮挡的外臂并做边缘去白边，同步刷新 12 张透明 UI PNG 图标。
- **无表情系统 + 事件驱动 CSS 动画**：`mascot.js` / `styles.css` / `pages.js` 移除全部表情代码；平时静止托肚子（`animationName === 'none'`），仅在事件触发播放 `transform`/`opacity` 动画（换装 420ms 转身闪切侧面、点击参考 `idle.mp4` 轻呼吸 3.2s、告警轻颤、完成西装庆祝 2s、10 分钟空闲切换 `melancholic`）；深色模式配暖色柔光描边；关闭零 DOM/定时器/监听/缓存。
- **测试同步**：`ipc-contract.test.js` 校验 `docs/mascot/` 原材料、旧 3D 目录已删、10 张 WebP 有效且无表情文件；`regression.test.js` §32 校验 7 套服装切换、`base_side`、`celebrate`、`melancholic`、无表情系统、静止待机、深色柔光与关闭零 DOM。

## feat/honest-gates（2026-12-28，基于 `main` @ `39ade8d`）

- **落地四项诚实门禁**（不改动任何吉祥物文件）：
  1. **`done_unverified → verified`**：`src/server/queue.js` / `server.js` / `src/executor/executor.js` / `src/server/mcp.js` 与 `ios/AIFarmMonitor/AIFarmMonitor/Models/CloudConsoleModels.swift`；执行者报告完成统一进入 `done_unverified`（禁止直达 `verified`），仅 `POST /api/tasks/:id/verify` 可转 `verified` 或退回 `pending`；兼容历史 `queue.json` `status: 'done'`。
  2. **默认 dry-run 派工**：`POST /api/dispatch` 与 `POST /api/tasks`（`dryRun: true`）复用 `validateTaskCreateRequest()` 保证鉴权一致；桌面端 `src/core/dispatch-preview.js`、`handoff:preview`、`handoff:mark` 与 `member:dispatch` 默认 dry-run，UI 弹窗确认后才真正派发。
  3. **`UNMEASURED` 黄标优先级**：`src/core/honest-status.js` 统一实现 `FAIL > UNMEASURED > PASS`；`models.js` 附加 `gateStatus`；`GET /healthz` 返回 `honestGate`（OCR 未就绪即标 `UNMEASURED`）；桌面端状态栏未查询时显示黄点 `UNMEASURED`。
  4. **Watchdog 故障注入自测**：`src/server/watchdog.js` 默认 `enabled=false`、`status=UNMEASURED`；启动在隔离临时目录验证 `lease_expired`、`heartbeat_timeout`、`worker_abnormal_exit`、`alert_persistence_ack` 四项探针，结果写 `*-selftest.log`（mode `0600`），失败时保持禁用；`POST /api/watchdog/selftest` 默认忽略请求中的 `simulateFault`。
- **验证基线（2026-12-28 实测）**：15 套单元测试 **839** 通过 / 0 失败（core 231 / monitor 152 / server 110 / routing 20 / workspaces 40 / advanced 10 / executor 21 / ipc-contract 76 / e2e 8 / onboarding 27 / workflow 40 / superagent-gui 39 / mcp 17 / screen-monitor 16 / honest-gates 32）；CDP `regression.test.js` **126** 通过 / 0 失败、`responsive.test.js` **17** 通过 / 0 失败（40 张图 0 破图）；`check_swift.js` **30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**。

## PR #33 / #35–#47 合入与 v1.13.0 准备（2026-12-28，`main` @ `21d2ff8`）

**主题：奶蛙抠图版、四项诚实门禁、奶蛙悬浮窗、供应商面板、agy 直派、单实例锁、分档路由、同 Wi-Fi 只读监看；v1.13.0 准备中**

- **PR #33（`feat/mascot-3d`，`39ade8d` 合并）**：停用 Blender 建模，改用 `docs/mascot/` 生成图经 Pillow + NumPy 抠出 10 张 512×512 透明底 WebP（含 `base_side` 转身与 `melancholic` 忧郁云端），无表情系统、事件驱动 CSS `transform`/`opacity` 动画；`ipc-contract.test.js` 与 `regression.test.js` §32 同步校验。
- **PR #35（`feat/honest-gates`，`a8a661e` 合并）**：落地四项诚实门禁——`done_unverified → verified` 完成与复核分离、默认 dry-run 派工、`UNMEASURED` 黄标优先级 `FAIL > UNMEASURED > PASS`、Watchdog 隔离故障注入自测 fail-closed；新增 `tests/honest-gates.test.js` 32 项，单元基线 15 套 839、CDP regression 126。
- **PR #36（`feat/naiwa-float`，`3db718a` 合并）与 PR #41（`feat/naiwa-peek-assets`，`95614d7` 合并）**：奶蛙迁至独立透明悬浮窗口，支持四边停靠；新增 4 张专属边缘探头 WebP（`peek_left / peek_right / hang / sit_edge`）；`tests/naiwa-float.test.js` 17 项。
- **PR #37（`feat/ui-density`，`e5e10e1` 合并）**：高密度图标栏、可折叠分组、右侧检查器与更多菜单。
- **PR #38（`fix/api-contract-ws`，`63b89fd` 合并）**：`ios/tools/api_contract_check.js` 客户端按 RFC6455 发送掩码帧，补回 ping→pong、resync、周期 heartbeat 三项断言，**44/44 全过**（此前 41/44 为脚本过期，服务端与 iOS 客户端不受影响）。
- **PR #39（`feat/readonly-monitor`，`d191433` 合并）**：iPad 同 Wi-Fi 只读 LAN 监看，默认关闭、GET-only、需显式确认；`tests/readonly-monitor.test.js` 15 项。
- **PR #40（`feat/task-tier-routing`，`50f9331` 合并）**：可配置轻活/重活分档路由与 dry-run 覆盖，联动模型与思考强度；`tests/task-tier-routing.test.js` 9 项。
- **PR #42（`feat/executor-gemini-config`，`e8f54ce` 合并）**：实时模型供应商面板与 6 张程序卡片、Gemini 加密 API Key 配置与 HK$78 月度上限硬闸门、1-token 最小测试、`agy` 模型与额度同步、档位联动；`tests/executor-gemini.test.js` 12 项、`tests/provider-panel.test.js` 23 项；无公开 API 程序恒标 `UNMEASURED`，绝不伪造通过。
- **PR #43（`fix/single-instance`，`31a363b` 合并）**：加固 Electron 单实例锁，按 userData 目录锁定并防止重复创建奶蛙悬浮窗；`tests/single-instance.test.js` 8 项。
- **PR #45（`feat/agy-direct`，`3fcf13e` 合并）**：安全只读 `agy -p` 直派通道与前后额度 delta 采样；非法思考强度/空提示词拒绝，额度缺失标 `UNMEASURED`，CLI 异常返回 FAIL；`tests/agy-direct.test.js` 9 项。
- **PR #46 / #47（`ad6f6e0` / `21d2ff8` 合并）**：云端升级预检脚本、Caddy MCP 路由与 MCP 检查清单；目录统一建议 `AI-Farm`、README 版本与 About 卡片同步、备份清单指南。
- **PR #34（`docs/sync-final`，文档最后同步，待合并）**：rebase 到 `main` @ `21d2ff8`，仅改 `.md`，同步 README / AGENTS.md / HANDOVER / DEVELOPMENT_LOG / CHANGELOG / tests README 至 21 套 933、CDP 128、api_contract 44/44，版本号准备 1.13.0；强推更新 PR，不合并。
- **验证基线（2026-12-28）**：单元 **21 套 933 项**（含 PR #45 `agy-direct.test.js` 后当前 22 套实测 940 项，其中 `executor.test.js` 在负载下偶发 4 项租约时序波动）；CDP `regression.test.js` **128** / `responsive.test.js` **17**；`api_contract_check.js` **44/44**；`check_swift.js` **30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**。
- **如实标注**：`ai_dispatch/package.json` 仍为 1.12.0，v1.13.0 版本号切换、打包安装、iOS 云构建首跑与真机验证尚未执行。

## v1.13.0 版本发布（2026-12-28，`release/1.13.0`，基于 `main` @ `dedb76a`）

- **版本号与定版**：`ai_dispatch/package.json`、`ai_dispatch/package-lock.json` 升至 `1.13.0`；`CHANGELOG.md` 定版 `v1.13.0`（汇总 PR #33–#47），同步 `README.md`、`AGENTS.md`、`HANDOVER.md`、`KNOWN_ISSUES.md` 与 `ai_dispatch/tests/README.md`。
- **全量测试（2026-12-28 实测）**：
  - 22 套纯 Node 单元测试（`npm test`）：**944 通过 / 0 失败**（core 231 / monitor 152 / server 110 / routing 20 / workspaces 40 / advanced 10 / executor 21 / ipc-contract 88 / e2e 8 / onboarding 27 / workflow 40 / superagent-gui 39 / mcp 17 / screen-monitor 16 / honest-gates 32 / naiwa-float 17 / readonly-monitor 15 / task-tier-routing 9 / single-instance 8 / executor-gemini 12 / provider-panel 23 / agy-direct 9）。
  - CDP `regression.test.js`：**128 通过 / 0 失败**；CDP `responsive.test.js`：**17 通过 / 0 失败**（34 张图 0 破图）。
  - `ios/tools/api_contract_check.js`：**44 通过 / 0 失败**；`ios/tools/check_swift.js`：**30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**；`ai_dispatch/scripts/ai-bootstrap.js check`：`ok: true`。
- **打包产物（`electron-builder --win`，`afterPack` 图标注入成功）**：
  - NSIS 安装包：`AI 调度台-1.13.0-x64.exe`（`124,788,174` B，SHA-256 `fd13522da7f5d253b33451058d7a98b1266802439c8c2603802c1a9ae8fb52c6`）
  - 便携版：`AI调度台-便携版.exe`（`113,347,382` B，SHA-256 `ab75faf7cb2e96149c5b5ace7834dd4ad99c8184f58e8b4946417598e01e730c`）
  - `win-unpacked/resources/app.asar` 版本确认为 `1.13.0`。
- **备份与静默覆盖安装验证**：
  - 备份 `%APPDATA%\AI 调度台` → `AI 调度台.backup-20261228-173736`（90/90 文件一致），`%APPDATA%\AI 调度台-开发` → `AI 调度台-开发.backup-20261228-173736`（544/544 文件一致）。
  - 静默覆盖安装 `rc=0`，安装目录 `resources/app.asar` 与注册表 `DisplayVersion` 均为 `1.13.0`。
  - 只读 CDP 验证（端口 19231）：`mainCount=1`、`floatCount=1`、`version=1.13.0`（Electron 44.13.3 / Node 24.24.0），数据 `6/1/9`（6 成员 / 1 项目 / 9 任务，安装前后与退出后磁盘一致）；核心面板渲染正常（首页 42 图 0 破图、成员 6 卡 34 图 0 破图、模型供应商 6 卡 29 图 0 破图、告警 22 图 0 破图、设置 About 含 `1.13.0` 与 `AI-Farm` 32 图 0 破图；云端/画面页未加载云端截图时保留 `cloudScreenLightboxImg` 空 `src` 占位）；奶蛙独立悬浮窗 `peek_right.webp`（512×512，116×116px）正常显示。
- **GitHub Release**：发布流程合并 `release/1.13.0` → `main` 后创建 annotated tag `v1.13.0` 并发布 GitHub Release `v1.13.0`（附 NSIS 安装包与便携版）。

## v1.14.0 版本发布（2026-12-29，`release/1.14.0`，基于 `main` @ `907deea`）

- **汇总合入 PR #49–#55**：
  - **PR #49（`fix/mcp-oauth-session`）**：授权页 CSP `form-action` 修复、`oauth-state.json` 原子持久化、TTL 提升、401/403 CSRF 轮换、RFC 9728 `/mcp` 与 `client_secret_basic`。
  - **PR #50（`fix/naiwa-edge-dock`）**：重抠 4 张边缘姿态 WebP、四边无缝贴齐与置顶保活、悬停零裁切高亮不缩放不换装、overshoot 吸附修复、拖出站立露奶肚。
  - **PR #51（`feat/ark-doubao-ping`）**：新增 `executor-ark.js` 与 `net-guard.js` 火山方舟白名单，豆包卡支持 `safeStorage` 加密 Key 与真实 Ping。
  - **PR #52（`fix/codex-mcp-oauth`）**：并入 `state` 8192 raw 回传、Node `maxHeaderSize = 32KB`、RFC 8707 `resource` 全流程校验与绑定、RFC 8252 §7.3 回环动态端口匹配，兼容 Codex CLI 并保持 Gemini 回归通过。
  - **PR #53（`feat/ark-multi-model-routing`）**：火山方舟 20 语言模型目录（各标称 50 万免费 tokens 与用途说明）、自动按任务选模型（日常优先 `Doubao-Seed-Evolving`）、卡片锁定与 dry-run 单次人工覆盖、`ep-...` 绑定映射。
  - **PR #54（`fix/single-instance-cross-mode`）**：跨开发版/正式版命名管道单实例锁与全局单奶蛙守卫，杜绝双开两个奶蛙悬浮窗。
  - **PR #55（`fix/gemini-default-model`）**：Gemini 默认模型切为 `gemini-flash-latest`，不硬编码下线模型。
- **全量验证（2026-12-29 实测）**：22 套纯 Node 单元测试 **976 通过 / 0 失败**；CDP `regression.test.js` **128/0**、`responsive.test.js` **17/0**（34 图 0 破图）；`api_contract_check.js` **44/44**；`check_swift.js` **30 文件 / 132 类型 / 0 错误 / 0 警告**；`ai-bootstrap.js check` 通过。
- **云端部署验证**：VPS `/opt/ai-farm` 切回 `main`（`907deea`）后通过 `/healthz`、`dispatch`、Codex MCP OAuth（PRM/DCR/动态端口/`resource`/1536B raw `state`）、8193B/外部 `resource` 拒绝与 Gemini 回归全链路 HTTPS 实测。

## v1.15.0 版本发布（2026-12-29，`release/1.15.0`，基于 `main` @ `c354a61`）

- **汇总合入 PR #58–#61**：
  - **PR #58（`feat/three-way-task-routing`）**：三路分工路由（`schemaVersion: 3`：轻活→豆包方舟 20 模型自动选优先 `Doubao-Seed-Evolving` / 设计审查→Gemini 动态 Flash 模型 / 重活→Antigravity），向下兼容旧配置，支持人工手动覆盖。
  - **PR #59（`feat/desktop-cloud-executor-auto`）**：`cloud.js` 新增 `autoClaim` 与 `probeCloudConnection`；`executor-manager.js` 注入加密 `ARK_API_KEY`、脱敏、有界退避重连；`handlers.js` 支持无 `payload.messages` 云端任务自动合成与三路执行并保留受控工作区护栏；启动自动拉起执行器。
  - **PR #60（`feat/hig-settings-members-ui`）**：采纳已审计 `dickwu/apple-design-skill` HIG 原则与渐进披露规范，设置页简化为 1400×860 一屏三块（成员/模型服务/云端队列）+ 折叠「更多设置」，成员卡降密度，首页新增 4 列阶段视图，修复深色模式 `.tag.yellow`。
  - **PR #61（`docs/tech-audits-and-roadmap`）**：新增 `docs/audits/2026-12-external-tech-audit.md` 只读安全审计与路线图评估报告（明确 `cad-operations-skill` 禁止安装于公司电脑）。
- **全量验证（2026-12-29 实测）**：22 套纯 Node 单元测试 **994 通过 / 0 失败**；CDP `regression.test.js` **129/0**、`responsive.test.js` **17/0**（34 图 0 破图）；`api_contract_check.js` **44/44**；`check_swift.js` **30 文件 / 0 错误 / 0 警告**；`ai-bootstrap.js check` 通过；`5d1b856..HEAD` 隐私扫描 0 命中。
- **未部署云端生产**：按任务约束未操作 VPS `ssh farm`；本机打包与静默覆盖安装验证详见 PR #62 / 发布汇报。

## v1.15+ · 三方统一大任务 P0–P4（2026-12-29，基于 `main` @ `5ef88e3`）

- **汇总合入 PR #63–#68**：
  - **PR #63（`docs/three-domain-function-map`）**：新增 `docs/architecture/three-domain-function-map.md`，定版一屏三域归属、本地/云端边界、iOS 映射与 `1040×660` 宽度预算。
  - **PR #64（`feat/p0-member-registry`）**：新增 `src/core/member-registry.js`（不可变 `memberId`、`legacyNames[]` 兼容、禁密钥入注册表、运行态分离）；`provider-panel.js` 剥离 `workbuddy`/`gpt`/`metamuse` 回成员域（模型域仅保留 `gemini`/`antigravity`/`doubao`）；`src/server/auth.js` 严格按 `memberId` 鉴权。
  - **PR #65（`feat/p1-status-3d-dict`）**：新增 `src/core/status-dict.js`（三维 `config`/`connection`/`execution` + `config > connection > execution` 根因遮罩 + `FAIL > UNMEASURED > PASS`）；`agents.js` 升 `schemaVersion: 3` 保留全量 v2 字段；iOS `Models.swift` 兼容解码可选 `memberId`/`statusDimensions`。
  - **PR #66（`feat/p2-win-shell-topbar`）**：移除 macOS `.traffic` 按钮，启用 Win11 原生 `titleBarOverlay`（随主题同步，`win:setTitleBarTheme` IPC）；合并为单层 `46px` `#appTopbar`（预留 `144px` Snap 安全区）；新增 `src/renderer/topbar-engine.js`（独立本地执行器/云端信号、4 级异常优先级、6s 防抖、抽屉绑定定位/重试/忽略）。
  - **PR #67（`feat/p3-three-domain-layout`）**：左侧 `48px` 图标栏 + `184px` 侧栏重组为「成员 · 本地 / 模型 · 通道 / 云端 · 远端」（保留 14 个 `data-page`）；新增 `status3DStrip`、成员卡 `memberId` 角标、模型域剥离说明、`T-xxx`/`Q-xxx`/只读画面边界标签；iOS `AgentsView.swift` 增量渲染可选 3D 胶囊。
  - **PR #68（`feat/p4-visual-convergence`）**：清理死 `.titlebar`/`.traffic`/`.topbar` CSS 与 `body.folded` 选择器、对齐 8px 栅格与整数像素图标渲染、修复 `1040px` `新增 Agent` 换行及 `1400px` `#topbarExceptionBtn` 可见性、产出并目视检查 3 张开发态截图、同步全量文档。
- **全量验证（2026-12-29 实测）**：25 套纯 Node 单元测试 **1018 通过 / 0 失败**；CDP `regression.test.js` **131/0**、`responsive.test.js` **17/0**（34 图 0 破图）；`api_contract_check.js` **44/44**；`check_swift.js` **30 文件 / 135 类型 / 0 错误 / 0 警告**；`ai-bootstrap.js check` 通过；`5ef88e3..HEAD` 隐私扫描 0 命中。
- **未验项 / 边界**：未部署 VPS `ssh farm`，未修改 `%APPDATA%\AI 调度台`，未重打安装版桌面包；Win11 安装版 Snap Layout 悬停与 iOS 真机编译签名待后续验证。

## v1.16.0 版本发布（2026-12-29，`release/1.16.0`，基于 `main` @ `65c180c`）

- **汇总合入 PR #63–#69**：在 P0–P4 基础上完成 **PR #69（`fix/p5-three-party-acceptance`）** 三方验收修补：`evaluateCloud3DStatus` 接入云端/设置页三维条、顶栏健康态收敛并删除重复 `#gsAlert`、`topbar-engine.js` trailing-edge 防抖/故障指纹聚合/恢复自动解除忽略、`member-registry.js` 深层递归密钥扫描/持久化 `memberId` 不可变/改名复用 `preferLegacy`、停用≠故障与历史失败分离、`settings` 移至 `icon-rail` 底部、非 Win `frame: true`、胶囊字号 ≥ `11.5px`、`DESIGN.md` 同步 v1.16.0、`api_contract_check.js --fixture`（45/45 零 SKIP）。
- **全量验证（2026-12-29 实测）**：25 套纯 Node 单元测试 **1030 通过 / 0 失败**；CDP `regression.test.js` **132/0**、`responsive.test.js` **17/0**（34 图 0 破图）；`api_contract_check.js` live **44/0** / `--fixture` **45/0**；`check_swift.js` **30 文件 / 135 类型 / 0 错误 / 0 警告**；`ai-bootstrap.js check` 通过；`5ef88e3..HEAD` 隐私扫描 0 命中。
- **打包与安装验证**：详见 GitHub Release `v1.16.0` 与发布汇报（云端 VPS `ssh farm` 未部署）。


## 全仓清理 Tailscale 与本地只读监控通道（2026-12-29，`chore/remove-tailscale-cloud-only`，基于 `main` @ `8692694`）

- **目标**：全仓删除桌面端本地只读监控通道（`src/monitor/*`、`readonly-monitor.js`）、`server.cer` 与自签名证书脚本（`monitor-cert.js`、`monitor-autostart.ps1`、`start-monitor.bat`）及 Tailscale IP 配置；桌面端与 iOS App 全面指向公开云端 HTTPS 服务 `https://farm.dannyhsu.top`。
- **桌面端改动**：
  - 删除 `ai_dispatch/src/monitor/`、`src/core/readonly-monitor.js`、`scripts/monitor-cert.js`、`scripts/monitor-autostart.ps1`、`start-monitor.bat`、`tests/monitor.test.js`、`tests/readonly-monitor.test.js`。
  - 清理 `src/main.js`、`src/ipc.js`、`src/preload.js`、`src/renderer/pages.js`、`src/renderer/app.js`、`package.json`（含移除 `monitor-src/*` 打包资源）、`scripts/ai-bootstrap.js` 及 `tests/{e2e,routing,workspaces,ipc-contract,onboarding,ios-swift-audit}.test.js`。
  - `src/core/cloud.js` 导出 `DEFAULT_SERVER_URL = 'https://farm.dannyhsu.top'`，设置页 `#cloudServerUrl` 默认预填 `https://farm.dannyhsu.top`；`ipc-contract.test.js` 增加负向断言防止 `readonlyMonitor:*` 回流。
- **iOS 端改动（纯云端 HTTPS）**：
  - 删除 11 个旧本地监控 Swift 文件（`APIClient`、`WebSocketClient`、`Models`、`OverviewView`、`AgentsView`、`TasksView`、`TaskDetailView`、`LogsView`、`ResultsView`、`FilePreviewView`、`SystemView`）。
  - 新增 `Services/APIError.swift`，将 `ErrorBody` 移至 `CloudConsoleModels.swift`；`ServerConfig.swift` 预置 `defaultCloudURL = "https://farm.dannyhsu.top"` 并在启动时清理历史遗留本地监控 UserDefaults/Keychain 项；`RootView.swift` 收敛为 3 个云端标签（遥控台 / 画面 / 设置）；`SettingsView.swift` 移除 Windows 主机 IP、Tailscale、`server.cer` 引导与明文 HTTP 调试开关；`Info.plist` 移除 `NSAppTransportSecurity`（`NSAllowsLocalNetworking`）与 `NSLocalNetworkUsageDescription`，采用系统标准严格 ATS，`CFBundleURLName` 对齐为 `com.aifarm.monitor`。
  - 重写 `ios/tools/api_contract_check.js` 对接云端队列服务（`src/server/server.js`），更新 `.github/workflows/desktop-ci.yml` 与全套文档。
- **实测结果（2026-12-29）**：
  - `npm test`：**24 套 869 通过 / 0 失败**（无需 OpenSSL）；
  - CDP `regression.test.js`：**132/0**、`responsive.test.js`：**17/0**（34 图 0 破图）；
  - `ios/tools/gen-xcodeproj.js` + `check_swift.js`：**20 文件 / 64 类型 / G1–G5 审计 56 类型 / 0 错误 / 0 警告**；
  - `ios/tools/api_contract_check.js --fixture`：**19/19 通过**；
  - `ai-bootstrap.js check` 通过；`git diff main` 隐私扫描 **0 命中**。
- **未验项**：iOS 真机签名与实机运行（unsigned IPA 需经 Apple 签名或 Sideloadly 重签方可装机）、桌面正式版打包与静默覆盖安装、APNs 远程推送。

## 双端工作入口与结果复核（2026-12-31，`feature/simplify-desktop-ios`）

- Windows 收拢为五个主导航入口。原有派发、运行、审核、历史和高级工具保留在所属分组。模型、成员探测和云端连接回到各自管理页，画面和告警各有入口。
- iOS 三个主标签为任务、画面和设置。全部任务与待处理共享工作区筛选，画面页集中展示执行器状态，设置页集中显示连接和实时活动。
- Windows 新增 `cloud:taskDetail` 读取既有云端任务详情，返回展示需要的字段并清理已知令牌。Windows 与 iOS 复用云端复核接口和现有角色约束，在详情中展示现有结果，复核通过或退回都要二次确认。
- 隔离实测：`npm test` 25 套 890 项、Electron 回归 133 项、响应式 17 项，均通过。Windows 实际打开两项合成任务结果，确认前任务均维持待复核，确认后分别更新为已复核与待执行。
- `ai-bootstrap.js check` 通过。`npm run pack` 生成未签名 Windows 目录包，使用本机已安装的 Electron 44.13.3 分发文件。
- iOS 静态自检 20 个文件、0 错误、0 警告，`--fixture` 和 `--cloud-only` 各 41 项通过。契约测试覆盖同工作区复核、执行器和跨工作区拒绝。当前 Windows 环境跳过 Swift 实际解码，待 macOS 编译、签名和真机验收。

## 串行任务的证据交接（2026-12-31，`feature/simplify-desktop-ios`）

- 子任务与汇总继承父任务工作区、输入文件和模板约束，子任务保留指定的验收标准和执行方式。拆解校验当前视图对父任务的工作区访问权限。
- 回收结果时在既有派发台账记录结果文件。生成后续交接只引用显式依赖中同工作区或共享的结果。摘要与文件引用随审核通过的结果传递，旧任务的产物字段仍可展示。
- 回归用两位合成成员复现工作区和验收字段丢失，并验证前置待审核时拒绝派发下游。两步均获审核后，汇总能引用双方结果。Node 全量测试 25 套 896 项，桌面回归 133 项，响应式 17 项。
- 隔离云端工单验证成员提案、管理员放行、Windows 真实轮询、测试处理器落盘和独立成员复核。执行器和其他工作区身份均无法复核。真实平台调用与本地到云端的自动交接仍待验收。
- 重打 Windows 未签名目录包，核对包内 IPC、交接模块、云端队列页面和执行器与当前源码一致。

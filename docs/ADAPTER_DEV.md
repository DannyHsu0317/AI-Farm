# ADAPTER_DEV.md · Agent Adapter 与 Model Provider 扩展指南

目标：后续新增 AI 平台或模型时，尽可能通过**新增配置、适配器条目或 Provider 配置**完成，不改调度中心核心代码；同时坚持「按平台实际开放接口实现，不虚构自动控制能力」。

## 1. 统一 Agent Adapter（`ai_dispatch/src/core/agents.js`）

`buildAgentView(name, member, opts)` 输出 `schemaVersion=3`（向后兼容 v2 字段）的统一视图，供桌面工作台与调度中心使用：

- 标识：`agentId / displayName / type / role / platform`；
- 能力：`capabilities / specialties / taskTypes / availableTools / supportedTaskTypes`；
- 调度字段：`schedulingPriority / maxConcurrency / costLimit / providerId`；
- **三态状态分离**：`modelStatus`（模型服务可用性）、`connectionStatus`（平台连接，access+conn）、`executionEnvironmentStatus`（模型接口 / 本机客户端 / 外部平台 / 人工交接）；
- 运行态与统计：`currentTask / heartbeatAt / lastError / usageStatistics / permissionScope`。

新增成员字段时：同步 `config.js`（normalize / denormalize / upgradeMembers）、`members.js` 视图、`agents.js` 视图、默认配置、渲染层表单与测试；涉及云端 API 字段时同步 iOS `CloudConsoleModels.swift` 与 `api_contract_check.js`。

## 2. 平台适配器（`src/core/platforms.js` + `config/platforms.default.json`）

内置适配器描述（均为真实可解释的连接协议，不虚构能力）：

| connectionType | 含义 | 真实性 |
| --- | --- | --- |
| `openai-compatible-api` | 通过 OpenAI 兼容 HTTP 接口调用模型 | 已实现 HTTP 调用封装（需密钥、需启用） |
| `workbuddy-cli` | 本机 WorkBuddy CLI | 需本机安装并独立登录授权，探测通过才算可用 |
| `local-client` | 本机其他客户端（启动 exe/路径） | 仅可打开客户端并手动交接 |
| `web-manual` | 网页手动入口（仅 https） | 只打开浏览器，不自动控制网页 |
| `manual` | 纯手动交接 | 生成提示词/记录结果，不自动执行 |

用户级扩展：在 `%APPDATA%\AI 调度台(-开发)\platforms.json` 写入自定义平台目录条目（结构同 `config/platforms.default.json`），重启后由 `platforms.js` 合并加载；增删改查 IPC 为 `platforms:list / platforms:add`。

安全约束：
- 只允许已实现的 `connectionType`；未知协议会被校验拒绝，不能用 JSON 虚构一个"自动适配器"；
- 网页入口仅 `https://`，本机回环与特定本机客户端除外；
- 未探测/未授权的平台在 Adapter 中状态保持"未验证/未连接/未接入"，绝不显示在线。

### 新增一个真实平台适配器的推荐步骤

1. 明确平台官方能力边界（有 API 才做 API 自动化；无 API 只能手动/半自动）；
2. 在 `config/platforms.default.json` 增加条目（id、name、connectionType 等）；
3. 如为新的协议类型：
   - 在 `src/core/` 新文件实现探测/调用函数（失败如实返回，含超时）；
   - 在 `src/core/platforms.js` 支持该 `connectionType` 的校验；
   - 在 `src/core/members.js` 的 `classifyMember` / 派发路径接入（仅真实成功才置可用）；
   - 在 `src/core/agents.js` 映射三态状态；
   - 在 `src/ipc.js` / `preload.js` 暴露必要入口并写测试；
4. 不修改调度中心核心：调度只依赖成员能力字段与 Adapter 三态状态；
5. 在 `docs/handover/ARCHITECTURE.md`、`DECISIONS.md`、`tests/` 补充说明与用例。

## 3. Model Provider 扩展（`src/core/models.js` + `config/models.default.json`）

Provider 配置字段：

```json
{
  "id": "my_provider",
  "name": "我的模型服务",
  "baseUrl": "https://api.example.com/v1/chat/completions",
  "apiKeyEnv": "MY_PROVIDER_API_KEY",
  "defaultModel": "model-name",
  "models": ["model-name"],
  "capabilities": ["chat", "function-calling"],
  "enabled": false,
  "timeoutMs": 60000,
  "retry": 1
}
```

规则：
- `apiKeyEnv` 只存**环境变量名**；`validateProvider` 拒绝疑似密钥值（如 `sk-...`）且不回显；
- 远程接口必须 `https://`，本机回环允许 `http://localhost / 127.0.0.1`；ID 必须为小写字母/数字/下划线/连字符（1–40 位）；
- 用户 `models.json` 为空 `providers: []` 是有效状态，不回退默认列表；
- 桌面端「模型服务」页可新增/编辑/删除 Provider；被 Agent 引用时拒绝删除；
- `callModel` 只实现 OpenAI 兼容 chat/completions 协议；新协议需在 `models.js` 增加真实实现并测试，不能仅改配置就宣称支持；
- **Function Calling 安全边界**：`callModel` 只透传 tools 声明并原样上报 `tool_calls`，绝不自动执行工具；执行权在调度中心与人工审批；
- 用量记录在 `data/model-usage.json`，成员月度/单次 Token 限制在 `models:call` 服务端强制截断与拦截。

## 4. 调度中心如何消费扩展（无需改动核心）

`src/core/scheduler.js` 只读取成员标准化字段与运行态/用量：
- 排除不可用：停用、命中 `notSuitableFor`、并发已满、月度 Token 超限、全局并行上限已满；
- 打分：任务类型、专业领域、能力标签、适合任务、优先级、总调度官加分；
- 配置存于用户目录 `scheduler.json`（`coordinator / parallelLimit / autoRecommend`）；
- `task:split` 支持串行依赖链、并行、自动推荐负责人与总调度官汇总；`task:transfer`、`task:retry`、`project:aggregate` 均在 IPC 层校验。

新增平台/模型后，只需把成员配置指向新的 `platform` / `providerId`，调度与任务逻辑自动生效。
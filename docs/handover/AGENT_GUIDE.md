# AGENT_GUIDE · 六个 AI 成员指南

> 交接文件 · v1.9.0 更新（2026-12-22）：下列 6 名成员是**默认示例**（`config/members.default.json`），
> 系统已支持动态新增/编辑/删除/启停任意数量 Agent，不再固定为六个。
> 默认六名成员均为手动交接配置（无 API Key / url / model）；真实用户数据（`%APPDATA%\AI 调度台\data\members.json`）可能已被用户修改。
> 官方接口派发的先决条件：`conn=可用`（默认配置无成员满足）。动态字段与调度规则见本文末尾第 9 节。

| 成员 | 岗位 | 接入方式 | access | conn | 来源 | 客户端 | 网页入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GPT | 总指挥 | 手动交接 | 未配置 | 未验证 | 手动交接 | 无 | 无 |
| WorkBuddy | 执行 | 手动交接 | 手动交接 | 未验证 | 真实探测 | **有** | 无 |
| Gemini | 审查 | 手动交接 | 手动交接 | 未验证 | 手动交接 | **有** | 无 |
| Antigravity | 执行 | 手动交接 | 手动交接 | 未验证 | 手动交接 | **有** | 无 |
| 豆包 | 文案 | 手动交接 | 未配置 | 未验证 | 手动交接 | 无 | 无 |
| Meta Muse | 外部 AI Agent | 手动交接 | 手动交接 | 未验证 | 手动交接 | 无 | **有**（https） |

代码位置总览：
- 成员标准化/运行态：`ai_dispatch/src/core/members.js`（memberView / agentStateOf / classifyMember / runCli）
- 配置：`ai_dispatch/config/members.default.json`（默认）+ 用户数据 `members.json`（运行）
- 工作台按钮表：`ai_dispatch/src/renderer/pages.js` → `WB_BUTTONS`
- 统一视图：`ai_dispatch/src/core/agents.js` → `buildAgentView`

---

## 1. GPT（ChatGPT）—— 总调度官 / 技术顾问

- **岗位职责**：需求理解、任务拆解、分配协调、结果审核、最终报告（统筹角色）。
- **当前接入状态**：手动交接 / access=未配置 / 无 API 配置 / 展示状态=未连接。
- **已实现能力（真实可用）**：
  新建调度任务、智能分配成员（规则匹配推荐）、指定成员执行、并行任务管理、
  查看协作关系（事件流）、审核执行结果（跳审核区）、要求返工、生成最终报告（写入输出目录）、
  查看决策记录、查看调度日志。
- **未实现（工作台已标注未接入）**：自动拆解任务、交叉验证——依赖模型服务密钥。
- **接入方式**：手动交接。若要启用模型能力：走"模型服务"页（GLM 等 Provider）或
  把成员连接改为 `mode=api` + url + model + env（环境变量名）。
- **代码位置**：`src/renderer/pages.js`（WB_BUTTONS.GPT）、`src/ipc.js`（task:create 等）、
  `src/core/tasks.js`（依赖/状态机）。
- **需要什么授权**：模型 API Key（环境变量）即可解锁两个未接入按钮。
- **已知限制**：官方 CLI 派发（member:dispatch）要求 conn=可用，当前不满足；不会伪装成功。

## 2. WorkBuddy —— Windows 本机执行官 / 系统集成工程师

- **岗位职责**：Windows 本机操作、脚本执行、部署、系统集成、Native Bridge 管理。
- **当前接入状态**：手动交接 / conn=未验证 / 来源=真实探测 / **本机客户端已探测到**。
  官方 CLI（codebuddy）需独立授权后 conn 才会变"可用"（probeWorkBuddy 真实探测）。
- **已实现能力**：文件浏览器/文件信息（file:list 输出目录）、开发环境（systemInfo）、
  Native Bridge 状态、执行日志；手动交接全流程。
- **未实现（已标注未接入）**：桌面状态、窗口列表、前台窗口、任务栏、系统托盘、屏幕截图、
  脚本执行、服务状态、部署状态（Native Bridge 尚无这些能力，见 KNOWN_ISSUES）。
- **接入方式**：客户端路径在成员配置（支持 ${HOME} 占位符）；官方接口需 `codebuddy /login`
  或 CODEBUDDY_API_KEY（中国版另需 CODEBUDDY_INTERNET_ENVIRONMENT=internal）。
- **代码位置**：`src/core/members.js`（probeWorkBuddy/runCli/findWBCli）、`src/core/bridge.js`、
  `src/ipc.js`（client:open / client:detect）。
- **需要什么授权**：CLI 独立登录授权（官方派发）；脚本执行属高风险，未实现且需要授权设计。
- **已知限制**：桌面端登录态不与 CLI 共享；探针真实调用，未授权绝不显示可用。

## 3. Gemini —— 多模态分析官 / 视觉研究员

- **岗位职责**：图片/视频/扫描件/图纸分析、OCR、报告。
- **当前接入状态**：手动交接 / conn=未验证 / 本机客户端已探测到。
- **已实现能力**：手动交接全流程、导出分析报告（写入输出目录）。
- **未实现（已标注未接入）**：上传图片分析、批量对比、视频分析、PDF 解析、OCR、图纸识别、
  缺陷分析、版本差异、图片生成——均需平台 API 授权或多模态模型服务。
- **接入方式**：手动交接；多模态能力等待模型服务层接入具备 vision 的 Provider（如 Gemini 官方 API）。
- **代码位置**：`src/renderer/pages.js`（WB_BUTTONS.Gemini）、`src/core/models.js`（vision 能力位）。
- **需要什么授权**：GEMINI_API_KEY（环境变量）+ 在模型服务页启用 gemini Provider。
- **已知限制**：models.default.json 的 gemini Provider 默认 enabled=false；未配置密钥时探针如实报"未配置密钥"。

## 4. Antigravity —— 软件工程师 / 编程开发官

- **岗位职责**：架构设计、代码开发、测试调试、Git、构建。
- **当前接入状态**：手动交接 / conn=未验证 / 本机客户端已探测到。
- **已实现能力**：创建开发任务、分析项目结构（项目目录清单）、生成开发报告、手动交接全流程。
- **未实现（已标注未接入）**：技术方案设计、代码生成/修改、执行测试、Bug 调试、代码审查、
  Git 差异/提交、构建程序——依赖平台 API 授权或执行器（避免未授权执行任意命令）。
- **接入方式**：手动交接；与 WorkBuddy 分工——本机操作归 WorkBuddy，代码开发归 Antigravity，可互相交接。
- **代码位置**：`src/renderer/pages.js`（WB_BUTTONS.Antigravity）、`src/core/tasks.js`（taskType）。
- **需要什么授权**：平台 API（当前无公开接口）或模型层代码能力；Git 集成需要另行实现。
- **已知限制**：所有代码写入类操作未接入，防止未授权修改本机代码。

## 5. 豆包 —— 中文内容官 / 日常辅助助手

- **岗位职责**：中文写作、润色、翻译、会议纪要、文档整理。
- **当前接入状态**：手动交接 / access=未配置 / 无客户端 / conn=未验证。
- **已实现能力**：资料整理（输出目录清单）、工作报告、导出文档（writeOutput 真实写盘）、手动交接全流程。
- **未实现（已标注未接入）**：中文写作/润色/翻译/纪要/总结/行动事项/繁简转换/术语统一/说明书——
  全部依赖模型服务密钥。
- **接入方式**：手动交接；模型能力走模型服务层（豆包官方 API 或 GLM 等 Provider）。
- **代码位置**：`src/renderer/pages.js`（WB_BUTTONS.豆包）、`src/core/models.js`。
- **需要什么授权**：任意已启用 Provider 的 API Key。
- **已知限制**：未配置密钥时这些按钮全部保持"未接入"，不会输出占位内容。

## 6. Meta Muse —— 长期事务执行官 / 跨应用助理

- **岗位职责**：浏览器自动化、跨应用操作、长期事务跟踪。
- **当前接入状态**：手动交接 / 有网页入口 / 展示状态**恒为"未连接"**（设计如此）。
- **已实现能力**：打开浏览器入口（仅 https）、新建长期任务、待跟进事项、执行轨迹、
  待人工审批、授权记录、手动交接全流程（含授权记录登记）。
- **未实现（已标注未接入）**：网页任务/资料搜集/浏览器会话/已授权应用/邮箱/日历/监测/变化报告——
  **平台未提供可调用的官方 API / OAuth / MCP，接不了就是接不了**（调研见 docs/15）。
- **接入方式**：仅手动交接 + 人工在平台内逐次批准敏感操作 + authRecord 留痕。
- **代码位置**：`src/core/members.js`（webEntryOf / AGENT_STATE）、`src/renderer/app.js`（doHandoff 外部提示）、
  `docs/15_MetaMuse接入可行性报告.md`。
- **需要什么授权**：无（平台无接口可授权）；若未来平台开放 API，再走接入判定。
- **已知限制**：调度台无法验证登录状态；不提供官方接口派发；敏感操作必须人工确认。

---

## 9. v1.9.0 动态 Agent 补充说明

- 成员数量不再固定：默认 6 名只是示例，可新增、编辑、改名、停用、删除；删除的默认成员用墓碑记录，`upgradeMembers` 不会补回；有进行中任务（等待交接/运行中/等待人工确认）的成员拒绝删除。
- 每个成员在原有字段外支持：`platform`（平台说明）、`specialties`（专业领域）、`taskTypes`（适合任务类型）、`schedulingPriority`（1–10 调度优先级）、`maxConcurrency`（最大并发）、`costLimit.monthlyTokens / maxTokensPerCall`（成本/Token 限制）、`providerId`（绑定的模型服务商）。
- 接入方式保持三态事实标注：手动交接 / 本地客户端 / OpenAI 兼容 API / 网页手动；未探测、未授权、无密钥时如实显示"未验证 / 未连接 / 未配置密钥 / 未接入"，不伪造在线。
- 调度中心（规则打分）只依赖成员字段与运行态：停用、命中「不适合」规则、并发已满、月度 Token 超限、全局并行上限满都会被排除；推荐结果可解释，不自动改写任务负责人（自动拆解/自动派发需用户确认并配置可用模型后才可使用）。
- 任务拆解、转交、重试与项目结果汇总通过 IPC 服务端强制校验；`assignmentRuleHit` 在创建/拆解/转交/派发处统一拦截。
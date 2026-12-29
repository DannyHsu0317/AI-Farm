# 三域架构与功能映射表（v1.15+ 定版）

> **目的**：在改写成员注册中心、三维状态字典、Windows 壳层顶栏与三域布局之前，统一桌面端、云端服务与 iOS 纯云端的功能归属、边界契约与命名心智。
> **五原则**：① 一屏三域（成员 / 模型 / 云端）；② 成员唯一注册中心（不可变 `memberId`）；③ 状态三维（配置 / 连接 / 执行）+ 根因遮罩；④ 顶栏异常优先 + 本地/云端拆分信号；⑤ Apple 原则 Windows 原生落地（无 macOS 交通灯，`titleBarOverlay` 单层 46px 顶栏，8px 栅格）。

---

## 1. 一屏三域功能映射表

| 所属域 | 边界 | 页面 / 模块 (`data-page`) | 核心职责 | 数据真值源（不存密钥明文） |
| --- | --- | --- | --- | --- |
| **成员域（本地）** | 本地项目与执行主体 | `members`（成员管理） | 成员注册中心、新增/编辑/启停/删除、分配规则 | `%APPDATA%\AI 调度台\data\members.json`（仅 `memberId` / `displayName` / `legacyNames`，运行态不落盘） |
| **成员域（本地）** | 本地项目与执行主体 | `workbench`（成员工作台） | 成员专属操作视图、未接入能力诚实标注、本地执行日志 | 运行态内存 + `members.json` + `history.json` |
| **成员域（本地）** | 本地项目与执行主体 | `home`（本地任务） | 本地项目任务（`T-xxx`）队列卡片与 4 列生命周期阶段视图 | `data\projects.json` |
| **成员域（本地）** | 本地项目与执行主体 | `dispatch`（派发与赛马） | 本地任务手动交接、`dry-run` 预览、**双模型赛马发起** | `projects.json` + `handoffDir` |
| **成员域（本地）** | 本地项目与执行主体 | `running`（运行区） | 本地运行中任务与实时进度 | 内存运行态 + `projects.json` |
| **成员域（本地）** | 本地项目与执行主体 | `review`（审核与批注） | 本地任务结果验收、退回返工、**逐段批注**、**赛马人工选胜** | `projects.json` + `pendingDir` |
| **成员域（本地）** | 本地项目与执行主体 | `library`（项目资料库） | 项目原件（只读）/输出（可写）目录与项目列表 | `projects.json` + 本地目录 |
| **成员域（本地）** | 本地项目与执行主体 | `history`（本地历史） | 本地调度、派发、审核审计日志 | `data\history.json` |
| **模型域（通道）** | 本机模型配置 / API 通道 | `models`（模型服务） | **仅管理真实 Model Provider / CLI**：`Gemini API`、`豆包（火山方舟 20 模型）`、`Antigravity (agy CLI)` + 自定义 OpenAI 兼容服务商 CRUD + 三路分工规则 + Token/HK$ 用量 | `models.json`（只存环境变量名）+ `provider-panel.json`（无密钥）+ `provider-panel-secrets.json` / `executor-gemini.json`（`safeStorage` 加密） |
| **模型域（通道）** | 本机工具协议 | `mcp`（MCP 工具） | 本地 MCP 能力登记与待验证清单 | `data\mcp.json` |
| **云端域（远端）** | 远端队列 / 远端执行 | `cloud`（云端队列） | 远端任务（`Q-xxx`）队列状态、审批、待验 `done_unverified`、Watchdog 自测、调度模式开关、桌面执行器启停 | 远端 VPS `/api/*`（`auth.js` 严格只按 `memberId` 关联）+ `cloud-panel.json`（令牌 `safeStorage` 加密） |
| **云端域（远端）** | 远端只读监看 | `screen`（画面监测） | 远端执行器快照缩略图、时间轴与原生灯箱（OCR 缺省标 `UNMEASURED`） | 远端 `/api/screenshots` |
| **云端域（远端）** | 远端告警中心 | `alerts`（云端告警） | 远端 Watchdog / 画面卡死 / 等待确认告警确认与处理 | 远端 `/api/alerts` |
| **云端域（远端）** | 三域总览入口 | `settings`（设置总览） | 一屏三域汇总卡片（成员 / 模型服务 / 云端队列 + 自动领活开关）；低频项收纳于 `<details id="settingsMoreDetails">` | 各域配置汇总 |

### 关键剥离决定
- **`WorkBuddy` / `GPT` / `Meta Muse`** 无公开直连 API 凭据/探针通道，**从 `provider-panel.js` 剥离并归还成员域**（模型域只保留真实通道 `gemini` / `antigravity` / `doubao`）。历史备注由 `readLegacyMemberCardNotes()` 只读兼容读取，不丢失用户数据。

---

## 2. 易混淆能力归属与本地 / 云端分界

| 能力 | 所属域 | 本地 / 云端分界 | 标识与数据规则 |
| --- | --- | --- | --- |
| **任务（Tasks）** | 双轨明确区分 | **本地项目任务**归成员域 `home`；**远端队列任务**归云端域 `cloud` | 编号前缀强制区分：`T-xxx` = 本地项目任务；`Q-xxx` = 云端队列任务；不在同一视图混写而不贴标签 |
| **双模型赛马（Race）** | 发起与选胜在**成员域**，执行调用**模型域** | 本地操作发起，仅调用已配置真实 Provider，结果人工点选回写本地 `review` | 绝不自动选胜；不经由云端队列派发 |
| **画面监测（Screen）** | **云端域**（远端只读监看） | 远端执行器周期上报截图与哈希，桌面端只读拉取浏览 | OCR 缺失或降级恒标 `UNMEASURED`；仅做观测不自动点击 |
| **成员鉴权（Cloud Auth）** | **云端域 ↔ 成员注册中心** | `src/server/auth.js` 仅绑定不可变 `memberId` | 展示名 `displayName` 可改，永不作为鉴权主键 |

---

## 3. 成员唯一注册中心契约（P0）

- **不可变主键**：`memberId`（ASCII 小写字母/数字/`_`/`-`，默认 6 成员固定映射：`gpt` / `workbuddy` / `gemini` / `antigravity` / `doubao` / `meta_muse`）；`id` 保持与 `memberId` 一致以兼容旧代码与 iOS。
- **展示名与旧名兼容**：`displayName` 供 UI 展示，改名时**不得修改 `memberId`**，旧名称自动追加至 `legacyNames[]`；历史任务 `owner` 与项目 `disabledMembers` 同时兼容 `memberId` / `displayName` / `legacyNames`。
- **零密钥入注册表**：`assertNoSecretsInMember()` 拒绝 `env` 填入真实密钥值、剥离 URL 凭据并禁止写入 `apiKey` / `apiKeyEnc` / `secret` / `token` / `password`。
- **运行态与持久化分离**：`status`、`currentTask`、`startedAt`、`elapsed`、`result`、`log`、`agentState`、`statusDimensions` 等运行态字段绝不落盘至 `members.json`。

---

## 4. 状态三维正交字典与根因遮罩（P1）

每类主体统一返回 `statusDimensions`（`schemaVersion: 3`，全量保留 v2 旧字段）：

- **三维定义**：
  1. `config`（配置维）：是否启用、必填参数/URL/模型/密钥环境变量是否齐备；
  2. `connection`（连接维）：通道探测/云端心跳/CLI 可用性；
  3. `execution`（执行维）：当前运行态、报错、配额超限或任务执行结果。
- **诚实门禁**：每维 `gate` 严格取值 `PASS`（绿）/ `UNMEASURED`（黄）/ `FAIL`（红），聚合优先级 **`FAIL > UNMEASURED > PASS`**。
- **根因遮罩（`配置 > 连接 > 执行`）**：
  - `config` 为 `FAIL` 或阻断型未就绪（如停用、缺必填配置）→ 下游 `connection`、`execution` 置灰（`blocked: true, blockedBy: 'config', effectiveGate: 'UNMEASURED', displayTone: 'muted'`），标「受阻」；
  - `config` 正常但 `connection` 为 `FAIL` 或阻断型未就绪 → 下游 `execution` 置灰（`blocked: true, blockedBy: 'connection', effectiveGate: 'UNMEASURED', displayTone: 'muted'`），标「受阻」；
  - 顶层 `rootCause` 始终指向最上游首个异常维度，避免把“没配 Key”误报成“执行崩溃”。

---

## 5. 顶栏异常优先规范（P2）

- **单层 46px 顶栏 + Windows 原生 `titleBarOverlay`**：移除 macOS 红黄绿 `.traffic` 圆点，右侧预留 `144px` Win11 原生窗口按钮（支持 Snap 分屏，随深浅色同步颜色）。
- **本地 / 云端信号拆分**：`#gsExecutor`（本地执行器）与 `#gsCloud`（云端队列）独立显示，互不混淆。
- **异常优先级**：
  1. `priority: 10` — 执行器崩溃 / 云端断连
  2. `priority: 20` — 画面卡死 / 等待确认
  3. `priority: 30` — 任一维度 `FAIL`
  4. `priority: 40` — 阻断级 `UNMEASURED`
- **交互**：默认展示健康摘要或最高优异常 + `+N 项` 抽屉；**防抖 6 秒（5–10 秒区间）**；每条异常绑定 **定位 / 重试 / 忽略**。

---

## 6. iOS 纯云端心智同步映射表

> 桌面本地只读监控通道与 Tailscale 架构已全仓下线，iOS 端全面收敛为纯云端 HTTPS 3 标签（默认直连 `https://farm.dannyhsu.top`）。

| 桌面三域 | iOS 标签页 (`AppTab`) | 契约说明 |
| --- | --- | --- |
| 云端域（远端队列 / 审批 / 告警 / 执行器） | `遥控台`（`.console`） | 对接云端 `/healthz`、`/api/tasks*`、`/api/alerts*`（`CloudConsoleModels.swift`） |
| 云端域（远端画面只读监看） | `画面`（`.screens`） | 对接云端 `/api/screenshots*`（`ScreenMonitorModels.swift`） |
| 云端连接 / 通知 / 灵动岛配置 | `设置`（`.settings`） | 强制 HTTPS + Keychain，移除本地监控通道与明文 HTTP 调试开关 |

---

## 7. `1040×660` 最小视口宽度预算（8px 栅格）

| 区域 | 宽度 / 高度 | 约束 |
| --- | --- | --- |
| 单层顶栏 `#appTopbar` | 高 `46px`（区间 44–48px） | 右侧预留 `144px` Win11 原生控件安全区，次要文案在 `≤1180px` 折叠 |
| 图标栏 `.icon-rail` | 宽 `48px` | 固定三域入口（成员 / 模型 / 云端）+ 右栏开关 |
| 侧栏 `.sidebar` | 宽 `184px` | 项目切换 + 三域折叠菜单 |
| 右侧检查器 `.right-inspector` | 宽 `264px`（`≤1180px` 自动隐藏） | 释放主内容宽度 |
| 主内容区 `.content` | **`1040 - 48 - 184 = 808px`**（无右栏） | 任意卡片/表格 `scrollWidth <= clientWidth`，零横向溢出 |

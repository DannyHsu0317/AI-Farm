# FIRST_RUN_SETUP.md · 首次启动配置说明

## 1. 启动

```powershell
cd ai_dispatch
npm install
npm start
```

- 开发版用户目录：`%APPDATA%\AI 调度台-开发\`
- 安装版用户目录：`%APPDATA%\AI 调度台\`
- 可用 `node scripts/ai-bootstrap.js init --input answers.json --mode installed` 直接生成安装版配置；或加 `--user-data-dir <目录>` 自定义隔离目录。

## 2. 配置成员（Agent）

进入「成员管理」或「成员工作台」：

- **新增 Agent**：点「新增 Agent」，名称必填；ID 只能包含字母、数字、下划线、连字符；头像可选内置模板或本地图片（PNG/JPG/WEBP/GIF，≤300KB）。
- **可配置字段**：角色/职责、平台、专业领域（`specialties`）、能力标签、任务类型（`taskTypes`，如 `analyze/write/review/approve`）、适合/不适合关键词、权限（只读/可编辑/管理员）、调度优先级（1–10）、最大并发数、月度 Token 上限、单次调用 Token 上限、连接方式。
- **连接方式**：
  - 手动交接：真实可用，状态=未验证，不伪造在线；
  - 网页手动：填 https 入口，仅提供打开浏览器；
  - OpenAI 兼容 API：绑定一个模型服务商，需要密钥环境变量；
  - 本机客户端（如 WorkBuddy CLI）：需本机安装并授权，探测通过才显示可用。
- **编辑/改名/停用/删除**：改名会迁移该成员名下任务负责人；停用后不参与调度推荐与新建任务；有进行中任务时拒绝删除；默认示例删除后不会自动补回。

## 3. 配置模型服务商（Model Provider）

进入「模型服务」页：

- 内置示例：GLM、DeepSeek、OpenAI、Gemini（均为 OpenAI 兼容接口，`apiKeyEnv` 只存环境变量名，默认 `enabled: false`）。
- 「新增模型服务商」：填写 ID（小写字母/数字/下划线/连字符）、名称、接口地址（必须 `https://`，本机回环允许 `http://localhost`）、密钥环境变量名、默认模型、模型列表、能力（chat / vision / function-calling）、是否启用。误把真实密钥填进 `apiKeyEnv` 会被校验拒绝且不回显。
- 删除：被 Agent 引用的服务商拒绝删除，先改绑或删除相关 Agent。
- 设置密钥（本机操作，不要写入仓库或发给他人）：

```powershell
setx OPENAI_API_KEY "你自己的密钥"
```

- 未配置密钥时探测/调用如实返回"未配置密钥"；模型调用消耗记入 `data/model-usage.json`，并受成员月度/单次 Token 上限约束。

## 4. 调度中心

「设置 → 调度中心」：

- 总调度官（`coordinator`）：任务拆解生成汇总子任务时默认指派给此 Agent；必须为已存在成员。
- 全局并行上限（`parallelLimit`，1–20）。
- 自动推荐（`autoRecommend`）：开启后派发区显示规则推荐。
- 推荐依据：停用/命中不适合规则/并发已满/月度 Token 超限/全局并行已满会被排除；其余按任务类型、专业领域、能力标签、适合任务、优先级、总调度官加分排序，返回可解释打分。

## 5. 可选：监控服务与 iOS

```powershell
cd ai_dispatch
node scripts/monitor-cert.js        # 首次生成自签证书（存于用户数据目录 monitor\certs）
start-monitor.bat                   # 或 node src/monitor/server.js
node src/monitor/server.js --print-token
```

- 令牌/证书仅存于 `%APPDATA%\AI 调度台(-开发)\monitor\`，属于敏感数据，不入库、不共享。
- iOS 端只读：在 iPhone 安装你的自签证书、Keychain 保存令牌、连接同一 Tailscale 网络；无 Tailscale 时仅本机/局域网可访问（默认绑定本机、局域网私有地址、Tailscale 地址，不开放公网）。

## 6. 用 AI 初始化（可选）

参考 `INSTALL_AI.md`：`node scripts/ai-bootstrap.js check` → `template` → 修改 `answers.json` → `init --dry-run` → `init`。脚本只生成成员/模型/调度配置，不写入密钥值，已有成员配置默认不覆盖。
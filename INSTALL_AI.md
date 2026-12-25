# INSTALL_AI.md · AI 自主安装与初始化引导

本文件写给**具备本地执行能力的 AI 助理**：用户把本仓库地址交给你后，按以下步骤完成环境检查、依赖安装、配置初始化、测试与启动。全程不写死任何个人路径、账号或密钥。

## 0. 原则

- 不修改业务代码，不删除用户已有数据；已有配置默认不覆盖。
- **绝不要求用户把 API Key 发在聊天里**，也不要写入任何文件；只让用户在本机设置环境变量，配置中仅保存环境变量名。
- 未经用户确认不 push GitHub、不更改仓库可见性、不改本机防火墙或网络策略。
- 所有未验证事项（如模型真实调用、iOS 真机）如实告知，不伪造成功。

## 1. 环境检查

在仓库根执行：

```powershell
cd ai_dispatch
node scripts/ai-bootstrap.js check
```

要求 Node.js ≥ 22.12、npm；git 可选。Linux/macOS 同样可运行核心与监控测试，但 Electron 桌面打包面向 Windows。

## 2. 安装依赖并跑基线测试

```powershell
npm install
node tests/core.test.js
node scripts/ai-bootstrap.js template
```

监控测试需要 OpenSSL（用于临时证书）：

```powershell
# Windows 可指向 Git 自带 openssl.exe；Linux/macOS 通常已在 PATH
$env:OPENSSL_BIN="C:\Program Files\Git\usr\bin\openssl.exe"
node tests/monitor.test.js
```

## 3. 用户背景与场景访谈（先于 Agent 配置）

在询问具体模型和 Agent 之前，先逐项确认以下背景信息（除敏感程度外均可跳过）：

1. **职业与主要工作**（可选，可跳过）：例如研发、运营、分析、法务、设计或通用办公。跳过时将生成通用配置与通用核对护栏。
2. **日常最重复耗时的三件事**：用于自动生成本地专属模板（写入用户数据目录 `templates.local.json`，不进仓库）。
3. **使用人数与隔离需求**：单人使用，还是多人共用且需要按工作区隔离权限？
4. **已有 AI 订阅/API 与预算倾向**：有哪些现成渠道，预算偏低/均衡/宽松？用于给出 `cheap` / `main` / `review` 分档建议。**绝不询问或接收任何 API Key / Token 值**。
5. **数据敏感程度**（`low` / `medium` / `high`）：高敏感数据默认开启**隐私模式**（纯本地运行、不建议启用云端队列，并写入 `monitor/config.json` 将监控服务 `bind` 设为 `127.0.0.1`）。
6. **设备环境与扩展需求**：主力设备情况，以及是否需要手机只读监控或云端队列服务。

访谈与初始化底线：
- 先运行 `--dry-run` 预览完整方案（工作区、本地模板、护栏规则、分档建议、隐私模式与覆盖提示），经用户确认后才落盘。
- 已有配置（`data/members.json` / `models.json` / `scheduler.json` / `scheduling-plan.md` / `templates.local.json` / `monitor/config.json`）默认拒绝覆盖；仅在显式加 `--force` 时自动备份全部已有原文件后再写入。
- `answers.json` **请放在仓库目录之外，或在初始化完成后立即删除**，绝不上传或提交到仓库；访谈生成的本地模板仅保存在本机用户数据目录。
- 跳过职业信息时自动生成通用配置，不会报错。
- 全程绝不接收、不回显、不写入任何密钥或令牌值。

## 4. 向用户询问 Agent 配置（逐项确认）

1. 需要接入多少个 AI / Agent？分别叫什么名称、担任什么角色？
2. 每个 Agent 使用哪个平台或模型？（OpenAI 兼容 API / 本机客户端 / 网页手动交接 / 纯手动）
3. 每个 Agent 擅长什么专业领域、能力标签、适合与不适合的任务类型？
4. 哪个 Agent 负责总调度？调度优先级、并发上限、月度 Token 成本限制如何设置？
5. 是否需要自动分工和协同执行？（没有可用模型 API 时只能启用规则推荐 + 人工确认）
6. 使用哪种模型服务商？接口地址、默认模型、密钥对应的**环境变量名**是什么？
7. 使用开发版数据目录还是安装版数据目录？是否保留默认 6 个示例成员？

## 5. 生成配置（不写密钥）

先把 `scripts/ai-bootstrap.js template` 输出的 JSON 复制为 `answers.json` 并按用户回答修改，然后：

```powershell
# 1) 先校验并预览，不落盘
node scripts/ai-bootstrap.js init --input answers.json --dry-run

# 2) 确认后写入用户数据目录（默认开发版 %APPDATA%\AI 调度台-开发；安装版用 --mode installed）
node scripts/ai-bootstrap.js init --input answers.json --mode dev

# 3) 已有成员配置时默认拒绝覆盖；确需重建时显式加 --force（自动备份旧文件）
node scripts/ai-bootstrap.js init --input answers.json --force
```

支持参数：`--input <file>` 或 `--stdin`；`--dry-run`；`--force`；`--mode dev|installed`；`--user-data-dir <dir>`（完全自定义数据目录，便于隔离测试）。

生成内容：`data/members.json`、`models.json`、`scheduler.json`，以及 `scheduling-plan.md`（成员分工与调度方案）。`includeDefaultExamples: true` 时保留 6 个默认成员作为示例（与自定义成员重名时自动处理/拒绝重名）。

`answers.json` 关键结构：

```json
{
  "mode": "dev",
  "includeDefaultExamples": false,
  "profile": {
    "occupation": "通用办公",
    "primaryWork": "文档整理与常规核对",
    "topRepetitiveTasks": ["资料清单整理", "常规记录核对", "周期摘要汇总"],
    "teamSize": 1,
    "isolationNeeded": false,
    "existingSubscriptions": [],
    "budgetLevel": "low",
    "dataSensitivity": "medium",
    "devices": ["windows-desktop"],
    "needMobileMonitor": false,
    "needCloudQueue": false
  },
  "scheduler": { "coordinator": "调度官", "parallelLimit": 2, "autoRecommend": true },
  "providers": [{
    "id": "my_llm", "name": "我的模型服务",
    "baseUrl": "https://api.example.com/v1/chat/completions",
    "apiKeyEnv": "MY_LLM_API_KEY", "defaultModel": "model-name",
    "models": ["model-name"], "capabilities": ["chat", "function-calling"], "enabled": false
  }],
  "agents": [{
    "name": "调度官", "id": "coordinator_01", "platform": "OpenAI 兼容 API（自定义）",
    "type": "总指挥", "role": "任务拆解、分派审核与结果汇总",
    "specialties": ["任务拆解", "计划管理"], "capabilities": ["任务规划", "结果汇总"],
    "taskTypes": ["analyze", "review", "approve"],
    "suitableFor": ["拆解", "汇总"], "notSuitableFor": ["设备硬件操作"],
    "permission": "管理员", "avatar": "members/gpt.png", "enabled": true,
    "schedulingPriority": 9, "maxConcurrency": 2,
    "costLimit": { "monthlyTokens": 0, "maxTokensPerCall": 0 },
    "connection": { "mode": "api", "providerId": "my_llm", "client": "", "url": "", "model": "", "env": "" }
  }],
  "schedulingPlan": { "autoSplit": false, "autoDispatch": false, "requireHumanApproval": true, "notes": "..." }
}
```

约束：服务商接口必须 `https://`（本机回环可用 `http://localhost`）；`apiKeyEnv` 只能是环境变量名，误填真实密钥会被拒绝；平台协议必须是真实已实现类型（见 `config/platforms.default.json`）；手动/网页模式默认未验证，不伪造在线。

## 6. 配置模型密钥（由用户在本机操作）

PowerShell 示例（值由用户自己填写，不要回显）：

```powershell
setx MY_LLM_API_KEY "<用户自己的密钥>"
# 重新打开终端后生效；或仅在当前会话： $env:MY_LLM_API_KEY="<用户自己的密钥>"
```

随后在桌面端「模型服务」页启用 Provider 并点「探测」；没有密钥时探针会如实返回"未配置密钥"。

## 7. 启动与验证

```powershell
npm start
```

- 检查「成员管理」默认/自定义 Agent 是否显示正确、未接入状态如实；
- 检查「设置 → 调度中心」总调度官、并行上限、自动推荐；
- 可选：启动集成测试 `npm start -- --remote-debugging-port=19230` 后另开终端 `node tests/regression.test.js`（测试使用开发数据目录）；
- 可选：打包 `npm run dist`。

## 7. 汇报给用户

列出：环境检查结果、实际测试数字、生成/修改的配置文件位置（不要输出密钥）、哪些 Agent 可自动调用、哪些仅手动交接、哪些未实现，以及下一步需要用户确认或授权的事项。
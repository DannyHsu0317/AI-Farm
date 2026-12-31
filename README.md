# AI Farm · AI 调度台

开放式、可由任何用户自行安装与扩展的多 AI 协作平台：**云端队列（默认 `https://farm.dannyhsu.top`）24 小时排队派发与远端监看，Windows 桌面端与执行器负责执行，iPhone 纯云端 HTTPS 遥控与画面监测**。支持动态 Agent、可插拔模型服务商、开放式平台适配器、多成员工作区隔离与三档模型路由；默认保留 6 个成员作为示例，成员数量不固定。

> 当前版本：**v1.16.0**（2026-12-29，基于 `main` @ `65c180c`；PR #1–#16、#18–#25、#27–#30、#33–#69 已合入，#17 已 revert，#26 / #32 已关闭未合并）。本地仓库目录统一建议使用不带版本号的 **`AI-Farm`**（版本号只在 `ai_dispatch/package.json`、`README.md` 与桌面端「设置 → 关于与运行环境」维护；用户数据独立保存在 `%APPDATA%\AI 调度台\`，改名仓库目录不影响任何数据）。仓库地址：`https://github.com/DannyHsu0317/AI-Farm`。开源与隐私事项见 [docs/OPEN_SOURCE_CHECKLIST.md](docs/OPEN_SOURCE_CHECKLIST.md)；外部技术只读审计评估见 [docs/audits/2026-12-external-tech-audit.md](docs/audits/2026-12-external-tech-audit.md)。

## 功能概览

| 模块 | 状态 | 说明 |
| --- | --- | --- |
| Windows 桌面端（Electron） | 已实现（v1.13.0 发布；含高密度布局、奶蛙悬浮窗与单实例锁） | 核心 5 导航（任务/云端/画面监测/告警/设置 + 红点徽标）与既有二级页、顶部全局状态栏、独立画面监测与告警页、浅色/深色主题切换、分层矢量奶蛙吉祥物系统（7 套服装，PR #30）、云端队列面板与执行器启停（PR #9）、侧栏项目切换器（PR #10）、Watchdog 告警与审批卡（PR #21）、高密度图标栏与可折叠分组/右侧检查器（PR #37）、强化 Electron 单实例锁并防止奶蛙悬浮窗重复创建（PR #43）；设计令牌见 `DESIGN.md`。依赖：Electron 44.13.3 / electron-builder ^26.18.0（PR #14） |
| 奶蛙悬浮窗（Naiwa Float） | 已实现（PR #36、#41、#50、#54） | 独立透明悬浮窗口承载奶蛙，四边无缝停靠与 4 张专属边缘探头 WebP（`peek_left / peek_right / hang / sit_edge`），悬停零裁切高亮不缩放不换装，拖出站立露奶肚；跨开发版/正式版命名管道单实例锁保证全局最多一个奶蛙 |
| 实时模型供应商面板 | 已实现（PR #42、#51、#53、#55） | 6 张程序卡片；Gemini 默认 `gemini-flash-latest` 与加密 API Key 配置（月上限 HK$78）；豆包（火山方舟）接入 OpenAI 兼容 API 与真实 Ping，内置 20 个语言模型（各标称 50 万免费 tokens 与用途说明，日常优先 `Doubao-Seed-Evolving` 自动路由 + 人工覆盖）；`agy` 模型/额度同步；无公开额度 API 恒标 `UNMEASURED` |
| agy 只读直派 | 已实现（PR #45） | 安全只读 `agy -p` 直派通道，前后额度采样计算 delta；非法思考强度/空提示词拒绝，额度缺失标 `UNMEASURED`，CLI 异常返回 FAIL |
| 分档任务路由 | 已实现（PR #40、#58） | 可配置三路分工路由（轻活豆包方舟 20 模型 / 设计审查 Gemini / 重活 Antigravity）与 dry-run 覆盖 |
| 桌面本地只读监控 / Tailscale | **已下线清理** | 已彻底移除桌面本地只读监控通道、同 Wi-Fi 监看、自签名证书与 Tailscale 依赖；桌面端与 iOS App 统一指向云端 HTTPS 服务 `https://farm.dannyhsu.top` |
| 动态 Agent 管理 | 已实现 | 新增 / 编辑 / 删除 / 启用 / 停用；名称、头像、角色、专业领域、能力标签、任务类型、权限、接入方式、优先级、并发、Token 成本限制 |
| 默认六成员示例 | 已实现 | GPT、WorkBuddy、Gemini、Antigravity、豆包、Meta Muse；可删除，不会被自动补回 |
| 模型服务商（Model Provider） | 已实现 | 内置 GLM / DeepSeek / OpenAI / Gemini 四家 OpenAI 兼容配置；可新增 / 编辑 / 删除自定义 Provider；API Key 只存环境变量名，不落盘 |
| 智能调度中心 | 已实现（规则推荐） | 按任务类型、专业领域、能力标签、适合任务、优先级、总调度官、负载与额度打分推荐；支持任务拆解（串行依赖 / 并行）、转交、失败重试、项目结果汇总 |
| 平台适配器目录（Platform Adapter） | 已实现（配置级扩展） | 内置 `openai-compatible-api` / `workbuddy-cli` / `local-client` / `web-manual` / `manual`；支持用户级 `platforms.json`；未验证的连接一律如实标注"未验证 / 未接入" |
| AI 自主安装引导 | 已实现（脚本级） | `scripts/ai-bootstrap.js`：`check` / `template` / `init`，根据问答生成成员、模型、调度配置与调度方案，不写任何密钥 |
| 云端任务队列服务 | 已实现（可自托管部署；分支待复核增量） | 纯 Node HTTP 服务（`src/server/`），可按 `deploy/` 示例自行部署（systemd + Caddy），按成员 Bearer 令牌鉴权、多工作区隔离、租约领取与释放、用量聚合；待复核分支 `feat/superagent-gui-channel` 新增 Router/Worker 两级路由（默认 `observe`）、白名单准入、Watchdog 告警与算存分离日志存储；部署地址与网络代理脚本不在文档中记录具体值 |
| Windows 执行器 | 已实现（含可选 GUI 通道骨架） | 出站轮询领取云端任务（`src/executor/`），claim → start → heartbeat → result，API 模型通道可用；打包版由 PR #16 将执行器运行时解压到 `resources/executor-runtime/`，子进程触发 `spawn` 事件后才报告运行中；待复核分支新增独立任务工作目录隔离与可选 `agent-desktop` GUI 后端（`AI_FARM_HANDLER=gui`，默认 `observe` 仅 `snapshot`，交互动作须人工审批，未安装显式报错）；未启用时如实报错不伪造 |
| 三档模型路由 | 已实现 | cheap / main / review 分档与升级链、估算成本、月度通道用量（桌面端与云端 `/api/usage`） |
| 多成员工作区与模板 | 已实现 | admin / member 角色与多工作区隔离；内置可扩展的示例任务模板（资料清单跟踪、清单核对、月度任务包、审核清单）与模板护栏规则 |
| 进阶协作 | 已实现（含桌面 UI，PR #11） | 单任务独立工作目录、双模型赛马并排对比（人工点选胜者，系统不自动选）、逐段批注打回修订（按段落同意/质疑/改写要求，保留最近 20 轮批注） |
| iOS 云端遥控与画面监测（SwiftUI） | 已实现（云构建出 unsigned IPA；待真机签名验证） | 纯云端 3 标签（遥控台 / 画面 / 设置），默认指向 `https://farm.dannyhsu.top`，强制系统 CA 校验 HTTPS（无 `NSAllowsLocalNetworking`）+ Keychain Bearer 令牌 + 后台隐私遮罩 + 灵动岛 Live Activity 占位 |
| 桌面端自动构建 CI | 已实现 | `.github/workflows/desktop-ci.yml`：Windows 跑全部 Node 测试、Swift 静态检查；手动触发打包 |
| 模型真实调用 / 自动拆解与执行 | 部分实现 | 调用链已实现，但未配置任何真实 API Key；没有密钥或未启用 Provider 时界面与接口如实报错，不伪造结果 |
| WorkBuddy 桌面/窗口/截图/脚本执行、APNs 推送 | 未实现 | 工作台按钮与相关界面明确标注"未接入 / 未实现" |

完整盘点与证据见 `docs/handover/` 与 `ai_dispatch/docs/CHANGELOG.md`。

## 快速开始

要求：Windows 10/11、Node.js ≥ 22.12（Electron 44 依赖的 Node 版本要求；推荐 22 LTS 或更新）、npm；iOS 构建需要 macOS 或 GitHub Actions。

```powershell
git clone https://github.com/DannyHsu0317/AI-Farm.git AI-Farm
cd AI-Farm\ai_dispatch
npm install
npm start
```

- 开发版数据保存在 `%APPDATA%\AI 调度台-开发\`，安装版保存在 `%APPDATA%\AI 调度台\`，**都在仓库之外，每位用户各自独立**。
- 首次启动在「设置 / 成员管理 / 模型服务」中配置自己的成员与模型；模型 API Key 通过系统环境变量提供。
- 人类快速上手：[QUICKSTART.md](QUICKSTART.md)、[docs/COLLEAGUE_GUIDE.md](docs/COLLEAGUE_GUIDE.md)、[docs/FIRST_RUN_SETUP.md](docs/FIRST_RUN_SETUP.md)。
- 让 AI 助理代劳安装：[INSTALL_AI.md](INSTALL_AI.md)。

## 目录结构

```
AI-Farm/
├── AGENTS.md                 所有 AI 开发助手的统一入口
├── README.md                 本文件
├── INSTALL_AI.md             AI 自主安装与初始化引导
├── QUICKSTART.md             人类快速开始
├── docs/
│   ├── handover/             交接包（架构/进度/决策/已知问题/安全/构建等 10 份）
│   ├── COLLEAGUE_GUIDE.md    同事下载与独立使用指南
│   ├── FIRST_RUN_SETUP.md    首次启动配置说明
│   ├── AI_HANDOFF_GUIDE.md   AI 接力开发指南
│   ├── GIT_WORKFLOW.md       分支、版本与协作流程
│   ├── OPEN_SOURCE_CHECKLIST.md 开源前检查清单
│   └── ADAPTER_DEV.md        Adapter / Provider 扩展开发指南
├── ai_dispatch/              Windows Electron 桌面端 + 云端队列服务 + 执行器 + 测试 + 初始化脚本
│   ├── config/               默认示例配置（members / models / scheduler / platforms）
│   ├── scripts/ai-bootstrap.js
│   ├── src/core/             业务核心（scheduler / platforms / models / agents / tasks / router / workspaces / templates ...）
│   ├── src/server/           云端任务队列服务（纯 Node，按成员令牌鉴权、MCP OAuth 2.1、画面监测）
│   ├── src/executor/         Windows 轮询执行器客户端
│   ├── src/renderer/         桌面 UI（奶蛙视觉）
│   └── tests/                纯 Node 自动测试 + CDP 集成测试
├── ios/AIFarmMonitor/        iOS 纯云端遥控与画面监测端（SwiftUI，强制 HTTPS）
├── ios/tools/                xcodeproj 生成、Swift 静态检查、资源与契约脚本
├── deploy/                   VPS 部署示例（systemd / Caddy / env 模板）
└── .github/workflows/        desktop-ci.yml（Windows）、ios-build.yml（iOS 云构建）
```

## 测试与构建

```powershell
cd ai_dispatch
npm test                 # 24 套纯 Node 单元测试（无需 OpenSSL / 本地监控）
npm start -- --remote-debugging-port=19230               # 另开终端后（需先安装依赖）：
npm run test:regression  # CDP 19230 集成回归
npm run test:responsive  # CDP 19230 视觉一致性
npm run build            # electron-builder：NSIS 安装包 + 便携版
cd ..; node ios/tools/gen-xcodeproj.js                   # 同步 Xcode 工程文件
cd ..; node ios/tools/check_swift.js                     # Swift 静态检查（20 文件 / 0 错误 0 警告）
cd ..; node ios/tools/api_contract_check.js --fixture    # iOS ↔ 云端 API 契约校验（隔离临时云端服务）
```

详细命令、云端部署、iOS 打包与签名见 [docs/handover/BUILD_GUIDE.md](docs/handover/BUILD_GUIDE.md) 与 [ios/AIFarmMonitor/CI.md](ios/AIFarmMonitor/CI.md)。

## 云端部署（Debian VPS + systemd + Caddy）

适用于 1 核 / 1 GB 的 Debian VPS，仅使用 Node 内置模块（无 Electron、无新增第三方依赖），提供 24 小时任务队列 HTTP 服务，后续 Windows 执行器通过 Bearer 令牌主动领取任务。

> **⚠️ 升级必读（已有云端部署）**：已有部署在升级前，**必须先**在环境文件（如 `/etc/ai-farm/ai-farm.env`）中显式设置 `AI_FARM_DISPATCH_MODE=auto` 并配置 `AI_FARM_AUTO_DISPATCH_ALLOWLIST`（允许自动派发的创建者 `memberId` 白名单）；否则升级重启后会默认进入 `observe` 模式，新任务只记录路由判定、不会派发给执行器，导致**队列停摆**。**新部署默认保持 `observe` 不变**（建议先观察路由判定确认无误后再切 `auto`）。

### 1. 准备运行环境与代码

```bash
sudo useradd --system --home /var/lib/ai-farm --shell /usr/sbin/nologin aifarm
sudo mkdir -p /opt/ai-farm /var/lib/ai-farm /etc/ai-farm
sudo chown -R aifarm:aifarm /var/lib/ai-farm
sudo chmod 700 /var/lib/ai-farm

sudo git clone https://github.com/DannyHsu0317/AI-Farm.git /opt/ai-farm
```

### 2. 配置环境变量与成员令牌（推荐按人签发）

参考 `deploy/ai-farm.env.example`，为每位成员分别生成独立随机令牌，写入 `/etc/ai-farm/ai-farm.env`（不要把真实令牌写进仓库）：

```bash
sudo cp /opt/ai-farm/deploy/ai-farm.env.example /etc/ai-farm/ai-farm.env
TOKEN_ADMIN="$(openssl rand -hex 32)"
TOKEN_MEMBER="$(openssl rand -hex 32)"
MEMBER_JSON="{\"${TOKEN_ADMIN}\":{\"memberId\":\"admin\",\"accessRole\":\"admin\",\"workspace\":\"engineering\"},\"${TOKEN_MEMBER}\":{\"memberId\":\"member1\",\"accessRole\":\"member\",\"workspace\":\"shared\"}}"
echo "AI_FARM_MEMBER_TOKENS=${MEMBER_JSON}" | sudo tee -a /etc/ai-farm/ai-farm.env > /dev/null
sudo sed -i "s|^AI_FARM_TOKEN=.*|# AI_FARM_TOKEN=|" /etc/ai-farm/ai-farm.env
sudo chown root:aifarm /etc/ai-farm/ai-farm.env
sudo chmod 640 /etc/ai-farm/ai-farm.env
```

> 服务端从 Bearer 令牌推导身份（SHA-256 + `crypto.timingSafeEqual` 全量比较）：`member` 只能看到和创建自己工作区（及 `shared`）的任务，伪造 `viewerRole`/`viewerWorkspace`/`workspace`/`memberId` 会被直接返回 `403`。`AI_FARM_TOKEN` 保留为单共享 `admin` 令牌向后兼容；两者至少设置其一。

主要环境变量：

| 变量名 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `AI_FARM_MEMBER_TOKENS` | 二选一 | 无 | JSON 对象：`<token> -> { memberId, accessRole, workspace }` |
| `AI_FARM_TOKEN` | 二选一 | 无 | 向后兼容的 `admin` 共享令牌（配置后会打印警告，建议迁至 `AI_FARM_MEMBER_TOKENS`；所有令牌至少 32 字符且不能为占位符） |
| `AI_FARM_ALLOW_QUEUE_RESET` | 否 | `0` | 损坏 `queue.json` 默认备份并拒绝启动；仅人工确认允许重置空队列时设为 `1` |
| `AI_FARM_DATA_DIR` | 否 | `./data` | 数据目录，队列持久化为 `${AI_FARM_DATA_DIR}/queue.json` |
| `AI_FARM_HOST` | 否 | `127.0.0.1` | 监听地址（建议仅监听回环，由 Caddy 终结 TLS） |
| `AI_FARM_PORT` | 否 | `8787` | 监听端口 |
| `AI_FARM_LEASE_MS` | 否 | `300000` | 领取租约超时（毫秒），超时任务按幂等性转 `pending` 或 `failed` 并触发 Watchdog 告警 |
| `AI_FARM_DISPATCH_MODE` | 否 | `observe` | 调度模式：`observe`（默认，仅记录路由判定不真派发）或 `auto`（白名单可执行任务生成工单派发） |
| `AI_FARM_AUTO_DISPATCH_ALLOWLIST` | 否 | 空（fail-closed） | 允许自动派发的创建者 `memberId` 白名单（逗号分隔 / JSON 数组 / `*`）；非白名单任务停留在 `pending_approval` |
| `AI_FARM_HEARTBEAT_TIMEOUT_MS` | 否 | `0` | 可选：`running` 任务心跳超时阈值（毫秒，`0` 表示仅按 `leaseExpiresAt` 判定） |
| `AI_FARM_GUI_MODE` | 否 | `observe` | 执行器可选 GUI 后端模式：`observe`（默认，仅 `snapshot`）或 `approved_step`（须人工审批卡后单步执行） |
| `AI_FARM_GUI_TRANSPORT` | 否 | `cli` | GUI 后端调用方式：`cli` 或 `mcp-stdio` |
| `AI_FARM_AGENT_DESKTOP_BIN` | 否 | 自动探测 PATH | 可选：`agent-desktop` 可执行文件路径（未安装时探针显式报错） |

### 3. 启动 systemd 服务

```bash
sudo cp /opt/ai-farm/deploy/systemd/ai-farm.service /etc/systemd/system/ai-farm.service
sudo systemctl daemon-reload
sudo systemctl enable --now ai-farm
sudo systemctl status ai-farm
```

### 4. 配置 Caddy 反代 `<YOUR_DOMAIN>`

参考 `deploy/caddy/Caddyfile.example`（把示例域名替换为你自己的域名）：

```caddyfile
<YOUR_DOMAIN> {
    encode gzip
    header {
        X-Content-Type-Options "nosniff"
        Referrer-Policy "no-referrer"
        -Server
    }
    reverse_proxy 127.0.0.1:8787
}
```

### 5. 健康检查与队列接口

所有接口均需请求头 `Authorization: Bearer <AI_FARM_TOKEN>`：

```bash
curl -H "Authorization: Bearer ${TOKEN}" https://<YOUR_DOMAIN>/healthz
```

| 方法与路径 | 说明 |
| --- | --- |
| `GET /healthz` | 健康检查与队列统计 |
| `POST /api/tasks` | 创建任务 |
| `GET /api/tasks` | 任务列表（支持 `status` / `workspace` / `tier` / `workerId` / `owner`） |
| `GET /api/tasks/:id` | 查看单任务详情 |
| `POST /api/tasks/claim` | 领取队首 `pending` 任务 |
| `POST /api/tasks/:id/claim` | 领取指定任务 |
| `POST /api/tasks/:id/start` | 标记开始执行（`claimed` → `running`） |
| `POST /api/tasks/:id/heartbeat` | 租约续期 |
| `POST /api/tasks/:id/result` | 回传结果（`done` / `failed`） |
| `GET /api/usage` | 本月各通道与档位用量聚合（只读，按工作区过滤） |
| `POST /api/tasks/:id/release` | 释放租约退回 `pending`（校验 `workerId` / `leaseToken`，保留 `attempts`） |
| `POST /api/tasks/:id/cancel` | 取消任务（仅任务创建者或 `admin`） |
| `GET /api/dispatch-mode` | 查询全局调度模式（`observe` / `auto`）与当前身份白名单状态 |
| `POST /api/dispatch-mode` | 切换调度模式（仅 `admin`，可选 `releaseObserved=true` 放行已观察白名单任务） |
| `POST /api/tasks/:id/approve` | 人工批准待确认任务并生成工单（仅 `admin`） |
| `GET /api/alerts` | 查询 Watchdog 告警（按工作区过滤，`executor` 禁止） |
| `POST /api/alerts/:id/ack` | 确认 Watchdog 告警（按工作区校验，`executor` 禁止） |
| `GET /api/tasks/:id/logs` | 独立读取任务执行日志（算存分离，`executor` 禁止） |
| `POST /api/logs/prune` | 独立清理/裁剪执行日志，不影响 `queue.json` 任务状态（仅 `admin`） |
| `POST /api/screenshots` | 上报执行器画面 JPEG（仅 `executor`，上限 500KB，按 `executorId` 保留最近 20 张；不写日志、不进任务结果） |
| `GET /api/screenshots` | 画面监测列表与 OCR 能力状态（仅 `member`/`admin`，按工作区隔离，`executor` 禁止互看） |
| `GET /api/screenshots/:executorId/latest` | 读取指定执行器最新画面 JPEG（仅 `member`/`admin`，按工作区隔离，`no-store`） |
| `GET /api/screenshots/:executorId/:id` | 读取指定执行器历史画面 JPEG（仅 `member`/`admin`，按工作区隔离，防路径穿越） |
| `POST /mcp` | MCP Streamable HTTP 端点（需 OAuth 2.1 Bearer access token，`executor` 禁止；`GET` 返回 `405`，`DELETE` 结束会话） |
| `GET /.well-known/oauth-authorization-server` | OAuth 2.1 授权服务器元数据（RFC 8414，仅支持 `S256` PKCE） |
| `GET /.well-known/oauth-protected-resource` | OAuth 2.1 受保护资源元数据（RFC 9728） |
| `POST /oauth/register` | 动态客户端注册（RFC 7591，仅允许 `https` 或回环 `http` 回调） |
| `GET/POST /oauth/authorize` | 授权码 + PKCE 授权页（使用现有 `member`/`admin` 令牌验身份，`executor` 返回 `403`） |
| `POST /oauth/token` / `POST /oauth/revoke` | 交换短期 Bearer access token（一次性授权码 + S256 验证）与立即撤销 |

### 5.1 MCP 桥与 OAuth 2.1 接入说明（`feat/mcp-bridge`，待 PR 复核）

- **纯 Node 实现，无新第三方依赖**：遵循 MCP Streamable HTTP 与 JSON-RPC 2.0 规范（`initialize` 版本协商、`notifications/initialized`、`ping`、`tools/list`、`tools/call`）。
- **暴露工具（英文描述与 `inputSchema`，`additionalProperties: false`）**：
  - `farm_health`：健康状态、身份作用域与可见队列统计。
  - `farm_create_task`：走现有入队校验与护栏（工作区强制隔离、`review` 档仅 `admin`、受控区需模板）。
  - `farm_list_tasks`：按工作区/状态/档位过滤与分页（默认 20，上限 100）。
  - `farm_get_task`：仅返回状态与截断结果摘要（上限 1000 字符），不含租约令牌与原始 payload。
  - `farm_cancel_task`：严格仅限当前认证成员**自己创建**的任务。
- **鉴权与安全边界**：严禁裸链接或 URL query 塞 token（带 `?token=` / `?access_token=` 一律 `400`）；必须通过 OAuth 2.1 授权码 + PKCE（`S256`）换取短期可撤销 Bearer access token（环境变量 `AI_FARM_MCP_TOKEN_TTL_SEC`，默认 `3600` 秒，范围 `60..86400`）；公网反向代理下建议配置 `AI_FARM_PUBLIC_URL=https://<YOUR_DOMAIN>`，Caddy 将 `/.well-known/*`、`/oauth/*`、`/mcp` 一并反代至本机端口；审计日志只记录方法/工具名/身份/工作区/结果码，绝不记录 token 或任务全文。
- **Gemini 自定义应用（Custom Apps）资格限制说明**：若需在 Gemini 网页端接入自定义 MCP 应用，请留意其官方资格门槛（以官方最新政策为准）：**美国地区（US）、个人 Google 账号、开启 Gemini Apps Activity（History）记录、以及英文工具描述/Schema 与交互提示**。若不满足上述条件，可使用其他支持 OAuth 2.1 + Streamable HTTP 的 MCP 客户端接入。

### 5.2 画面监测与异常检测（`feat/screen-monitor`，待 PR 复核）

- **服务端接口与保留策略（`src/server/screen-monitor.js`）**：`POST /api/screenshots` 仅接受 `executor` 角色上报的合法 JPEG（魔数 `FF D8 FF`，单图上限 500 KB），按 `executorId` 独立存盘（mode `0600` 原子写）并自动清理保留最近 20 张；读取接口仅限 `member`/`admin` 且按工作区隔离，`executor` 互相不可见。截图内容与 OCR 原文绝不写入日志或任务结果。
- **卡死与等待人工确认检测**：连续 3 张哈希相同且存在运行超过 10 分钟的 `running` 任务 → 生成 Watchdog 告警 `screen_stalled`（「画面疑似卡死」）；本地 OCR 命中确认词表 → 生成告警 `screen_waiting_confirm`（「疑似等待人工确认」）。两类告警均按 `(executorId, kind)` 执行 10 分钟去重。
- **本地轻量 OCR 与诚实降级**：`AI_FARM_OCR_ENGINE=auto` 下优先调用本机 `tesseract` CLI（`shell: false`，Linux 可按需安装 `tesseract-ocr`），Windows 下可回退内置 WinRT `Windows.Media.Ocr.OcrEngine`；若无可用 OCR 引擎（如最小化 VPS 未装 `tesseract`），自动降级为 `degraded_hash_only`（仅哈希卡死检测）并在 `/healthz` 与 UI 如实展示。
- **Windows 执行器采集（`src/executor/screen-capture.js`）**：默认关闭（`AI_FARM_SCREEN_MONITOR_ENABLED=0`）；开启后默认每 60 秒按窗口标题关键词（默认 `Antigravity`）或全屏采集 JPEG 并压缩至 ≤500 KB 上报；截不到跳过、任何失败完全隔离不影响任务主循环；本机状态写入 `executor-screen-state.json`（无图片字节/无令牌）。
- **环境变量**：服务端 `AI_FARM_OCR_ENGINE`、`AI_FARM_OCR_BIN`、`AI_FARM_OCR_LANG`、`AI_FARM_SCREEN_WAIT_KEYWORDS`；执行器 `AI_FARM_SCREEN_MONITOR_ENABLED`、`AI_FARM_SCREEN_INTERVAL_MS`、`AI_FARM_SCREEN_WINDOW_TITLE`、`AI_FARM_SCREEN_MODE`、`AI_FARM_SCREEN_FALLBACK_FULLSCREEN`、`AI_FARM_SCREEN_JPEG_QUALITY`。

### 6. 启动 Windows 执行器客户端

在办公室 Windows 执行机上通过环境变量指向云端服务并填入对应成员令牌（不要把令牌写进仓库）：

```powershell
cd ai_dispatch
$env:AI_FARM_SERVER_URL = "https://<YOUR_DOMAIN>"
$env:AI_FARM_EXECUTOR_TOKEN = "<对应工作区的 executor 令牌>"
# 可选：留空自动使用令牌绑定的 memberId；填写时必须与令牌 memberId 一致
# $env:AI_FARM_WORKER_ID = "win-eng-01"
$env:AI_FARM_POLL_MS = "3000"
# 仅队列联调时可开启 echo 处理器：
# $env:AI_FARM_HANDLER = "echo"
npm run start:executor
```

- 默认处理器会在本地已配置并启用对应模型 API Key 时走三档路由真实调用；尚未接线本地桌面客户端 GUI 执行通道（如 WorkBuddy 窗口操作），无可用模型 Key 时会如实回报失败，不会伪造成功。
- 收到 `SIGINT` / `SIGTERM` 时会停止领取新任务，并尝试将正在运行任务的租约以 `executor_shutdown` 释放回队列。

### 6.1 任务流转与可选 GUI 通道安全边界（`feat/superagent-gui-channel`，待 PR 复核）

- **借鉴的设计思路（仅借鉴架构，未复制外部代码、未引入第三方依赖）**：
  - **Router / Worker 两级**：入队任务先经路由判定（是否可执行工作、目标执行器、优先级），放行后生成工单并在执行器侧分配独立工作目录（`task-workdirs/<workdirKey>`），结果回写原任务串；路由判定结果保存在任务 `routing` 字段中可查。
  - **默认 `observe` 与白名单准入**：默认 `observe` 模式仅记录"本来会怎么派"，不真派发；仅白名单成员/令牌（`AI_FARM_AUTO_DISPATCH_ALLOWLIST` 或令牌 `allowAutoDispatch`）在 `auto` 模式下可自动派发，非白名单任务停留在 `pending_approval` 待人工批准。
  - **Watchdog 告警**：心跳超时、租约过期、尝试耗尽或 worker 异常退出时自动标记并生成待处理告警（`/api/alerts`）；有副作用（非幂等）任务绝不自动重跑，只提醒人工。
  - **算存分离**：任务精简状态存于 `queue.json`，执行日志拆至独立 `queue-logs.json`，告警存于独立 `queue-alerts.json`，均采用原子写（mode `0600`、`tmp + fsync + rename`）；清理或恢复损坏日志不影响任务状态。
  - **可选 `agent-desktop` GUI 后端**：支持 CLI 与 stdio MCP 调用方式，先探针检测安装/版本/权限（未安装明确报错）；默认 `observe` 只 `snapshot` 不点击，交互动作须通过人工审批卡单步执行；`snapshot` 原文视作敏感数据不写公开日志、不回传云端全文；`STALE_REF` 强制重新 `snapshot` 后再解析新 `ref`，硬编码重试上限 `MAX_GUI_RETRIES = 2`。
- **明确不做的边界**：不安装/不依赖 DeepSeek Harness；不引入 `danger-full-access` 全盘/无人值守权限；不为 agent 创建独立 GitHub 账号；不监听外部平台消息自动开工；不做无人值守多步点击。

### 6.2 iOS 纯云端遥控台（强制 HTTPS）

- `ios/AIFarmMonitor/` 已全面切换为**纯云端 HTTPS 架构**（默认指向 `https://farm.dannyhsu.top`），彻底移除本地桌面监控通道、自签名证书与 Tailscale 依赖，底部提供 3 个核心标签（遥控台 / 画面 / 设置）：
  - **执行器状态**：合并云端队列活跃执行器（`running` / `claimed` 及当前任务）与画面上报节点，按事实展示。
  - **任务流与详情**：按 `workspace`（`engineering` / `accounting` / `shared`）与状态（含 `pending_approval` / `done_unverified` / `verified`）过滤，查看路由判定、Watchdog 标记与可复制结果文本。
  - **手机派任务**：标题 + 描述 + 工作区 + 优先级（`1–5`），走 `POST /api/tasks`。
  - **审批卡与告警**：`pending_approval` 任务批准（`POST /api/tasks/:id/approve`）/ 拒绝取消（`POST /api/tasks/:id/cancel`）；Watchdog 开放告警列表与确认（`POST /api/alerts/:id/ack`）。
- **安全边界**：云端令牌仅存系统 Keychain（不落 `UserDefaults` 明文），启动自动清理旧版遗留本地监控配置；强制 `https://`（拒绝明文 `http://`、userinfo 与 fragment），`Info.plist` 移除 `NSAllowsLocalNetworking` 与本地网络权限，保留系统标准 ATS 与后台隐私遮罩。
- **验证说明**：已通过 GitHub Actions `macos-latest` 真实 `xcodebuild archive` 构建出 unsigned IPA（不能未经签名直接装机；真机签名安装待配置 Apple 开发者证书或 Sideloadly 重签验证）。

### 6.3 iOS 画面监测与本地轮询告警通知（`feat/ios-screen-monitor`，已合入 main）

- **画面入口与历史浏览（`Views/ScreenMonitorView.swift`、`Views/CloudTaskDetailView.swift`、`Models/ScreenMonitorModels.swift`、`Services/CloudConsoleClient.swift`）**：
  - 任务详情页新增「画面」入口卡片与工具栏按钮（遥控台顶栏亦提供快捷入口），按执行器查看最新截图、更新时间、关联任务、哈希与文件大小。
  - 支持下拉刷新（`.refreshable`）、左右滑动浏览最近 20 张历史截图（`TabView(.page)` + 横向时间轴跳转）与点击大图预览；全部请求强制 HTTPS + Bearer 请求头、`Cache-Control: no-store`，严格校验 JPEG 魔数与大小上限。
- **告警图标与本地通知占位（`Services/LocalAlertNotifier.swift`、`Views/ConsoleView.swift`、`Views/SettingsView.swift`）**：
  - 告警列表使用不同图标与颜色区分 `screen_stalled`（「画面疑似卡死」）与 `screen_waiting_confirm`（「疑似等待人工确认」）及其他 Watchdog 告警。
  - 接入 `UNUserNotificationCenter` 请求通知权限并在前台 30 秒轮询发现新开放告警时发送系统本地通知。
  - **局限说明**：远程后台推送需要 Apple Developer APNs 证书与服务端推送中转，本版本仅实现前台本地轮询通知占位。

### 6.4 桌面端 UI 改版、奶蛙吉祥物与 iOS 灵动岛（`feat/desktop-ui-mascot`，已合入 main）

- **桌面端 UI 改版（功能/API/IPC 零变更）**：设计令牌与规范见 [DESIGN.md](DESIGN.md)（结合 `ui-ux-pro-max` 与 Linear / Apple HIG 原则，支持浅色默认 / 深色可选且记忆选择）。固定左侧导航（任务 / 云端 / 画面监测 / 告警 / 设置，带待确认/告警红点徽标并保留既有二级页入口），顶部全局状态栏（执行器在线、运行中、待确认、最新告警红黄绿状态点），任务队列卡片状态色左边框，云端三栏摘要卡片，独立「画面监测」与「告警」页面（告警支持开放/已忽略/历史页签与本地忽略/恢复，不改动服务端 API），设置页分组卡片（令牌永不明文展示）。
- **奶蛙吉祥物系统与透明图标（`docs/mascot/`、`ai_dispatch/scripts/extract-mascot-assets.py`、`mascot.js`）**：已停用 Blender 代码建模并移除 `assets/naiwa/3d/` 与表情系统，改由 `docs/mascot/` 生成图自动抠出透明底 WebP（`base` 待机、`base_side` 侧面、7 套敞口服装、`melancholic` 忧郁云端场景，**10 张合计 201 KB `< 2 MB`**）并同步刷新 12 张透明 UI PNG 图标；参考 `idle.mp4` 采用纯 CSS `transform`/`opacity` 动画，平时静止托肚子、事件触发才动，深色模式配柔光描边，关闭后零资源占用。
- **iOS 灵动岛 / Live Activity（`ios/AIFarmMonitor/`）**：基于 `ActivityKit` + `WidgetKit` 新增实时活动数据模型、管理器、视图组件与 `aifarm://console/confirm` 深链跳转；前台每 30 秒轮询刷新。
  - **诚实限制说明**：① Apple 系统限制灵动岛上不支持直接审批/确认操作，点击灵动岛会深链打开 App 遥控台确认视图；② 后台推送更新需 Apple 开发者账号与 APNs 证书，当前仅做前台轮询占位；③ `FarmLiveActivityWidget` 以 `#if canImport(WidgetKit) && canImport(ActivityKit)` 保护，需在 macOS Xcode 中添加 Widget Extension Target 并真机签名后方可生效。

### 7. 本地端到端自测（E2E）

无需远程服务器、无需真实令牌（测试自动在临时目录生成随机令牌）：

```powershell
cd ai_dispatch
npm run test:e2e
```

覆盖：双成员令牌工作区隔离与 403 越权拦截 → 各自执行器领取并回传结果（写入用量）→ 本地与云端 `GET /api/usage` 汇总本月各通道与档位用量 → 队列服务重启后任务不丢失。

## 协作与开发

- 新 AI 先读 [AGENTS.md](AGENTS.md)，再读 `docs/handover/`。
- 分支与提交规范见 [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md)。
- 扩展新模型或平台见 [docs/ADAPTER_DEV.md](docs/ADAPTER_DEV.md)。
- 提交前跑测试，结束后更新 `docs/handover/DEVELOPMENT_LOG.md`、`HANDOVER.md` 与 `ai_dispatch/docs/CHANGELOG.md`。

## 隐私与授权

- 仓库不包含 API Key、Token、证书、个人运行数据；请勿把 `%APPDATA%\AI 调度台*`、`.env`、证书或私钥提交进仓库。
- `assets/naiwa/` 奶蛙素材为二创定制素材，授权范围待项目所有者确认；`LICENSE` 尚未选定，未选定前默认保留所有权利。
- 协作走分支 + PR 复核合并，不直推 `main`；安全审计报告与漏洞细节不写入公开仓库，修复提交只写泛称。
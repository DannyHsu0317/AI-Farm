# AI Farm / AI 调度台

开放式、可由任何用户自行安装与扩展的多 AI 协作平台：**Windows 桌面端负责执行与调度，iPhone 只读监督**。项目从早期固定六成员的个人调度台，演进为支持动态 Agent、可插拔模型服务商与开放式平台适配器的协作平台；默认保留 6 个成员作为示例，成员数量不固定。

> 当前版本：**v1.9.0**（2026-12-22）。仓库已做本地 Git 初始化与隐私脱敏，**尚未配置远程仓库，也未公开**；公开前请先看 [docs/OPEN_SOURCE_CHECKLIST.md](docs/OPEN_SOURCE_CHECKLIST.md)。

## 功能概览

| 模块 | 状态 | 说明 |
| --- | --- | --- |
| Windows 桌面端（Electron） | 已实现 | 11 个页面：首页、成员管理、成员工作台、派发、运行、审核、历史、MCP、模型服务、资料库、设置 |
| 动态 Agent 管理 | 已实现 | 新增 / 编辑 / 删除 / 启用 / 停用；名称、头像、角色、专业领域、能力标签、任务类型、权限、接入方式、优先级、并发、Token 成本限制 |
| 默认六成员示例 | 已实现 | GPT、WorkBuddy、Gemini、Antigravity、豆包、Meta Muse；可删除，不会被自动补回 |
| 模型服务商（Model Provider） | 已实现 | 内置 GLM / DeepSeek / OpenAI / Gemini 四家 OpenAI 兼容配置；可新增 / 编辑 / 删除自定义 Provider；API Key 只存环境变量名，不落盘 |
| 智能调度中心 | 已实现（规则推荐） | 按任务类型、专业领域、能力标签、适合任务、优先级、总调度官、负载与额度打分推荐；支持任务拆解（串行依赖 / 并行）、转交、失败重试、项目结果汇总 |
| 平台适配器目录（Platform Adapter） | 已实现（配置级扩展） | 内置 `openai-compatible-api` / `workbuddy-cli` / `local-client` / `web-manual` / `manual`；支持用户级 `platforms.json`；未验证的连接一律如实标注"未验证 / 未接入" |
| AI 自主安装引导 | 已实现（脚本级） | `scripts/ai-bootstrap.js`：`check` / `template` / `init`，根据问答生成成员、模型、调度配置与调度方案，不写任何密钥 |
| 只读监控服务 | 已实现 | 独立于 Electron 的 HTTPS/WSS 服务，Bearer 令牌，仅 GET，仅绑定本机 / 局域网 / Tailscale 网卡 |
| iOS 只读监控端（SwiftUI） | 已实现（未真机验证） | 6 个只读页；工程文件由脚本生成；需 macOS / GitHub Actions 编译 |
| 桌面端自动构建 CI | 已实现 | `.github/workflows/desktop-ci.yml`：Windows 跑全部 Node 测试、Swift 静态检查；手动触发打包 |
| 模型真实调用 / 自动拆解与执行 | 部分实现 | 调用链已实现，但未配置任何真实 API Key；没有密钥或未启用 Provider 时界面与接口如实报错，不伪造结果 |
| WorkBuddy 桌面/窗口/截图/脚本执行、APNs 推送 | 未实现 | 工作台按钮与相关界面明确标注"未接入 / 未实现" |

完整盘点与证据见 `docs/handover/` 与 `ai_dispatch/docs/CHANGELOG.md`。

## 快速开始

要求：Windows 10/11、Node.js ≥ 18（推荐 20 LTS / 22）、npm；iOS 构建需要 macOS 或 GitHub Actions。

```powershell
git clone <你的仓库地址> AI-Farm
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
├── ai_dispatch/              Windows Electron 桌面端 + 监控服务 + 测试 + 初始化脚本
│   ├── config/               默认示例配置（members / models / scheduler / platforms）
│   ├── scripts/ai-bootstrap.js
│   ├── src/core/             业务核心（scheduler / platforms / models / agents / tasks ...）
│   ├── src/monitor/          只读监控服务
│   ├── src/renderer/         桌面 UI（奶蛙视觉）
│   └── tests/                纯 Node 自动测试 + CDP 集成测试
├── ios/AIFarmMonitor/        iOS 只读监控端（SwiftUI）
├── ios/tools/                xcodeproj 生成、Swift 静态检查、资源与契约脚本
└── .github/workflows/        desktop-ci.yml（Windows）、ios-build.yml（iOS 云构建）
```

## 测试与构建

```powershell
cd ai_dispatch
npm test                 # core.test.js：182 项
$env:OPENSSL_BIN="<openssl 路径>"; npm run test:monitor   # 131 项
npm start -- --remote-debugging-port=19230               # 另开终端后：
npm run test:regression  # 117 项（需开发实例）
npm run test:responsive  # 17 项（需开发实例）
npm run build            # electron-builder：NSIS 安装包 + 便携版
cd ..; node ios/tools/check_swift.js   # Swift 静态检查
```

详细命令、监控服务、iOS 打包与签名见 [docs/handover/BUILD_GUIDE.md](docs/handover/BUILD_GUIDE.md) 与 [ios/AIFarmMonitor/CI.md](ios/AIFarmMonitor/CI.md)。

## 协作与开发

- 新 AI 先读 [AGENTS.md](AGENTS.md)，再读 `docs/handover/`。
- 分支与提交规范见 [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md)。
- 扩展新模型或平台见 [docs/ADAPTER_DEV.md](docs/ADAPTER_DEV.md)。
- 提交前跑测试，结束后更新 `docs/handover/DEVELOPMENT_LOG.md`、`HANDOVER.md` 与 `ai_dispatch/docs/CHANGELOG.md`。

## 隐私与授权

- 仓库不包含 API Key、Token、证书、个人运行数据；请勿把 `%APPDATA%\AI 调度台*`、`.env`、证书或私钥提交进仓库。
- `assets/naiwa/` 奶蛙素材为二创定制素材，**公开前需项目所有者确认授权或替换**；`LICENSE` 尚未选定；`package.json` 中的作者与 `appId` 也待确认。
- 未经项目所有者明确确认，**不得 push 到 GitHub、不得将仓库设为 Public**。
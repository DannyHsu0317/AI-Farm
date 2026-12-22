# COLLEAGUE_GUIDE.md · 同事下载与独立使用指南

本项目面向多人独立使用：代码可以共享，**配置、账号、密钥、任务与历史记录全部保存在每位同事自己的电脑与用户目录中**，不依赖原开发者的电脑、网络或个人账号。

## 1. 下载项目

```powershell
# 由项目维护者提供仓库地址（当前仅本地 Git，尚未推送 GitHub）
git clone <仓库地址> AI-Farm
cd AI-Farm\ai_dispatch
npm install
npm start
```

如果拿到的是压缩包，解压后进入 `ai_dispatch` 目录执行 `npm install` 与 `npm start` 即可。无需公司内网或原开发者机器。

## 2. 你的数据存在哪里

| 数据 | 位置（本机用户目录） |
| --- | --- |
| 成员配置 | `%APPDATA%\AI 调度台(-开发)\data\members.json` |
| 项目 / 任务 / 历史事件 | `data\projects.json`、`data\history.json` |
| 模型服务商配置 | `models.json`（只存环境变量名，不存密钥） |
| 调度中心配置 | `scheduler.json`、`scheduling-plan.md` |
| 调度/模型用量 | `data\model-usage.json` |
| 监控令牌与自签证书 | `monitor\config.json`、`monitor\certs\`（**只在本机，切勿分享**） |
| 项目产物 | `projects\<项目>\01_原件_只读 / 02_输出_可写 / 03_交接记录 / 04_待确认` |
| 运行日志 | `logs\app-YYYYMMDD.log` |

开发版（`npm start`）与安装版（`npm run dist` 安装后）使用两套目录（`AI 调度台-开发` / `AI 调度台`），互不影响。以上目录都不在仓库内，也不会被 Git 跟踪。

## 3. 独立配置模型与 API Key

1. 复制 `ai_dispatch/config/models.default.json` 查看内置 Provider 的环境变量名（如 `ZHIPUAI_API_KEY`、`DEEPSEEK_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`），或打开桌面端「模型服务」页新增自定义 Provider。
2. 用**自己的账号**在本机设置环境变量（不要把密钥填进界面或配置文件）：

```powershell
setx OPENAI_API_KEY "你自己的密钥"
# 关闭并重新打开终端/应用使其生效
```

3. 回到「模型服务」页启用、探测、调用测试。未配置密钥或未启用时，探针和调用会如实提示，不会伪造成功。
4. 如需接入自己的本机客户端或自定义平台：在「成员管理」编辑该 Agent 的接入方式，或在 `%APPDATA%\AI 调度台-开发\platforms.json` 增加平台配置（见 `ADAPTER_DEV.md`）。平台没有公开接口时只使用「手动交接」或「网页手动」。

## 4. 独立配置成员与调度

- 「成员管理」→「新增 Agent」：自定义名称、头像（内置或选择 ≤300KB 本地图片）、角色、专业领域、能力标签、任务类型、适合/不适合规则、权限、平台、连接方式、调度优先级、并发上限、月度/单次 Token 上限。
- 默认 6 个成员只是示例，可改名、停用或删除；删除后不会自动补回。删除仍有进行中任务的成员会被拒绝。
- 「设置 → 调度中心」：选择总调度官、全局并行上限、自动推荐。
- 「模型服务」：新增/编辑/删除自己的模型服务商；被 Agent 引用的服务商不能直接删除。

## 5. 任务与结果

- 首页/派发区可创建任务、智能分配（规则打分推荐）、拆解为串行/并行子任务并由总调度官汇总、转交、失败重试、汇总项目结果到 `02_输出_可写`。
- 「模型服务」和「设置」中的未接入/未配置状态均按实际能力显示；当前没有自动执行外部平台（仅手动交接或已配置的 CLI/API 路径），不要把它当作全自动执行器。
- 历史记录与结果仅保存在你的用户目录；换机时备份 `%APPDATA%\AI 调度台` 即可迁移（**注意其中含监控令牌/证书，勿发给他人**）。

## 6. iOS 只读监控（可选）

每台电脑有自己的监控令牌与证书：启动 `ai_dispatch\start-monitor.bat` 后在 `%APPDATA%\AI 调度台\monitor\config.json` 查看配置；手机端通过 Tailscale 连接自己的 Windows 主机，令牌存在 iPhone Keychain。不要在同事之间共用令牌或私钥。构建方法见 `ios/AIFarmMonitor/CI.md`。

## 7. 常见问题

- **同事电脑启动后看不到我的成员/任务**：正常，数据在各自 `%APPDATA%`；用 `ai-bootstrap.js` 重新生成自己的配置即可。
- **PowerShell 设置环境变量后应用仍提示未配置密钥**：需要重启应用/终端让环境变量生效。
- **不想污染测试数据**：用 `npm start` 开发目录，或 `ai-bootstrap.js --user-data-dir <独立目录>`。
- **更新代码后配置丢失？** 不会，`git pull` 只更新仓库代码；升级逻辑 `upgradeMembers` 会补齐默认字段但不覆盖你的自定义值。
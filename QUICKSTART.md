# QUICKSTART.md · 快速开始

## 1. 准备环境（Windows）

- Windows 10/11
- Node.js ≥ 22.12（Electron 44 依赖要求；推荐 22 LTS 或更新；`node -v` 检查）
- npm（随 Node 安装）
- Git（可选，用于版本管理）
- 运行监控服务测试时需要 OpenSSL（Git for Windows 自带 `usr\bin\openssl.exe`）

不需要 Python、不需要全局安装额外工具，也**不需要原开发者的电脑、账号或网络**。

## 2. 获取代码并安装依赖

```powershell
git clone <仓库地址> AI-Farm
cd AI-Farm\ai_dispatch
npm install
```

## 3. 首次启动

```powershell
npm start
```

或双击 `ai_dispatch\start.bat`。开发版数据保存在 `%APPDATA%\AI 调度台-开发\`，与安装版（`%APPDATA%\AI 调度台\`）隔离，均在仓库外，每位用户各自独立。

## 4. 首次配置（约 5 分钟）

1. **成员**：进入「成员管理」/「成员工作台」。默认提供 6 个示例成员（GPT、WorkBuddy、Gemini、Antigravity、豆包、Meta Muse），可编辑、停用、删除，也可点「新增 Agent」创建自己的成员。
2. **模型服务商**：进入「模型服务」，启用或新增 Provider（OpenAI 兼容接口）。API Key 只填**环境变量名**（如 `ZHIPUAI_API_KEY`），不要填密钥本身。
3. **设置密钥**：在 Windows 终端执行 `setx ZHIPUAI_API_KEY "你的密钥"` 后重新打开应用；回到「模型服务」点探测。没有密钥会如实显示"未配置密钥"。
4. **调度中心**：进入「设置」选择总调度官、全局并行上限、是否自动推荐。没有模型密钥时只做规则推荐与人工确认，不会自动调用模型。
5. **任务**：在首页/派发区新建任务、使用「智能分配」查看推荐、"拆解"子任务（串行/并行/汇总）、"转交"或对失败任务"重试"；"汇总项目结果"会在当前项目输出目录生成 Markdown 汇总。

更细的字段与数据位置见 [docs/FIRST_RUN_SETUP.md](docs/FIRST_RUN_SETUP.md)。

## 5. 让 AI 帮你安装（可选）

把仓库地址交给具备本地执行能力的 AI，让它阅读 [INSTALL_AI.md](INSTALL_AI.md) 与 `AGENTS.md`。它会先 `node ai_dispatch/scripts/ai-bootstrap.js check`，再按问答生成 `answers.json` 并执行 `init`，全程不写密钥。

## 6. 运行测试

```powershell
cd ai_dispatch
node tests/core.test.js
$env:OPENSSL_BIN="C:\Program Files\Git\usr\bin\openssl.exe"   # 按本机实际路径
node tests/monitor.test.js
```

集成与视觉测试（先用开发数据启动实例）：

```powershell
# 终端 A
npm start -- --remote-debugging-port=19230
# 终端 B
node tests/regression.test.js
node tests/responsive.test.js
```

基线（2026-12-25 实测）：`npm test` 11 套 722 项（core 231、monitor 152 等）、`node ios/tools/check_swift.js` 0 错误 0 警告。CDP regression / responsive 上次实测 117 / 17（PR #10/#11 新增回归用例后待重跑，需先 `npm install`）。

## 7. 打包 Windows 安装包（可选）

```powershell
cd ai_dispatch
npm run dist
```

产物输出到仓库根 `dist/`（已在 `.gitignore` 中忽略）：NSIS 安装包与便携版。

## 8. iOS 监控端（可选）

iOS 端只读，用于手机查看农场状态。本机没有 macOS 时走 GitHub Actions（需先把仓库推到你自己的仓库，并手动触发工作流）：

- 说明：`ios/AIFarmMonitor/README.md`、`ios/AIFarmMonitor/CI.md`
- 监控服务：`cd ai_dispatch && start-monitor.bat`，首次会生成自签名证书与访问令牌（保存在 `%APPDATA%\AI 调度台\monitor\`，**敏感，不入库**）
- 令牌查看：`node src/monitor/server.js --print-token`
- 打印 iOS 工程与静态检查：`node ios/tools/gen-xcodeproj.js`、`node ios/tools/check_swift.js`

注意：iOS 云构建尚未首次运行、真机安装未验证（PR #12 的 ATS/Keychain/隐私遮罩改动仅通过 Swift 静态检查）；详见 `docs/handover/KNOWN_ISSUES.md`。

## 9. 常见问题

- **npm install 慢**：配置 npm 镜像或代理；Electron 二进制可设置 `ELECTRON_MIRROR`。
- **集成测试连不上**：确认已用 `--remote-debugging-port=19230` 启动开发实例，且只运行一个实例。
- **监控测试报缺证书/OpenSSL**：设置环境变量 `OPENSSL_BIN` 指向本机 openssl.exe。
- **界面显示"未接入 / 未配置密钥 / 未验证"**：这是如实状态，不是 bug；配置对应环境变量或改用支持手动交接的流程即可。
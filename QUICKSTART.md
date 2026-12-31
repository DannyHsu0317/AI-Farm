# QUICKSTART.md · 快速开始

## 1. 准备环境（Windows）

- Windows 10/11
- Node.js ≥ 22.12（Electron 44 依赖要求；推荐 22 LTS 或更新；`node -v` 检查）
- npm（随 Node 安装）
- Git（可选，用于版本管理）

不需要 Python、不需要 OpenSSL、不需要 Tailscale 或本机自签名证书，也**不需要原开发者的电脑、账号或网络**。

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
npm test
```

集成与视觉测试（先用开发数据启动实例）：

```powershell
# 终端 A
npm start -- --remote-debugging-port=19230
# 终端 B
node tests/regression.test.js
node tests/responsive.test.js
```

## 7. 打包 Windows 安装包（可选）

```powershell
cd ai_dispatch
npm run dist
```

产物输出到仓库根 `dist/`（已在 `.gitignore` 中忽略）：NSIS 安装包与便携版。

## 8. iOS 云端遥控端（可选）

iOS 端纯云端架构，默认指向 `https://farm.dannyhsu.top`（强制系统 CA 校验证书 HTTPS + Keychain Bearer 令牌，无需安装任何证书或 Tailscale）。本机没有 macOS 时走 GitHub Actions（`.github/workflows/ios-build.yml`）：

- 说明：`ios/AIFarmMonitor/README.md`、`ios/AIFarmMonitor/CI.md`
- 工程生成、Swift 静态自检与云端契约校验：
  `node ios/tools/gen-xcodeproj.js`、`node ios/tools/check_swift.js`、`node ios/tools/api_contract_check.js --fixture`

注意：GitHub Actions 在未配置 Apple 签名 Secrets 时产出 unsigned IPA（需经 Apple 签名或 Sideloadly 重签后方可安装到真机）；详见 `docs/handover/KNOWN_ISSUES.md`。

## 9. 常见问题

- **npm install 慢**：配置 npm 镜像或代理；Electron 二进制可设置 `ELECTRON_MIRROR`。
- **集成测试连不上**：确认已用 `--remote-debugging-port=19230` 启动开发实例，且只运行一个实例。
- **界面显示"未接入 / 未配置密钥 / 未验证"**：这是如实状态，不是 bug；配置对应环境变量或改用支持手动交接的流程即可。
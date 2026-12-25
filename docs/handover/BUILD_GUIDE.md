# BUILD_GUIDE · 构建与调试指南

> 交接文件 · 命令均在本机验证过；iOS 云构建流程已配置但**尚未首次运行**（见 KNOWN_ISSUES）

## 一、Windows 开发环境

- Node.js ≥ 22.12（Electron 44.13.3 / electron-builder ^26.18.0 的依赖要求；本机 26.x；`start-monitor.bat` 会自动查找 PATH 或 WorkBuddy 自带 Node）
- npm（随 Node）；git（本机 PortableGit 2.55）
- 无需 Python / 无需全局安装（electron-builder 仅 devDependencies）

## 二、安装依赖与运行

```bash
cd AI-Farm\ai_dispatch
npm install          # 恢复 node_modules（electron 44.13.3 + electron-builder ^26.18.0 + archiver/yauzl/js-yaml）
npm start            # 开发版运行（用户数据目录 = %APPDATA%\AI 调度台-开发，与真实数据隔离）
# 或双击 start.bat
```

开发版与安装版数据完全隔离（`AI 调度台-开发` vs `AI 调度台`），测试请在开发版做。

## 三、Windows 调试方法

```bash
# 启动带调试端口的实例（集成/视觉测试需要）
npm start -- --remote-debugging-port=19230

# 全量测试（另一个终端；npm test 共 11 套 725 项）
node tests/core.test.js          # 231 项，无需应用
node tests/regression.test.js    # 122 项（2026-12-25 实测），需 CDP 19230
node tests/responsive.test.js    # 17 项（2026-12-25 实测），需 CDP 19230
node tests/monitor.test.js       # 152 项，无需应用（临时目录夹具）
node ../ios/tools/api_contract_check.js   # 44 项，用真实用户数据（%APPDATA%\AI 调度台）；本轮未重跑，待确认
```

- CDP 端口固定 19230（`tests/cdp.js`）。集成测试会创建/删除临时任务，属预期。
- 单跑某类 UI 交互可在 DevTools Console 直接 `window.api.load()` 验证 IPC。

## 四、监控服务运行（独立于 Electron）

```bash
cd ai_dispatch
start-monitor.bat                          # 或：node src/monitor/server.js
node src/monitor/server.js --print-token   # 获取访问令牌
node scripts/monitor-cert.js [--force]     # 生成/重签自签名证书（SAN 含本机 IP）
powershell -ExecutionPolicy Bypass -File scripts\monitor-autostart.ps1 -Action install   # 开机自启
```

- 配置：`%APPDATA%\AI 调度台\monitor\config.json`（令牌/port/bind/TLS）
- 证书：`%APPDATA%\AI 调度台\monitor\certs\`（缺证书服务拒绝启动 NO_CERT）

## 五、Windows 打包方法

```bash
cd ai_dispatch
npx electron-builder --win        # 产出 ../dist/：NSIS 安装包 + 便携版 + win-unpacked
```

- 产物命名 `AI 调度台-<版本>-x64.exe`；版本号在 `package.json`（改后同步 package-lock）。
- `extraResources` 会把 `src/core` + `src/monitor` 复制为 `resources/monitor-src/`（安装版独立跑监控用）；另将 `src/executor`、`src/core`、`src/paths.js`、`config/models.default.json` 解压为 `resources/executor-runtime/` 供打包版执行器启动（PR #16）。
- 安装（静默）：`"dist\AI 调度台-x.y.z-x64.exe" /S /D=<安装目录>`
  - 升级前必须退出旧实例（含托盘）；否则 exe/asar 被锁，安装器会跳过覆盖（asar 版本不变是判断依据）。
  - 若报"卸载旧文件失败:2"，先跑 `Uninstall AI 调度台.exe /S /currentuser` 清理再装。

## 六、iOS 项目结构

见 `docs/handover/ARCHITECTURE.md` §四；源码 19 个 Swift 文件 + Assets + xcconfig；
pbxproj 由脚本生成（**不要手改**）：

```bash
cd ios/AIFarmMonitor 仓库根
node ios/tools/gen-xcodeproj.js    # 增删 Swift 文件后必须重跑
node ios/tools/check_swift.js      # 静态自检（括号/return/资源名/pbxproj 引用）
python ios/tools/build_assets.py   # 从 ai_dispatch/assets/naiwa 重建 Assets.xcassets（需 Pillow）
node ios/tools/api_contract_check.js  # 对真实监控服务逐字段校验 iOS Codable 模型
```

## 七、GitHub Actions 云构建（iOS）

- 工作流：`.github/workflows/ios-build.yml`（macos-14 + Xcode；触发 = push ios/** 或手动）
- 步骤：checkout → Node 20 → 重生成 pbxproj → check_swift →
  ① 无签名 archive → Payload zip → `AIFarmMonitor-unsigned.ipa` 产物
  → ②（可选）配置 Secrets 后：钥匙串 + 描述文件 → Ad Hoc 签名导出 → `AIFarmMonitor-signed-ipa`
- **该工作流尚未首次运行**；首次失败属预期，按日志修（已知风险点：Xcode 版本差异、
  pbxproj 对源文件列表的覆盖）。
- 详细步骤/推送命令/排错表：`ios/AIFarmMonitor/CI.md`

## 八、IPA 输出方式

| 路线 | 产物 | 安装方式 | 有效期 |
| --- | --- | --- | --- |
| A（免费 Apple ID） | unsigned IPA（CI 产物） | Windows：Sideloadly 个人签（或爱思助手） | 7 天，重签续期 |
| B（付费 $99/年） | signed IPA（CI Ad Hoc） | 爱思助手 / Apple Configurator / iTunes 直装 | 1 年 |
| TestFlight（付费） | CI 上传 App Store Connect | 手机 TestFlight 安装 | 90 天/构建 |

## 九、Apple 签名配置（不写任何真实值）

- **路线 A**：无需任何配置。Sideloadly 里填你自己的 Apple ID 即可。
- **路线 B**：在 Windows 用 OpenSSL 制作 p12（CSR → Apple 开发者门户签发 → 合成 p12，命令见 CI.md），
  下载 Ad Hoc 描述文件（勾选证书 + 目标设备 UDID）。

GitHub Secrets（只列名称，值自行配置，绝不入库/入文档/入聊天记录）：

| Secret 名称 | 内容 |
| --- | --- |
| `APPLE_P12_BASE64` | p12 的 base64 文本 |
| `APPLE_P12_PASSWORD` | 制作 p12 时设置的导出密码 |
| `APPLE_PROFILE_BASE64` | .mobileprovision 的 base64 文本 |
| `APPLE_TEAM_ID` | 10 位 Team ID |

工作流自动检测：未配置这些 Secrets 时只产出 unsigned IPA，不报错。

## 十、构建失败排查

| 现象 | 处理 |
| --- | --- |
| Actions 里 xcodebuild 报错 | 下载 `build-log` 产物；常见为 Swift 版本差异/签名参数；把日志贴回给 AI 修复 |
| `no profile matching` | 描述文件 Bundle ID ≠ `com.aifarm.monitor`，或设备 UDID 不在 profile，或证书不匹配 |
| `codesign failed` | 钥匙串分区列表步骤失败（工作流已内置 set-key-partition-list）；检查 p12 密码 Secret |
| npm install 慢/失败 | 国内镜像或代理；electron 二进制走 Electron 镜像 |
| electron-builder 报图标错误 | `afterPack.js` 注入图标；确认 `icon.ico` 存在 |
| 安装包升级后 asar 版本没变 | 旧实例未退出锁文件——先杀进程再装（详见 DELIVERY.md §六） |
| 测试基线数字下降 | 立即停止改动，定位回归；当前基线：`npm test` 11 套 725（core 231 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 21 / ipc-contract 67 / e2e 8 / onboarding 27 / workflow 40）；regression 122 / responsive 17（2026-12-25 实测）；契约 44（需监控服务，本轮未重跑，待确认） |

---

## 十一、v1.9.0 新增命令与 CI（2026-12-22）

```powershell
cd ai_dispatch
npm test                              # 11 套 725 项（core/monitor/server/routing/workspaces/advanced/executor/ipc-contract/e2e/onboarding/workflow）
npm run test:core                     # 231 项
npm run test:monitor                  # 需 OPENSSL_BIN（152 项）
npm run test:regression               # 需 CDP 19230 开发实例（122 项，2026-12-25 实测）
npm run test:responsive               # 需 CDP 19230 开发实例（17 项，2026-12-25 实测）
npm run swift                          # ios/tools/check_swift.js（0 错误 0 警告）
npm run gen:xcodeproj                  # 重建 iOS pbxproj
npm run bootstrap:check                # scripts/ai-bootstrap.js check
npm run bootstrap:template             # 输出 answers.json 模板
node scripts/ai-bootstrap.js init --input answers.json --dry-run
node scripts/ai-bootstrap.js init --input answers.json --mode dev
npm run build                          # electron-builder --win（产出 ../dist）
npm run dist                           # 同上
```

- GitHub Actions：`.github/workflows/desktop-ci.yml`（windows-latest：跑全部 Node 测试 / Swift 静态检查；`workflow_dispatch` 时 `npm run dist` 并上传产物）与 `.github/workflows/ios-build.yml`（macOS，iOS 构建；尚未首跑）。
- 2026-12-25 状态：PR #14 将依赖升级至 Electron 44.13.3 / electron-builder ^26.18.0 后，已重新执行 `npm run dist`、覆盖安装并启动验证通过；打包版执行器启动 `spawn ENOENT` 问题由 PR #16 修复（运行时解压到 `resources/executor-runtime/`，`spawn` 事件后才置 running）；安装前先退出旧实例。
- 集成测试会生成临时的 `项目结果汇总_*.md` 到开发数据目录的项目输出文件夹，属测试产物。
- 2026-12-25 实测：`npm test` 11 套 725 通过 / 0 失败（`ipc-contract` 67）；`check_swift.js` 0 错误 0 警告；CDP regression 122 项 / responsive 17 项实测通过；`api_contract_check.js` 44 项本轮未重跑（未启动监控服务，待确认）。
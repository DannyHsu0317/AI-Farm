# 测试

纯 Node 自动测试基线：**21 套 933 项**（2026-12-28，`npm test` 一键运行，无需启动 Electron；含单实例锁、Gemini 加密配置、实时模型供应商面板、分档路由与只读监看）。PR #45 新增 `agy-direct.test.js` 9 项后，当前 `main` @ `21d2ff8` 的 `package.json` 共 22 套，实测合计 940 项（其中 `executor.test.js` 在负载下偶发 4 项租约时序波动，需在空闲环境复跑确认）。

| 套件 | 用例数 | 需要应用在运行 | 说明 |
|---|---:|---|---|
| `core.test.js` | 231 | 否 | 纯 Node，直接 require `src/core/*` |
| `monitor.test.js` | 152 | 否 | 真实 HTTP/HTTPS/WS 请求（临时目录 + 夹具数据，需 OpenSSL） |
| `server.test.js` | 110 | 否 | 云端队列服务（Bearer 鉴权、工作区隔离、租约、用量、Watchdog） |
| `routing.test.js` | 20 | 否 | 三档模型路由与 `/api/monitor/usage` 只读校验 |
| `workspaces.test.js` | 40 | 否 | 多成员工作区隔离、模板与护栏规则 |
| `advanced.test.js` | 10 | 否 | 独立任务工作目录、赛马、逐段批注核心逻辑 |
| `executor.test.js` | 21 | 否 | Windows 执行器客户端轮询/租约/退避/空闲存活 |
| `ipc-contract.test.js` | 88 | 否 | IPC / preload 契约、打包版执行器运行时、多项目隔离、奶蛙素材与单实例锁 |
| `e2e.test.js` | 8 | 否 | 云端队列 + 执行器 + 监控端到端自测 |
| `onboarding.test.js` | 27 | 否 | AI 自主安装引导与配置校验 |
| `workflow.test.js` | 40 | 否 | 协作闭环台账、状态门禁、并发复核 |
| `superagent-gui.test.js` | 39 | 否 | Router/Worker、Watchdog 告警与 `agent-desktop` GUI 后端 |
| `mcp.test.js` | 17 | 否 | MCP Streamable HTTP 桥与 OAuth 2.1 |
| `screen-monitor.test.js` | 16 | 否 | 画面采集/告警与服务端只读接口 |
| `honest-gates.test.js` | 32 | 否 | 四项诚实门禁（`done_unverified → verified`、dry-run、`UNMEASURED`、Watchdog 自测） |
| `naiwa-float.test.js` | 17 | 否 | 奶蛙独立悬浮窗与四边停靠/探头素材（PR #36、#41） |
| `readonly-monitor.test.js` | 15 | 否 | iPad 同 Wi-Fi 只读监看（默认关闭、GET-only、确认门禁，PR #39） |
| `task-tier-routing.test.js` | 9 | 否 | 轻活/重活分档路由与 dry-run 覆盖（PR #40） |
| `single-instance.test.js` | 8 | 否 | Electron 单实例锁与防重复奶蛙悬浮窗（PR #43） |
| `executor-gemini.test.js` | 12 | 否 | Gemini 加密 Key、HK$78 月度上限与 1-token 最小测试（PR #42） |
| `provider-panel.test.js` | 23 | 否 | 实时模型供应商面板、`agy` 同步、档位联动与 `UNMEASURED`（PR #42） |
| `agy-direct.test.js` | 9 | 否 | `agy -p` 只读直派与前后额度 delta（PR #45） |

其他测试：

| 脚本 | 用例数 | 需要应用/服务在运行 | 说明 |
|---|---:|---|---|
| `regression.test.js` | 128（2026-12-28 基线） | 是（CDP 19230） | 走真实 IPC 与真实磁盘写入；含项目切换器、赛马/批注、奶蛙悬浮窗与诚实门禁 UI 回归 |
| `responsive.test.js` | 17（2026-12-28 基线） | 是（CDP 19230） | 注入宽度与计算样式检查，40 张图 0 破图 |
| `ios/tools/api_contract_check.js` | 44/44（2026-12-28 实测） | 需监控服务运行 | 逐字段校验 iOS Codable 模型；PR #38 修复客户端 RFC6455 帧掩码后全过（含 ping→pong、resync、周期 heartbeat） |
| `ios/tools/check_swift.js` | 0 错误 0 警告（2026-12-28 实测） | 否 | 30 个 Swift 文件、132 个类型声明与资源/pbxproj 静态检查 |

> 环境要求：Node.js ≥ 22.12（Electron 44 依赖要求）、npm；监控测试需要 OpenSSL（Git for Windows 自带 `usr/bin/openssl.exe`，通过 `OPENSSL_BIN` 指定）。CDP 测试需先 `npm install` 并启动 `npm start -- --remote-debugging-port=19230`。

## 1. 一键运行单元测试（不需要启动 Electron）

```powershell
cd ai_dispatch
npm test
npm run test:regression  # 128 项（2026-12-28 基线），需开发实例
npm run test:responsive  # 17 项（2026-12-28 基线），需开发实例
npm run test:honest      # 诚实门禁专项
npm run test:naiwa       # 奶蛙悬浮窗专项
npm run test:readonly    # 同 Wi-Fi 只读监看专项
npm run test:tier        # 分档路由专项
npm run test:single-instance  # 单实例锁专项
npm run test:gemini      # Gemini 加密配置专项
npm run test:providers   # 供应商面板专项
npm run test:agy         # agy 只读直派专项
```

覆盖：成员标准化、配置导入导出与密钥清洗、任务编号与状态流转、结果审核、权限边界、动态 Agent、模型服务商、规则调度中心、平台适配器目录、云端队列与按成员令牌鉴权、三档路由、工作区与模板、任务工作目录/赛马/批注、执行器、云端面板与执行器启停、多项目切换/归档只读/项目级成员停用、赛马与批注 IPC、端到端链路、安装引导、协作闭环、诚实门禁、奶蛙悬浮窗与单实例锁、分档路由、供应商面板与 agy 直派。

也可单跑某套：`npm run test:core`、`npm run test:monitor`、`npm run test:server` 等（完整列表见 `package.json` scripts）。

## 2. 集成回归测试（需要应用在运行）

```powershell
# 终端 A
npm start -- --remote-debugging-port=19230
# 终端 B（在 ai_dispatch 目录）
node tests/regression.test.js
node tests/responsive.test.js
```

覆盖：核心 5 导航与既有二级页跳转、任务创建/更新/删除、交接提示词生成与落盘、结果回收与审核流转、权限边界拦截、配置导入导出（不含密钥）、备份、MCP 登记、输出目录真实落盘、项目新建/删除缓存同步、外观三态切换、动态 Agent 与模型服务、统一 Agent Adapter、任务取消与依赖检查、云端队列页面、项目文件夹切换器、双模型赛马与段落批注 UI、奶蛙悬浮窗与诚实门禁 UI。

> 说明：集成测试通过 CDP 连接运行中的应用，需要 `tests/cdp.js`；端口默认 19230。集成测试会读写开发数据目录 `%APPDATA%\AI 调度台-开发\`，属预期。

## 3. 监控服务测试（不需要启动 Electron）

```powershell
$env:OPENSSL_BIN="<PortableGit>\usr\bin\openssl.exe"
node tests/monitor.test.js        # 152 项，临时目录 + 夹具数据，真实 HTTP/HTTPS/WS
```

覆盖：配置与令牌自动生成、TLS 证书与缺证书拒绝启动、鉴权（含 WS 鉴权与限流）、只读接口与文件预览、只读约束（POST → 405，数据文件零改动）、分页/筛选/日志去重、历史/结果/系统健康、WebSocket（hello + snapshot + ping/pong + 变更推送 + resync + 心跳超时）、四态状态、访问日志 token 清洗、`/api/v1/monitor/*` 版本化 API 与向后兼容、`/api/monitor/usage` 本月用量。

## 4. iOS 数据契约校验与静态检查

```powershell
node ios/tools/check_swift.js          # 30 文件 / 132 类型 / 0 错误 0 警告（2026-12-28 实测）
node ios/tools/api_contract_check.js   # 44/44（2026-12-28 实测，需监控服务运行）
```

启动临时监控服务（真实证书 + 令牌），逐一请求 iOS 端会调用的全部接口与 WebSocket，校验 Codable 模型要求的字段存在性与类型（overview / agents / tasks / taskDetail / logs / history / results / system / filePreview / snapshot / v1 adapter 与 capabilities / hello 协商），并验证只读拒绝用例（路径穿越 403、原件目录 403、错误令牌 401）与 RFC6455 客户端帧掩码（PR #38 修复后 ping→pong、resync、周期 heartbeat 全部通过）。

> 2026-12-28 说明：`api_contract_check.js` 44/44 与 `check_swift.js` 30/132 已实测通过；CDP `regression` 128、`responsive` 17 为 2026-12-28 基线（需启动开发实例 CDP 19230）；本机未执行 iOS 云构建与真机验证。

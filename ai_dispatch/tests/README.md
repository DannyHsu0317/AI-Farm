# 测试

纯 Node 自动测试共 **11 套 725 项**（2026-12-25 实测通过，0 失败；`npm test` 一键运行，无需启动 Electron）：

| 套件 | 用例数 | 需要应用在运行 | 说明 |
|---|---:|---|---|
| `core.test.js` | 231 | 否 | 纯 Node，直接 require `src/core/*` |
| `monitor.test.js` | 152 | 否 | 真实 HTTP/HTTPS/WS 请求（临时目录 + 夹具数据，需 OpenSSL） |
| `server.test.js` | 109 | 否 | 云端队列服务（Bearer 鉴权、工作区隔离、租约、用量） |
| `routing.test.js` | 20 | 否 | 三档模型路由与 `/api/monitor/usage` 只读校验 |
| `workspaces.test.js` | 40 | 否 | 多成员工作区隔离、模板与护栏规则 |
| `advanced.test.js` | 10 | 否 | 独立任务工作目录、赛马、逐段批注核心逻辑 |
| `executor.test.js` | 21 | 否 | Windows 执行器客户端轮询/租约/退避/空闲存活 |
| `ipc-contract.test.js` | 67 | 否 | IPC / preload 契约、安全纵深、云端面板与执行器启停、打包版执行器运行时解析与 spawn 时机、多项目隔离、赛马/批注 IPC |
| `e2e.test.js` | 8 | 否 | 云端队列 + 执行器 + 监控端到端自测 |
| `onboarding.test.js` | 27 | 否 | AI 自主安装引导与配置校验 |
| `workflow.test.js` | 40 | 否 | 协作闭环台账、状态门禁、并发复核 |

其他测试：

| 脚本 | 用例数 | 需要应用/服务在运行 | 说明 |
|---|---:|---|---|
| `regression.test.js` | 122（2026-12-25 实测） | 是（CDP 19230） | 走真实 IPC 与真实磁盘写入；含 PR #10/#11 新增的项目切换器与赛马/批注 UI 回归用例 |
| `responsive.test.js` | 17（2026-12-25 实测） | 是（CDP 19230） | 注入宽度与计算样式检查 |
| `ios/tools/api_contract_check.js` | 44（本轮未重跑） | 需监控服务运行 | 逐字段校验 iOS Codable 模型 |
| `ios/tools/check_swift.js` | 0 错误 0 警告（2026-12-25 实测） | 否 | 19 个 Swift 文件、100 个类型声明与资源/pbxproj 静态检查 |

> 环境要求：Node.js ≥ 22.12（Electron 44 依赖要求）、npm；监控测试需要 OpenSSL（Git for Windows 自带 `usr/bin/openssl.exe`，通过 `OPENSSL_BIN` 指定）。CDP 测试需先 `npm install` 并启动 `npm start -- --remote-debugging-port=19230`。

## 1. 一键运行单元测试（不需要启动 Electron）

```powershell
cd ai_dispatch
npm test
```

覆盖：成员标准化、配置导入导出与密钥清洗、任务编号与状态流转、结果审核、权限边界、动态 Agent、模型服务商、规则调度中心、平台适配器目录、云端队列与按成员令牌鉴权、三档路由、工作区与模板、任务工作目录/赛马/批注、执行器、云端面板与执行器启停、多项目切换/归档只读/项目级成员停用、赛马与批注 IPC、端到端链路、安装引导与协作闭环。

也可单跑某套：`npm run test:core`、`npm run test:monitor`、`npm run test:server`、`npm run test:routing`、`npm run test:workspaces`、`npm run test:advanced`、`npm run test:executor`、`npm run test:ipc`、`npm run test:e2e`、`npm run test:onboarding`、`npm run test:workflow`。

## 2. 集成回归测试（需要应用在运行）

```powershell
# 终端 A
npm start -- --remote-debugging-port=19230
# 终端 B（在 ai_dispatch 目录）
node tests/regression.test.js
```

覆盖：12 个页面跳转、任务创建/更新/删除、交接提示词生成与落盘、结果回收与审核流转、权限边界拦截、配置导入导出（不含密钥）、备份、MCP 登记、输出目录真实落盘、项目新建/删除缓存同步、外观三态切换、动态 Agent 与模型服务、统一 Agent Adapter、任务取消与依赖检查、云端队列页面、项目文件夹切换器（多项目隔离/归档/恢复）、双模型赛马与段落批注 UI 等。

> 说明：集成测试通过 CDP 连接运行中的应用，需要 `tests/cdp.js`；端口默认 19230。集成测试会读写开发数据目录 `%APPDATA%\AI 调度台-开发\`，属预期。

## 3. 视觉一致性测试（需要应用在运行）

```powershell
node tests/responsive.test.js
```

覆盖：1040/1280/1400/1920 四种宽度下的横向溢出、文字裁剪、过窄单元格；字号层级递减；主题色分工；奶蛙素材尺寸一致性（36 张图 0 破图，含 6 张成员头像）。

## 4. 监控服务测试（不需要启动 Electron）

```powershell
$env:OPENSSL_BIN="<PortableGit>\usr\bin\openssl.exe"
node tests/monitor.test.js        # 152 项，临时目录 + 夹具数据，真实 HTTP/HTTPS/WS
```

覆盖：配置与令牌自动生成、TLS 证书与缺证书拒绝启动、鉴权（含 WS 鉴权与限流）、只读接口与文件预览、只读约束（POST → 405，数据文件零改动）、分页/筛选/日志去重、历史/结果/系统健康、WebSocket（hello + snapshot + ping/pong + 变更推送 + resync + 心跳超时）、四态状态、访问日志 token 清洗、`/api/v1/monitor/*` 版本化 API 与向后兼容、`/api/monitor/usage` 本月用量。

## 5. iOS 数据契约校验与静态检查

```powershell
node ios/tools/check_swift.js          # 0 错误 0 警告（2026-12-25 实测）
node ios/tools/api_contract_check.js   # 44 项，需监控服务运行；本轮未重跑
```

启动临时监控服务（真实证书 + 令牌），逐一请求 iOS 端会调用的全部接口与 WebSocket，校验 Codable 模型要求的字段存在性与类型（overview / agents / tasks / taskDetail / logs / history / results / system / filePreview / snapshot / v1 adapter 与 capabilities / hello 协商），并验证只读拒绝用例（路径穿越 403、原件目录 403、错误令牌 401）。

> 2026-12-25 说明：`npm test` 11 套 725 项与 `check_swift.js` 已实测通过；CDP `regression`（122 项，含 PR #10/#11 新增的项目切换器与赛马/批注 UI 用例）与 `responsive`（17 项）已于 2026-12-25 实测通过；`api_contract_check.js`（44 项）本轮未重跑，待启动监控服务后补测。

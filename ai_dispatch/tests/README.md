# 测试

纯 Node 自动测试套件共 **24 套**（`npm test` 一键运行，无需启动 Electron，不再依赖 OpenSSL、自签名证书或桌面只读监控通道）。

| 套件 | 需要应用在运行 | 说明 |
|---|---|---|
| `core.test.js` | 否 | 纯 Node，直接 require `src/core/*` |
| `server.test.js` | 否 | 云端队列服务（Bearer 鉴权、工作区隔离、租约、用量、Watchdog） |
| `routing.test.js` | 否 | 三档模型路由与本月通道用量统计 |
| `workspaces.test.js` | 否 | 多成员工作区隔离、模板与护栏规则 |
| `advanced.test.js` | 否 | 独立任务工作目录、赛马、逐段批注核心逻辑 |
| `executor.test.js` | 否 | Windows 执行器客户端轮询/租约/退避/空闲存活 |
| `ipc-contract.test.js` | 否 | IPC / preload 契约、打包版执行器运行时、多项目隔离、奶蛙素材、单实例锁与下线校验 |
| `e2e.test.js` | 否 | 云端队列 + 执行器 + 本月用量端到端自测 |
| `onboarding.test.js` | 否 | AI 自主安装引导与配置校验 |
| `workflow.test.js` | 否 | 协作闭环台账、状态门禁、并发复核 |
| `superagent-gui.test.js` | 否 | Router/Worker、Watchdog 告警与 `agent-desktop` GUI 后端 |
| `mcp.test.js` | 否 | MCP Streamable HTTP 桥与 OAuth 2.1（PKCE S256 / RFC 8707 / RFC 8252） |
| `screen-monitor.test.js` | 否 | 画面采集/告警与服务端只读接口 |
| `honest-gates.test.js` | 否 | 四项诚实门禁（`done_unverified → verified`、dry-run、`UNMEASURED`、Watchdog 自测） |
| `naiwa-float.test.js` | 否 | 奶蛙独立悬浮窗与四边停靠/探头素材 |
| `task-tier-routing.test.js` | 否 | 轻活/重活分档路由与 dry-run 覆盖 |
| `single-instance.test.js` | 否 | Electron 单实例锁与防重复奶蛙悬浮窗 |
| `executor-gemini.test.js` | 否 | Gemini 加密 Key、HK$78 月度上限与 1-token 最小测试 |
| `provider-panel.test.js` | 否 | 实时模型供应商面板、`agy` 同步、档位联动与 `UNMEASURED` |
| `agy-direct.test.js` | 否 | `agy -p` 只读直派与前后额度 delta |
| `member-registry.test.js` | 否 | 成员唯一注册中心（不可变 `memberId` / 改名映射 / 密钥禁入） |
| `status-dict.test.js` | 否 | 连接/执行/配置三维状态字典与根因遮罩 |
| `topbar-engine.test.js` | 否 | 顶栏异常优先引擎、防抖与忽略恢复生命周期 |
| `ios-swift-audit.test.js` | 否 | iOS Swift 类型级编译风险审计（G1–G5）与源码树校验 |

其他测试：

| 脚本 | 需要应用/服务在运行 | 说明 |
|---|---|---|
| `regression.test.js` | 是（CDP 19230） | 走真实 IPC 与真实磁盘写入；含三域布局、诚实门禁、奶蛙悬浮窗、设置页与项目切换回归 |
| `responsive.test.js` | 是（CDP 19230） | 多分辨率宽度与计算样式检查，0 破图 |
| `ios/tools/api_contract_check.js --fixture` | 否 | 隔离临时云端队列服务，逐字段校验 iOS `CloudConsoleModels.swift` / `ScreenMonitorModels.swift` 与 Info.plist ATS 策略 |
| `ios/tools/check_swift.js` | 否 | 20 个纯云端 Swift 文件、资源目录与 `project.pbxproj` + G1–G5 静态检查 |

> 环境要求：Node.js ≥ 20（Electron 44 本地运行建议 Node 22+）、npm。CDP 测试需先 `npm install` 并启动 `npm start -- --remote-debugging-port=19230`。

## 1. 一键运行单元测试（不需要启动 Electron）

```powershell
cd ai_dispatch
npm test
```

## 2. 集成回归测试（需要应用在运行）

```powershell
# 终端 A
npm start -- --remote-debugging-port=19230
# 终端 B（在 ai_dispatch 目录）
node tests/regression.test.js
node tests/responsive.test.js
```

> 说明：集成测试通过 CDP 连接运行中的应用，端口默认 19230，会读写开发数据目录 `%APPDATA%\AI 调度台-开发\`，绝不触碰正式目录 `%APPDATA%\AI 调度台\`。

## 3. iOS 云端 API 契约校验与静态检查

```powershell
node ios/tools/gen-xcodeproj.js
node ios/tools/check_swift.js
node ios/tools/api_contract_check.js --fixture
```

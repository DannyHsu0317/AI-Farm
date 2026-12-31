# CHANGELOG

本文件记录 AI 调度台每个版本的新增功能、修改内容、问题修复与已知限制。
只记录**真实发生**的变更，不包含计划中的内容。

版本号遵循语义化版本：`主版本.次版本.修订号`。

---

## Unreleased · 2026-12-31（`feat/v2-1-design-system-foundation`，V2.1 PR-A，基于 `main` @ `afe46d9`）

**主题：V2.1 PR-A 设计系统底座迁移（中性灰阶令牌、线性 SVG / SF Symbols 图标体系、旧头像中性回退）**

- **设计令牌与深浅色修复**：
  - `src/renderer/styles.css` 与 `src/main.js` 切换为中性灰阶 + 系统蓝强调色（浅 `#0071E3` / 深 `#0A84FF`）+ 高对比度语义色与 8px 栅格，移除 3D 图标投影光晕与旧橄榄绿主导航色；同步 `titleBarOverlay` 深浅色背景。
  - 修复 `styles.css` 原 `[data-theme="dark"]` 错误选择器，统一改用 `--yellow-bg` / `--yellow-fg` / `--yellow-border` / `--status-yellow` 令牌；`setTheme()` 同步更新 `<meta name="color-scheme">`；增加 `@media (forced-colors:active)` 与模态框 `Escape` 关闭。
- **统一线性 SVG 图标集与旧头像兼容**：
  - 新增 `src/renderer/icons.js`（自绘 24×24 线性 SVG，零受限资源，含 `LEGACY_ICON_MAP` 兼容旧 `*.png` 名与无障碍 `label` 属性），加入 `package.json` `build.files`。
  - `src/renderer/components.js` 新增 `resolveMemberAvatar`、`memberAvatarHtml`、`memberMonogram`、`memberRoleIcon`、`memberToneClass`；旧 `members/*.png` 与异常路径安全回退为中性首字/线性图标与状态点，合法 `data:image/*` 保持兼容，成员 ID 与配置零变动。
  - `index.html` 与 `src/renderer/pages.js` 主窗口全部导航、页头、卡片、状态标签与空态图标切换为线性 SVG（保留桌面五入口、零 `assets/naiwa` 主窗口 `<img>`）。
- **iOS 设计令牌与原生 SF Symbols 底座**：
  - `ios/AIFarmMonitor/AIFarmMonitor/App/Theme.swift` 切换为 iOS 中性灰阶 + System Blue + 8pt 间距令牌，移除 `frogYellow` / `frogBelly` / `frogEye` / `frogPupil`。
  - `ios/AIFarmMonitor/AIFarmMonitor/App/Components.swift` 新增 `AppSymbolIcon` 与 `AssetMap.symbolForAsset`，`MascotView` / `AvatarView` 保持签名兼容但改渲染原生 SF Symbols 与中性圆形首字徽标。
- **边界遵循**：本轮不删除 `assets/naiwa/`、`naiwa-float` 运行依赖/IPC/单实例锁、`ios/tools/build_assets.py` 或 `Assets.xcassets`，不改 `appId` 与后端 API。
- **测试**：新增 `tests/design-system.test.js`，同步更新 `tests/regression.test.js`（第 17 节）与 `tests/responsive.test.js`。
- **PR #86 独立验收整改（2026-12-31，基于 `25e7df4`）**：
  - **iOS 审批与语义按钮对比度解耦（P1）**：`Theme.swift` 分离语义文字色（`ok`/`bad`/`warn`/`info`/`purple`/`muted`）与实心按钮填充/前景色（`accentFill`/`onAccent`/`onAccentSecondary`、`okFill`/`onOk`、`badFill`/`onBad`、`warnFill`/`onWarn`）；`CloudTaskDetailView` 批准派发改用 `Theme.onOk` + `Theme.okFill`，复核通过 prominent 按钮改用 `Theme.accentFill` + `Theme.onAccent`；同步更新 `CreateTaskSheet`、`SettingsView`、`ScreenMonitorView`（移除 `onBrand.opacity(0.85)`）与 `Components.swift`（`EmptyStateView` 与 `Pill` 可选 `foreground`）。
  - **桌面设计令牌对比度修复（P2-A）**：`styles.css` 区分 `--accent` / `--accent-fill` / `--accent-fg` / `--accent-text` 及各语义文字色（`--green-text`、`--orange-text`、`--purple-text`、`--red-text`、`--red-fill`、`--red-fg`），同步更新深色 `@media` 与 `html[data-force="dark"]`，修正 `.srcbadge` 透明叠色、`.dim-pill .dim-k` 与 `.dim-blocked` 透明度；同步替换 `pages.js` / `app.js` 内联文字颜色变量。
  - **桌面弹窗焦点管理（P2-B）**：`index.html` `#modalDialog` 补充 `role="dialog"`、`aria-modal="true"`、`aria-labelledby`、`tabindex="-1"` 与按钮 `type="button"`；`app.js` `showModal`/`closeModal` 补齐焦点进入、背景 `inert`、循环 `Tab`/`Shift+Tab` 陷阱、`focusin` 守卫、非阻塞 `Escape` 关闭、关闭恢复触发焦点、高风险操作默认聚焦「取消」且拦截非按钮 `Enter` 误提交；修复 `taskRaceSelect` 直接移类未调用 `closeModal()` 问题。
  - **新增回归测试**：新增 `tests/contrast.test.js`（直接解析 `styles.css` 与 `Theme.swift` 做 WCAG 2.1 Alpha 合成对比度校验，纳入 `npm test`）、`tests/modal-focus.test.js`（Electron CDP 真实键盘事件回归），并在 `tests/responsive.test.js` 增加深浅色真实 Chromium 渲染态对比度断言。

---

## Unreleased · 2026-12-31（`feat/executor-real-handler-no-fake-done`，基于 `main` @ `1bc6859`，合入 PR #83 后同步）

**主题：执行器从 echo 切真执行（自动调 `agy` CLI / 模型路由）并加硬防假完成门禁**

- **修复真实执行链路**：
  - `src/executor/handlers.js`：修复 `agyDirectMod.runAgyDirect` 未定义 Bug → 改为 `agyDirectMod.runAgyDirectTask`；`buildTaskMessages` 兼容 `payload.description` / `task.description`；`ensureArkProvider` 动态解析 `ARK_ENV_KEYS`（支持 `VOLCENGINE_ARK_API_KEY`）；默认 `allowAgyDirect='auto'`，重活任务自动路由本地 `agy` CLI（默认只读 `--sandbox --mode plan`、透传 `cwd` 与 `signal`、回传 `agyConversationId`），缺密钥或显式指定时按三路分工路由 / 回退并记录 `fallbackFrom` / `fallbackReason`。
  - `src/core/agy-direct.js`：`defaultExecFile` 支持 `signal`/`cwd` 与 4MB 缓冲；`parseAgyPrintJson` 对多行输出尝试末行 JSON 解析，并将 `SUCCESS` 但空 `response` 判为 `EMPTY_RESPONSE / FAIL`；`runAgyDirectTask` 透传 `conversationId` 并尊重已中止 `signal`。
  - `src/core/models.js`：`postJson` 支持 HTTPS 代理 `CONNECT` 隧道（保留 `AbortSignal` 与超时清理），并在错误文案中对 API Key / Bearer 令牌脱敏。
- **远端禁 `echo` 与防假完成硬门禁**：
  - `src/executor/config.js`、`src/core/cloud.js`、`src/ipc.js`、`src/renderer/pages.js`：远端非回环 URL 禁止配置/保存/启动 `echo` 模式（磁盘遗留远端 `echo` 自动纠偏为 `default` 并告警；仅 `localhost`/`127.0.0.1`/`::1` 允许联调回显）。
  - `src/executor/executor.js`：新增 `validateResultBeforeReport`，回写 `done_unverified` 前强制拒绝远端 `echo`、空串/空对象/空 `content`、`FAIL`/`ok=false`；`handlers.js` 新增 `finalizeRealResult` 拒绝空文本与仅 `tool_calls` 假完成，计算 `contentSha256`/`contentChars`，在隔离工作目录落盘 `output/result.md` 与 `output/execution-record.json`。
  - `src/core/executor-manager.js`、`src/executor/index.js`：透传 `allowAgyDirect`/`agyBin`/`agyTimeoutSec` 并打印无密钥布尔摘要。
- **验证与新增脚本（2026-12-31 实测）**：
  - PR #82 P0/P1 加固（独立提交）：`parseAgyPrintJson` 对 `TEXT_FALLBACK` / 缺 `status` 改为 `ok:false / FAIL`；`handlers.js` `tryAgy` 严格要求 `SUCCESS`/`OK`；`src/server/queue.js` 与 `server.js` 默认禁收 `echo`/`FAIL`/`TEXT_FALLBACK` 回写 `done_unverified`（HTTP `400`）；`executor.js` 新增远端 `ALLOWED_REMOTE_MODES` 白名单与 `executed=true` 门禁；`config.js`/`cloud.js` 复用 `netGuard.isLoopbackHost` 规范化回环判定；`writeExecutionArtifacts` 改为原子写且目录异常/落盘失败显式告警并抛错（拒绝静默假完成）。
  - 新增 `ai_dispatch/scripts/verify-executor-live.js`（零 mock 端到端调用本机 `agy` 1.6.7 + 默认禁 `echo` 服务端负向实测）：**11/11 通过**，`Q-0001` 产出 SHA-256 `aa6b90c3...0a9b`（`usage.totalTokens=15182`），状态 `done_unverified -> verified`，`agyConversationId=128e2141-a3c5-4afd-b00d-4cf7fe2a3fba`。
  - 单元测试：`npm test` 25 套 **902 通过 / 0 失败**（`agy-direct.test.js`、`server.test.js`、`executor.test.js`、`ipc-contract.test.js`、`screen-monitor.test.js` 均已更新/补回归）；`check_swift.js` **20 文件 / 64 类型 / 56 审计类型 / 0 错误 0 警告**；`api_contract_check.js --fixture` **38/0**（Windows 无 `swiftc` 显式 SKIP）；隐私扫描 0 命中。

---

## Unreleased · 双端任务与复核入口（PR #83）

- Windows 将 14 个页面归入五个一级入口。本地清单、阶段和卡片按需切换，成员项目启停回到成员卡，告警和画面各有工作入口。
- Windows 云端队列提供「全部任务」和「待处理」视图。通过单任务详情读取执行结果，复核通过或退回队列需再次确认。
- iOS 任务、画面、设置使用系统标签栏。待审批与待复核可从同一待处理列表查找，结果复核使用已有云端接口。
- 修复串行任务拆解丢失工作区、输入文件和验收标准的问题。后续交接可引用显式依赖中已审核的结果摘要和文件。
- 回归增加本地与云端计数隔离、任务详情鉴权及保密检查、复核通过和退回的 HTTP 契约校验。

---

## Unreleased · 2026-12-29（`chore/remove-tailscale-cloud-only`，基于 `main` @ `8692694`）

**主题：全仓清理 Tailscale、桌面本地只读监控通道与自签名证书，桌面端与 iOS App 全面指向云端 `https://farm.dannyhsu.top`**

- **桌面端移除本地只读监控通道与自签名证书**：
  - 删除 `ai_dispatch/src/monitor/`（`config.js`、`heartbeat.js`、`server.js`、`store.js`、`ws.js`）、`ai_dispatch/src/core/readonly-monitor.js`、`ai_dispatch/scripts/monitor-cert.js`、`ai_dispatch/scripts/monitor-autostart.ps1`、`ai_dispatch/start-monitor.bat`、`ai_dispatch/tests/monitor.test.js`、`ai_dispatch/tests/readonly-monitor.test.js`；
  - 清理 `src/main.js`、`src/ipc.js`、`src/preload.js`、`src/renderer/pages.js`、`src/renderer/app.js` 与 `package.json`（移除 `monitor-src/*` 打包资源与 `readonlyMonitor:*` IPC）；
  - `src/core/cloud.js` 导出 `DEFAULT_SERVER_URL = 'https://farm.dannyhsu.top'`，设置页 `#cloudServerUrl` 默认预填 `https://farm.dannyhsu.top`；`ai-bootstrap.js` 隐私模式改写 `privacy-policy.json`（移除旧 `monitor/config.json`）。
- **iOS App 收敛为纯云端 HTTPS（默认 `https://farm.dannyhsu.top`）**：
  - 删除 11 个旧本地监控 Swift 文件（`APIClient.swift`、`WebSocketClient.swift`、`Models.swift`、`OverviewView.swift`、`AgentsView.swift`、`TasksView.swift`、`TaskDetailView.swift`、`LogsView.swift`、`ResultsView.swift`、`FilePreviewView.swift`、`SystemView.swift`）；
  - 新增纯云端 `Services/APIError.swift`，将 `ErrorBody` 归并至 `CloudConsoleModels.swift`；`ServerConfig.swift` 预置 `defaultCloudURL = "https://farm.dannyhsu.top"` 并在启动时清理历史本地监控 UserDefaults/Keychain 残留；`RootView.swift` 收敛为 3 个云端标签（遥控台 / 画面 / 设置）；`SettingsView.swift` 彻底移除 Windows IP、Tailscale、`server.cer` 与明文 HTTP 调试开关；
  - `Info.plist` 移除 `NSAppTransportSecurity`（`NSAllowsLocalNetworking`）与 `NSLocalNetworkUsageDescription`，启用标准严格 ATS，并将 `CFBundleURLName` 对齐为 `com.aifarm.monitor`；重跑 `gen-xcodeproj.js`（20 个 Swift 文件）。
- **契约测试、CI 与文档同步**：
  - 重写 `ios/tools/api_contract_check.js` 对接纯 Node 云端队列服务（`src/server/server.js`），逐字段校验 `CloudConsoleModels.swift` / `ScreenMonitorModels.swift` 与 `Info.plist` 严格 ATS 策略（19/19 通过）；
  - 更新 `.github/workflows/desktop-ci.yml` 运行全量 `npm test` + `gen-xcodeproj` + `check_swift` + `api_contract_check --fixture`；更新全部架构/安全/构建/使用与交接文档。
- **验证结果（2026-12-29 实测）**：24 套纯 Node 单元测试 **869/0**；CDP `regression.test.js` **132/0**、`responsive.test.js` **17/0**（34 图 0 破图）；`check_swift.js` **20 文件 / 64 类型 / G1–G5 审计 0 错误 0 警告**；`api_contract_check.js --fixture` **19/0**；`ai-bootstrap.js check` 通过；隐私扫描 0 命中。

---

## v1.16.0 · 2026-12-29（`release/1.16.0`，基于 `main` @ `65c180c`）

**主题：一屏三域架构、成员唯一注册中心、三维正交状态字典与根因遮罩、Windows 原生单层 46px 异常优先顶栏与三方验收修补 P5（汇总 PR #63–#69）**

- **三域功能映射表（PR #63）**：新增 `docs/architecture/three-domain-function-map.md`，定版成员域（本地 `T-xxx` / 赛马发起选胜）、模型域（通道与真实 Provider）、云端域（远端 `Q-xxx` / 只读画面监测）、iOS 心智同步及 `1040×660` 宽度预算。
- **P0 成员唯一注册中心（PR #64）**：新增 `src/core/member-registry.js`（不可变 `memberId`、`displayName` 展示、改名写入 `legacyNames[]` 兼容历史任务与禁用列表、`assertNoSecretsInMember` 禁密钥入注册表、运行态与持久化分离）；从 `provider-panel.js` 剥离无公开直连凭据的 `workbuddy`/`gpt`/`metamuse` 回成员域（模型域仅保留 `gemini`/`antigravity`/`doubao`，新增 `readLegacyMemberCardNotes()` 只读兼容）；云端 `src/server/auth.js` 严格按不可变 `memberId` 鉴权。
- **P1 三维正交状态字典与根因遮罩（PR #65）**：新增 `src/core/status-dict.js`（`config` / `connection` / `execution` 三维 + `FAIL > UNMEASURED > PASS` 诚实门禁 + `配置 > 连接 > 执行` 根因遮罩，下游置灰标「受阻」）；`agents.js` 升级至 `schemaVersion: 3`（全量保留 v2 旧字段）；iOS `Models.swift` 增量支持可选 `memberId` / `statusDimensions` 解码。
- **P2 Windows 原生壳层与单层 46px 异常优先顶栏（PR #66）**：移除 macOS `.traffic` 伪按钮，主窗口启用 `titleBarStyle: 'hidden'` + Win11 `titleBarOverlay`（随深浅色及系统主题同步，`win:setTitleBarTheme` IPC）；合并双顶栏为单层 `46px` `#appTopbar`（右侧预留 `144px` Win11 Snap 安全区）；新增 `src/renderer/topbar-engine.js`（独立 `#gsExecutor` / `#gsCloud` 信号、优先级 `崩溃/断连 > 画面卡死/待确认 > FAIL > 阻断 UNMEASURED`、默认 6s 防抖钳制 5–10s、异常抽屉「定位 / 重试 / 忽略」）。
- **P3 一屏三域布局与边界标识（PR #67）**：左侧 `48px` 图标栏 + `184px` 侧栏重组为「成员 · 本地 / 模型 · 通道 / 云端 · 远端」（保留全部 14 个 `data-page`）；新增 `status3DStrip` 三维状态条渲染于成员卡、真实 Provider 卡与设置页汇总；成员卡展示不可变 `memberId` 角标；模型服务页补充剥离成员域说明与跳转；清晰标注 `本地 · T-xxx`、`本地 · 成员域发起`、`远端 · Q-xxx` 与 `云端只读监看`；iOS `AgentsView.swift` 增量展示可选 3D 状态胶囊。
- **P4 视觉收敛与文档验证（PR #68）**：清理遗留 `.titlebar` / `.traffic` / `.topbar` 死 CSS，更新 `body.folded` 选择器，对齐 8px 栅格与整数像素图标渲染；修复 `1040px` `新增 Agent` 按钮换行并确保 `#topbarExceptionBtn` 在 `1040/1400px` 均完整可见。
- **P5 三方验收修补（PR #69）**：
  - `evaluateCloud3DStatus` 接入 `ipc.js` 与 `renderCloud` / `renderSettings` 云端三维状态条；
  - 顶栏收敛健康态胶囊并删除重复 `#gsAlert`（`运行中`/`待确认` 为 0 时自动隐藏）；
  - `topbar-engine.js` 补齐 trailing-edge 防抖刷新、故障指纹聚合（`×N`）、忽略恢复自动解除（复发可重提醒）及跳过主动停用项；
  - `member-registry.js` 升级深层递归密钥扫描（含循环引用保护）与 `assertImmutableMemberIds` 持久化不可变约束（`saveMembers` / `members:save` / `validateBundle` / `merge` 导入同步加固），`resolveMemberEntry(..., { preferLegacy: true })` 与 `resolveTaskOwner` 处理改名复用场景；
  - `status-dict.js` 区分停用 ≠ 故障（`member_disabled` / `provider_disabled`，`isFault: false`）与历史失败 vs 当前活动故障；
  - `settings` 移至 `icon-rail` 底部（`#railSettingsBtn`），`main.js` `buildMainWindowOptions` 非 Windows 使用 `frame: true`，全部胶囊字号统一 ≥ `11.5px`，同步更新 `DESIGN.md` 至 v1.16.0，`ios/tools/api_contract_check.js` 新增 `--fixture` 隔离夹具模式（45/45 零 SKIP）。
- **测试验证（2026-12-29 实测）**：25 套纯 Node 单元测试 **1030 通过 / 0 失败**（`member-registry` 12/0、`status-dict` 10/0、`topbar-engine` 11/0、`ipc-contract` 94/0、`monitor` 152/0）；CDP `regression.test.js` **132/0**、`responsive.test.js` **17/0**（34 图 0 破图）；`ios/tools/api_contract_check.js` live **44/0** / `--fixture` **45/0**；`ios/tools/check_swift.js` **30 个 Swift 文件 / 135 个类型 / 0 错误 / 0 警告**；`ai-bootstrap.js check` 通过；`5ef88e3..HEAD` 隐私扫描 0 命中。
- **未验项与边界**：本轮未部署云端 VPS（`ssh farm` 零操作）；iOS Xcode 云构建与真机签名待后续验证；物理鼠标悬停触发 Win11 Snap Layout 弹窗可视化仍建议用户本机目视复核。

---

## v1.15.0 · 2026-12-29（`release/1.15.0`，基于 `main` @ `c354a61`）

**主题：桌面执行器自动领活与断线重连、三路分工路由、Apple HIG 极简设置页与外部技术只读审计（汇总 PR #58–#61）**

- **三路分工路由（PR #58）**：
  - `task-tier-routing.js` 升级至 `schemaVersion: 3`：轻活 → 豆包（火山方舟 20 语言模型自动选，日常优先 `Doubao-Seed-Evolving`；公开协作奖励返还说明，保留用途说明与人工覆盖）、设计审查 → Gemini（动态选实时 Flash 模型，缺省回退 `gemini-flash-latest`）、重活 → Antigravity。
  - 向下兼容旧版 `schemaVersion: 2` 配置，设置页 `#tierRoutingCard` 与派工 `dry-run` 预览窗支持三路配置及人工覆盖。
- **桌面执行器连云端自动领活（PR #59）**：
  - `cloud.js` 新增 `autoClaim`（默认关闭，用户显式开启后启动自动领活）与 `probeCloudConnection()` 诚实探活（`PASS`/`FAIL`/`UNMEASURED`，严格脱敏）。
  - `executor-manager.js` 注入解密后的 `ARK_API_KEY` 并纳入日志脱敏，新增有界指数退避重连（最多 5 次，上限 60s）与 `connected`/`lastTaskId`/`gateStatus` 实时状态。
  - `src/executor/handlers.js` 新增 `buildTaskMessages()`，支持执行无 `payload.messages` 的云端任务（如 `Q-0005` 风格），受控工作区依然强制校验模板/admin 角色与护栏，接入三路真实执行（轻活方舟、设计审查 Gemini HK$78 上限校验、重活 `agy` 只读或透明回退），无密钥/出错诚实失败不伪造成功。
  - 新增 `cloud:testConnection` IPC/preload 白名单、`cloud:configSave` 支持 `syncExecutor` 联动启停、应用启动按 `autoClaim` 自动拉起执行器。
- **Apple HIG 极简 UI 与阶段视图（PR #60）**：
  - 采纳经只读审计的 `dickwu/apple-design-skill` HIG 原则与渐进披露规范：设置页重构为 1400×860 一屏三块（成员 / 模型服务 / 云端队列 + 自动领活开关），低频卡片收进默认折叠的原生 `<details id="settingsMoreDetails">`。
  - 成员卡片降密度（核心状态/当前任务一眼可读，能力/规则/次级操作收进 `<details>`）。
  - 首页新增「队列卡片 / 阶段视图」4 列生命周期看板切换。
  - 修复深色模式 `.tag.yellow` 选择器匹配，确保深浅色黄标对比度清晰。
- **外部技术与开源 Skill 只读安全审计（PR #61）**：
  - 新增 `docs/audits/2026-12-external-tech-audit.md`：记录 `apple-design-skill`（安全，已采纳原则）、`XiaoGuai23/cad-operations-skill` v2.17.6（**禁止安装于公司电脑**）、`Windows-MCP`、`Obscura`、`Diagram Design` / 案序、`GeekLabs` 无改权重自进化、`orca` / Mario Claude Code 技巧及明确跳过项。
- **测试验证（2026-12-29 实测）**：22 套纯 Node 单元测试 **994 通过 / 0 失败**（`executor` 31/0、`ipc-contract` 91/0、`task-tier-routing` 13/0、`provider-panel` 34/0、`honest-gates` 32/0）；CDP `regression.test.js` **129/0**、`responsive.test.js` **17/0**（34 图 0 破图）；`api_contract_check.js` **44/44**；`check_swift.js` **30 个 Swift 文件 / 0 错误 / 0 警告**；`ai-bootstrap.js check` 通过；`5d1b856..HEAD` 隐私扫描 0 命中。
- **未直接部署云端生产**：按要求本次未操作 VPS `ssh farm`；生产 `Q-0005` 自动领取需用户在正式版设置页「云端队列」填入执行器令牌并开启「自动领活」开关。

---

## v1.14.0 · 2026-12-29（`release/1.14.0`，基于 `main` @ `907deea`）

**主题：Codex / Gemini MCP OAuth 2.1 全兼容、火山方舟 20 语言模型与自动路由、奶蛙贴边与跨模式单实例加固（汇总 PR #49–#55）**

- **MCP OAuth 2.1 持久化与 Codex / Gemini 兼容（PR #49、#52）**：
  - 授权页 CSP `form-action` 放宽以允许 `https:` 与 loopback `http:` `302` 回调；`oauth-state.json` 原子持久化（`0600`、仅存 SHA-256 哈希）；提升会话/授权码 TTL（`900s` / `300s`）；`401`/`403` 自动轮换 `csrf_token`；补齐 RFC 9728 `/.well-known/oauth-protected-resource/mcp` 与 `client_secret_basic`。
  - 合入 `state` 原样回传（`MAX_STATE_LENGTH = 8192`，超长拒绝 `400 invalid_request`，零截断零重编码，Node `maxHeaderSize = 32KB`）。
  - 新增 RFC 8707 `resource` 参数全流程校验与绑定（省略 `resource` 时不强行锁动态端口，保持兼容 Gemini 与重启持久化）以及 RFC 8252 §7.3 回环 `http:` 动态端口匹配，支持 Codex CLI 远程 MCP 登录。
- **火山方舟 API 与 20 语言模型目录（PR #51、#53）**：
  - 豆包卡升级为 `豆包（火山方舟）`（`kind: 'ark-api'`），新增 `executor-ark.js` 与 `net-guard.js` 方舟域名/环境变量白名单，支持 `safeStorage` 加密 Key 与真实 Ping（官方剩余免费额度恒标 `UNMEASURED`）。
  - 内置 20 个语言模型默认目录（Doubao / DeepSeek / GLM / Kimi，各标称 50 万免费 tokens 与用途说明），支持总控按任务自动选模型（**日常任务优先 `Doubao-Seed-Evolving`**）以及卡片锁定与派工 dry-run 单次人工覆盖，支持绑定推理接入点 `ep-...`。
  - 修复 `normalizeTierRules` 在切换成员名时错误继承默认 `providerId` 的问题。
- **奶蛙四边无缝贴边与悬浮窗体验（PR #50）**：
  - 基于 `docs/mascot/peek-hang-sheet.webp` 重新抠出 4 张边缘姿态素材；四边窗口精确无缝贴齐、底边坐工作区底边且双腿垂下、全局置顶保活防任务栏遮挡。
  - 悬停仅做零裁切高亮（不缩小、不位移、不换装）；拖离边框切自由站立/换装露奶肚，修复拖过屏幕边界（overshoot）不吸附的 `detectDockEdge` 问题。
- **跨开发版/正式版单实例锁与单奶蛙守卫（PR #54）**：
  - 新增基于 OS 命名管道 / Unix socket 的 `acquireCrossModeLock` 与 `acquireNaiwaSingletonLock`，消除开发版与正式版双开弹出两个奶蛙悬浮窗的问题（仅显式调试参数允许双开主窗）。
- **Gemini 默认模型升级（PR #55）**：
  - `executor-gemini.js`、`provider-panel.js`、`config/models.default.json` 默认模型统一改为 `gemini-flash-latest`，不硬编码下线模型；实时拉取优先 `gemini-flash-latest`，缺失时回退最高稳定版 Flash。
- **测试验证（2026-12-29 实测）**：22 套纯 Node 单元测试 **976** 通过 / 0 失败（`mcp` 34/34、`provider-panel` 32/32、`task-tier-routing` 10/10、`single-instance` 11/11、`executor-gemini` 13/13、`naiwa-float` 18/18）；CDP `regression.test.js` **128/0**、`responsive.test.js` **17/0**（34 图 0 破图）；`api_contract_check.js` **44/44**；`check_swift.js` **30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**；`ai-bootstrap.js check` 通过。
- **云端验证**：VPS `/opt/ai-farm` 已切回 `main` 部署并完成 HTTPS 全链路实测（`/healthz`、`dispatch`、Codex MCP OAuth 全流程、8193B `state` / 外部 `resource` 拒绝、Gemini OAuth 回归全通过）。
- **已知限制 / 未验项**：火山方舟与 Gemini 真实线上 API 调用仍待用户手动粘贴 Key 实测；本机 Codex CLI 真实登录待用户验证；iOS Xcode 云构建/真机签名尚未执行；VPS 未安装 `tesseract`（OCR 标 `UNMEASURED`）。

---

## v1.13.0 · 2026-12-28（`release/1.13.0`，基于 `main` @ `dedb76a`）

**主题：桌面端 v1.13.0 正式发布（汇总 PR #33–#47）**

- **奶蛙悬浮窗（PR #36、#41、#43）**：奶蛙迁至独立透明悬浮窗口，支持四边停靠与 4 张专属探头 WebP（`peek_left / peek_right / hang / sit_edge`）；Electron 主进程单实例锁加固，防止重复主实例与重复奶蛙悬浮窗。
- **高密度桌面 UI（PR #37）**：紧凑高密度布局，图标栏、可折叠分组、右侧检查器与更多菜单。
- **同 Wi-Fi 只读监看（PR #39）**：iPad 局域网只读监看，默认关闭、GET-only、需显式确认，非只读操作一律拒绝。
- **分档任务路由（PR #40）**：可配置轻活/重活分档路由与 dry-run 覆盖，联动对应模型与思考强度。
- **实时模型供应商面板与加密 Gemini 配置（PR #42 / PR #44）**：6 张程序卡片、Gemini 加密 API Key 配置（默认月上限 HK$78、1-token 最小测试）、`agy` 模型/额度同步、档位联动；无公开 API 程序恒标 `UNMEASURED`，绝不伪造通过。
- **agy 只读直派（PR #45）**：安全只读 `agy -p` 直派通道，前后额度采样计算 delta；非法思考强度/空提示词拒绝，额度缺失标 `UNMEASURED`，CLI 异常返回 FAIL。
- **稳定性、部署与文档（PR #34、#38、#46、#47）**：`api_contract_check.js` 客户端发送 RFC6455 掩码帧后 44/44 全过；新增云端升级预检脚本与 Caddy MCP 路由；目录统一建议 `AI-Farm`、README 版本与 About 卡片同步、备份清单指南、全量文档基线同步。
- **此前的诚实门禁（PR #35）与奶蛙抠图版（PR #33）** 均已包含于本版本。
- **测试验证（2026-12-28 实测）**：22 套纯 Node 单元测试 **944** 通过 / 0 失败（含 `executor.test.js` 21/21 与 `agy-direct.test.js` 9/9）；CDP `regression.test.js` **128** 通过 / 0 失败、`responsive.test.js` **17** 通过 / 0 失败（34 张图 0 破图）；`ios/tools/api_contract_check.js` **44/44**；`ios/tools/check_swift.js` **30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**；`ai-bootstrap.js check` 通过。
- **打包与安装验证**：`electron-builder --win` 产出 NSIS 安装包 `AI 调度台-1.13.0-x64.exe`（`124,788,174` B，SHA-256 `fd13522da7f5d253b33451058d7a98b1266802439c8c2603802c1a9ae8fb52c6`）与便携版 `AI调度台-便携版.exe`（`113,347,382` B，SHA-256 `ab75faf7cb2e96149c5b5ace7834dd4ad99c8184f58e8b4946417598e01e730c`）；备份用户数据后静默覆盖安装并启动只读核验：`app.asar` 与注册表版本为 `1.13.0`，数据 `6/1/9` 完整，核心面板（首页/云端/画面/告警/成员/模型供应商 6 卡/设置 About `1.13.0`）与奶蛙独立悬浮窗（`peek_right.webp` 512×512）正常。
- **已知限制**：iOS Xcode 云构建首跑与真机签名验证尚未执行；其余真实模型 Key 与 `agy` 登录态额度采样仍待各自凭据配置后验证。

---

## [已合入 main · PR #35] · 2026-12-28（`a8a661e` 合并）

**主题：落地四项诚实门禁设计（`done_unverified → verified`、默认 dry-run 派工、`UNMEASURED` 黄标优先级、Watchdog 故障注入自测）**

- **完成与复核分离（`done_unverified → verified`）**：云端队列与执行器报告完成统一落入 `done_unverified`（拒绝直接报告 `verified`，返回 `403`）；新增 `POST /api/tasks/:id/verify`（`approve`→`verified` / `reject`→`pending`，executor 与跨工作区 `403`）；`done_unverified` 不可取消（`409`）且不进终态清理；保留历史 `done` 读取兼容；iOS `CloudConsoleModels.swift` 增量兼容解码 `done_unverified` / `verified` / `verifiedAt` / `verifiedBy`。
- **默认 dry-run 派工**：云端 `POST /api/dispatch` 与 `POST /api/tasks`（`dryRun: true`）默认只返回预览（任务 / 执行者 / 预计额度）且校验与真实创建同口径（权限一致）；仅 `confirm: true` 真实入队。桌面端新增 `src/core/dispatch-preview.js` 与 `handoff:preview`；`handoff:mark` / `member:dispatch` 默认 dry-run，UI 弹出预览窗确认后才真正派发。
- **`UNMEASURED` 状态与严格优先级**：新增 `src/core/honest-status.js`，统一将未探测 / 缺密钥 / 限流 / 未查询 / OCR 降级标记为黄标 `UNMEASURED`，聚合优先级严格为 `FAIL > UNMEASURED > PASS`；`models.js` 探针与视图附加 `gateStatus`（保留原中文 `status` 字段）；`/healthz` 暴露 `honestGate`；桌面端状态栏与标签同步黄绿红语义。
- **Watchdog 故障注入自测（fail-closed）**：`WatchdogStore` 启动默认 `enabled=false`、`status=UNMEASURED`；云端服务启动在 `os.tmpdir()` 隔离运行 4 项真实探针（`lease_expired`、`heartbeat_timeout`、`worker_abnormal_exit`、`alert_persistence_ack`），通过才启用并写 JSONL 日志（`*-selftest.log`，mode `0600`），失败保持禁用且 `sweepTimer` 不自动回收；新增 `GET / POST /api/watchdog/selftest`（生产默认忽略外部 `simulateFault`）。
- **测试基线**：15 套单元测试 **839** 通过 / 0 失败（新增 `tests/honest-gates.test.js` 32 项）；CDP `regression.test.js` **126** / `responsive.test.js` **17**（含 §33 诚实门禁 UI）；`check_swift.js` **30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**。

---

## [已合入 main · PR #33] · 2026-12-27（`39ade8d` 合并）

**主题：停用 Blender 建模，改用 `docs/mascot/` 生成图抠透明底（`base` + 7 套服装 + `melancholic` 忧郁云端 + `base_side`），无表情系统，CSS `transform`/`opacity` 事件动画**

- **移除旧 Blender 建模与表情系统**：删除 `ai_dispatch/assets/naiwa/3d/`（`build_naiwa_3d.py`、`naiwa_mascot.blend`）及旧版 `base_front.webp`；确认无任何表情系统（`EXPR_ASSETS` / `setExpression` / `ANIM_ASSETS`）。
- **新增自动抠图脚本（`ai_dispatch/scripts/extract-mascot-assets.py`）**：基于 Pillow + NumPy 从 `docs/mascot/` 生成图抠出 10 张 512×512 透明底 RGBA WebP（合计 `205,898 B` / `201.1 KB`，远低于 2 MB 上限）：`base`（待机托肚子）、`base_side`（转身侧面）、`home`（工装）、`cloud`（宇航服，紧白边防破洞）、`screen`（侦探）、`alerts`（消防）、`settings`（睡衣）、`celebrate`（西装）、`night`（星星睡袍）、`melancholic`（忧郁云端戴耳机坐木板）；同步做边缘去白边与对称外臂补全，并刷新 12 张透明根级 UI PNG 图标。
- **渲染层更新（`mascot.js` / `styles.css` / `pages.js`）**：平时静止托肚子（`animationName === 'none'`）；事件触发才播放 CSS `transform`/`opacity` 动画（换装 420ms 转身闪切侧面、点击参考 `idle.mp4` 轻呼吸 3.2s、告警轻颤、完成西装庆祝 2s、10 分钟空闲切 `melancholic`）；深色模式沿用 `--icon-filter` / `--mascot-filter` 暖色柔光描边；关闭零 DOM/定时器/监听/缓存。
- **测试同步**：`ipc-contract.test.js` 校验 `docs/mascot/` 6 份原材料、`assets/naiwa/3d/` 已移除、10 张 WebP 有效且无表情文件、`extract-mascot-assets.py` 与 12 张根图标有效；`regression.test.js` §32 校验 7 服装切换、`base_side`、`celebrate`、`melancholic`、无表情系统、静止待机、深色柔光与关闭零 DOM。

---

## v1.12.0 · 2026-12-27（`chore/release-1.12.0`，基于 `main` @ `14a44ad`）

**主题：桌面端 1.12.0 版本发布（同步 PR #29–#30）**

- **合入功能**：
  - **PR #29（iOS 画面监测与本地轮询通知占位）**：任务详情「画面」入口、最近 20 张历史左右滑动浏览与大图预览、告警列表区分 `screen_stalled` / `screen_waiting_confirm` 图标与前台 30s 轮询本地通知占位。
  - **PR #30（桌面端 UI 改版、分层奶蛙吉祥物系统与 iOS 灵动岛）**：根目录 `DESIGN.md` 设计令牌、固定左导航 5 核心入口（任务 / 云端 / 画面监测 / 告警 / 设置 + 徽标）、顶部全局状态栏、独立 `screen` 与 `alerts` 页、浅色/深色主题切换与记忆、纯原创内联分层 SVG 奶蛙吉祥物系统（7 套服装、奶油圆肚子永不遮挡、灵动岛胶囊、关闭零 DOM）、iOS `ActivityKit` + `WidgetKit` 灵动岛实时活动与 `aifarm://console/confirm` 深链占位（功能 / 数据格式 / 云端 API / IPC 契约零变更）。
- **版本号同步**：`ai_dispatch/package.json`、`package-lock.json`、`README.md`、`CHANGELOG.md`、`HANDOVER.md`、`DEVELOPMENT_LOG.md` 同步为 `1.12.0`；测试基线 14 套 **801** 通过 / 0 失败，CDP regression **125** / responsive **17**，`check_swift.js` **30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**。

---

## [已合入 main · PR #30] · 2026-12-27（`14a44ad` 合并）

**主题：桌面端 UI 改版、分层奶蛙吉祥物系统与 iOS 灵动岛实时活动（功能/API/IPC 零变更）**

- **桌面端 UI 改版与 `DESIGN.md`**：
  - 新增根目录 [DESIGN.md](../../DESIGN.md)：基于 `ui-ux-pro-max`（AI-Native UI，密度 8/10、动效 3/10）与 Linear / Apple HIG 原则整理三层设计令牌（色彩/字体/间距/圆角/动效/无障碍），保留品牌浅色温暖基调、深色可选且经 `localStorage` 记忆选择；`index.html` 与 `styles.css` 声明 `color-scheme: light dark` 与系统字体栈（`line-height: 1.5`）。
  - 固定左侧导航 5 大核心入口（`任务 / 云端 / 画面监测 / 告警 / 设置`，带待确认与告警红点/数量徽标，保留全部既有二级页入口）；新增顶部 `#globalStatusBar` 状态栏（执行器在线、运行中、待确认、最新告警红黄绿状态点，仅读取现有 `DATA` / `DATA.cloudStatus` / `DATA.cloudExecutor`）。
  - 任务页队列卡片状态色左边框（运行蓝/待确认橙/完成绿/失败红）；云端页三栏摘要卡片；新增独立 `screen`「画面监测」页（复用 PR #28 画面监测组件）与 `alerts`「告警」页（开放/已忽略/历史页签、本地忽略与恢复、区分卡死/等待确认/普通图标）；设置页新增 `#mascotSettingsCard`（令牌始终不明文展示）。
- **奶蛙吉祥物系统（`src/renderer/mascot.js`）**：
  - 纯原创自绘分层 SVG（`24,038 B`，**0 张新增外部位图资源**），黄梨形身体 `#F4C84A`、奶油圆肚子 `#FFF5DC`（身份锚点，任何服装不遮挡）、绿眼 `#4E9F50` 与独立图层（`back/feet/body/belly/outfit/eyes/hands/prop`）。
  - 7 套服装：`home`（工装背带裤+安全帽+清单）、`cloud`（宇航服+小服务器）、`screen`（侦探风衣+放大镜+小屏幕）、`alerts`（消防服+小喇叭）、`settings`（睡衣+拖鞋+枕头）、`celebrate`（西装+墨镜+金链子，完成定格 2 秒）、`night`（星星睡袍坐云端垂腿）。
  - 0.42s 转身换装动画（≤0.5s）、灵动岛胶囊状态气泡（变化展开 2s）、低频慢呼吸与按事件触发动作；仅使用 `transform`/`opacity` 合成器属性并包裹于 `@media (prefers-reduced-motion: no-preference)`；关闭时零 DOM、零定时器、零事件监听；`package.json` 的 `build.files` 已纳入 `src/renderer/mascot.js`。
- **iOS 灵动岛 / Live Activity（`ios/AIFarmMonitor/`）**：
  - 新增 `Models/FarmLiveActivityAttributes.swift`、`Services/LiveActivityManager.swift`、`Views/FarmLiveActivityWidget.swift`，更新 `Info.plist`（`NSSupportsLiveActivities=true` 与 `aifarm://` URL Scheme）、`AIFarmMonitorApp.swift`、`RootView.swift`、`FarmStore.swift`、`ConsoleView.swift`、`SettingsView.swift` 并重跑 `gen-xcodeproj.js`。
  - 实时活动展示运行中/待确认/告警计数、当前任务标题与状态摘要；点击深链 `aifarm://console/confirm` 跳转至遥控台待确认视图（Apple 不允许在灵动岛直接执行确认操作）；无 APNs 证书下采用前台 30s 轮询占位；`FarmLiveActivityWidget` 受 `#if canImport(WidgetKit) && canImport(ActivityKit)` 保护，需在 macOS Xcode 中添加 Widget Extension Target 并真机编译签名。
- **验证与体积变化**：
  - `npm test` 14 套 **801** 通过 / 0 失败；CDP `regression.test.js` **125** 通过 / 0 失败（新增 §32）；CDP `responsive.test.js` **17** 通过 / 0 失败；`node ios/tools/check_swift.js` **30 个 Swift 文件 / 132 个类型 / 0 错误 / 0 警告**。
  - 桌面渲染层与 `DESIGN.md` 较 `origin/main`（`e31033a`）净增 `+61,066 B`（`+59.63 KB`；其中 `mascot.js` 为 `24,038 B` 内联 SVG，零外部图片增量）；新增 iOS Swift 文件 `11,983 B`（`11.70 KB`）。

---

## [已合入 main · PR #29] · 2026-12-27（`e31033a` 合并）

**主题：iOS 控制台「画面」入口、历史滑动查看、告警图标区分与本地轮询通知占位**

- 新增 `Models/ScreenMonitorModels.swift`、`Services/LocalAlertNotifier.swift`、`Views/ScreenMonitorView.swift`，扩展 `Services/CloudConsoleClient.swift`、`App/FarmStore.swift`、`Views/CloudTaskDetailView.swift`、`Views/ConsoleView.swift`、`Views/SettingsView.swift`。
- 任务详情页新增「画面」入口：最新截图、更新时间、下拉刷新、最近 20 张历史左右滑动与时间轴跳转、点击大图预览（强制 HTTPS + Bearer + `no-store` + JPEG 魔数校验）。
- 告警列表区分 `screen_stalled`（「画面疑似卡死」）与 `screen_waiting_confirm`（「疑似等待人工确认」）图标与颜色；新增 `UNUserNotificationCenter` 权限请求与前台 30s 轮询本地通知占位（明确标注远程推送需 APNs 证书，暂未接入）。
- `gen-xcodeproj.js` 同步注册 **27** 个 Swift 文件；`check_swift.js` **0 错误 / 0 警告**（127 个类型声明）；`npm test` 14 套共 **801** 通过 / 0 失败。Windows 无 Xcode，未做 macOS 编译/真机验证。

---

## v1.11.0 · 2026-12-27（已合入 `main` · PR #25 @ `1fd87a4`）

**主题：桌面端 1.11.0 版本发布（同步 PR #19–#24、#27–#28）**

- **合入功能**：
  - **PR #19（任务流转层与可选 `agent-desktop` GUI 后端）**：Router/Worker 两级路由（默认 `observe`）、白名单准入与人工批准、Watchdog 异常告警（非幂等绝不自动重跑）、算存分离（`queue.json` / `queue-logs.json` / `queue-alerts.json`）、可选 `agent-desktop` GUI 后端骨架。
  - **PR #21（桌面端告警与审批 UI）**：云端队列页新增 `dispatchMode` 状态与切换（仅 admin）、`pending_approval` 审批卡（批准/拒绝）以及 Watchdog 开放告警列表与确认（Ack），走现有 IPC 契约且渲染层不接触令牌明文。
  - **PR #22 / #23（`agent-desktop 1.4.1` 评估与适配修复）**：移除 `--json` 对齐子命令/位置参数、兼容嵌套与扁平返回结构、Windows 原生 `.exe` 解析（保持 `shell: false`）。
  - **PR #20（MCP Streamable HTTP 桥与 OAuth 2.1）**、**PR #27 / #28（画面监测服务端/执行器/桌面端 UI）**、**PR #24（iOS 云端遥控台 v1）**：详情见下方各条目。
- **版本号同步**：`ai_dispatch/package.json`、`package-lock.json`、`README.md`、`CHANGELOG.md`、`HANDOVER.md`、`DEVELOPMENT_LOG.md` 同步为 `1.11.0`；测试基线 14 套 **801** 通过 / 0 失败，CDP regression **124** / responsive **17**，`check_swift.js` 24 个文件 / 121 个类型 **0 错误 / 0 警告**。

---

## [已合入 main · PR #24] · 2026-12-27

**主题：iOS 监控端升级为云端遥控台 v1（强制 HTTPS + Keychain）**

- `ios/AIFarmMonitor/` 新增 `Models/CloudConsoleModels.swift`、`Services/CloudConsoleClient.swift`、`Views/ConsoleView.swift`、`Views/CreateTaskSheet.swift`、`Views/CloudTaskDetailView.swift`，并增量扩展 `Services/ServerConfig.swift`、`App/FarmStore.swift`、`App/RootView.swift`、`Views/SettingsView.swift`：
  - 新增「遥控」标签页（带待审批+开放告警角标）：合并展示 Agent/执行器状态、按 `workspace` 与状态过滤云端任务流、手机派任务（标题+描述+工作区+优先级）、`pending_approval` 审批卡（批准/拒绝确认）、Watchdog 开放告警列表与确认（Ack）、任务详情与结果复制。
  - 安全策略：云端令牌单独存入系统 Keychain（`cloud-console-token`），不写 `UserDefaults` 明文；云端地址默认并强制 `https://`（拒绝任何明文 `http://`）；保留 `Info.plist` ATS 收紧与后台隐私遮罩；旧监控端 `Models.swift` 完全向后兼容。
- 工程与静态自检：`gen-xcodeproj.js` 同步注册 24 个 Swift 源文件；`check_swift.js` **0 错误 / 0 警告**（121 个类型声明）；`npm test` 14 套共 **801** 通过 / 0 失败。Windows 无 Xcode，**未执行 macOS/真机编译签名验证**。

---

## [已合入 main · PR #28] · 2026-12-27

**主题：云端画面监测、卡死与等待确认告警、Windows 执行器可选截图与桌面端监测 UI**

- `src/server/watchdog.js`：新增 `SCREEN_STALLED`（`screen_stalled`）与 `SCREEN_WAITING_CONFIRM`（`screen_waiting_confirm`）两类 Watchdog 告警类型。
- `src/server/screen-monitor.js`：纯 Node 实现截图存储与检测（仅接受 ≤500KB 合法 JPEG，按 `executorId` mode `0600` 原子写，保留最近 20 张自动清理）；卡死检测（连续 3 次哈希相同 + `running` 超 10 分钟，10 分钟去重）；弹窗/等待人工确认检测（可配置词表 + 本地 `tesseract` CLI / Windows WinRT `OcrEngine`，无可用引擎诚实降级为 `degraded_hash_only`，10 分钟去重）；截图与 OCR 原文不写日志、不落盘、不进任务结果。
- `src/server/{server,index}.js`：新增 `readBinaryBody` 与 `POST /api/screenshots`（仅 `executor`）、`GET /api/screenshots`、`GET /api/screenshots/:executorId/latest`、`GET /api/screenshots/:executorId/:id`（仅 `member`/`admin`，工作区隔离、`executor` 互不可见），`/healthz` 暴露 `screenMonitor` 状态。
- `src/executor/{config,client,screen-capture,executor,index}.js`：新增默认关闭的 Windows 截图采集模块（PowerShell + `.NET System.Drawing` + Win32，`shell: false`，环境变量传参），截不到跳过、故障完全隔离不影响主任务循环，本机状态原子写入 `executor-screen-state.json`。
- `src/core/cloud.js`、`src/ipc.js`、`src/preload.js`、`src/renderer/{pages,app,styles}.*`：新增 `cloud:screenshots`、`cloud:screenshotImage`、`cloud:localScreenState`（渲染层不接触令牌）；云端面板新增「画面监测」卡片（缩略图、更新时间、原生 `<dialog closedby="any">` 大图灯箱、刷新、最近 20 张历史时间轴）与告警中心图标/标签区分（`screen_stalled` / `screen_waiting_confirm`）。
- `package.json` & `tests/`：`build.files` 纳入 2 个新模块；新增 `tests/screen-monitor.test.js` 并入 `npm test`（14 套共 **801** 通过），扩展 `ipc-contract.test.js` 与 `regression.test.js`。

---

## [已合入 main · PR #20] · 2026-12-27

**主题：MCP Streamable HTTP 桥与 OAuth 2.1 最小授权集（PKCE S256）及隐私示例清理**

- `src/server/auth.js`：提取纯函数 `authenticateToken()` 供 HTTP 与 OAuth 授权页复用。
- `src/server/oauth.js`：纯 Node OAuth 2.1 最小集（RFC 9728/8414 元数据、RFC 7591 动态客户端注册、授权码 + PKCE S256、一次性 CSRF/授权码、短期可撤销 Bearer access token、禁用 URL token、`executor` 禁止授权）。
- `src/server/mcp.js`：`POST /mcp` Streamable HTTP（版本协商、`ping`、`tools/list`、`tools/call`、SSE/JSON 响应、JSON-RPC 错误码），暴露 5 个英文工具（`farm_health`、`farm_create_task`、`farm_list_tasks`、`farm_get_task`、`farm_cancel_task`），复用入队工作区隔离与护栏，审计日志脱敏。
- `src/server/{server,index}.js` 与 `package.json`：共享 `createEnforcedTask`（保留 `allowAutoDispatch`）、挂载 OAuth/MCP 端点、`build.files` 纳入新模块；`tests/mcp.test.js`（17 项）并入 `npm test`（13 套共 **784** 项）；同步替换示例域名与移除硬编码公网 IP。

---

## [已合入 main · PR #23] · 2026-12-27

**主题：修复可选 `agent-desktop` 1.4.1 Windows CLI 与返回结构适配**

- `src/executor/gui-agent-desktop.js`：
  - CLI 调用移除 `--json`，改为对齐 1.4.1 子命令与位置参数（`permissions`、`snapshot`、`click <ref>`、`double-click <ref>`、`right-click <ref>`、`type <ref> <text>` 等）；同时兼容对象形式错误信封（`{ ok: false, error: { code, message } }`）与旧版扁平错误。
  - 新增 `parsePermissionsResponse` 与 `normalizeSnapshot`（含内存态 DFS `flattenSnapshotTree`，防环与节点上限），兼容 1.4.1 嵌套结构（`data.accessibility.state`、`data.{snapshot_id,ref_count,tree,complete}`）与旧版扁平结构；严格保持 `summarizeSnapshot` 仅返回脱敏元数据，不输出 `tree`/`elements`/文本。
  - 新增 `resolveWindowsNativeBin`：Windows 下支持 `AI_FARM_AGENT_DESKTOP_BIN` 直指原生 `.exe`（缺失时 fail-closed），并在 `PATH` 命中 `.cmd`/`.bat`/`.ps1` shim 时自动解析同级 `node_modules/agent-desktop/bin/agent-desktop-win32-<arch>.exe`，全程保持 `shell: false`。
- `tests/superagent-gui.test.js`：新增 5 项新旧格式/参数/Windows 解析单元测试（34→39）；`npm test` 12 套共 **767** 通过 / 0 失败；真实 `agent-desktop 1.4.1` 二进制仅做只读 `probe`、`snapshot` 元数据与 `observe` 拦截验证（未记录快照原文、未执行点击）。

---

## [已合入 main · PR #19] · 2026-12-26

**主题：任务流转层升级（Router/Worker、observe、白名单、Watchdog、算存分离）与可选 `agent-desktop` GUI 后端**

- **任务流转层（`src/server/`，纯 Node 无新增依赖）**：
  - `src/server/log-store.js`：执行日志与任务状态拆分存储（`queue.json` / `queue-logs.json`），支持原子写、损坏备份恢复、旧内嵌 `history` 迁移与 `POST /api/logs/prune` 独立清理。
  - `src/server/watchdog.js`：独立告警存储（`queue-alerts.json`），覆盖心跳超时、租约过期、尝试次数耗尽、worker 异常退出；非幂等任务绝不自动重跑；新增 `GET /api/alerts` 与 `POST /api/alerts/:id/ack`。
  - `src/server/router.js`：入队先经路由判定（是否可执行、目标执行器、优先级），默认 `observe` 模式仅记录不真派发；非白名单任务停留 `pending_approval` 待人工批准；新增 `GET/POST /api/dispatch-mode` 与 `POST /api/tasks/:id/approve`。
- **执行器与可选 GUI 通道（`src/executor/`）**：
  - `executor.js` / `client.js`：按工单分配隔离工作目录（`task-workdirs/<workdirKey>`），异常退出携带 `abnormalExit: true` 触发 Watchdog。
  - `gui-agent-desktop.js`：可选 `agent-desktop` 后端（CLI / MCP stdio），提供安装/版本/权限探针（未安装明确报错）、默认 `observe`（仅 `snapshot`）、审批卡绑定单步执行、快照全文脱敏、`STALE_REF` 重快照重试（硬上限 `MAX_GUI_RETRIES = 2`）。
- **测试与打包白名单**：`package.json` `build.files` 纳入 4 个新模块；新增 `tests/superagent-gui.test.js`（34 项）；`npm test` 12 套共 762 通过 / 0 失败（含 PR #21 桌面端告警与审批 UI）；`check_swift.js` 0 错误 0 警告。

---

## v1.10.0 · 2026-12-24

**主题：云端化地基 · 三档模型路由 · 双成员工作区隔离与内置模板 · 独立工作目录/双模型赛马/逐段批注**

### 新增

- **云端化地基（优先级 1）**：
  - `src/core/bridge.js` 新增并导出 `resolveUserDataDir()`：优先读取 `AI_FARM_DATA_DIR`，Electron 环境保持 `app.getPath('userData')`，缺省回退 `cwd/data`；`src/monitor/config.js` 同步兼容 `AI_FARM_DATA_DIR`。
  - 新增纯 Node HTTP 任务队列服务 `src/server/{auth,queue,server,index}.js`（无 Electron、无新增第三方依赖）：全部接口（含 `GET /healthz`）强制 Bearer 令牌校验（`AI_FARM_TOKEN` + SHA-256 `crypto.timingSafeEqual`）；原子 JSON 写队列文件（临时文件 + `rename`）；状态机 `pending / claimed / running / done / failed / cancelled`；租约超时自动回 `pending` 并记入 `history`；`package.json` 新增 `start:server`。
  - 新增 Debian VPS 部署示例：`deploy/systemd/ai-farm.service`、`deploy/caddy/Caddyfile.example`（示例域名 → `127.0.0.1:8787`）、`deploy/ai-farm.env.example`；更新根 `README.md` 克隆地址与云端部署说明。
- **三档模型路由（优先级 2）**：
  - 新增 `src/core/router.js`：`cheap`（缺省）/ `main` / `review` 三档路由与升级链；`cheap` 失败自动升 `main`；`review` 仅在 `important=true` 或 `cheap` 与 `main` 均失败时启用。
  - `config/models.default.json`、`src/core/models.js`、`src/core/tasks.js` 增量支持 `tiers`、`tier`、`pricing`、`modelTier`、`important`、`actualModel`、`actualProvider`、`actualTier`、`estimatedCostUsd`、`tokenUsage` 及月度通道/档位统计。
  - 监控服务新增只读 `GET /api/monitor/usage`（及 `/api/v1/monitor/usage`），`overview` 与 `system` 附带 `modelUsage`（本月各通道与档位用量）。
- **多成员隔离与内置模板（优先级 3）**：
  - 新增 `src/core/workspaces.js`：`accessRole`（`admin` / `member`）与 `workspace`（`engineering` / `accounting` / `shared`）权限隔离；`config.js` / `members.js` / `tasks.js` 兼容旧字段（不破坏中文 `role`）；云端队列 `GET /api/tasks` 与监控服务 `GET /api/monitor/tasks` 支持按成员权限过滤。
  - 新增 `src/core/templates.js`：内置资料清单状态跟踪、清单条目核对、月度任务包（报表汇总/数据核对/单据整理/费用对比）、申报审核四查（单据完整性/数值正确性/重复申报/审批链完整性，输出异常清单）；受控模板通用护栏规则（`GUARDRAIL_RULES`，`Object.freeze`）强制写入提示词，并保留旧英文模板 ID 别名兼容。
- **进阶能力模块（优先级 4）**：
  - 新增 `src/core/task-workdir.js`：单任务独立工作目录 `<baseDir>/task-workdirs/<safeTaskId>/{input,output,artifacts,notes}`，拒绝路径穿越与绝对路径。
  - 新增 `src/core/race.js`：重要任务双模型并行赛马（`Promise.allSettled`）与并排对比 Markdown 表（不自动选胜）。
  - 新增 `src/core/annotations.js`：结果按段拆分编号（`P1..Pn`）、批注轮次与新一轮修订提示词构建（受护栏保护的工作区保留硬性约束）。

- **按成员令牌鉴权（`AI_FARM_MEMBER_TOKENS`）**：`src/server/auth.js` 与 `src/server/server.js` 升级为从 Bearer 令牌推导身份（SHA-256 + `crypto.timingSafeEqual` 全量遍历），强制按工作区过滤列表/创建/领取/单任务操作，伪造 `viewerRole`/`viewerWorkspace`/`workspace`/`memberId` 返回 `403`；保留 `AI_FARM_TOKEN` 向后兼容 `admin`。
- **Windows 轮询执行器客户端**：新增 `src/executor/{config,client,handlers,executor,index}.js`（`npm run start:executor`），支持配置校验、`claim -> start -> heartbeat -> result`、空队列退避与网络错误指数退避日志去重、401 安全退避及 `SIGINT/SIGTERM` 优雅退出释放租约；提供可插拔 handler（默认走三档模型路由，未接线本地 GUI 客户端通道时如实报错）与 `echo` 联调 handler。
- **桌面端 IPC 与最小可用 UI 集成**：`src/ipc.js` 与 `src/preload.js` 接入 `templates:list/prompt`、`task:listByWorkspace`、`models:route`、`models:race`、`task:annotate`；`task:create` 支持模板/工作区/档位/`important`；派发区新增工作区筛选与标签，模型服务页新增「本月各通道用量」卡片；赛马与逐段批注的 IPC/数据通路已接入，桌面交互 UI 由 PR #11 补齐（见下）。
- **iOS 监控端本月用量展示**：`Models.swift`、`APIClient.swift`、`FarmStore.swift`、`OverviewView.swift` 增量解码 `GET /api/monitor/usage` 与 `overview.modelUsage`（旧字段 100% 兼容），首页总览展示本月各通道与档位用量。
- **端到端自测与分支保全**：新增 `tests/e2e.test.js`（`npm run test:e2e`）、`tests/executor.test.js`、`tests/ipc-contract.test.js`；原 `main` 上的 `2026-12-23` workflow-loop 暂存改动已恢复保全到独立分支 `feat/workflow-loop`。
- **协作闭环（`feat/workflow-loop` rebase + PR #6 修复轮）**：新增 `src/core/workflow.js`（执行方式判定、交接上下文组装、受控工作区/模板通用护栏注入、阻塞与下一步推导）与持久化幂等台账 `dispatch-ledger.json`；`tasks.js` / `results.js` 增量兼容 `acceptance`、`execMode`、`returnReason`、`reviewCount`；`ipc.js` / `preload.js` 接入 `workflow:get`、`task:reopen` 及 `handoff:prompt` / `handoff:mark` / `member:dispatch` / `result:import` / `result:review` 闭环（明确桌面 IPC 为单操作者本机可信模型、`viewer` 仅用于本地 UI 工作区视图过滤而非安全鉴权；`review` 档位校验覆盖 prompt/mark/dispatch 三路、`data:load` 支持可选 `viewer` 过滤；三路交接/派发/回收统一 `assertHandoffDirSafe` 拒空值与越界；严格状态白名单与防重覆盖待审核、导入空内容/成员校验、台账损坏隔离 fail-closed 与 schema 校验、截断保留在途条目、关闭全部在途条目、`member:dispatch` await 后重读复核、`task:update` 禁直达已完成与在途改 owner 对齐 `task:transfer`）；同步 `pages.js` / `app.js` 入口与 `build.files`。

- **云端队列面板与执行器启停（`feat/desktop-cloud-panel`，PR #9）**：新增 `src/core/cloud.js`（`safeStorage` 加密存储管理员/执行器独立令牌，拒绝明文落盘、只读拉取 `/healthz` + `/api/tasks` + `/api/usage`、日志脱敏）与 `src/core/executor-manager.js`（执行器子进程启停、仅经环境变量注入令牌、防重入、崩溃标 `crashed` 不自动重启、退出优雅 `SIGTERM`）；`ipc.js` / `preload.js` / `main.js` 接入 6 个 `cloud:*` IPC 与 `before-quit` 停机钩子；新增侧栏「云端队列」页面与设置页「云端队列与执行器配置」卡片；`build.files` 纳入新模块。
- **多项目文件夹切换器（PR #10）**：侧栏项目切换器；`projects.json` 持久化 `currentProjectId`；项目新增 `archived / archivedAt / disabledMembers / lastTaskSeq / updatedAt`；新增 `project:rename / archive / setMemberEnabled` IPC（`data:load` 返回 `projectArchived`、`projectDisabledMembers`）；归档项目经 `assertProjectWritable` 拒绝写操作并提示恢复；任务、运行态、成员统计、历史事件、workflow 台账按项目隔离；项目级停用成员在创建/改派/转交/派发/调度中心强制校验。
- **双模型赛马与段落批注桌面 UI（PR #11）**：派发页/审核页新增「双模型赛马」与审核页「段落批注」入口；`openRaceModal` 可选两个候选（至少 2 个已启用服务商），并排展示结果/耗时/Token/费用估算，界面明确不自动选胜，仅人工点击「选为胜者并写入结果」（`task:raceSelect`）才写入结果、记录 `raceHistory`/`actualProvider`/`actualModel` 并进入「等待人工确认」；`openAnnotateModal` 按空行拆分 `P1..Pn`，逐段「同意 / 质疑 / 改写要求」并填批注与总体意见，`task:annotateReturn` 持久化 `annotationRounds`（保留最近 20 轮），任务在「等待人工确认」且有台账待审核时退回「等待交接」，否则保存批注并生成修订提示词；`annotations.js` 新增 `KIND_LABELS / normalizeKind`，`tasks.js` 兼容 `annotationRounds`，preload 暴露 `taskRaceSelect / taskAnnotateReturn`。
- **iOS 监控优化（PR #12）**：`Info.plist` 移除 `NSAllowsArbitraryLoads`，仅保留 `NSAllowsLocalNetworking`；`ServerConfig.swift` 旧版明文令牌迁移 Keychain 并清除 UserDefaults 明文，仅 localhost / `.local` / `::1` / RFC1918 / Tailscale CGNAT 主机在调试开关下允许 HTTP，`normalizeBaseURL` 拒绝空白/控制字符/userinfo/fragment，新增 `validateExternalWebURL`（必须 HTTPS 且拒绝回环/私网/链路本地/CGNAT/保留/元数据地址）；`AIFarmMonitorApp.swift` 非活跃状态覆盖隐私遮罩；`FarmStore.swift` 令牌缺失提示；`AgentsView` 外部链接改用校验函数。
- **依赖升级（PR #14）**：`electron` 升级至 `44.13.3`、`electron-builder` 升级至 `^26.18.0`（仅改 `package.json` 与 `package-lock.json`，版本号仍为 1.10.0；2026-12-25 已在该依赖组合下重新打包、覆盖安装并启动验证通过）。
- **文档状态同步（PR #15）**：仅修改 `.md`，补记多项目文件夹切换器、双模型赛马/段落批注 UI、iOS 安全优化与 Electron 依赖升级；PR 范围更新为 #1–#14，部署/代理描述改为通用说法（不记录服务器地址与凭据）。
- **打包版执行器启动修复（PR #16）**：`package.json` 的 `build.extraResources` 将 `src/executor`、`src/core`、`src/paths.js`、`config/models.default.json` 解压到 `resources/executor-runtime/`；`src/core/executor-manager.js` 新增 `resolveExecutorRuntime`，打包版（`appDir` 为 `app.asar` 文件）优先使用 `resources/executor-runtime`，开发版回退 `appDir`；运行目录或入口缺失、`spawn ENOENT` 等错误直接标 `crashed`（错误脱敏）不自动重启；子进程收到 `spawn` 事件后才由 `starting` 转为 `running`，`getStatus().running` 仅在 `running` 状态为 true；`ipc-contract.test.js` 新增 3 项断言（64→67）。

### 测试与修复

- 新增测试套件：`tests/server.test.js`、`tests/routing.test.js`（含 `/api/monitor/usage` 只读 HTTP 校验）、`tests/workspaces.test.js`、`tests/advanced.test.js`、`tests/executor.test.js`、`tests/ipc-contract.test.js`（含云端面板与执行器启停、打包版执行器运行时与 spawn 时机、多项目切换与项目级隔离、赛马/批注 IPC）、`tests/e2e.test.js`、`tests/workflow.test.js`、`tests/onboarding.test.js`（已纳入 `npm test`，共 11 套 725 项：core 231 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 21 / ipc-contract 67 / e2e 8 / onboarding 27 / workflow 40；2026-12-25 实测）；`check_swift.js` 0 错误 0 警告（19 个 Swift 文件，100 个类型声明）；CDP `regression` 122 项 / `responsive` 17 项（2026-12-25 实测通过，覆盖 PR #10/#11 新增回归用例）。
- 合并前修复：任务接口不再外泄租约令牌；令牌强度与占位符校验；损坏队列备份并拒绝启动；新增 release 端点与云端 `GET /api/usage`；cancel 限创建者/admin。
- PR #1（cloud-ready）与 PR #2（build.files 白名单补齐 15 个模块 + 覆盖断言）已合并至 main（`c2ec29c`）；全量验证单元 485 + CDP 回归 117 + 响应式 17 全绿，桌面端覆盖安装并启动验证数据完整。
- 完成独立安全审计；P0+P1 安全加固及两轮外部复核修复已随 PR #4 合并；PR #5–#16 已全部合并（含安装访谈 profile、协作闭环 workflow-loop、执行器空闲退出修复、backlog 修复、桌面端云端队列面板与执行器启停管理、项目文件夹切换器、双模型赛马与段落批注 UI、iOS 监控优化、Electron 依赖升级、PR #15 文档同步、打包版执行器运行时解压与 spawn 时机修复）；协作方式为分支 + PR 复核合并。
- 部署与交付：云端队列服务可按 `deploy/` 示例自托管部署（systemd + Caddy，Bearer 令牌鉴权）；`deploy/proxy.sh` 为可选网络代理安装脚本（具体地址与凭据不入库/不写入文档）；桌面端 1.10.0 在 Electron 44.13.3 / electron-builder ^26.18.0 升级后已重新打包、覆盖安装并启动验证通过（2026-12-25）。
- `tests/monitor.test.js` 启动前刷新心跳避免证书生成耗时导致时序偶发失败；`scripts/monitor-cert.js` `findOpenssl()` 去重候选路径并改用 `stdio: ['ignore', 'pipe', 'pipe']` 与 15s 超时。

---

## v1.9.0 · 2026-12-22

**主题：GitHub 交付准备 + 开放式多 AI 平台增量（动态 Agent / 模型服务商 CRUD / 智能调度中心 / 平台适配器目录 / AI 自主安装）**

### 新增

- **动态 Agent 管理**：新增 `member:create / update / delete / pickAvatar` IPC 与 preload；成员数量不再固定为 6。支持新增、编辑、改名、删除、启用/停用；自定义名称、头像（内置或 ≤300KB 本地图片 data URL）、平台、角色职责、专业领域 `specialties`、能力标签、任务类型 `taskTypes`、适合/不适合规则、权限、接入方式、调度优先级 `schedulingPriority`、最大并发 `maxConcurrency`、Token 成本限制 `costLimit`、模型服务商绑定 `providerId`。改名迁移任务负责人；有进行中任务的成员拒绝删除；删除默认成员记入墓碑 `_deleted`，默认配置不会补回。默认 6 个成员作为示例保留并补齐新字段。
- **自定义模型服务商**：`models:save` 支持新增/编辑/删除用户 Provider；`validateProvider` 校验 https（本机回环 http 例外）、ID 格式、拒绝疑似密钥值且不回显；用户 `providers: []` 不再回退默认；被 Agent 引用的服务商拒绝删除。`models:call` 应用成员月度 Token 上限拦截与单次 `maxTokens` 截断，用量新增 `byMember/monthlyTokensByMember`。
- **智能调度中心**：新增 `src/core/scheduler.js` + `config/scheduler.default.json`；规则打分推荐（任务类型/专业领域/能力标签/适合任务/优先级/总调度官/当前负载），排除停用、命中不适合规则、并发已满、月度 Token 超限、全局并行上限满；新增 `scheduler:get/save/recommend` IPC 与设置页「调度中心」卡片。
- **任务协作能力**：`task:split`（串行链式依赖/并行、可自动推荐负责人、可为总调度官生成汇总子任务）、`task:transfer`（校验目标/启用/分配规则，活动任务重置空闲）、`task:retry`（失败/取消→空闲并累加 `retryCount`）、`project:aggregate`（只读生成项目结果汇总 Markdown 到 `02_输出_可写`）；派发区 UI 增加智能分配/新建任务/拆解/转交/重试/汇总入口；`assignmentRuleHit` 服务端强制校验。
- **开放式平台适配器目录**：新增 `src/core/platforms.js` + `config/platforms.default.json`（openai-compatible-api / workbuddy-cli / local-client / web-manual / manual），只允许真实 `connectionType`，未知协议拒绝；支持用户级 `%APPDATA%\AI 调度台(-开发)\platforms.json` 扩展与 `platforms:list/add` IPC。
- **AI 自主安装脚本**：新增 `scripts/ai-bootstrap.js`（`check` / `template` / `init`，支持 `--input|--stdin`、`--dry-run`、`--force`、`--mode dev|installed`、`--user-data-dir`），可校验环境、生成成员/模型/调度配置与 `scheduling-plan.md`、不写密钥、已有配置默认拒绝覆盖、`--force` 备份。
- **文档与交付入口**：根 `README.md`、`AGENTS.md`、`INSTALL_AI.md`、`QUICKSTART.md`；`docs/COLLEAGUE_GUIDE.md`、`docs/FIRST_RUN_SETUP.md`、`docs/AI_HANDOFF_GUIDE.md`、`docs/GIT_WORKFLOW.md`、`docs/OPEN_SOURCE_CHECKLIST.md`、`docs/ADAPTER_DEV.md`；更新 `docs/handover/` 全套交接文档。
- **CI**：新增 `.github/workflows/desktop-ci.yml`（windows-latest 自动跑 core/monitor/Swift 静态检查，手动触发打包并上传产物）。
- **脚本**：`package.json` 版本 1.9.0，新增 `bootstrap:check/template`、`test/test:core/test:monitor/test:swift/gen:xcodeproj`。

### 修改 / 清理

- 隐私脱敏：工作区 19 个文件 48 处真实内网 IP/主机名/用户名替换为 `<TAILSCALE_IP>` / `<LAN_IP>` / `<HOSTNAME>` / `<USER>` 占位符；`tests/monitor.test.js` 改用合成测试 IP。
- 移除遗留运行数据 `ai_dispatch/agents.json`、`ai_dispatch/projects.json` 及 `main.js` 从根目录复制旧数据的迁移逻辑；取消跟踪 `.miora` 与 `.workbuddy/`；`.gitignore` 增补 `*.miora`、`.workbuddy/`。
- 测试：core 新增动态 Agent/调度/平台目录/bootstrap 用例（182 通过）；regression 新增第 27–28 组（117 通过）；monitor 131 通过；responsive 17 通过；Swift 静态检查 0 错误。

### 已知限制

- 自动拆解/自动派发在未配置可用模型与密钥时不会自动调用模型，只做规则推荐与人工确认；模型真实调用链路因无 API Key 未做真实验证。
- 平台适配器支持配置扩展与既有手动/CLI/API 路径，未对无公开接口的平台虚构自动控制能力；WorkBuddy 桌面/截图/脚本等仍未接入。
- Git 历史仍含早期脱敏前文本；LICENSE、奶蛙素材授权、署名与 appId 仍待项目所有者确认；仓库后续已公开（`DannyHsu0317/AI-Farm`），见 `docs/OPEN_SOURCE_CHECKLIST.md`。

---
## v1.8.0 · 2026-12-22

**主题：AI Farm 2.0 —— 统一 Agent Adapter / 六个独立工作台 / 模型服务层 / 版本化监控 API**

### 新增

- **统一 Agent Adapter 层 `src/core/agents.js`**（schemaVersion=2）：
  统一数据结构（agent_id / displayName / provider / capabilities / connection_type /
  connection_status / model_status / execution_environment_status / available_tools /
  supported_task_types / current_task / heartbeat_at / last_error / usage_statistics /
  permission_scope）；**三态状态分离**——模型服务（平台内建 / 未配置 / 未探测 / 探针结果）、
  平台连接（access+conn）、执行环境（模型接口 / 本机客户端 / 外部平台 / 人工交接），
  全部按配置与任务记录事实推导，不伪造在线
- **权限体系**：`PERMISSION_SCOPE`（READ / ANALYZE / EXECUTE / APPROVE），
  由成员 permission（只读 / 可编辑 / 管理员）推导，`hasScope()` 供服务端检查
- **任务模型扩展**：状态新增「已取消」（含流转规则：运行中 / 等待交接 / 等待人工确认 /
  空闲 → 已取消；已取消 → 等待交接 / 运行中）；`taskType`、`parentTaskId`、`dependsOn`
  进入 PATCHABLE 白名单；`dependenciesReady()` 派发前依赖检查；
  `task:update` 服务端强制状态机校验（非法流转拒绝），`handoff:mark` / `member:dispatch`
  派发前强制依赖检查
- **六个独立成员工作台**（新页面「成员工作台」）：14 类信息区块（头像形象 / 岗位职责 /
  能力模块 / 接入工具 / 当前任务 / 排队任务 / 历史任务 / 实时日志 / 运行状态 / 最近心跳 /
  失败记录 / 使用统计 / 权限授权 / 最近成果）+ 三态状态横幅；
  每个成员专属按钮 **全部真实接线或如实标注**：ChatGPT（新建/智能分配/指定执行/并行管理/
  协作关系/审核/返工/最终报告/决策记录/调度日志）、WorkBuddy（文件浏览器/文件信息/开发环境/
  Native Bridge 状态/执行日志；桌面状态·窗口列表·截图·脚本执行等标注**未接入**）、
  Gemini（导出分析报告；图片/视频/OCR 等标注未接入）、Antigravity（创建开发任务/项目结构/报告），
  豆包（资料整理/工作报告/导出文档；写作类等待模型密钥）、Meta Muse（打开浏览器/新建长期任务/
  待跟进/执行轨迹/待人工审批/授权记录；邮箱/日历/网页任务等标注未接入）
- **模型服务层 `src/core/models.js` + `config/models.default.json`**：
  Model Provider 注册表（glm / deepseek / openai / gemini 官方地址，`apiKeyEnv` 只存
  环境变量名）；真实探针（未配置密钥 / 密钥无效 / 连接失败 / 限流 / 可用）；统一调用
  （超时 / 重试 / Function Calling 透传——tool_calls 只上报待审批，绝不自动执行）；
  Token 用量与调用日志 `data/model-usage.json`；新页面「模型服务」含启用开关 / 默认模型
  修改 / 探测 / 调用测试 / 用量统计；业务逻辑不写死模型名
- **版本化监控 API `/api/v1/monitor/*`**：overview / agents / agents/{id} /
  agents/{id}/capabilities / tasks / tasks/{id} / logs / history / system / results / file；
  响应统一附带 `apiVersion / schemaVersion(2) / minimumClientVersion / featureFlags /
  serverVersion`；旧 `/api/monitor/*` 保持兼容不注入版本字段；WS hello 携带相同版本信息
- **监控 store**：`adapters()` / `agentById()` 统一 Adapter 视图；v1 agents 附带
  adapter + modelStatus + executionEnvironmentStatus + connectionType + permissionScope

### 变更

- `data:load` 返回 `adapters`（工作台/渲染层共用）；preload 新增 `agentsAdapter` /
  `modelsList` / `modelsProbe` / `modelsCall` / `modelsSave` / `modelsUsage`
- 回归测试扩展至 **99 项**（新增 22–26 节：adapter / 工作台 / 取消与依赖 / 模型层 / 模型页）；
  core 测试 **143 项**；monitor 测试 **131 项**（新增 14 节 v1 API）；
  iOS 契约校验 **44 项**（v1 + hello 协商）
- 安装包 v1.8.0（NSIS + 便携版）；`resources/monitor-src` 同步包含 agents / models 模块

### 已知限制

- 模型服务商**默认未启用、本机未配置密钥**：探针如实返回「未配置密钥」，
  工作台的模型依赖按钮如实标注「未接入」；配置环境变量（如 `ZHIPUAI_API_KEY`）并启用后可用
- WorkBuddy 的桌面状态 / 窗口列表 / 截图 / 脚本执行等 Native Bridge 能力未实现，标注未接入
- iOS 编译 / 签名 / 真机运行仍**未验证**（无 Xcode 环境），见 `ios/AIFarmMonitor/README.md`

---

## v1.7.0 · 2026-12-22

**主题：AI Farm Monitor 只读监控服务（Windows 端）+ iOS 原生监控端**

### 新增

- **只读监控服务 `src/monitor/`**（零新依赖，Node 内置 http/https/tls + 手写 RFC6455 WS）：
  - REST：`GET /api/monitor/{overview,agents,tasks,tasks/{id},logs,history,system,results,file}`
  - WebSocket：`/ws/monitor`（hello + 全量 snapshot + overview/agent/task/log/system 增量事件
    + heartbeat/pong/resync；45s 无消息 4001 断开）
  - 鉴权：`Authorization: Bearer <token>` / `X-Monitor-Token` / `?token=`（常量时间比较），
    单 IP 20 次/分钟失败限流
  - 只读强制：非 GET → 405；文件预览仅限项目输出 / 交接 / 待确认目录，拒绝绝对路径、
    `..` 穿越、符号链接逃逸、原件目录
  - TLS 默认开启，缺证书直接拒绝启动（`NO_CERT`），绝不把明文伪装成加密；
    `scripts/monitor-cert.js` 生成自签名证书（SAN 含 Tailscale IP / 局域网 IP / 主机名）
  - 数据新鲜度：`dataUpdatedAt`（数据文件 mtime + 心跳 + 事件），>120s 标记 `stale`；
    农场状态四态：ok / degraded / dispatch_stopped / stale（调度停止 + 过期组合标注）
  - 日志合并去重（事件流 + 运行日志 3 秒窗口），`before` 游标倒序翻页 + `since` 增量
  - 访问日志 `monitor/access.log`（JSON 行，token 清洗），服务器日志 `monitor/server.log`
  - Electron 主进程每 5s 写心跳 `data/monitor-heartbeat.json`，退出清理；
    调度停止时回退 tasklist 进程检测
  - CLI：`node src/monitor/server.js [--user-data-dir|--config|--port|--bind|--cert|--key|
    --insecure|--init|--print-token|--version]`
- **开机自启**：`scripts/monitor-autostart.ps1`（startup 模式 VBS / task 模式计划任务，
  UTF-8 BOM + Unicode VBS 支持中文路径）；`start-monitor.bat` 快捷启动
- **iOS 原生端**（`ios/AIFarmMonitor/`，SwiftUI，iOS 16+）：农场总览 / Agent 成员 / 任务监控 /
  实时日志 / 结果与历史 / 系统健康 / 设置；WS 自动重连（指数退避 + 心跳看门狗）；
  Keychain 令牌存储；证书信任引导；奶蛙家族头像与状态形象；完整 Xcode 工程与构建文档
- **测试**：`tests/monitor.test.js` 117 项（TLS/鉴权/8 接口/WS 全场景/四态/心跳/访问日志）；
  iOS 契约校验 35 项（真实数据 + Tailscale 实测）
- `start-monitor.bat`、`package.json` 打包清单与 `extraResources: monitor-src`

### 实测（v1.7.0 / v1.8.0 均验证）

- `https://<TAILSCALE_IP>:8443` 与局域网 `<LAN_IP>:8443` 真实返回 200
- WSS 握手 101 → hello（v1.8.0 含 schemaVersion/featureFlags）→ snapshot
- 调度台运行时 `farm=ok`、心跳 5s 内、`stale=false`；停止时如实显示 `dispatch_stopped`

## v1.6.0 · 2026-12-22

**主题：新增第 6 名成员 Meta Muse（外部 AI Agent）**

### 新增

- **第 6 名成员 Meta Muse**（id `meta_muse`，类型「外部 AI Agent」）：
  角色「长期事务执行员 / 跨应用事务助理」，能力标签 浏览器 / 事务管理 / 资料整理 /
  日程 / 长期任务；权限只读；头像 `assets/naiwa/members/meta_muse.png`
  （512×512 透明 PNG，奶蛙 + 耳机 + 手机/平板 + 蓝色文件夹 + 工牌）
- **外部 AI Agent 接入判定**：网页入口（`https://`）识别为「手动交接」，
  连接状态恒为「未验证」，来源「手动交接」；`webEntryOf()` 只认 `manual` 模式下的
  https 地址，`http://` 不识别为网页入口
- **展示状态 `AGENT_STATE` + `agentStateOf()`**：未连接 / 在线 / 执行中 / 等待授权 /
  执行失败 / 异常；连接失败→异常，未验证→未连接，不伪造在线
- **成员配置新字段**：`id`、`capabilities`、`suitableFor`、`notSuitableFor`；
  `normalizeMember` / `denormalizeMember` / `upgradeMembers` 全链路保留，旧配置自动补齐
- **成员卡片增强**：类型徽标、能力标签、已完成任务数、最近执行时间、分配规则说明、
  「打开网页入口」按钮、停用 / 启用开关（停用不改连接状态）
- **任务记录新字段**：`assignedAt`（派发时间）、`finishedAt`（结束时间）、
  `failReason`（失败原因）、`authRecord`（授权记录），模板与 `PATCHABLE` 白名单同步
- **分配规则校验**：新建任务时按 `notSuitableFor` 拦截（`ruleHit` / `ruleText`），
  命中则弹窗保持打开并提示改派；负责人下拉只列已启用成员
- **新 IPC `web:open`**：仅接受 `https://` 外链，经 `shell.openExternal` 打开，
  返回「不代表已连接」的提示；`http` / 其它协议拒绝
- **成员统计 `memberStats`**：按负责人统计已完成数量与最近执行时间
- **文档**：新增 `docs/15_MetaMuse接入可行性报告.md`、`docs/16_外部Agent接入接口说明.md`；
  `docs/00`–`14` 全部同步到 v1.6.0
- **测试**：单元测试 +45 项（14 配置与字段 / 18 接入判定与展示状态 / 13 任务记录），
  回归 +25 项（第 18–21 组），合计 199 项（112 / 70 / 17）

### 修改

- **折叠悬浮窗高度随成员数自适应**：6 名成员时 380×212 → **380×246**，
  每多 1 名成员 +34px（`foldWindow` 取配置成员数、默认配置数、5 三者最大值）
- 任务派发写入 `assignedAt` / `startedAt`；完成或失败自动写 `finishedAt`；
  返工回到「等待交接」时清空 `finishedAt`
- 导入结果支持授权记录 `authRecord`（截断 500 字）
- 代码规模：应用源码 4425 行（IPC 40 个，preload 40 API + 3 事件订阅），测试 655 行

### 已知限制

- **Meta Muse 无公开官方接口 / OAuth / MCP**（调研结论见 `docs/15`），只能走手动交接；
  调度台无法验证 muse.ai 登录状态，连接状态恒为「未验证」、展示状态恒为「未连接」
- 外部 Agent 的「已完成任务」来自调度台内已审核任务数，不代表 Muse 内部执行统计
- 停用成员只影响新建任务时的下拉与规则校验，不删除其历史任务

---

## v1.5.0 · 2026-12-22

**主题：项目整理、代码规范化、完整归档**

### 新增

- **docs/ 完整文档目录（16 份）**：项目总览、功能说明、系统架构、代码结构说明、
  AI 成员配置指南、任务调度与交接机制、MCP 工具管理指南、Windows 本机能力接口说明、
  安装与部署手册、用户操作手册、数据备份与迁移、故障排查手册、测试与验收报告、
  后续开发指南、快速上手指南、CHANGELOG。全部基于真实代码编写。
- **logs/ 开发日志目录（5 类）**：development / testing / errors / configuration / release
- **templates/ 团队模板集（10 套）**：成员配置、角色职责、项目创建、任务分配、
  结果验收、MCP 登记、权限配置、故障记录、开发日志、版本更新
- **src/core/bridge.js —— Windows 本机能力接口**：把文件读写、目录列举、客户端启动、
  系统信息、客户端探测集中收口，权限边界有唯一执行点
- **成员配置标准化**：新增 `type`（成员类型）、`permission`（权限等级）、
  `tools`（可用工具）、`avatar`（头像）、`enabled` 开关
- **连接来源三态分离**：`connSource` 字段区分「真实探测 / 手动交接 / 模拟测试」，
  在界面上用角标显示，避免与连接状态混淆
- **配置包导入导出**：设置页可导出/导入 JSON 配置包，支持 merge / replace / append
  三种合并模式；导出**不含任何密钥**
- **完整备份功能**：一键生成含成员+项目+MCP+历史的快照
- **恢复默认**：成员、项目、MCP 清单均可一键恢复
- **配置与源码分离**：默认配置移到 `config/`，运行配置在 `%APPDATA%\AI 调度台\data\`
- **路径占位符**：`${HOME}` `${APP}` `${USERDATA}` 等，配置不再写死绝对路径
- **自动升级旧配置**：`upgradeMembers()` 保留用户改过的值，补齐新增字段
- **运行环境信息页**：设置页显示版本、操作系统、内存、CPU、数据目录
- **成员任务历史**：卡片新增「任务历史」按钮
- **MCP 能力登记界面**：可新增能力、更新、恢复默认，重复 id 会被拒绝
- **项目切换**：项目资料库页可切换当前项目
- **本机客户端探测弹窗**：设置页「成员接入 → 探测本机客户端」，列出 Antigravity /
  Gemini / WorkBuddy 的真实可执行文件路径（`detectClients` 支持 C–Z 盘安装位置）
- **`probe:all` 接口**：右上角「重新探测接入」与成员保存后统一走真实探测
- **命令行备份工具**：`scripts/export-backup.js`（导出默认配置快照到 `backup/`）、
  `scripts/restore-backup.js`（校验后先快照再恢复）
- **重启后运行态恢复**：`ipc.js` 的 `hydrateRuntime` 从成员最近一条未完结任务恢复卡片状态
- **tests/ 测试体系**：单元测试 67 项 + 集成回归 45 项 + 视觉一致性 17 项（共 129 项）

### 修改

- **代码结构重组**：1457 行单体代码拆成 17 个模块（4123 行，含 `index.html`）
  - 主进程：`src/main.js`（窗口/托盘）、`src/ipc.js`（39 个接口）、
    `src/project.js`、`src/paths.js`
  - 业务模块：`src/core/` 下 config / members / tasks / results / logger / mcp / bridge / ai
  - 渲染进程：`src/renderer/` 下 styles.css / components.js / pages.js / app.js
  - 入口 `main.js` 精简到 12 行
- **渲染进程拆分为组件 / 页面 / 逻辑三层**，消除重复的成员卡片与状态标签代码
- **样式从 index.html 抽到独立 CSS 文件**，统一用 CSS 变量管理配色与字号层级
- **数据路径改为用户数据目录**的 `data/` 子目录；开发态用 `AI 调度台-开发`
  独立目录，与安装版互不干扰
- **依赖方向单向无环**，`src/core/` 不依赖窗口 API，因此可脱离 Electron 单元测试

### 修复

- **任务创建后不落盘**（严重）：`project.saveProjects(project.loadProjects())`
  导致「改旧对象、存新对象」，共 8 处。改用 `projectsCache` 统一管理
- **`currentProject` 函数被当变量使用**导致启动即崩（空指针）
- **`ROOT` 路径层级错误**（指向 `src/` 而非程序根），导致 preload、package.json
  加载路径全错
- **开发态与安装版共用 userData**：互相抢单实例锁、互相覆盖数据
- **硬编码绝对路径**：WorkBuddy CLI 路径、Node 路径、三个成员的客户端路径，
  全部改为动态探测或占位符
- **成员配置缺结构化字段**：旧配置迁移后 type/permission/tools/avatar 为空
- **`connSource` 保存后丢失**（复测发现）：`denormalizeMember` 没写回 `connSource`，
  重启后「真实探测」变回「手动交接」；已补齐，并兼容旧配置缺字段时回退「手动交接」
- **安装版权限边界基准目录错误**（复测发现）：`bridge` 用 `path.resolve()` 以
  `process.cwd()` 为基准，安装版下项目目录判断失效；新增 `resolveProjectDir` /
  `resolveClientPath`，统一以 `paths.context().baseDir` 和占位符展开为准
- **「重新探测接入」按钮无效**（复测发现）：渲染层调用了不存在的 `window.api.wbProbe`；
  新增 `probe:all` IPC 与 `window.api.probe()`，保存成员后也自动重新探测
- **强制浅色在系统深色下不生效**（复测发现）：`app.js` 注入的
  `html[data-force="light"]{color-scheme:light}` 覆盖了样式表；已移除注入，
  深色变量限定在 `:root:not([data-force="light"])` 与 `html[data-force="dark"]`
- **缓存不同步**（复测发现）：新建/删除项目、导入配置包、恢复默认项目后
  `projectsCache` 未更新，界面仍显示旧数据；四处均已同步并补回归断言
- **WorkBuddy CLI 探测失败**（复测发现，三个原因）：
  ① 只查 `%LOCALAPPDATA%`，装在 D 盘找不到 → 增加环境变量与 C–Z 盘扫描；
  ② 找不到独立 Node 时回退到 Electron 自带 Node v18，被 CLI 拒绝（需 ≥18.20.8）
  → 优先用 WorkBuddy 自带 Node（`~/.workbuddy-ai/binaries/node`）；
  ③ 宿主注入的 `NODE_OPTIONS` 污染 CLI 输出 → 启动子进程时删除该变量
- **导出配置包密钥清洗不足**（复测发现）：`env` 里直接写了疑似密钥值、或 `url`
  内嵌账密时会原样导出；新增 `looksLikeSecret()` / `stripUrlCredentials()`，
  导出时清洗并在 `warnings` 里提示
- **导入配置包会改动传入的 projects 对象**（复测发现）：`importBundle` 直接改
  调用方的 `projects.projects`，已改为拷贝后合并
- **打包缺少成员头像与状态图标**（复测发现）：`build.files` 逐个列 PNG，
  漏了 `members/` 与 `status/`；改为通配 `assets/naiwa/*.png` 等三组
- **重启后成员运行态丢失**（复测发现）：已加 `hydrateRuntime`，见新增
- **设置页标题行按钮被挤压**（复测发现）：`.sec-title` 缺弹性占位，已加 `.spacer`
- **弹窗内长文本不换行、未转义**（复测发现）：结果/日志弹窗统一包 `.workspace` + `esc()`

### 清理

- `app.py`（早期 Tkinter 原型）→ `legacy/tkinter-prototype/`
- 旧版 `core.js` / `app.js` / `preload.js` → `legacy/old-config/`
- `agents.seed.json` / `projects.seed.json` → 迁到 `config/*.default.json`
- `__pycache__/`、`icon.miora` → 清理

**所有归档前都做了引用检查**（grep 全项目），确认无引用才移动，且保留在
`legacy/` 目录可回退。**未删除任何历史数据。**

### 已知限制

- `permission` 权限等级目前是**声明性字段**，仅展示，**未在文件写入路径上
  按成员强制校验**（文件边界目前按目录）
- 界面不能新建成员（需改配置文件）
- 界面不能删除任务（接口已有，为防误删未放按钮）
- 界面不能编辑已有 MCP 能力（需改 `data/mcp.json`）
- 官方接口派发的成功路径未实测（CLI 未授权）
- 未在第二台 Windows 机器上验证过部署

---

## v1.4.0 · 2026-12-22

**主题：桌面与任务栏图标修复**

### 修复

- **exe 内嵌图标未替换**：打包配置 `win.signAndEditExecutable = false`
  （v1.0 为绕开 winCodeSign 在受限账号下的符号链接解压失败而设）导致
  electron-builder 跳过 rcedit，exe 里留的是 Electron 默认图标。
  托盘图标是运行时从 PNG 加载所以正常，但**桌面快捷方式与任务栏按钮都取自
  exe 资源**，因此显示错误。
  新增 `scripts/afterPack.js` 打包钩子，在 pack 完成后手动调 rcedit 注入图标。

### 新增

- `scripts/afterPack.js` 打包钩子

### 验证

- 字节级比对：修复前 exe 匹配奶娃图标 0/7，修复后 7/7
- 渲染级：`ExtractIconEx` 从修复后的 exe 实际提取渲染，确认是奶娃
- 窗口级：运行中窗口 `WM_GETICON` 取句柄渲染，确认任务栏按钮图标是奶娃

### 已知限制

- 图标替换后需重启 explorer 清图标缓存才立即生效

---

## v1.3.1 · 2026-12-22

**主题：单实例锁**

### 修复

- **重复启动会开两个实例**：两个进程共用同一 `userData` 目录，产生
  `Unable to move the cache` / `Unable to create cache` /
  `Gpu Cache Creation failed: -2` 报错
- 新增 `app.requestSingleInstanceLock()`，拿不到锁的进程立即退出；
  已运行实例通过 `second-instance` 事件被唤醒（折叠时先展开再聚焦）

### 验证

- 连续双击桌面快捷方式 3 次，窗口始终只有 1 个

---

## v1.3.0 · 2026-12-22

**主题：视觉比例优化 + 卸载旧安装版**

### 修改

- **奶蛙图标放大**：素材重新裁切，主体占画布从 52%-79% 提到 **95%**，
  长边贴边、短边居中，角色比例不变形
- **字号层级上调**：主标题 19→24px、分区 13.5→17px、侧栏 12.5→14px、
  成员名 13.5→15px、正文 12→14px、统计数字 23→30px
- **图标尺寸上调**：导航 19→30px、成员头像 40→64px、页面头 30→40px、
  折叠窗头像 18→40px、折叠窗行内表情 14→27px
- **卡片尺寸加大**：padding 14→18/20px、min-height 250px、网格改自适应
- **折叠小窗 340×148 → 380×212**，内部角色真正放大
- **选中态改为低饱和橄榄绿 + 左侧色条**（原来用饱和蓝 + `brightness(1.35)`
  导致奶娃图标过曝发白）
- **重新生成 3 张有背景残留的素材**（豆包坐黄色桌子、成员探头带门板、
  首页插画带椅子）

### 卸载

- 卸载 v1.0.0 旧安装版（实际装在 **D 盘** `D:\Users\...\Programs\ai-dispatch-studio`）。
  NSIS 卸载器执行后残留 207MB，因 8 个进程占用；停进程后彻底清除。
  **保留** `%APPDATA%\AI 调度台\` 的配置与历史

---

## v1.2.0 · 2026-12-22

**主题：奶娃主题视觉素材包**

### 新增

- **26 张奶娃素材**（主图 1 + 功能分区 9 + hero/compact 2 + 成员头像 5 +
  状态表情 9），统一 PNG 透明背景
- **素材来源与授权清单** `source_manifest.xlsx`（3 个工作表）
- **素材包 ZIP** `奶娃主题素材包-v1.2.zip`

### 素材说明

- 桌面端与 iOS 使用奶蛙主题视觉图片资源（`ai_dispatch/assets/naiwa/` 与 `ios/AIFarmMonitor/.../Assets.xcassets`）。
- 素材原始合集与来源清单不随发行仓库分发；授权合规性待项目所有者确认，详见 `docs/OPEN_SOURCE_CHECKLIST.md`。

---

## v1.1.0 · 2026-12-22

**主题：按示例项目需求改版**

### 新增

- **5 名固定成员**（GPT / WorkBuddy / Gemini / Antigravity / 豆包），含职责与交付物
- **首个项目「示例项目」**，9 项任务，每项记录设备编号、负责人、
  输入文件、预期交付物、依据页码、结果路径、审核状态
- **成员运行状态展示**：接入方式 / 连接状态 / 任务状态 / 当前任务 / 开始时间 /
  已用时 / 最近更新 / 结果与日志入口
- **工作目录权限边界**：原件只读，输出可写；仅开放项目目录
- **手动交接完整链路**：生成提示词 → 一键复制 → 打开客户端 → 导入结果
- **七个分区**：首页 / 派发 / 运行 / 成员 / 审核 / 历史 / 设置

### WorkBuddy 接入实测结论

| 验证项 | 结果 |
|---|---|
| CLI 版本 | 2.185.0（桌面端 5.13.2 内置） |
| 派发任务 | **未通** —— `Authentication required`，桌面端登录态不共享给 CLI |
| daemon HTTP API | **不可用** —— `No mapping found`，桌面端内置 lite bundle |
| 额外授权 | **需要** —— 终端 `codebuddy /login` 或 `CODEBUDDY_API_KEY` |

未授权时界面显示「未验证」，不显示虚假进度。

---

## v1.0.0 · 2026-12-22

**主题：改为 Electron + 打包为可安装程序**

### 新增

- **Electron 重写**，替代早期 Tkinter 原型
- **macOS 风格界面**：红黄绿三点、无边框、浅灰侧栏 + 暖白内容区、
  蓝色仅用于选中项与主按钮、深浅主题跟随系统
- **折叠小窗**：同一窗口缩成桌面小框，默认置顶、可拖动、可取消置顶、
  点击展开恢复原尺寸位置，折叠期间任务继续运行
- **系统托盘驻留**：关闭按钮隐藏到托盘
- **Windows 安装包 + 便携版**（electron-builder，NSIS 中文界面）
- **奶蛙侧脸应用图标**

### 已知遗留

- `win.signAndEditExecutable = false`（为绕开 winCodeSign 符号链接解压失败），
  导致 exe 内嵌图标未替换 —— **v1.4.0 已修复**

---

## 更早的记录

v1.0.0 之前是 Python/Tkinter 原型，已归档在 `legacy/tkinter-prototype/app.py`。
该原型的功能与界面已被 v1.1.0 完全覆盖，仅作历史保留。

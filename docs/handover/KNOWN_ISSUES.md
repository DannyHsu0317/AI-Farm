# KNOWN_ISSUES · 已知问题与未验证清单

> 交接文件 · 状态标签：OPEN（待处理）/ IN_PROGRESS / VERIFIED（已验证无问题）/ BLOCKED（受外部条件阻塞）
> 原则：所有"未实现/未验证"均为事实陈述，交接文档不把它们写成已完成。

双端工作入口改版分支已通过 Windows 隔离环境测试及 iOS 静态与 HTTP 契约校验。该版本的 Swift 编译、iOS 签名和真机操作仍待验证。合成成员与测试处理器已分别验证本地串行证据交接和云端批准后领活。真实 AI、共享资料、本地任务到云端的自动接力仍需联合验收。

## 一、已知 Bug / 缺陷

| # | 问题 | 状态 | 说明 |
|---|---|---|---|
| 1 | `docs/18_AI Farm 2.0 项目审查报告与实施计划.md` 中 GPT 成员描述为"官方接口、有 url+model"，与实际配置不符（6 名成员全部 mode=manual、无 API 配置） | OPEN | 文档级不一致，已在本交接 AGENT_GUIDE 中修正；建议后续修订 docs/18 |
| 2 | 回归测试个别基线断言曾是硬编码（任务数 10/9），已改为相对断言 | VERIFIED | 2026-12-22 修复并复测 99 项全过 |
| 3 | PowerShell 5.1 控制台显示中文 .ps1 输出乱码（代码页问题，脚本本身已用 UTF-8 BOM 可正常执行） | OPEN | 仅影响观感；可在脚本内加 `chcp 65001` 或忽略 |
| 4 | 安装器升级时若旧实例未退出会静默跳过 asar 覆盖（文件锁） | VERIFIED | 已知行为；DELIVERY.md §六写了规避步骤；属 NSIS 特性非 Bug |
| 5 | 打包版桌面端启动执行器子进程报 `spawn ENOENT`（`app.asar` 是文件不能作为 `cwd`，执行器源码未落到真实目录） | VERIFIED | 已由 PR #16 修复：`extraResources` 将 `src/executor`、`src/core`、`src/paths.js`、`config/models.default.json` 解压到 `resources/executor-runtime/`；`resolveExecutorRuntime` 优先使用该真实目录（开发版回退 `appDir`），启动前校验运行目录与入口存在，`spawn` 事件后才由 `starting` 置为 `running`；运行目录无效或 ENOENT 直接标 `crashed` 不自动重启、不假报 running；`ipc-contract.test.js` 新增断言覆盖（64→67） |
| 6 | 2026-12-25 文档同步补充：旧文档中"Electron 44 升级后尚未重新打包/安装验证"已过时 | VERIFIED | 2026-12-25 已在 Electron 44.13.3 / electron-builder ^26.18.0 下重新打包、覆盖安装并启动验证通过 |

## 二、尚未接入的功能（工作台已如实标注"未接入"）

| # | 功能 | 状态 | 阻塞点 |
|---|---|---|---|
| 1 | WorkBuddy：桌面状态/窗口列表/前台窗口/任务栏/系统托盘/屏幕截图 | OPEN | Native Bridge 无此能力，需专项实现 + 权限设计 |
| 2 | WorkBuddy：PowerShell/Python 脚本执行、服务状态、部署状态 | OPEN | 高风险操作，需授权检查 + 白名单 + 审计的完整设计 |
| 3 | Antigravity：方案设计/代码生成修改/测试执行/Bug 调试/代码审查/Git 差异与提交/构建 | OPEN | 平台无公开 API；Git 集成未实现 |
| 4 | 豆包：写作/润色/翻译/纪要/总结/行动事项/繁简/术语/说明书 | BLOCKED | 需要模型服务密钥（配置后自动解锁） |
| 5 | Meta Muse：网页任务/资料搜集/浏览器会话/已授权应用/邮箱/日历/监测/变化报告 | BLOCKED | 平台无公开官方 API/OAuth/MCP（调研 docs/15），接不了 |
| 6 | ChatGPT：自动拆解任务、交叉验证 | BLOCKED | 需要模型服务密钥（≥2 个可用接口才能交叉验证） |
| 7 | Gemini：图片/视频/OCR/PDF/图纸/缺陷/差异/图片生成 | BLOCKED | 需要具备 vision 的 Provider + 密钥 |
| 8 | iOS APNs 远程推送 | OPEN | 本期定位前台实时优先；需付费开发者账号 + 服务端通知 |

## 三、尚未验证的功能

| # | 事项 | 状态 | 说明 |
|---|---|---|---|
| 1 | iOS xcodebuild 真实编译 | OPEN | CI 工作流已写好但从未运行；首跑可能暴露编译错误 |
| 2 | iOS 真机安装/运行/界面渲染/明暗主题/启动图 | OPEN | 依赖 #1 |
| 3 | 早期本地证书与私网直连连通项 | CLOSED（架构已移除） | 桌面本地只读监控通道、自签名证书与私网直连已全仓移除，改为直连公开 HTTPS 域名 `https://farm.dannyhsu.top`（Let's Encrypt 证书） |
| 4 | 云端服务与执行器长期稳定性 | OPEN | 短时端到端与线上探活通过；7×24 长期稳定性待持续观察 |
| 5 | 早期本地监控开机自启脚本 | CLOSED（已删除） | 已随本地只读监控通道一并下线移除 |
| 6 | 早期本地心跳残留项 | CLOSED（已删除） | 本地心跳写入器已移除 |
| 7 | iOS 纯云端真机签名与实机运行表现 | OPEN / BLOCKED | GitHub Actions `macos-latest` Xcode Archive 已通过并产出 unsigned IPA；真机安装需 Apple 签名或 Sideloadly 重签 |

## 四、需要真实 API Key 才能验证的功能

| # | 功能 | 状态 | 需要什么 |
|---|---|---|---|
| 1 | 模型探针网络路径（可用/密钥无效/限流分支） | BLOCKED | 任一 Provider 的 API Key（环境变量，如 ZHIPUAI_API_KEY） |
| 2 | callModel 完整链路（content/tool_calls/用量统计） | BLOCKED | 同上 |
| 3 | Function Calling → 调度中心审批链 | BLOCKED | 支持 function-calling 的 Provider + Key |
| 4 | 工作台"等待模型密钥"按钮解锁（自动拆解/交叉验证/豆包写作类） | BLOCKED | 同 #1 |

## 五、iOS 云构建与签名（云构建未首跑，真机未验证）

| # | 事项 | 状态 |
|---|---|---|
| 1 | GitHub 仓库创建与首次 push | 已完成（仓库已公开，`main` 为默认分支） |
| 2 | Actions 首次构建（unsigned IPA） | OPEN（工作流存在但尚未首跑；PR #12 的 iOS 改动只通过静态检查） |
| 3 | Apple 开发者账号 / p12 / 描述文件 / Secrets 配置 | OPEN（可选，走免费签可跳过） |
| 4 | signed IPA 出包与真机安装 | OPEN |
| 5 | TestFlight 分发 | OPEN |

## 六、Windows Native Bridge 能力边界（已实现 = 全部）

- 已实现：项目白名单目录内文件读写（assertWritable）、目录列举、启动成员客户端、
  systemInfo、本机客户端探测（detectClients）。
- 其余本机能力（窗口/截图/脚本/服务）**均未实现**，且脚本执行类在设计上就要求
  "授权检查 + 白名单 + 审计"三件套齐全后才能开放——不要绕过这个约束直接加能力。

## 七、Meta Muse 接口限制

- 无公开官方 API / OAuth / 官方 MCP Server（2026-12 调研结论，docs/15）；
  自定义 MCP 方向为 Muse→外部，不能反向派单。
- 展示状态恒为"未连接"是**设计行为**，不是 Bug；不要试图"修复"成在线。
- 敏感操作（邮件/下单/表单/付款）必须人工逐次批准 + authRecord 留痕。

## 八、其他潜在风险

| # | 风险 | 状态 | 缓解 |
|---|---|---|---|
| 1 | 早期文档/提交历史（CHANGELOG/docs/17/DELIVERY/logs 等，旧开发仓库）含真实内网 IP 与主机名 | 部分处理（当前工作树已脱敏） | 发行仓库为全新历史；是否重写历史由所有者拍板（见 SECURITY.md §十） |
| 2 | 监控令牌/证书在用户数据目录，若误把 %APPDATA% 内容拷入仓库会泄漏 | OPEN | .gitignore 已排除 *.p12/*.key/*.cer；发布前再人工扫一遍 |
| 3 | Windows 主机断电/休眠 → iOS 端显示离线（设计行为），但无推送提醒 | OPEN | APNs 未实现 |
| 4 | 监控服务与桌面端共享用户数据文件，极端并发下 JSON 读写依赖原子写（tmp+rename） | VERIFIED | 原子写已实现；监控端只读 |
| 5 | 免费签名 7 天过期导致 iOS App 失效 | OPEN | 用户教育（CI.md 已写明）或转付费路线 |
| 6 | GLM 等 Provider 的接口参数随官方文档变化 | OPEN | models.js 只实现 OpenAI 兼容协议；接入新 Provider 前按官方文档核对 |

---

## 九、v1.9.0 状态更新（2026-12-22，优先于上文旧条目）

### 已解决 / 已改善
- 公开化准备：工作区文档/日志/旧配置/测试夹具已做占位符脱敏；`.gitignore` 已排除产物、运行数据、密钥证书、个人助手记忆 `.workbuddy/` 与 `*.miora`；已移除跟踪的旧运行数据 `agents.json`、`projects.json`、`.miora`、`.workbuddy/`。
- 文档入口与交接：已建立 `README.md`、`AGENTS.md`、`INSTALL_AI.md`、`QUICKSTART.md` 及 `docs/*` 六份指南，交接包更新到 v1.9.0。
- 动态 Agent / Provider / 调度中心 / 平台目录 / `ai-bootstrap.js` 已实现并有测试（core 182 / regression 117 / monitor 131 / responsive 17）。
- 回归测试基线断言改为相对断言并新增第 27–28 组；docs/18 的历史描述仍保留原文档，以本交接与 `AGENT_GUIDE.md` 为准。

### 仍 OPEN / BLOCKED（公开或交付前必须处理）
| # | 事项 | 状态 | 说明 |
| --- | --- | --- | --- |
| 1 | 旧发行历史与脱敏 | 已处理（发行版） | 干净发行仓库使用全新 Git 历史，仅含脱敏 v1.9.0 初始提交；原始仓库及旧历史保留在独立目录，不推送 |
| 2 | GitHub 仓库 | 已公开 | `DannyHsu0317/AI-Farm`，分支 + PR 协作；secret scanning / 分支保护待开启 |
| 3 | LICENSE 未选定；奶蛙素材授权/替换；`package.json` author/appId 待确认 | OPEN（待用户确认） | 见 `docs/OPEN_SOURCE_CHECKLIST.md`；本轮未擅自决定 |
| 4 | iOS xcodebuild 云构建与真机 | OPEN / BLOCKED | 工作流存在但未首跑、无 Secrets；本机无 macOS |
| 5 | 模型真实 API 调用（探针/调用/Token 限额/自动拆解） | BLOCKED | 无真实 API Key；无密钥路径已测且如实报错 |
| 6 | 自动派发 / 外部平台自动控制 | 未实现 / 设计边界 | 当前为规则推荐 + 手动确认 + 已有手动/CLI/API 路径；平台适配器目录不虚构控制能力；WorkBuddy 桌面/截图/脚本仍"未接入"；APNs 未实现 |
| 7 | UI 响应式视觉回归与 CDP 集成 | VERIFIED | v1.9.0 重跑 regression 117、responsive 17 全过 |
| 8 | `api_contract_check.js`（44 项） | OPEN | 需真实监控服务运行；v1.9.0 本轮未重跑 |
| 9 | 桌面端打包安装 | 已验证 | 2026-12-24 合并后 main 重新打包、静默覆盖安装并启动，数据完整；版本标签 v1.10.0 待打 |
| 10 | `ai_dispatch/backup/*.json`、`legacy/*` 是否随公开仓库保留 | OPEN（待用户确认） | 当前内容已脱敏/无真实密钥，仍建议复核 |
| 11 | `.workbuddy/memory`、`legacy/old-config` 去向 | 已处理跟踪（.workbuddy 不再入库） | `.workbuddy` 本机保留并忽略；`legacy` 已脱敏保留，待确认是否公开 |

---

## 十、2026-12-25 文档同步与状态修正（优先于上文旧条目）

> 基于 `main` @ `ae7b9a5`（PR #1–#16 已合并，含 PR #15 文档同步与 PR #16 打包版执行器运行时修复）。以下为仍未完成/未验证事项的当前口径：

| # | 事项 | 状态 | 说明 |
|---|---|---|---|
| 1 | 单元测试基线 | VERIFIED | 2026-12-25 实测 `npm test` 11 套 725 通过 / 0 失败（core 231 / monitor 152 / server 109 / routing 20 / workspaces 40 / advanced 10 / executor 21 / ipc-contract 67 / e2e 8 / onboarding 27 / workflow 40） |
| 2 | Swift 静态检查 | VERIFIED | 2026-12-25 实测 `node ios/tools/check_swift.js` 0 错误 0 警告（19 个 Swift 文件，100 个类型声明） |
| 3 | PR #10 项目文件夹切换器 / 多项目隔离 | VERIFIED | 单元与 IPC 契约测试通过；CDP regression 122 / responsive 17 已于 2026-12-25 实测通过（含 PR #10 新增回归用例） |
| 4 | PR #11 双模型赛马与段落批注 UI | VERIFIED | 单元与 IPC 契约测试通过（core / ipc-contract / regression 均新增用例）；CDP regression 122 / responsive 17 已于 2026-12-25 实测通过 |
| 5 | PR #12 iOS 监控优化（ATS、Keychain 迁移、隐私遮罩、URL 校验） | 部分验证 | `check_swift.js` 0 错误 0 警告；xcodebuild 云构建未首跑、真机未验证 |
| 6 | PR #14 Electron 44.13.3 / electron-builder ^26.18.0 | VERIFIED | 仅改 `package.json` 与 `package-lock.json`；2026-12-25 已在该依赖组合下重新打包、覆盖安装并启动验证通过 |
| 7 | CDP `regression.test.js` / `responsive.test.js` | VERIFIED | 2026-12-25 实测 regression 122 项 / responsive 17 项通过（覆盖 PR #10/#11 新增回归用例） |
| 8 | `api_contract_check.js` | OPEN | 44 项，需真实监控服务运行；2026-12-25 本轮未重跑 |
| 9 | iOS 云构建首跑 / 真机 / TestFlight | OPEN / BLOCKED | 工作流存在但未首跑，无 Apple Secrets；本机无 macOS |
| 10 | 真实模型 API 调用（探针/调用/Token 限额/自动拆解/双模型赛马真实调用） | BLOCKED | 无真实 API Key；无密钥路径已测且如实报错 |
| 11 | GitHub Actions 实际运行记录（Windows `desktop-ci.yml`） | 待确认 | 需在 GitHub Actions 页面核对 |
| 12 | LICENSE、奶蛙素材授权、署名/appId、Git 历史重写、`v1.10.0` 标签 | OPEN（待用户确认） | 见 `docs/OPEN_SOURCE_CHECKLIST.md` |

---

## 十一、2026-12-28 文档最后同步状态（优先于上文旧条目）

> 基于 `main` @ `21d2ff8`（PR #1–#16、#18–#25、#27–#30、#33、#35–#47 已合入；v1.13.0 准备中）。上文"api_contract_check 未重跑"等 2026-12-25 口径已被本节取代。

| # | 事项 | 状态 | 说明 |
|---|---|---|---|
| 1 | 单元测试基线 | VERIFIED | 22 套 **944** 项（2026-12-28 v1.13.0 实测，0 失败，含 `executor.test.js` 21/21 与 `agy-direct.test.js` 9/9） |
| 2 | CDP 回归 / 响应式 | VERIFIED | `regression.test.js` **128** / `responsive.test.js` **17**（2026-12-28 实测，34 图 0 破图，开发实例 CDP 19230） |
| 3 | `api_contract_check.js` | VERIFIED | PR #38 修复客户端 RFC6455 帧掩码后 **44/44 全过**（含 ping→pong、resync、周期 heartbeat），不再是未完成项 |
| 4 | Swift 静态自检 | VERIFIED | 30 个 Swift 文件 / 132 个类型 / 0 错误 0 警告 |
| 5 | v1.13.0 版本号切换、打包与覆盖安装 | VERIFIED | CLOSED（v1.13.0 已发布：NSIS + 便携版打包完成，备份后静默覆盖安装并只读核验 `app.asar`/注册表 `1.13.0`、数据 `6/1/9`、面板与奶蛙悬浮窗正常） |
| 6 | iOS 云构建首跑 / 真机 / TestFlight | OPEN / BLOCKED | `ios-build.yml` 未首跑、无 Apple Secrets；本机无 macOS |
| 7 | 真实模型 API 调用与 `agy` 直派额度 delta | BLOCKED | Gemini 加密 Key 配置与 1-token 最小测试路径已实现，其余真实模型调用与 `agy` 登录态额度采样仍待用户密钥/授权验证 |
| 8 | LICENSE、奶蛙素材授权、署名/appId、Git 历史重写 | OPEN（待用户确认） | 见 `docs/OPEN_SOURCE_CHECKLIST.md`；仓库已公开，安全审计报告与漏洞细节不入仓 |

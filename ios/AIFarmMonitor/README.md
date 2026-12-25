# AI Farm Monitor · iOS 原生远程监控端

只读查看办公室 Windows 主机上「AI 调度台」的实时运行状态：农场总览、Agent 成员、任务监控、实时日志、结果与历史、系统健康。
Swift + SwiftUI 原生开发（非网页套壳），数据全部来自 Windows 端只读监控服务 `/api/monitor/*` 与 `/ws/monitor`。

- 最低系统：iOS 16.0
- 开发环境：Xcode 15 或更高（Swift 5，SwiftUI）
- Bundle ID：`com.aifarm.monitor`（可在 `Config/Shared.xcconfig` 修改）
- 第三方依赖：无（仅 Foundation / SwiftUI / Security / UIKit）

---

## 一、目录结构

```
ios/AIFarmMonitor/
├── AIFarmMonitor.xcodeproj/            # Xcode 工程（project.pbxproj 由脚本生成）
│   ├── project.pbxproj
│   ├── project.xcworkspace/
│   └── xcshareddata/xcschemes/AIFarmMonitor.xcscheme
├── AIFarmMonitor/
│   ├── AIFarmMonitorApp.swift          # 应用入口（前台恢复 / 后台断开）
│   ├── App/
│   │   ├── FarmStore.swift             # 全局状态：配置、REST、WebSocket 事件合并、日志缓冲
│   │   ├── RootView.swift              # 根视图 + 6 页自定义底部导航
│   │   ├── Theme.swift                 # 浅色 / 深色语义色（奶蛙品牌色）
│   │   └── Components.swift            # 卡片、药丸、统计磁贴、奶蛙形象、进度条、横幅
│   ├── Models/Models.swift             # 与 Windows API 一一对应的 Codable 模型
│   ├── Services/
│   │   ├── ServerConfig.swift          # 地址校验 + 旧令牌迁移 Keychain + 本地/局域网判断 + 外部链接校验
│   │   ├── APIClient.swift             # URLSession 只读 GET 客户端 + 中文错误翻译
│   │   ├── WebSocketClient.swift       # wss 连接、指数退避重连、心跳与 45s 看门狗
│   │   └── Formatters.swift            # 时间 / 时长 / 容量 / 状态文案与颜色
│   ├── Views/
│   │   ├── OverviewView.swift          # ① 农场总览
│   │   ├── AgentsView.swift            # ② Agent 成员 + 详情（含 ElapsedText）
│   │   ├── TasksView.swift             # ③ 任务监控（列表、筛选、搜索、排序）
│   │   ├── TaskDetailView.swift        #    任务详情（目标、阶段、交接链、结果、文件、日志）
│   │   ├── LogsView.swift              # ④ 实时日志（游标分页 + 增量追加）
│   │   ├── ResultsView.swift           # ⑤ 结果与历史（报告预览、历史时间线）
│   │   ├── FilePreviewView.swift       #    只读文件预览
│   │   ├── SystemView.swift            # ⑥ 系统健康（四态诊断、资源、Tailscale、心跳）
│   │   └── SettingsView.swift          # 设置 / 首次引导 / 证书安装说明
│   └── Resources/
│       ├── Info.plist
│       └── Assets.xcassets/            # AppIcon、LaunchLogo、AccentColor、6 头像、9 状态奶蛙
├── Config/
│   ├── Shared.xcconfig                 # Bundle ID、版本、部署目标等
│   ├── Debug.xcconfig
│   └── Release.xcconfig
├── ExportOptions-development.plist     # 导出开发签名 IPA 模板
└── ExportOptions-ad-hoc.plist          # 导出 Ad Hoc IPA 模板
```

辅助脚本（`ios/tools/`，Windows / Mac 均可运行，需 Node.js；生成资源需 Python + Pillow）：

| 脚本 | 作用 |
| --- | --- |
| `gen-xcodeproj.js` | 扫描 Swift 源文件与资源，重新生成 `project.pbxproj`、workspace、scheme（增删文件后运行） |
| `build_assets.py` | 从 `ai_dispatch/assets/naiwa` 生成 `Assets.xcassets`（图标去 alpha、头像、状态奶蛙） |
| `check_swift.js` | 静态自检：括号配对、缺少 return、资源名、pbxproj 引用完整性 |
| `api_contract_check.js` | 用真实 Windows 监控服务校验 iOS 模型所需字段（接口契约测试） |

---

## 二、在 Mac 上编译、签名、安装到 iPhone

### 1. 准备

1. Mac 安装 Xcode 15+（App Store 或 developer.apple.com），首次启动同意协议并安装 iOS 平台组件。
2. iPhone 用数据线连接 Mac；iPhone 上打开「设置 → 隐私与安全性 → 开发者模式」（iOS 16+）。
3. 把整个 `ios/AIFarmMonitor` 目录拷到 Mac（AirDrop、iCloud、Git 均可）。

### 2. 打开工程并配置签名

1. 双击 `AIFarmMonitor.xcodeproj`。
2. 左侧选中工程 `AIFarmMonitor` → TARGET `AIFarmMonitor` → **Signing & Capabilities**：
   - 勾选 **Automatically manage signing**；
   - **Team** 选择你的 Apple ID（Personal Team 即可，免费账号有效期 7 天；付费开发者账号 1 年）；
   - 若提示 Bundle ID 冲突，把 `Config/Shared.xcconfig` 里的 `PRODUCT_BUNDLE_IDENTIFIER` 改成唯一值（如 `com.yourname.aifarm.monitor`），或直接在 Signing 界面修改。
   - 也可以在 `Config/Shared.xcconfig` 中取消注释 `DEVELOPMENT_TEAM = XXXXXXXXXX` 填入 10 位 Team ID。
3. 顶部运行目标选择你的 iPhone（不是模拟器），点击 **Run（⌘R）**。
4. 首次安装后 iPhone 会提示「不受信任的开发者」：进入「设置 → 通用 → VPN 与设备管理 → 开发者 App」，信任你的 Apple ID。

> 模拟器也能运行 UI，但模拟器无法验证 Tailscale 内网连通性与证书信任，请以真机为准。

### 3. 配置服务器地址与访问令牌

1. 在 Windows 主机上获取访问令牌（在 `ai_dispatch` 项目目录执行）：
   ```bat
   node src/monitor/server.js --print-token
   ```
   或直接查看 `%APPDATA%\AI 调度台\monitor\config.json` 中的 `token` 字段（48 位十六进制）。
2. 确认 Windows 端监控服务已启动（见项目根目录 `docs/17_远程监控服务与iOS端说明.md` 或 `start-monitor.bat`）。
3. iPhone 连接网络：
   - **远程访问**：iPhone 安装 Tailscale 并登录与 Windows 相同的账号（Windows 的 Tailscale IP 为 `<TAILSCALE_IP>`）；
   - **同一局域网**：可直接用局域网 IP（如 `<LAN_IP>`）。
4. 首次打开 App 会进入引导页：
   - 服务器地址：`https://<TAILSCALE_IP>:8443`（或 `https://<LAN_IP>:8443`）；
   - 访问令牌：粘贴 48 位令牌；
   - 点击「测试连接（不保存）」→ 应显示「连接成功：主机 <HOSTNAME>，农场状态…」；
   - 点击「保存并连接」。

### 4. 安装并信任服务器证书（首次必须）

监控服务默认使用自签名 HTTPS 证书（含 IP SAN：`127.0.0.1`、`<TAILSCALE_IP>`、`<LAN_IP>`、`localhost`、`<HOSTNAME>`）。

1. 把 `%APPDATA%\AI 调度台\monitor\certs\server.cer` 传到 iPhone（AirDrop、微信文件传输助手、iCloud 均可）。
2. iPhone 上点开 `server.cer` → 「设置 → 通用 → VPN 与设备管理」→ 安装描述文件（需要输入锁屏密码）。
3. 「设置 → 通用 → 关于本机 → **证书信任设置**」→ 为「AI 调度台监控服务」打开**完全信任**。
4. 回到 App 重新连接。若证书不受信任，App 会提示「服务器证书未受信任…」而不会绕过校验。

> 如果 Windows 主机的 IP 变了，需要在 Windows 上重新生成证书：`node scripts/monitor-cert.js --force`，然后重新把新的 `server.cer` 传到 iPhone 安装并信任。

### 5. 验证

- 总览页应显示农场状态、6 位成员、任务统计、Windows 主机在线、最近数据更新时间；右上角显示「实时连接」。
- 在 Windows 端打开「AI 调度台」后，总览的调度服务应变为「运行中」，数据时间持续刷新。
- 在 Windows 端切换任务状态 / 派发任务，iOS 端成员、任务、日志页应在 1 秒左右自动更新（WebSocket 推送）。
- 关闭 Windows 端 AI 调度台 → 总览显示「调度服务已停止」；关闭监控服务或断开 Tailscale → 顶部提示连接中断并自动重连，重连成功后自动下发全量快照。

---

## 三、生成 IPA（可选）

### 方式 A：Xcode 图形界面（推荐）

1. 顶部运行目标选择 **Any iOS Device (arm64)**。
2. 菜单 **Product → Archive**，等待归档完成，Organizer 自动打开。
3. 选择归档 → **Distribute App**：
   - **Development**：导出到已注册的开发设备（需连接过该 Mac 或已登记 UDID）；
   - **Ad Hoc**：导出给已登记 UDID 的设备安装；
   - **App Store Connect**：上架 / TestFlight（需要付费开发者账号；`Info.plist` 已移除 `NSAllowsArbitraryLoads`，仅保留 `NSAllowsLocalNetworking`，默认强制 HTTPS/WSS）。
4. 导出得到 `AIFarmMonitor.ipa`，用 Apple Configurator / Xcode Devices / 爱思助手等安装到 iPhone。

### 方式 B：命令行

```bash
cd ios/AIFarmMonitor
# 1) 归档（把 TEAM_ID 换成你的 10 位 Team ID）
xcodebuild -project AIFarmMonitor.xcodeproj -scheme AIFarmMonitor -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/AIFarmMonitor.xcarchive \
  DEVELOPMENT_TEAM=TEAM_ID CODE_SIGN_STYLE=Automatic archive

# 2) 导出 IPA（二选一）
xcodebuild -exportArchive -archivePath build/AIFarmMonitor.xcarchive \
  -exportPath build/ipa -exportOptionsPlist ExportOptions-development.plist \
  DEVELOPMENT_TEAM=TEAM_ID

xcodebuild -exportArchive -archivePath build/AIFarmMonitor.xcarchive \
  -exportPath build/ipa-adhoc -exportOptionsPlist ExportOptions-ad-hoc.plist \
  DEVELOPMENT_TEAM=TEAM_ID
```

`ExportOptions-*.plist` 中的 `teamID` 为占位值 `YOURTEAMID`，导出前改成你的 Team ID；`provisioningProfiles` 如使用自动签名可删除整个字典，由 Xcode 自动匹配。

---

## 四、Debug / Release 配置

| 配置 | 文件 | 关键设置 |
| --- | --- | --- |
| Debug | `Config/Debug.xcconfig` | `-Onone`、`DEBUG` 编译条件、仅当前架构、dwarf 调试信息 |
| Release | `Config/Release.xcconfig` | `-O` + wholemodule、`dwarf-with-dsym`、`VALIDATE_PRODUCT=YES` |
| 共享 | `Config/Shared.xcconfig` | Bundle ID、版本 1.0.0(1)、iOS 16.0、Swift 5、AppIcon / AccentColor、Info.plist 路径 |

---

## 五、功能与实现要点

### 6 个页面

| 页面 | 内容 |
| --- | --- |
| 农场总览 | 农场状态（正常 / 部分异常 / 数据未更新 / 调度服务已停止）、Agent 在线数、执行中 / 排队中 / 待确认 / 今日完成 / 失败任务、Windows 主机在线与 Tailscale IP、调度服务心跳、成员速览 |
| Agent 成员 | 6 位成员（ChatGPT、WorkBuddy、Gemini、Antigravity、豆包、Meta Muse）各自奶蛙头像；状态（在线 / 执行中 / 等待授权 / 异常 / 未连接）、当前任务、最近心跳、最近完成任务、最近错误；详情页含能力标签、接入信息、心跳适用性说明 |
| 任务监控 | 状态筛选（等待执行 / 排队中 / 执行中 / 待人工确认 / 已完成 / 失败）、成员筛选、搜索、排序；详情含目标、要求、阶段进度、负责成员、时间、最终结果、多 Agent 交接链、任务日志、相关文件只读预览 |
| 实时日志 | 事件流 + 运行日志合并去重；按成员 / 级别 / 任务编号筛选；倒序首屏 + `before` 游标加载更早 + WebSocket 增量插入顶部；不一次性加载全部 |
| 结果与历史 | 已完成 / 失败任务结果、审核状态、输出摘要、结果文件预览（只读）；历史事件按类型 / 成员筛选、分页加载 |
| 系统健康 | 四态诊断（① 主机离线 ② 主机在线但调度服务停止 ③ 服务正常但 Agent 全部离线 ④ 数据更新时间过期）；CPU / 内存 / 磁盘、Tailscale 状态（可获取时）、Agent 心跳、网络接口、数据新鲜度 |

### 实时与重连

- WebSocket 连接 `wss://<host>:8443/ws/monitor`，`Authorization: Bearer <token>`。
- 服务端连接后下发 `hello` + `snapshot`（全量）；之后推送 `overview / agent / task / log / system` 增量事件；每 15s 发 `heartbeat` 与 WS ping，45s 未收到客户端任何帧则以 4001 关闭。
- 客户端每 20s 发 `{"type":"ping","ts":...}`；45s 看门狗超时触发重连；重连采用指数退避 `min(15, 2^(n-1)) + 0~0.6s 抖动`；重连成功由服务端重新下发全量快照，同时客户端补一次 REST。
- 前台优先：进入后台主动断开省电，回到前台立即重连并刷新。
- 数据过期（`stale=true`）时，总览与系统页显示「数据未更新 / 数据已过期」横幅与最后更新时间，不把旧数据当成实时。

### 安全

- 默认只接受 `https://` 地址；「允许明文 HTTP（仅调试）」默认关闭，打开后也仅对 localhost、`.local`、`::1`、RFC1918 私网与 Tailscale CGNAT（`100.64.0.0/10`）等本地/局域网主机放行 `http://`，且总览与系统页会明确标注「HTTP / WS 明文（调试模式）」；公网地址一律拒绝明文。
- 访问令牌存 Keychain（`kSecClassGenericPassword`，service `com.aifarm.monitor`）；旧版保存在 UserDefaults 或旧配置 JSON 中的明文令牌会在首次加载时迁移到 Keychain 并立即清除 UserDefaults 明文；有地址但 Keychain 无令牌时提示重新填写。
- 不实现任何证书绕过（`URLSession` 默认信任评估，依赖系统安装并信任的 `server.cer`）。
- 只调用 GET 接口与 WebSocket 订阅；服务端对非 GET 返回 405，文件预览仅限输出 / 交接 / 待确认目录。
- `Info.plist` 已移除 `NSAllowsArbitraryLoads`，仅保留 `NSAllowsLocalNetworking`；应用默认强制 HTTPS/WSS。
- 后台隐私遮罩：应用不在前台（`scenePhase != .active`）时覆盖隐私遮罩，避免任务切换器快照泄露任务标题与用量。
- 外部链接（如成员网页入口）必须为 HTTPS，且拒绝回环、私网、链路本地、CGNAT、保留与云元数据地址。

---

## 六、常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 「服务器证书未受信任」 | 未安装 `server.cer` 或未在「证书信任设置」开启完全信任；IP 变化后需重新生成并安装证书 |
| 「连接超时 / 无法连接」 | Windows 主机未开机 / 休眠；监控服务未启动；iPhone Tailscale 未连接；Windows 防火墙拦截 8443 端口（Tailscale 接口） |
| 连接成功但总览显示「调度服务已停止 · 数据已过期」 | 监控服务正常，但 Windows 上的「AI 调度台」没有运行；在办公室电脑上重新打开即可 |
| 显示「数据未更新」 | 超过 120 秒没有新的数据变化（调度台空闲或卡住）；系统页会给出四态诊断 |
| 所有 Agent 未连接 | 正常：成员尚未在 Windows 端完成接入配置；成员页会说明各成员的接入方式与心跳适用性 |
| 令牌无效（401） | 令牌复制不完整或已在 Windows 端更换；重新执行 `node src/monitor/server.js --print-token` 获取并填写 |
| 构建报 Bundle ID 冲突 | 修改 `Config/Shared.xcconfig` 中 `PRODUCT_BUNDLE_IDENTIFIER` 为唯一值 |
| 真机提示不受信任的开发者 | 设置 → 通用 → VPN 与设备管理 → 信任你的 Apple ID |

---

## 七、尚未验证的内容（如实说明）

本工程在 Windows 上生成，**没有 Xcode / macOS 环境**，因此以下项目**尚未实际编译与运行验证**：

1. `xcodebuild` 实际编译、链接、归档是否零错误（已做括号配对、return 检查、符号交叉引用、资源名与 pbxproj 引用完整性等静态检查，但无法替代真实编译）；
2. 真机 / 模拟器界面渲染、各机型适配、浅色 / 深色外观、启动画面与 App 图标显示；
3. iPhone 上安装并信任自签名证书后的 HTTPS / WSS 真实连通；
4. iPhone 端 Tailscale 组网访问 `<TAILSCALE_IP>:8443`；
5. 断网 / 切后台 / 杀进程后的重连表现与长时前台稳定性；
6. APNs 远程推送（本期未实现，属后续增强）；
7. PR #12 的 ATS 收紧、旧令牌迁移 Keychain、后台隐私遮罩与外部链接校验在真机上的表现（仅通过 `check_swift.js` 静态检查，0 错误 0 警告）。

Windows 端监控服务（HTTPS API、WebSocket、鉴权、只读、过期判定、重连快照）已在真实数据与真实 Tailscale IP 上通过自动化测试与冒烟测试。

---

## 八、没有 Mac？用 GitHub Actions 云构建出 IPA

不需要本机 Xcode：工程已内置 CI 工作流（`.github/workflows/ios-build.yml`，macOS 云机器 + Xcode 编译）。
在仓库的 Actions 页面手动触发工作流（或 push `ios/**`）后即可下载 IPA：

- 路线 A（免费 Apple ID）：下载 **unsigned IPA** → Windows 上用 Sideloadly 个人签安装（7 天重签）
- 路线 B（付费开发者账号）：配置 4 个 Secrets → 云端直接出 **Ad Hoc 签名 IPA**（1 年有效）

完整步骤见 `CI.md`（含 Windows OpenSSL 制作 p12、iPhone UDID 获取、爱思助手/Sideloadly 安装、排错表）。

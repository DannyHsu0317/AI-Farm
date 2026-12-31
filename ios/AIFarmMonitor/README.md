# AI Farm Monitor · iOS 原生云端遥控与画面监测端

Swift + SwiftUI 原生开发（非网页套壳），**纯云端 HTTPS 架构**，默认直连云端队列服务 `https://farm.dannyhsu.top`。
支持云端任务流浏览与筛选、手机派任务、待审批任务批准/拒绝、Watchdog 告警确认、执行器画面监测（最新截图 + 最近 20 张历史时间轴）、前台本地告警通知与灵动岛 Live Activity 占位。

- 最低系统：iOS 16.0
- 开发环境：Xcode 15 或更高（Swift 5，SwiftUI）
- Bundle ID：`com.aifarm.monitor`（可在 `Config/Shared.xcconfig` 修改）
- 第三方依赖：无（仅 Foundation / SwiftUI / Security / UIKit / UserNotifications / 可选 ActivityKit & WidgetKit）
- 安全传输：**强制 HTTPS**（依赖系统 CA 校验 Let's Encrypt 等公开证书，零本地网络例外、无需安装自定义证书、无需 Tailscale）；Bearer 令牌仅存系统 Keychain。

---

## 一、目录结构

```
ios/AIFarmMonitor/
├── AIFarmMonitor.xcodeproj/            # Xcode 工程（project.pbxproj 由脚本生成）
│   ├── project.pbxproj
│   ├── project.xcworkspace/
│   └── xcshareddata/xcschemes/AIFarmMonitor.xcscheme
├── AIFarmMonitor/
│   ├── AIFarmMonitorApp.swift          # 应用入口（前台刷新 / 后台暂停与隐私遮罩 / 深链）
│   ├── App/
│   │   ├── FarmStore.swift             # 全局云端状态：HTTPS 配置、任务流、审批、告警、画面与通知
│   │   ├── RootView.swift              # 根视图 + 3 标签自定义底部导航（遥控台 / 画面 / 设置）
│   │   ├── Theme.swift                 # 浅色 / 深色语义色（奶蛙品牌色）
│   │   └── Components.swift            # 卡片、药丸、统计磁贴、奶蛙形象、横幅
│   ├── Models/
│   │   ├── CloudConsoleModels.swift    # 云端队列、健康、审批、Watchdog 告警、ErrorBody 模型
│   │   ├── ScreenMonitorModels.swift   # 画面监测列表与单帧元数据模型
│   │   └── FarmLiveActivityAttributes.swift # 灵动岛 Live Activity 数据模型
│   ├── Services/
│   │   ├── APIError.swift              # 云端 HTTPS 错误定义与中文诊断翻译
│   │   ├── CloudConsoleClient.swift    # actor 并发安全的 HTTPS + Bearer 云端 API 客户端
│   │   ├── ServerConfig.swift          # 云端配置（默认 https://farm.dannyhsu.top）+ Keychain 令牌 + 严控 HTTPS
│   │   ├── Formatters.swift            # 时间 / 时长 / 容量 / 状态文案与颜色
│   │   ├── LocalAlertNotifier.swift    # 前台轮询本地告警通知占位
│   │   └── LiveActivityManager.swift   # 灵动岛生命周期管理
│   ├── Views/
│   │   ├── ConsoleView.swift           # ① 遥控台（执行器、待审批、Watchdog 告警、任务流）
│   │   ├── CloudTaskDetailView.swift   #    云端任务详情、审批、结果复制与画面入口
│   │   ├── CreateTaskSheet.swift       #    手机派发云端任务表单
│   │   ├── ScreenMonitorView.swift     # ② 画面监测（最新截图、20 张历史滑动与大图预览）
│   │   ├── SettingsView.swift          # ③ 设置 / 首次云端引导页（默认预填 https://farm.dannyhsu.top）
│   │   └── FarmLiveActivityWidget.swift # 灵动岛视图与设置开关卡片
│   └── Resources/
│       ├── Info.plist                  # 标准严格 ATS（无 NSAllowsLocalNetworking、无本地网络权限）
│       └── Assets.xcassets/            # AppIcon、LaunchLogo、AccentColor、头像、状态奶蛙
├── Config/
│   ├── Shared.xcconfig                 # Bundle ID、版本、部署目标等
│   ├── Debug.xcconfig
│   └── Release.xcconfig
├── ExportOptions-development.plist     # 导出开发签名 IPA 模板
└── ExportOptions-ad-hoc.plist          # 导出 Ad Hoc IPA 模板
```

辅助脚本（`ios/tools/`，Windows / Mac 均可运行，需 Node.js）：

| 脚本 | 作用 |
| --- | --- |
| `gen-xcodeproj.js` | 扫描 Swift 源文件与资源，重新生成 `project.pbxproj`、workspace、scheme（增删文件后必须运行） |
| `build_assets.py` | 从 `ai_dispatch/assets/naiwa` 生成 `Assets.xcassets`（图标去 alpha、头像、状态奶蛙） |
| `check_swift.js` | 静态自检：括号配对、缺少 return、资源名、pbxproj 引用完整性与 G1–G5 类型级编译审计 |
| `api_contract_check.js` | 用隔离临时云端队列服务逐字段校验 iOS Codable 模型与 Info.plist 严格 ATS 契约 |

---

## 二、首次连接云端服务

1. 打开 App 进入引导页（或前往「设置」标签页）：
   - 云端服务器地址默认已预填为 **`https://farm.dannyhsu.top`**（如自托管部署可替换为自己的 HTTPS 域名）；
   - 云端访问令牌：粘贴管理员或成员 Bearer 令牌（保存在 iOS Keychain，绝不落盘明文）；
   - 选择默认派发工作区（`engineering` / `accounting` / `shared`）。
2. 点击「测试 HTTPS 连接（不保存）」验证 `/healthz` 连通性与身份角色；
3. 点击「保存并连接云端」，自动进入遥控台同步任务、审批、告警与执行器画面。

> **说明**：云端服务使用公开受信任的 HTTPS 证书（如 Caddy + Let's Encrypt），**iPhone 无需安装任何描述文件、无需配置证书信任、无需开启 VPN / 局域网组网**。

---

## 三、没有 Mac？用 GitHub Actions 云构建出 IPA

工程已内置 CI 工作流（`.github/workflows/ios-build.yml`，`macos-latest` + Xcode）：

- **路线 A（免费 Apple ID）**：在 GitHub Actions 下载 `AIFarmMonitor-unsigned-ipa` → Windows 上用 Sideloadly / 爱思助手使用个人 Apple ID 重签安装（7 天重签）。**注意：unsigned IPA 未经签名，无法直接安装到真机。**
- **路线 B（付费开发者账号）**：配置 `APPLE_P12_BASE64`、`APPLE_P12_PASSWORD`、`APPLE_PROFILE_BASE64`、`APPLE_TEAM_ID` 四个 Secrets → 云端直接产出 Ad Hoc 签名 IPA（1 年有效）。

完整步骤与排错表见 `CI.md`。

---

## 四、安全特性

- **严格 HTTPS / ATS**：`Info.plist` 不配置任何 ATS 放宽例外（移除 `NSAllowsLocalNetworking` 与 `NSLocalNetworkUsageDescription`），`ServerConfig.swift` 拒绝所有明文 `http://`、userinfo 与 `#` 片段，不绕过系统 TLS 证书校验。
- **Keychain 令牌存储**：云端 Bearer 令牌以 `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` 存入系统 Keychain，仅经 `Authorization: Bearer` 请求头传递，不写入 UserDefaults 或日志；升级启动时自动清除历史遗留的旧本地存储键。
- **无缓存截图浏览**：`CloudConsoleClient` 使用 `URLSessionConfiguration.ephemeral` + `Cache-Control: no-store`，严格校验 JPEG 魔数与大小上限，不落盘相册或缓存目录。
- **后台隐私遮罩**：应用进入非活跃状态（`scenePhase != .active`）自动覆盖隐私遮罩，避免系统任务切换器快照泄露任务内容。

---

## 五、已知限制（如实说明）

1. **真机签名与实机测试**：GitHub Actions 在未配置 Apple Secrets 时仅验证 `xcodebuild archive` 编译通过并产出 unsigned IPA；真机安装、界面渲染、Keychain 与灵动岛实机表现需签名后在真机验证。
2. **远程推送（APNs）**：当前仅支持前台 30 秒轮询的本地系统通知占位；后台远程推送需付费 Apple 开发者账号与 APNs 服务端推送中转，尚未接入。
3. **灵动岛交互限制**：Apple 系统限制灵动岛上不可直接执行审批操作，点击灵动岛会通过 `aifarm://console/confirm` 深链跳回遥控台待审批列表；真机运行灵动岛需另配 Widget Extension Target 并签名。

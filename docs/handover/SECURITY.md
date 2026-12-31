# SECURITY · 安全说明

> 交接文件 · 本文档本身不含任何真实密钥/令牌/密码/私钥/内网地址
> 所有涉密位置只描述"在哪里、怎么管理"，不描述"值是什么"

## 一、密钥存储位置（全部在仓库之外）

| 密钥 | 位置 | 形态 |
| --- | --- | --- |
| 云端队列访问令牌（桌面端） | `%APPDATA%\AI 调度台\cloud-panel.json` | 经 Electron `safeStorage` 加密（mode 0600），禁止明文落盘 |
| 云端服务令牌（VPS） | `/etc/ai-farm/ai-farm.env` | `root:aifarm 640`，按成员签发 `AI_FARM_MEMBER_TOKENS` |
| iOS 云端访问令牌 | iPhone Keychain（service `com.aifarm.monitor`，account `cloud-console-token`） | 仅存 Keychain，启动时自动清理历史遗留本地监控配置 |
| 模型 API Key | 环境变量或 `safeStorage` 加密文件（`provider-panel-secrets.json` / `executor-gemini.json`） | 绝不以明文入库或回传渲染层 |
| GitHub Actions 签名材料 | 仓库 Secrets（见 §八） | GitHub 加密存储 |

**成员配置的 `env` / `apiKeyEnv` 字段是环境变量名（如 ZHIPUAI_API_KEY），不是密钥本身。**
`config.js` 的导出断言（looksLikeSecret / stripUrlCredentials）会在导出时清洗误填的密钥并写 warnings。

## 二、本地用户数据目录

- 安装版：`%APPDATA%\AI 调度台\`（data / logs / backups / projects / cloud-panel.json）
- 开发版：`%APPDATA%\AI 调度台-开发\`（与安装版隔离，测试专用）
- iOS 沙盒：仅保存 `CloudServerConfig`（UserDefaults）与 Keychain 云端令牌
- **这些目录永远不进 git、不进归档 zip、不进安装包。**

## 三、Git 忽略规则（仓库根 `.gitignore`）

```
dist/  generated-images/  searched-images/  screenshots/
*.zip  *.exe  *.blockmap
node_modules/
*.log
*.p12  *.mobileprovision  *.cer  *.key
p12_base64.txt  profile_base64.txt
.DS_Store  Thumbs.db
```

再加一道人工防线：提交/发布前对 staged 文件 grep 真实令牌与 `BEGIN.*PRIVATE KEY`（本机已执行过，结果为空）。

## 四、API 认证方式（云端队列服务）

- HTTP：`Authorization: Bearer <token>`（按成员签发，禁止 URL query `?token=` / `?access_token=`）
- 比较使用 SHA-256 + 常量时间比较（`timingSafeEqual`），防时序侧信道
- 单 IP 令牌桶限流与鉴权失败限流 → `429 Too Many Requests`
- 审计日志脱敏，不记录令牌、任务全文或截图内容

## 五、iOS 纯云端 HTTPS 安全边界

- 桌面本地只读监控通道、本地 HTTP 调试开关与自定义证书安装流程已全仓移除。
- `Info.plist` 不配置任何 ATS 放宽项（已移除 `NSAllowsLocalNetworking` 与 `NSLocalNetworkUsageDescription`），应用强制系统 CA 校验公开 HTTPS 证书（默认指向 `https://farm.dannyhsu.top`）。
- `ServerConfig.swift` 拒绝任何明文 `http://`、空白/控制字符、userinfo 与 `#` 片段；外部链接经 `validateExternalWebURL` 拒绝回环/私网/链路本地/CGNAT/保留/元数据地址。
- `CloudConsoleClient.swift` 使用 `URLSessionConfiguration.ephemeral` + `Cache-Control: no-store`，不缓存响应与截图；应用非活跃时覆盖隐私遮罩。

## 六、Windows 权限校验

- 文件写：`bridge.assertWritable` 只放行项目 `02_输出_可写`（以项目 baseDir 为基准解析，
  拒绝原件目录与 `..` 穿越；安装版场景以 baseDir 为基准——有专项测试）。
- 多项目隔离（PR #10）：`project.assertProjectWritable` 拒绝归档项目的全部写操作（任务创建/更新/删除/拆解/转交/重试/重开/汇总/交接/派发/导入结果/审核/写文件等）；项目级 `disabledMembers` 在创建/改派/转交/派发/调度中心强制校验；运行态、成员统计、历史事件与 workflow 台账按当前项目隔离。
- 任务状态机：`task:update / handoff:mark / member:dispatch` 服务端强制
  `canTransition` + `dependenciesReady`，非法补丁键被白名单丢弃。
- 权限范围：`PERMISSION_SCOPE`（READ/ANALYZE/EXECUTE/APPROVE）由成员 permission 推导，
  `hasScope` 供服务端检查；模型调用、工具审批写审计日志（history + model-usage.json）。
- 云端队列面板令牌（PR #9）：管理员/执行器令牌分开保存，经 Electron `safeStorage` 加密后写入 `userData/cloud-panel.json`（mode 0600）；`safeStorage` 不可用时拒绝明文落盘；令牌不出现在 IPC 返回值或日志中，执行器子进程仅经环境变量接收令牌。
- 双模型赛马（PR #11）：`models:race` 仅允许最多 2 个候选并做工作区访问校验；赛马结果并排展示但系统绝不自动选胜，只有人工调用 `task:raceSelect` 才写入结果与台账；批注退回（`task:annotateReturn`）校验任务状态与归档只读。
- 渲染层：`preload.js` 白名单桥，禁止 nodeIntegration 泄漏。

## 七、云端网络边界（取代早期私有组网方案）

- 云端队列服务仅监听 VPS 回环地址 `127.0.0.1:8787`，由 Caddy 终结公开 HTTPS（Let's Encrypt 自动证书），不暴露未加密 HTTP 端口。
- 桌面执行器采用**出站 HTTPS 轮询**主动连云端，Windows 电脑无需开放入站端口、无需安装私有组网客户端、无需自签名证书。
- iOS 与桌面端均经标准 CA 证书验证 + 按成员签发 Bearer 令牌访问；网络中断或服务离线时如实提示，绝不伪装在线。

## 八、GitHub Actions Secrets 使用方式

- Secrets 只在 `ios-build.yml` 中使用，名称：`APPLE_P12_BASE64 / APPLE_P12_PASSWORD /
  APPLE_PROFILE_BASE64 / APPLE_TEAM_ID`。
- 未配置时工作流自动退化为 unsigned 构建（不会失败）。
- Secrets 仅用于 CI 签名，**不会**下发到 IPA 内或日志；工作流不打印任何 Secret 值。
- p12 的制作方法（本机 OpenSSL 命令）见 `ios/AIFarmMonitor/CI.md`，私钥文件留在本机不上传。

## 九、公开仓库安全注意事项（v1.9.0 干净发行版已处理）

> 以下为原始开发阶段列出的检查项；在 v1.9.0 独立发行版本中，工作区文本已全部脱敏，旧历史只保留在原始开发仓库，发行仓库使用全新 Git 历史。当前剩余确认项见 §十与根 `docs/OPEN_SOURCE_CHECKLIST.md`。

1. **文档脱敏**：公开仓库文档一律使用 `<SERVER_IP>` / `<YOUR_DOMAIN>` / `<HOSTNAME>` / `<USER>` 占位符，不含真实服务器 IP、内网地址或个人凭据。
2. **配置复审**：`config/members.default.json` 与 `config/models.default.json` 只含示例配置和环境变量名，无真实密钥或 url/model/env 私密值；`backup/*.json`、`legacy/*` 未进入发行版本。
3. **历史提交**：发行仓库仅含脱敏后的单一初始提交；原始开发仓库（旧历史）保留在独立目录，不得推送到发行仓库。
4. **CI 工作流**：`.github/workflows/ios-build.yml` 与 `desktop-ci.yml` 不含任何 Secret 值。
5. **License 与署名**：奶蛙素材（`assets/naiwa`）与 `package.json` 的 author/appId 字段保留待所有者确认。
6. **安全出口**：不要把苹果账号相关文件（`.cer`/`.p12`/`.mobileprovision`）提交进仓库（`.gitignore` 已排除）。

---

## 十、v1.9.0 安全更新与公开后状态（2026-12-22 起，更新至 2026-12-25）

### 已执行的清理
- `.gitignore` 已包含：`dist/ build/ out/ generated-images/ searched-images/ screenshots/ *.zip *.exe *.blockmap *.msi *.dmg *.ipa *.app`、`node_modules/`、`*.log`、`logs/**/*.log`、`data/ backups/ certs/`、`*.local`、`*.local.json`、`.env` / `.env.*`（允许 `.env.example`）、`*.p12 *.mobileprovision *.cer *.crt *.pem *.key *.pfx *.p8 *.jks *.keystore *.ppk id_rsa* *.token *.secret`、`p12_base64.txt`、`profile_base64.txt`、`*.miora`、`.workbuddy/`。
- 已取消 Git 跟踪（本机文件保留）：`.workbuddy/memory/*`（个人助手记忆）；已移除旧运行数据 `ai_dispatch/agents.json`、`ai_dispatch/projects.json`；`修改 ai_dispatch 界面与主窗口折叠功能.miora` 取消跟踪。
- 历史敏感占位符已完成全仓脱敏，且桌面本地只读监控与私网直连代码已于 2026-12-29 彻底下线移除。
- `main.js` 已移除从程序根目录复制旧 `agents.json/projects.json` 到用户目录的迁移逻辑，只保留 userData 旧版迁移与 `config/` 默认初始化。
- 加密令牌与本地配置只存在于 `%APPDATA%\AI 调度台(-开发)\` 等用户目录，不在仓库内；Provider 配置只保存环境变量名并通过 `validateProvider` 拒绝疑似密钥值；成员调用受月度/单次 Token 限制。
- `scripts/ai-bootstrap.js` 不写入任何密钥值字段。

### 仍需人工确认 / 已公开后的持续事项
1. **README/署名/标识**：`ai_dispatch/package.json` 保留现有 `author` 与 `appId`（含原组织标识）字段，未擅自修改；是否中性化待所有者确认。
2. **LICENSE、奶蛙素材 `assets/naiwa` 公开授权或替换**：均未确定，见 `docs/OPEN_SOURCE_CHECKLIST.md`。
3. **真实密钥**：本机无任何模型 API Key / Apple Secrets；任何人不得把真实密钥填入仓库文件。
4. **公开状态**：仓库已公开于 GitHub（`DannyHsu0317/AI-Farm`）；未经所有者明确确认，不得更改仓库可见性、不得泄露运行凭据或内部资料。
5. **发行仓库与旧仓库隔离**：本发行仓库使用全新 Git 历史，从脱敏后的 v1.9.0 初始提交起步；原始开发仓库（含旧历史）保留在独立目录，不得把旧历史推送到发行仓库。

### PR #10–#16 安全相关增量（2026-12-24/25）
- **PR #10 多项目隔离**：归档项目只读（`assertProjectWritable`）；项目级 `disabledMembers` 在创建/改派/转交/派发/调度中心强制校验；历史事件与 workflow 台账按当前项目隔离。
- **PR #11 赛马与批注**：`models:race` 候选上限 2 个并校验工作区访问；系统不自动选胜，须人工 `task:raceSelect` 写入；批注退回校验任务状态与归档只读。
- **PR #12 iOS 安全**：移除 `NSAllowsArbitraryLoads`（仅保留 `NSAllowsLocalNetworking`）、旧明文令牌迁移 Keychain 并清除 UserDefaults、限制调试 HTTP 仅本地/局域网/`100.64.0.0/10` 主机、外部链接 HTTPS/私网拦截（`validateExternalWebURL`）、后台隐私遮罩。
- **PR #14 依赖**：`electron` 44.13.3、`electron-builder` ^26.18.0；2026-12-25 已重新打包、覆盖安装并启动验证通过。
- **PR #16 打包版执行器运行时**：`extraResources` 将 `src/executor`、`src/core`、`src/paths.js`、`config/models.default.json` 解压到 `resources/executor-runtime/`；打包版（`appDir` 为 `app.asar` 文件）改从真实目录启动执行器，启动前校验运行目录与入口，失败或 `spawn ENOENT` 直接标 `crashed` 且错误脱敏、不自动重启；子进程触发 `spawn` 事件后才由 `starting` 置为 `running`，避免假报运行中。

## 十一、已知边界说明

- **URL 校验与 DNS Rebinding**：`ai_dispatch/src/core/net-guard.js` 基于 URL 字面量、FQDN 尾点归一化、字面量私网/回环/链路本地/NAT64/云元数据 IP 与常见保留域名进行校验，不防御运行时 DNS rebinding；若接入不受信任的自定义域名，需在操作系统防火墙或网络出口层施加额外隔离。
- **CLI 子进程最小环境**：`src/core/members.js` `buildCliEnv()` 仅透传系统运行必需变量与 CLI 代理/认证变量（`HTTP(S)_PROXY`、`NO_PROXY`、`SSL_CERT_FILE`、`NODE_EXTRA_CA_CERTS`、`WORKBUDDY_API_KEY`、`CODEBUDDY_API_KEY`、`XDG_*`），隔离 `AI_FARM_*` 与其它无关密钥变量。

# SECURITY · 安全说明

> 交接文件 · 本文档本身不含任何真实密钥/令牌/密码/私钥/内网地址
> 所有涉密位置只描述"在哪里、怎么管理"，不描述"值是什么"

## 一、密钥存储位置（全部在仓库之外）

| 密钥 | 位置 | 形态 |
| --- | --- | --- |
| 监控服务访问令牌 | `%APPDATA%\AI 调度台\monitor\config.json` 的 `token` 字段 | 48 位 hex，首次启动自动生成 |
| 监控 TLS 证书/私钥 | `%APPDATA%\AI 调度台\monitor\certs\`（server.crt / server.key / server.cer） | 自签名，SAN 含本机地址 |
| iOS 令牌 | iPhone Keychain（service `com.aifarm.monitor`） | Keychain 项；旧版 UserDefaults/配置 JSON 中的明文令牌首次加载时迁移到 Keychain 并立即清除明文（PR #12） |
| 模型 API Key | **不存在任何文件里**——配置只存环境变量名（`apiKeyEnv`/成员 `env`），运行时读 `process.env` | 环境变量 |
| GitHub Actions 签名材料 | 仓库 Secrets（见 §六） | GitHub 加密存储 |

**成员配置的 `env` / `apiKeyEnv` 字段是环境变量名（如 ZHIPUAI_API_KEY），不是密钥本身。**
`config.js` 的导出断言（looksLikeSecret / stripUrlCredentials）会在导出时清洗误填的密钥并写 warnings。

## 二、本地用户数据目录

- 安装版：`%APPDATA%\AI 调度台\`（data / logs / backups / projects / monitor）
- 开发版：`%APPDATA%\AI 调度台-开发\`（与安装版隔离，测试专用）
- iOS 沙盒：App 自身 Documents（只存 ServerConfig + Keychain 令牌）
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

## 四、API 认证方式（监控服务）

- HTTP：`Authorization: Bearer <token>`（也接受 `X-Monitor-Token` 头或 `?token=` 查询参数）
- 比较使用 SHA-256 + 常量时间比较（`tokenEquals`），防时序侧信道
- 单 IP 60 秒内 20 次鉴权失败 → 429 限流
- 访问日志 `monitor/access.log` 记录 ip/method/path/status/ua，**token 值与查询串中的 token 被清洗**
- WebSocket：升级请求时用同一套鉴权；失败同样计限流

## 五、iOS 只读限制

- iOS 端没有任务创建/派发/停止/控制成员/执行脚本/写文件/发邮件/提交表单/修改设置的任何入口。
- 真正防线在服务端：监控服务只注册 GET 路由（其余方法 405）+ 文件预览白名单
  （仅项目 02_输出_可写 / 03_交接记录 / 04_待确认，realpath 校验拒绝穿越与符号链接逃逸）。
- iOS 端不实现任何证书绕过；HTTPS 依赖系统信任的 server.cer。
- PR #12（2026-12-24）：`Info.plist` 移除 `NSAllowsArbitraryLoads`，仅保留 `NSAllowsLocalNetworking`，应用默认强制 HTTPS/WSS；仅 localhost / `.local` / `::1` / RFC1918 / Tailscale CGNAT 主机在调试开关下允许 HTTP（`isLocalOrLanHost`）；`normalizeBaseURL` 拒绝空白/控制字符、userinfo、fragment；外部链接经 `validateExternalWebURL` 校验，必须 HTTPS 且拒绝回环/私网/链路本地/CGNAT/保留/元数据地址；应用非活跃时覆盖隐私遮罩，避免任务切换器快照泄露任务标题与用量。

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

## 七、Tailscale 网络边界

- 监控服务只绑定 127.0.0.1 + Tailscale 接口地址 + 局域网私有地址；**不开放公网端口**。
- 不配置 Exit Node / Subnet Router / 不改公司防火墙。
- iPhone 必须加入同一 Tailnet 才能访问；iOS 端到端仍需 Bearer 令牌 + 系统信任的证书。
- 网络可达 ≠ 服务存在：主机断电/监控停止时，iOS 显示离线或"调度服务已停止"，绝不伪装。

## 八、GitHub Actions Secrets 使用方式

- Secrets 只在 `ios-build.yml` 中使用，名称：`APPLE_P12_BASE64 / APPLE_P12_PASSWORD /
  APPLE_PROFILE_BASE64 / APPLE_TEAM_ID`。
- 未配置时工作流自动退化为 unsigned 构建（不会失败）。
- Secrets 仅用于 CI 签名，**不会**下发到 IPA 内或日志；工作流不打印任何 Secret 值。
- p12 的制作方法（本机 OpenSSL 命令）见 `ios/AIFarmMonitor/CI.md`，私钥文件留在本机不上传。

## 九、公开仓库安全注意事项（v1.9.0 干净发行版已处理）

> 以下为原始开发阶段列出的检查项；在 v1.9.0 独立发行版本中，工作区文本已全部脱敏，旧历史只保留在原始开发仓库，发行仓库使用全新 Git 历史。当前剩余确认项见 §十与根 `docs/OPEN_SOURCE_CHECKLIST.md`。

1. **文档脱敏**：原始开发仓库的旧文档/日志含真实内网 IP、主机名、本机路径；发行版本已排除旧内部文档与日志，其余文档已替换为 `<TAILSCALE_IP>` / `<LAN_IP>` / `<HOSTNAME>` / `<USER>` 或通用示例。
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
- 工作区 19 个文件 48 处真实内网 IP/主机名/用户名已替换为 `<TAILSCALE_IP>` / `<LAN_IP>` / `<HOSTNAME>` / `<USER>` 占位符；`tests/monitor.test.js` 改用合成测试 IP（100.64.0.10 / 192.168.1.10）。
- `main.js` 已移除从程序根目录复制旧 `agents.json/projects.json` 到用户目录的迁移逻辑，只保留 userData 旧版迁移与 `config/` 默认初始化。
- 密钥与证书仍只存在于 `%APPDATA%\AI 调度台(-开发)\monitor\` 等用户目录，不在仓库内；Provider 配置只保存环境变量名并通过 `validateProvider` 拒绝疑似密钥值；成员调用受月度/单次 Token 限制。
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

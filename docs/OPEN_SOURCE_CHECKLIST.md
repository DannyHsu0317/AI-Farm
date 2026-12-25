# OPEN_SOURCE_CHECKLIST.md · 开源 / GitHub 交付检查清单

> 适用范围：**AI-Farm 公开仓库**（v1.9.0 干净发行起步，当前 v1.10.0）。
> 状态截至 2026-12-25：仓库已公开（`https://github.com/DannyHsu0317/AI-Farm`），`main` 为默认分支（`ae7b9a5`），PR #1–#16 已全部合并；协作方式为分支 + PR 复核合并。标注「待确认」的事项仍待项目所有者拍板。

## 1. 发行版本与仓库

- [x] 在独立目录生成干净发行版本，未修改/删除原始项目与原始 Git 历史。
- [x] 使用全新 `.git` 初始化，从 v1.9.0 初始提交并打 tag `v1.9.0` 起步，不继承旧提交。
- [x] 默认分支 `main`，仓库名 `AI-Farm`；当前已公开。
- [x] `.gitignore` 排除：依赖 `node_modules/`、构建产物 `dist/ build/ out/`、压缩包/安装包/IPA、日志 `*.log`、运行数据 `data/ backups/ certs/`、密钥证书 `.env* *.p12 *.mobileprovision *.cer *.crt *.pem *.key *.pfx *.p8 *.jks *.keystore *.ppk id_rsa* *.token *.secret`、个人助手记忆 `.workbuddy/`、设计文件 `*.miora`。
- [x] 发行版本不包含：`%APPDATA%` 用户数据、旧运行数据（`agents.json`/`projects.json`）、运行项目资料（`projects/`）、旧备份（`backup/`、`legacy/`、归档 zip）、开发日志（`logs/`）、原开发者记忆（`.workbuddy/`）、旧内部文档（`ai_dispatch/docs/00–18`、`DELIVERY.md`、`README.txt`、`ASSETS_DELIVERY.md`）与构建产物。

## 2. 隐私与脱敏

- [x] 发行版本全部文本文件已扫描：无真实内网 IP、主机名、本机用户名、个人绝对路径、API Key、私钥/证书、Token。
- [x] 文档中的克隆目录统一为 `AI-Farm`；示例项目改名为「示例项目」（`sample-project`）；测试使用合成 IP（`100.64.0.10`、`192.168.1.10`）。
- [x] 模型配置仅保存环境变量名（如 `OPENAI_API_KEY`），无真实密钥值；`ai-bootstrap.js` 不写密钥。
- [x] 新 Git 历史仅含脱敏后的初始提交；旧仓库历史不进入本发行仓库。
- [x] `tests/monitor.test.js` 中的 IP 仅用于分类/证书测试的保留网段合成地址。
- [x] 奶蛙素材仅保留桌面/iOS 运行所需图片，未包含原始素材合集与来源清单文件。

## 3. 托管平台上的仓库设置（公开阶段）

- [x] GitHub 仓库 `DannyHsu0317/AI-Farm` 已公开，`main` 为默认分支；PR #1–#16 均已通过分支 + PR 复核合并。
- [ ] 检查 Actions 实际运行：`.github/workflows/desktop-ci.yml` 运行记录待确认；`.github/workflows/ios-build.yml` 云构建未首跑（PR #12 的 iOS 改动仅通过 `check_swift.js` 静态检查，未云构建/真机验证）。
- [ ] 为 `main` 配置分支保护（可选但推荐）；开启 secret scanning + push protection（当前状态待确认）。
- [ ] GitHub Actions Secrets 仅在需要 iOS 签名时配置，名称见 `docs/handover/BUILD_GUIDE.md`；不得在仓库/日志中写真实值。

## 4. 待项目所有者确认（仓库已公开，需继续跟进）

- [ ] **开源许可证（LICENSE）**：尚未选定（MIT / Apache-2.0 / BSD-3-Clause 等），当前未添加 LICENSE 文件。
- [ ] **奶蛙素材授权**：`ai_dispatch/assets/naiwa/` 与 iOS `Assets.xcassets` 中包含奶蛙视觉素材，已随公开仓库分发；授权/二次创作合规性待项目所有者确认，必要时替换为原创/可商用素材。
- [ ] **作者署名与标识**：`ai_dispatch/package.json` 中保留现有 `author` 与 `appId` 字段，是否改名/中性化待项目所有者决定，本轮未改动。
- [x] **可见性**：仓库已由项目所有者确认公开；LICENSE、素材授权与署名仍待确认（见上）。
- [ ] **Git 历史敏感串**：早期提交含真实内网 IP/路径（工作树已脱敏），重写历史或接受现状待项目所有者拍板；建议全历史跑 gitleaks 确认无真实令牌。
- [ ] **可选公开内容复核**：`ai_dispatch/templates/` 为示例模板；如不希望继续随公开仓库分发可后续移除（不影响运行）。
- [ ] **iOS 云构建/真机与真实模型调用**：需要项目所有者提供/配置签名 Secrets 与模型 API Key 后验证；当前为未验证状态。
- [x] **Electron 升级后打包安装验证（PR #14）**：依赖已升级至 Electron 44.13.3 / electron-builder ^26.18.0；2026-12-25 已在该依赖组合下重新打包、覆盖安装并启动验证通过；打包版执行器启动 `spawn ENOENT` 问题由 PR #16 修复。

## 5. 禁止事项

- 不得把 `%APPDATA%\AI 调度台*`、真实密钥、令牌、证书、私钥、内部资料上传到任何仓库或公开渠道；
- 仓库已公开，未经项目所有者明确确认，不得更改仓库可见性或公开敏感内容；
- 不得把原始开发仓库的历史提交推送到发行仓库（本发行仓库使用全新历史）；安全审计报告与漏洞细节不写入公开仓库，修复提交只写泛称；
- 公开文档只使用职业/工作通用措辞，不写个人关系，不写任何令牌/密码/服务器凭据。

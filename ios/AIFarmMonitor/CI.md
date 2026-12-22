# iOS 云构建与安装指南（GitHub Actions · 无 Mac 方案）

> 目标：没有任何 Mac，也能拿到 `AIFarmMonitor.ipa` 并装进 iPhone。
> 工程内已内置 GitHub Actions 工作流 `.github/workflows/ios-build.yml`（Apple Silicon 云机器 + Xcode 编译）。
> 代码必须先上传到 GitHub 仓库（私有仓库即可），构建在云端完成。

---

## 路线 A（推荐先走）：免费 Apple ID + Windows 重签安装

不需要付费开发者账号（$99/年），不需要任何签名 Secrets：

1. 把本项目推到 GitHub（见下方「推送步骤」）。
2. GitHub 网页 → Actions → `iOS Build (AI Farm Monitor)` → Run workflow。
3. 构建完成后下载产物 **`AIFarmMonitor-unsigned-ipa`**（未签名 IPA）。
4. Windows 上安装 [Sideloadly](https://sideloadly.io)，连接 iPhone（数据线 + iTunes 驱动）：
   - 拖入 unsigned IPA → 填你的 Apple ID → Start → 用**免费签名**写入手机；
   - 免费签名有效期 7 天，到期后重跑一次 Sideloadly 即可；单 Apple ID 最多 3 个应用。
   - 手机上首次需：设置 → 通用 → VPN与设备管理 → 信任你的 Apple ID。
   - 装好后在 App 内按 `ios/AIFarmMonitor/README.md` §3–§4 配置地址/令牌/证书。

> 爱思助手（本机已装）也可以安装未签名 IPA，但多数场景它会提示签名失败，
> 推荐 Sideloadly（专门做个人签）。两条路都试，哪条通用哪条。

**这条路线的正确性依赖**：云构建已验证代码能编译出 .app（Actions 里 Xcode 真实编译），
签名由 Sideloadly 在本机完成，App 功能不受影响。

## 路线 B（长期稳定）：付费开发者账号 + 云端签名 IPA

适合不想 7 天重签一次的情况。需要 Apple Developer Program（$99/年）。

### B1. 在 Windows 上制作 p12 证书（本机有 OpenSSL 3.5，全部可做）

```bash
# ① 生成私钥与 CSR（替换成你的邮箱/名字）
openssl req -new -newkey rsa:2048 -nodes \
  -keyout aifarm.key -out aifarm.csr \
  -subj "/CN=AI Farm Monitor/CN=你的名字/emailAddress=you@example.com"

# ② developer.apple.com → Certificates → 创建 "Apple Distribution" 证书，
#    上传 aifarm.csr，下载得到 apple_distribution.cer

# ③ 合成 p12（会要求设置导出密码，记下来，GitHub Secrets 里要用）
openssl x509 -in apple_distribution.cer -inform DER -out apple_distribution.pem
openssl pkcs12 -export -out apple_distribution.p12 \
  -inkey aifarm.key -in apple_distribution.pem
base64 -w0 apple_distribution.p12 > p12_base64.txt     # Secrets 里粘贴这个

# ④ Profiles → 新建 App ID：com.aifarm.monitor（Explicit）
#    → 新建 Ad Hoc 描述文件，勾选证书 + 添加你的 iPhone UDID，下载 .mobileprovision
base64 -w0 你的描述文件.mobileprovision > profile_base64.txt
```

### B2. iPhone UDID 获取

设置 → 通用 → 关于本机 → 长按「序列号」复制（即 UDID，ECID 格式），
或爱思助手设备信息页直接看 UDID。

### B3. 配置 GitHub Secrets

仓库 → Settings → Secrets and variables → Actions → New repository secret：

| Secret 名 | 值 |
|---|---|
| `APPLE_P12_BASE64` | `p12_base64.txt` 内容 |
| `APPLE_P12_PASSWORD` | 制作 p12 时设置的导出密码 |
| `APPLE_PROFILE_BASE64` | `profile_base64.txt` 内容 |
| `APPLE_TEAM_ID` | 开发者账号的 10 位 Team ID（Membership 页可见） |

### B4. 运行

Actions → Run workflow → 完成后下载 **`AIFarmMonitor-signed-ipa`**。
这个 IPA 是 Ad Hoc 签名（有效期 1 年，只限已登记 UDID 的设备），
用爱思助手 / Apple Configurator / iTunes 直接安装即可，无需再签。
升级 App 或证书过期，改完代码 push 后云构建自动出新包。

## 推送步骤（首次）

```bash
cd AI-Farm          # 项目根目录（.github/workflows 已就位）
git init
git add .
git commit -m "AI 调度台 v1.8.0 + AI Farm Monitor iOS 工程 + CI"
# 在 github.com 新建一个【私有】空仓库（不要勾选初始化 README）
git branch -M main
git remote add origin https://github.com/你的用户名/仓库名.git
git push -u origin main
```

push 完成后 Actions 会自动开始第一次构建（约 5–10 分钟）。

## 构建失败排查

| 现象 | 处理 |
|---|---|
| Actions 页 404 | 确认推到了 GitHub 且 workflow 文件在 `.github/workflows/` 下 |
| `xcodebuild archive` 失败 | 下载 `build-log` 产物看日志；多数是 pbxproj 与源文件不同步——本地重跑 `node ios/tools/gen-xcodeproj.js` 再 push |
| 签名导出报 `no profile matching` | 描述文件的 Bundle ID / UDID / 证书与 Secrets 不匹配；重新导出 profile 并更新 Secret |
| 免费签安装失败（Sideloadly） | Apple ID 开启双重验证后需要专用密码；或改用爱思助手自签功能 |
| 7 天后 App 打不开 | 路线 A 正常现象，重跑 Sideloadly；或升级路线 B |

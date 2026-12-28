# AI Farm 备份清单与目录解耦说明

## 1. 数据与代码目录分离原则

- **本地代码目录**：统一建议使用不含版本号的 `AI-Farm`（例如 `D:\workbd\AI-Farm`）；版本号仅在 `ai_dispatch/package.json`、`README.md` 与桌面端「设置 → 关于与运行环境」中维护。
- **安装版用户数据**：`%APPDATA%\AI 调度台\`（包含 `data/`、`logs/`、加密配置文件、项目输出目录）。
- **开发版用户数据**：`%APPDATA%\AI 调度台-开发\`（与安装版完全隔离）。
- **启动脚本**：`ai_dispatch/start.bat`、`ai_dispatch/start-monitor.bat`、`ai_dispatch/scripts/monitor-autostart.ps1` 均基于相对路径（`%~dp0` / `$PSScriptRoot`），不包含硬编码的旧目录名。

> 因此，将本地仓库目录从 `AI-Farm-v1.9.0` 改名为 `AI-Farm` **不会影响**已安装桌面端或用户数据。

## 2. 每次升级 / 覆盖安装前必做备份清单

1. 复制安装版数据目录为带时间戳快照：
   ```powershell
   $ts = Get-Date -Format 'yyyyMMdd-HHmmss'
   Copy-Item -Recurse "$env:APPDATA\AI 调度台" "$env:APPDATA\AI 调度台.backup-$ts"
   ```
2. 核对源目录与备份目录的文件总数一致：
   ```powershell
   (Get-ChildItem -Recurse -File "$env:APPDATA\AI 调度台").Count
   (Get-ChildItem -Recurse -File "$env:APPDATA\AI 调度台.backup-$ts").Count
   ```
3. 记录安装前数据计数（成员数 / 项目数 / 任务数），只读读取 `data\members.json` 与 `data\projects.json`。
4. 备份保留策略建议：
   - 长期保留最近 **3 份** 正式版 `.backup-*` 快照；
   - 开发版 `AI 调度台-开发.backup-*` 验证无误后可按需清理，释放 C 盘空间（切勿误删主目录 `AI 调度台`）。
5. **敏感提醒**：`%APPDATA%\AI 调度台*` 备份目录含加密配置与业务数据，**严禁提交进 Git 仓库或上传到公开网盘**。

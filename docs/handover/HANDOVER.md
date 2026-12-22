# HANDOVER · 交接核心文件（最重要）

> 更新：2026-12-22（v1.9.0）· 所有信息已对仓库实际状态核实
> **新 AI 助理：请从本文件"接力入口"开始；统一入口另见仓库根 `AGENTS.md`。**

## 1. 当前项目版本

- **v1.9.0**（`ai_dispatch/package.json` = 1.9.0；本轮未重新打包安装版，之前安装版 asar 仍为 v1.8.0）

## 2. 目录

- 仓库根：`AI-Farm`
- Windows 子项目：`ai_dispatch/`（Electron 桌面端 + 监控服务 + 测试 + `scripts/ai-bootstrap.js`）
- iOS 子项目：`ios/AIFarmMonitor/`；工具：`ios/tools/`
- 交接文档：`docs/handover/`；对外入口文档：根 `README.md`、`AGENTS.md`、`INSTALL_AI.md`、`QUICKSTART.md`、`docs/*.md`

## 3. Git 状态（干净发行版本）

- 发行目录：`AI-Farm`（独立于原始开发目录，原始项目与原始 Git 历史完整保留未改动）
- 分支：**main**；使用全新 `.git` 初始化，单一 v1.9.0 初始提交，标签 `v1.9.0`，不继承旧提交
- 远程：尚未配置（等待所有者登录/授权上传到 GitHub **Private** 仓库 `AI-Farm`）；未公开
- 工作区：干净； `.gitignore` 排除依赖、构建产物、运行数据、密钥证书、日志、个人助手记忆、旧备份
- 旧历史中的脱敏前文本只存在于被保留的原始开发仓库中，不进入本发行仓库

## 4. 当前运行状态

- 发行版本已通过本地测试（core / monitor / regression / responsive / Swift 静态检查）；测试使用开发数据目录或临时目录，不改动真实数据
- 未配置真实模型 API Key，未执行真实模型网络调用；未产生 GitHub Actions 实际构建
- iOS 云构建尚未首跑，无 Apple Secrets，未真机验证

## 5. 本轮（v1.9.0）已完成并验证

| 项目 | 验证方式 |
| --- | --- |
| 动态 Agent：新增/编辑/改名/删除/启用停用、头像、专业/任务类型/优先级/并发/成本限制 | core 182 项、regression 27–28 组（新增自定义成员→编辑→推荐→删除恢复 6 成员） |
| 自定义模型服务商（新增/校验/删除）+ 密钥仅环境变量名 | core + regression 27 组 |
| 智能调度中心（规则打分/总调度官/并行上限/自动推荐）与成员月度/单次 Token 限制 | core + regression 27 组 |
| 任务拆解（串行依赖/并行/自动推荐/汇总）、转交、失败重试、项目结果汇总 | core + regression 27 组 |
| 平台适配器目录（`platforms.js` / `platforms.default.json`，用户级 `platforms.json`） | core 平台目录组 |
| AI 自主安装初始化 `scripts/ai-bootstrap.js`（check/template/init/dry-run/force） | core bootstrap 组 + 手工 check |
| 隐私脱敏 | 发行版全文本扫描通过：无真实内网 IP/主机名/用户名/个人路径/密钥/证书；旧内部文档、日志、项目数据、备份、记忆不在发行版 |
| 清理遗留/敏感跟踪：移除 `agents.json`/`projects.json`/`.miora`，取消跟踪 `.workbuddy/` | `git status` |
| 文档入口与交接更新、`desktop-ci.yml`、CHANGELOG | 文件核对 |
| 测试基线（发行版实测） | core 182 / monitor 131 / regression 117 / responsive 17（全新开发用户数据）/ Swift 静态 0 错误 / `ai-bootstrap.js init` 隔离目录生成成功 |

## 6. 尚未完成 / 未验证（不要当作已完成）

1. **GitHub 上传**：仓库已可推送，等待所有者登录/授权后在 GitHub 创建 **Private** 仓库 `AI-Farm` 并推送 `main` 与 tag `v1.9.0`；不得推送原仓库历史、不得设为 Public。
2. **授权与署名**：LICENSE 未选定；奶蛙素材公开授权或替换待所有者确认；`package.json` 现有 `author` 与 `appId` 字段未改动，去留/中性化待确认（见 `docs/OPEN_SOURCE_CHECKLIST.md`）。
3. **iOS 云构建/真机**：工作流未首跑，未配置 Apple Secrets，未真机验证。
4. **模型真实调用**：无 API Key，探针/调用网络路径、自动拆解/自动派发未真实验证。
5. **自动执行**：平台适配器目前为配置级目录 + 既有手动/CLI/API 路径；未新增真实外部平台自动控制；WorkBuddy 桌面/截图/脚本仍"未接入"；APNs 未实现。
6. **安装版打包**：v1.9.0 未重新生成安装包；首次打包前退出旧实例。

## 7. 下一阶段待办

1. 所有者登录/授权 GitHub，创建 Private 仓库 `AI-Farm` 并推送 `main` 与 tag `v1.9.0`。
2. 首跑 Windows / iOS Actions；修复 iOS 编译问题（如有）。
3. 配置真实模型环境变量验证探针/调用/Token 限额/自动拆解链路。
4. 按真实平台接口逐步实现适配器（先有 API 再接；无接口保持手动）。
5. 可选：Native Bridge 高危能力（需授权+白名单+审计设计）、APNs。
6. 所有者确认 LICENSE、奶蛙素材授权、作者署名/appId 后，再评估是否转为 Public。

## 8. 改代码前检查

- 改 Windows 核心前跑全量测试基线：core 182 / monitor 131 / regression 117（需 CDP 19230）/ responsive 17。
- 改 Swift 前：`node ios/tools/check_swift.js`（0 错误基线）；增删文件重跑 `gen-xcodeproj.js`；`api_contract_check.js` 需监控服务运行（本轮未跑）。
- 跑 regression/responsive 先启动开发实例 `npm start -- --remote-debugging-port=19230`；不要用真实数据目录做写入测试。
- 涉及删除/覆盖用户数据、公开仓库、push：必须先获用户同意。

## 9. 高危区（不要随意修改）

| 区域 | 原因 |
| --- | --- |
| `src/core/tasks.js` 状态机/白名单 | 桌面端、监控端、iOS 契约；改坏会破坏大量测试 |
| `src/monitor/server.js` 只读语义与鉴权 | 安全边界；禁止写接口、禁止放宽预览白名单 |
| `src/core/agents.js` 三态契约 | iOS 契约测试按字段断言 |
| `src/core/models.js` `tool_calls` 不自动执行、`apiKeyEnv` 仅存变量名 | 安全边界 |
| `src/core/scheduler.js` 排除规则与 IPC 强制校验 | 防止绕过禁用/规则/并发/额度 |
| `src/preload.js` 白名单 | 渲染层唯一出口 |
| iOS `Models.swift` 兼容解码 | 破坏兼容会导致旧端崩溃 |
| `%APPDATA%\AI 调度台` 真实数据 | 含真实令牌/证书，绝不入库/删除 |

## 10. 接力入口（按顺序）

1. 读 `AGENTS.md` → `docs/AI_HANDOFF_GUIDE.md`
2. 读 `docs/handover/` 全部 10 份
3. `git status && git log -3` 核对状态
4. 抽查关键模块源码并跑基线测试
5. 向用户报告状态，等用户指定任务（未指定前不要擅自改代码/公开仓库）

> 可直接复制给下一位 AI 的开场指令见 `NEXT_AI_PROMPT.md`。
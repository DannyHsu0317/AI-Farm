# AI_HANDOFF_GUIDE.md · AI 接力开发指南

适用于任何 AI 开发助手。目标：不同平台、不同模型的 AI 可以轮流接手，不依赖某个平台或某个人的记忆。

## 1. 接手流程

1. 读取仓库根 `AGENTS.md`（统一入口）。
2. 读取 `docs/handover/` 全部 10 份文档，重点 `HANDOVER.md`、`ARCHITECTURE.md`、`DEVELOPMENT_LOG.md`、`DECISIONS.md`、`KNOWN_ISSUES.md`、`SECURITY.md`。
3. 核对现场：`git status`、`git log -5`、`ai_dispatch/package.json` 版本、抽查关键源码。
4. 跑基线测试并记录数字：
   - `cd ai_dispatch && npm test`
   - `npm start -- --remote-debugging-port=19230` 后 `node tests/regression.test.js`、`node tests/responsive.test.js`
   - `node ios/tools/check_swift.js`
   - `node ios/tools/api_contract_check.js --fixture`
5. 向用户汇报现场与差异；等用户指定任务后再改代码（除非用户已明确要求直接执行）。

## 2. 开发中

- 增量修改现有代码，不重写项目；保留 Windows 桌面端、iOS 云端遥控端、奶蛙视觉、任务/成员/结果/历史功能。
- 遵守 `AGENTS.md` 的规范与高危区约束。
- 新功能遵循：核心逻辑放 `src/core` → IPC/白名单暴露 → 渲染层调用 → 测试覆盖；涉及云端与 iOS 数据契约时同步 `CloudConsoleModels.swift` / `ScreenMonitorModels.swift` 与 `api_contract_check.js`。
- 平台/模型扩展优先走配置与统一接口（`docs/ADAPTER_DEV.md`），不得虚构平台自动控制能力。
- 不在仓库写入任何密钥、令牌、证书、真实服务器 IP、主机名、个人路径；需要时用占位符 `<SERVER_IP>`、`<YOUR_DOMAIN>`、`<HOSTNAME>`、`<USER>`。

## 3. 收尾流程（每次开发都必须做）

1. 跑完相关测试（含新增用例），记录真实数字；
2. 更新 `docs/handover/DEVELOPMENT_LOG.md`：本次日期、主题、改动文件、原因、测试数字、遗留；
3. 更新 `docs/handover/HANDOVER.md`：当前版本、Git 状态、测试基线、已完成/未完成、待办；
4. 视改动更新 `ARCHITECTURE.md`、`DECISIONS.md`、`KNOWN_ISSUES.md`、`SECURITY.md`、`BUILD_GUIDE.md`；
5. 在 `ai_dispatch/docs/CHANGELOG.md` 顶部追加版本记录（只写真实发生的变化）；
6. 如改版本号，同步 `package.json` 与 `package-lock.json`；
7. 隐私扫描并检查 `git diff`；
8. 在分支上 commit（遵循 `docs/GIT_WORKFLOW.md`）；push 与合并按当次授权执行，协作走分支 + PR 复核合并、不直推 `main`；
9. 最终回复包含：实际测试结果、功能清单、安装/使用说明、遗留问题、需用户人工确认事项。

## 4. 交接写作要求

- 区分「已实现 / 部分实现 / 未实现 / 未验证」，不要把计划写成已完成，不要把静态检查写成运行测试。
- 已知问题写清阻塞点与状态标签（OPEN / BLOCKED / VERIFIED）。
- 新决策说明"为什么"，避免后任误判为可随手重构的遗留代码。
- 可直接把 `docs/handover/NEXT_AI_PROMPT.md` 分隔线内内容复制给下一位 AI 作为开场提示词。

## 5. 禁止事项

- 不删用户真实数据目录，不提交 `%APPDATA%` 内容、`.env`、证书、私钥、运行日志、构建产物；
- 不绕过状态机/分配规则/Token 限额服务端校验；
- 不将未接入功能显示成在线/成功；
- 不擅自更改 LICENSE、仓库可见性或泄露运行凭据；push/合并按当次授权执行。
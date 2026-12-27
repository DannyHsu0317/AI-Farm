# agent-desktop Windows 可用性评估报告（只读实测）

- **评估日期**：2026-12-27
- **评估版本**：`agent-desktop` `1.4.1`（npm 官方包，来源 `vercel-labs/agent-desktop`）
- **评估范围**：仅执行全局安装、版本/权限探针（`--version`、`permissions`、`skills get platform`）与一次只读 `snapshot`（**仅记录退出码、耗时、字节数与元素数量，不保存/不输出/不上传任何快照原文，未执行任何点击或输入操作**）。

## 1. 安装与运行环境结果

| 项目 | 结果 |
| --- | --- |
| 安装命令 | `npm install -g agent-desktop`（成功，耗时约 4 秒） |
| 原生二进制 | 内置 `bin/agent-desktop-win32-x64.exe` 与 `agent-desktop-win32-arm64.exe`（静态链接 Microsoft CRT，无需 VC++ 运行库） |
| SmartScreen / 弹窗 | CLI 环境下无 SmartScreen 拦截，无权限弹窗 |
| `--version` | `exitCode=0`，输出 `agent-desktop 1.4.1` |
| `permissions` | `exitCode=0`，`accessibility=granted`、`automation=not_required`、`screen_recording=not_required` |
| `snapshot`（只读元数据） | `exitCode=0`，耗时 `1714 ms`，返回 JSON `57868` 字节（Schema 版本 `2.7`，`ok=true`），顶层字段 `data.{app,complete,ref_count,snapshot_id,tree,window}`，共 `374` 个可访问性节点 |

## 2. Windows 平台特性与安全边界（来自内置 `skills get platform`）

- **无头模式优先**：默认通过 UIA（UI Automation）/ 旧版辅助功能与原生控件消息驱动，不抢占前台焦点；物理输入或弹窗类操作需显式 `--headed`，不得自动启用。
- **会话与权限边界**：仅支持当前登录用户的交互式桌面会话（`WinSta0\Default`）；服务、锁屏/安全桌面与跨用户会话不受支持。
- **UIPI 完整性隔离**：观察可读不代表拥有输入权限，向更高权限进程发送输入会被 UIPI 拦截（`PERM_DENIED`）。
- **PowerShell 引用注意事项**：PowerShell 会把裸 `@ref` 当作 splatting 语法，命令行传入 ref 必须加引号（如 `'@s8f3k2p9:e1'`）。
- **失败语义匹配**：支持 `STALE_REF`（需重新 `snapshot`）、`POLICY_DENIED`（需要前台/headed 模式）、`PERM_DENIED`、`ACTION_FAILED` 等结构化错误码。

## 3. 与当前 `src/executor/gui-agent-desktop.js` 骨架的实测差异（后续适配待办）

本次仅评估不改执行代码，实测发现以下真实适配项需在下一轮单独分支处理：

1. **禁止传 `--json` 参数**：`agent-desktop 1.4.1` 默认直接输出 JSON；传入 `permissions --json` 或 `snapshot --json` 会返回 `exitCode=2`（`INVALID_ARGS: unexpected argument '--json' found`）。
2. **返回 Schema 路径差异**：
   - `permissions` 实际结构为 `data.accessibility.state`（而非顶层 `status`）。
   - `snapshot` 实际结构为 `data.{snapshot_id, ref_count, tree, complete}`（而非顶层 `snapshotId` / `elements`）。
3. **Windows 启动路径**：npm 全局安装生成 `.cmd`/`.ps1` shim；在 `shell: false` 模式下建议通过 `AI_FARM_AGENT_DESKTOP_BIN` 直接指向原生 `agent-desktop-win32-x64.exe`。
4. **快照原文保护**：真实桌面一次 `snapshot` 可达数十 KB（本次 `57868` 字节 / `374` 节点），必须继续严格执行脱敏摘要策略，禁止将全文写入日志或回传云端。

## 4. 结论

- **Windows 只读可用性**：**可用**（原生 x64 二进制免运行库、无 SmartScreen 拦截、UIA 权限默认 `granted`、只读 `snapshot` 实测 ~1.7s）。
- **暂未接入交互点击**：保持第一版边界——探针与审批后单步策略不变，上述 3 项 CLI/Schema 适配已在分支 `feat/gui-adapter-fix` 完成修复（兼容 1.4.1 嵌套结构与旧版扁平结构，移除 `--json`，Windows `.cmd` shim 自动解析同级原生 `.exe` 并继续保持 `shell: false`）。

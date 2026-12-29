# Codex MCP 实测清单（AI Farm Cloud）

> 状态更新：2026-12-29 · 对应服务端版本：`main` @ `af06922`（HTTPS 端点 `https://farm.dannyhsu.top/mcp`）  
> **隐私约定**：本文不含任何 API Key、Bearer 令牌、个人端点 ID 或服务器 IP；所有命令与配置示例均使用占位符。

## 1. 本机实测状态（如实记录）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 本机 `codex` CLI 可执行文件 | **UNMEASURED** | 当前 Windows 主机执行 `where codex` 返回退出码 `1`（未安装 `codex` CLI），尚未用真实 Codex CLI 二进制完成交互式 `codex mcp login`。 |
| 服务端 HTTPS OAuth 2.1 + MCP 协议兼容性 | **PASS（23/23）** | 已从云端按完整 Codex / Gemini OAuth 协议流程对 `https://farm.dannyhsu.top` 完成实测，详见 §3。 |

## 2. 在已安装 Codex CLI 的设备上实测步骤

### 2.1 添加 MCP 服务

```powershell
codex mcp add ai-farm --url https://farm.dannyhsu.top/mcp
```

或手动在 `~/.codex/config.toml` 中配置（占位符示例，不要写入任何令牌明文）：

```toml
[mcp_servers.ai-farm]
url = "https://farm.dannyhsu.top/mcp"
```

### 2.2 OAuth 2.1 登录授权

```powershell
codex mcp login ai-farm
```

1. 浏览器会自动打开 `https://farm.dannyhsu.top/oauth/authorize?...`；
2. 粘贴已有的 **member 或 admin** Bearer 令牌（**禁止**使用 `executor` 令牌，会被服务端拒绝返回 `403`）；
3. 点击 **Authorize**，浏览器 `302` 回调至本机 loopback 地址（`http://127.0.0.1:<随机端口>/callback`）；
4. 确认 CLI 输出登录成功。

### 2.3 冒烟验证

```powershell
codex mcp list
```

在 Codex 会话中调用以下只读工具确认连通性：
- `farm_health`：应返回 `ok: true`、`dispatchMode`、`watchdog`、`honestGate`、`queue` 摘要；
- `farm_list_tasks`：应返回当前工作区可见的任务列表；
- （可选）`farm_dispatch` 默认走 dry-run，不会在未传 `confirm: true` 时真实入队。

### 2.4 撤销与重登（如有需要）

- 服务端 `POST /oauth/revoke` 可立即撤销签发的短时访问令牌（撤销后调用 `/mcp` 立即返回 `401`）；
- 如需切换账号或重新授权，在客户端执行重新登录后再次输入目标成员/管理员令牌即可。

## 3. 云端服务端实测矩阵（2026-12-29，SHA `af06922`）

预检：`bash /opt/ai-farm/deploy/upgrade-prepare.sh --dry-run` → **`ERRORS=0, WARNINGS=0`**，`ai-farm.service` 状态 **`active`**。

| 分类 | 检查项 | 结果 | 关键观测 |
| --- | --- | --- | --- |
| 基础健康 | `GET /healthz`（无令牌） | PASS | `401` |
| 基础健康 | `GET /healthz`（有效令牌） | PASS | `200`，`ok: true`，`dispatchMode: "auto"`，`watchdog: PASS`（4/4 隔离自测），`honestGate: UNMEASURED`（OCR 未就绪），`queue: {total:5, pending:1, done:2, cancelled:2}` |
| 派工保护 | `POST /api/dispatch` 默认 dry-run（`workspace: "shared"`） | PASS | `200`，`ok: true`，`dryRun: true`，`dispatched: false` |
| OAuth 发现 | RFC 8414 `/.well-known/oauth-authorization-server` | PASS | `200`，含 `issuer` 与 `S256` |
| OAuth 发现 | RFC 9728 `/.well-known/oauth-protected-resource/mcp` | PASS | `200`，`resource: "https://farm.dannyhsu.top/mcp"` |
| Gemini 回归 | DCR → Authorize（无 `resource`，1536B raw `state`）→ 302 原样返回 1536B `state` → PKCE S256 Token → `/mcp initialize` → `tools/call farm_health` → Revoke → 撤销后 401 | **PASS（8/8）** | 全链路通过，`stateLen=1536` 精确无截断 |
| Codex 协议 | DCR（`http://127.0.0.1:43210/callback`）→ Authorize（动态端口 `http://127.0.0.1:54321/callback` + RFC 8707 `resource=https://farm.dannyhsu.top/mcp` + 1536B raw `state`）→ 302 原样返回 1536B `state` → PKCE S256 Token → `/mcp initialize` → `tools/call farm_health` → Revoke → 撤销后 401 | **PASS（8/8）** | RFC 8252 §7.3 loopback 端口漂移匹配与 RFC 8707 `resource` 校验均通过 |
| 负向门禁 | `state` 长度 8193B | PASS | `400 invalid_request` |
| 负向门禁 | 外部非法 `resource=https://evil.example/mcp` | PASS | `400 invalid_target` |

**总计：23 / 23 PASS（0 失败，零秘密输出）。**

## 4. 排查要点

| 现象 | 原因与处理 |
| --- | --- |
| `Invalid or expired authorization session` | 授权页 CSRF 会话为一次性使用且默认 900s 过期；返回 MCP 客户端重新发起登录流程即可。 |
| `Ciphertext HMAC does not verify` 或回调 `state` 不一致 | 检查反向代理是否截断或重编码查询参数；服务端当前允许最长 `8192B` raw `state` 并原样拼回 `Location`。 |
| `invalid_target` | RFC 8707 `resource` 必须为 `https://farm.dannyhsu.top` 或 `https://farm.dannyhsu.top/mcp`（去除尾斜杠后精确匹配）。 |
| `redirect_uri` 不匹配 | 遵循 RFC 8252 §7.3：loopback `http://127.0.0.1` / `localhost` 允许临时端口变化，但 hostname、pathname、search 须与 DCR 注册一致。 |
| 授权表单提交后返回 `403` | 使用了 `executor` 令牌；MCP 授权仅允许 `member` 或 `admin` 令牌。 |
| `POST /api/dispatch` 返回 `400` | `workspace` 仅允许 `engineering` / `accounting` / `shared`。 |

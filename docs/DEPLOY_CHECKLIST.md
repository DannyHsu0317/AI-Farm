# AI Farm 云端部署准备与 MCP 资格检查清单

> 本文档为**只准备、不自动执行**的操作清单。所有真实域名、Bearer 令牌与凭据由管理员在服务器本机自行生成并填入 `/etc/ai-farm/ai-farm.env`，**严禁提交进 Git 仓库或发到聊天**。

## 一、云端部署 / 升级准备清单（Debian VPS + systemd + Caddy）

### 1. 升级前必填环境变量（`/etc/ai-farm/ai-farm.env`，权限 `640`）

| 变量名 | 填写说明 | 升级要求 |
| --- | --- | --- |
| `AI_FARM_MEMBER_TOKENS` | 由管理员执行 `openssl rand -hex 32` 分别生成 `admin` / `member` / `executor` 令牌后填入 JSON | 必填；每条令牌 ≥ 32 字符且不得使用占位符 |
| `AI_FARM_DISPATCH_MODE` | **已有部署升级前必须显式设为 `auto`**（新部署默认 `observe`） | 必填，否则升级重启后新任务只记录不派发、队列停摆 |
| `AI_FARM_AUTO_DISPATCH_ALLOWLIST` | 允许自动派发的创建者 `memberId`（如 `admin,member1`） | 必填，留空默认 fail-closed 不派发 |
| `AI_FARM_PUBLIC_URL` | Canonical 公网 HTTPS 地址（如 `https://<YOUR_DOMAIN>`） | 启用 MCP / OAuth 2.1 时必填 |
| `AI_FARM_MCP_TOKEN_TTL_SEC` | OAuth 短期 Bearer token 有效期（秒，默认 `3600`，范围 `60..86400`） | 可选 |
| `AI_FARM_TOKEN` | 旧版单共享 `admin` 令牌 | 已迁移至 `AI_FARM_MEMBER_TOKENS` 后保持注释状态 |

### 2. Caddy 反代路由核对（参考 `deploy/caddy/Caddyfile.example`）

确认以下路径全部反代到 `127.0.0.1:8787` 且保留 `request_body { max_size 1MB }` 与安全响应头：

- `/.well-known/oauth-authorization-server`
- `/.well-known/oauth-protected-resource`
- `/oauth/*`
- `/mcp`（需设置 `flush_interval -1` 避免代理缓冲 Streamable HTTP）
- `/api/*` 与 `/healthz`

### 3. 本地 / VPS 只读预检（不修改系统、不打印令牌）

```bash
sudo bash /opt/ai-farm/deploy/upgrade-prepare.sh --dry-run
```

### 4. 管理员确认后手动执行顺序

```bash
# 1) 备份现有队列数据与环境文件
sudo tar czf /root/ai-farm-backup-$(date +%Y%m%d-%H%M%S).tar.gz /var/lib/ai-farm /etc/ai-farm/ai-farm.env

# 2) 拉取已评审合并的 main 代码
sudo git -C /opt/ai-farm fetch origin main
sudo git -C /opt/ai-farm pull --ff-only origin main

# 3) 校验并重载 Caddy（替换示例域名）
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy

# 4) 重启队列服务并检查状态
sudo systemctl restart ai-farm
sudo systemctl status --no-pager ai-farm
```

### 5. 上线后验收检查

```bash
# 无令牌访问应返回 401
curl -s -o /dev/null -w "healthz(no-auth)=%{http_code}\n" https://<YOUR_DOMAIN>/healthz

# OAuth 2.1 元数据应返回 200 JSON（且包含 S256 PKCE）
curl -s https://<YOUR_DOMAIN>/.well-known/oauth-authorization-server

# 裸 query token 访问 /mcp 必须被拒（400）
curl -s -o /dev/null -w "mcp(query-token)=%{http_code}\n" -X POST "https://<YOUR_DOMAIN>/mcp?token=invalid"

# 带合法 admin 令牌确认 dispatchMode 为 auto
curl -s -H "Authorization: Bearer <TOKEN_ADMIN>" https://<YOUR_DOMAIN>/api/dispatch-mode
```

### 6. 回滚预案

若升级后检查异常，立即切回升级前提交与备份：

```bash
sudo git -C /opt/ai-farm checkout <PREVIOUS_COMMIT>
sudo systemctl restart ai-farm
sudo journalctl -u ai-farm -n 80 --no-pager
```

---

## 二、MCP 资格检查清单

### 1. 服务端技术合规项（已实现）

- [ ] 公网地址为规范 **HTTPS**（无 `http://` 明文暴露）
- [ ] `GET /.well-known/oauth-authorization-server`（RFC 8414）与 `GET /.well-known/oauth-protected-resource`（RFC 9728）正常返回
- [ ] 强制 **OAuth 2.1 授权码 + PKCE（`S256`）**，支持动态客户端注册 `POST /oauth/register`
- [ ] 严禁 URL query 传令牌（`?token=` / `?access_token=` 一律 `400`）
- [ ] 短期可撤销 Bearer access token（`POST /oauth/revoke`）
- [ ] `executor` 角色禁止经 MCP 派发或授权（`403`）
- [ ] 工具描述、`inputSchema` 与交互提示全部使用英文，且开启 `additionalProperties: false`
- [ ] 审计日志不记录 token 与任务全文

### 2. Gemini Custom Apps 官方资格自查（以官方最新政策为准）

- [ ] 地区：美国（US）地区可用资格
- [ ] 账号类型：个人 Google 账号（非受限企业域）
- [ ] 隐私设置：已开启 Gemini Apps Activity（History）记录
- [ ] 语言要求：MCP 工具名、描述、Schema 与错误提示均为英文

> 若不满足上述任一条件，无需强行绕过，可直接使用任意支持 **OAuth 2.1 + Streamable HTTP** 的 MCP 客户端连接 `https://<YOUR_DOMAIN>/mcp`。

#!/usr/bin/env bash
# AI Farm 云端升级预检脚本（默认 --dry-run 只读校验，不会修改系统或打印任何令牌明文）
# 用法（由管理员在 VPS 上手动执行）：
#   sudo bash deploy/upgrade-prepare.sh --dry-run
set -euo pipefail

ENV_FILE="${ENV_FILE:-/etc/ai-farm/ai-farm.env}"
CADDY_FILE="${CADDY_FILE:-/etc/caddy/Caddyfile}"
MODE="${1:---dry-run}"

echo "=== AI Farm 云端升级预检（mode=${MODE}）==="
ERRORS=0
WARNINGS=0

fail() { echo "[FAIL] $1"; ERRORS=$((ERRORS + 1)); }
warn() { echo "[WARN] $1"; WARNINGS=$((WARNINGS + 1)); }
pass() { echo "[PASS] $1"; }

# 1) Node 版本检查
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$NODE_MAJOR" -ge 22 ]; then
    pass "Node 版本满足要求: $(node -v)"
  else
    fail "Node 版本过低: $(node -v)（要求 >= 22）"
  fi
else
  fail "未找到 node 可执行文件"
fi

# 2) env 文件检查（严禁回显令牌值）
if [ ! -f "$ENV_FILE" ]; then
  fail "未找到环境文件: $ENV_FILE（请从 deploy/ai-farm.env.example 复制并填入自生成的随机令牌）"
else
  pass "存在环境文件: $ENV_FILE"
  PERM="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || echo 'unknown')"
  if [ "$PERM" = "640" ] || [ "$PERM" = "600" ]; then
    pass "环境文件权限合规: $PERM"
  else
    warn "环境文件权限为 $PERM（建议 640: chown root:aifarm && chmod 640）"
  fi

  # 只读校验字段是否存在且合规（Python/Node 读取但不打印任何秘密）
  node -e '
    const fs = require("fs");
    const lines = fs.readFileSync(process.argv[1], "utf8").split(/\r?\n/);
    const env = {};
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const idx = t.indexOf("=");
      if (idx > 0) env[t.slice(0, idx).trim()] = t.slice(idx + 1).trim();
    }
    const issues = [];
    if (!env.AI_FARM_MEMBER_TOKENS) {
      issues.push("FAIL: 缺少 AI_FARM_MEMBER_TOKENS");
    } else {
      try {
        const obj = JSON.parse(env.AI_FARM_MEMBER_TOKENS);
        const keys = Object.keys(obj || {});
        if (!keys.length) issues.push("FAIL: AI_FARM_MEMBER_TOKENS 为空");
        const bad = keys.filter(k => k.length < 32 || /replace|TOKEN_|example|<|>/i.test(k));
        if (bad.length) issues.push("FAIL: 存在长度不足32字符或占位符的令牌（共 " + bad.length + " 个）");
        else console.log("[PASS] AI_FARM_MEMBER_TOKENS 包含 " + keys.length + " 个合规长度令牌（值已脱敏）");
      } catch (e) {
        issues.push("FAIL: AI_FARM_MEMBER_TOKENS 不是合法 JSON");
      }
    }
    if (env.AI_FARM_TOKEN) {
      console.log("[WARN] 检测到旧版共享 AI_FARM_TOKEN，建议迁至 AI_FARM_MEMBER_TOKENS 后注释移除");
    }
    if (env.AI_FARM_DISPATCH_MODE !== "auto") {
      issues.push("FAIL: AI_FARM_DISPATCH_MODE=" + (env.AI_FARM_DISPATCH_MODE || "(未设置)") + "；已有部署升级前必须显式设为 auto，否则队列停摆");
    } else {
      console.log("[PASS] AI_FARM_DISPATCH_MODE=auto");
    }
    if (!env.AI_FARM_AUTO_DISPATCH_ALLOWLIST) {
      issues.push("FAIL: AI_FARM_AUTO_DISPATCH_ALLOWLIST 为空（默认 fail-closed，不会自动派发）");
    } else {
      console.log("[PASS] 已配置 AI_FARM_AUTO_DISPATCH_ALLOWLIST");
    }
    if (!env.AI_FARM_PUBLIC_URL || !env.AI_FARM_PUBLIC_URL.startsWith("https://")) {
      console.log("[WARN] 未配置 https:// 开头的 AI_FARM_PUBLIC_URL（启用 MCP/OAuth 2.1 时必填）");
    } else {
      console.log("[PASS] AI_FARM_PUBLIC_URL 使用 HTTPS");
    }
    for (const msg of issues) console.log("[" + msg.split(":")[0] + "]" + msg.slice(msg.indexOf(":") + 1));
    if (issues.some(x => x.startsWith("FAIL"))) process.exit(2);
  ' "$ENV_FILE" || ERRORS=$((ERRORS + 1))
fi

# 3) Caddyfile 路由检查
if [ -f "$CADDY_FILE" ]; then
  if grep -q '/mcp' "$CADDY_FILE" && grep -q '/oauth/' "$CADDY_FILE" && grep -q '/.well-known/oauth-' "$CADDY_FILE"; then
    pass "Caddyfile 已包含 MCP 与 OAuth 2.1 路由"
  else
    warn "Caddyfile 缺少 /mcp、/oauth/* 或 /.well-known/oauth-* 路由（参考 deploy/caddy/Caddyfile.example）"
  fi
  if command -v caddy >/dev/null 2>&1; then
    if caddy validate --config "$CADDY_FILE" >/dev/null 2>&1; then
      pass "caddy validate 通过"
    else
      fail "caddy validate 失败，请手动执行 caddy validate --config $CADDY_FILE 查看详情"
    fi
  fi
else
  warn "未找到 Caddyfile: $CADDY_FILE"
fi

echo ""
echo "=== 预检汇总: ERRORS=$ERRORS, WARNINGS=$WARNINGS ==="
cat <<'EOF'
建议管理员在确认预检通过后手动执行：
  1. sudo git -C /opt/ai-farm pull --ff-only origin main
  2. sudo install -m 644 /opt/ai-farm/deploy/caddy/Caddyfile.example /etc/caddy/Caddyfile  # 记得替换域名
  3. sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
  4. sudo systemctl restart ai-farm && sudo systemctl status --no-pager ai-farm
  5. curl -s -o /dev/null -w "%{http_code}\n" https://<YOUR_DOMAIN>/healthz   # 无令牌应返回 401
  6. curl -s https://<YOUR_DOMAIN>/.well-known/oauth-authorization-server | head -c 300
EOF

if [ "$ERRORS" -gt 0 ]; then
  exit 1
fi

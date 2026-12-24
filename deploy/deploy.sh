#!/usr/bin/env bash
# AI Farm VPS 一键部署（Debian 12，root 运行，幂等可重跑）
# 内容：Caddy(HTTPS) + 云端队列服务(systemd) + 成员/executor 独立令牌 + ufw 80/443
# 令牌只在首次生成时打印一次，请立即存入密码管理器，不要截图/不要发聊天。
set -euo pipefail

DOMAIN="${DOMAIN:-farm.dannyhsu.top}"
REPO_URL="${REPO_URL:-https://github.com/DannyHsu0317/AI-Farm.git}"
APP_DIR=/opt/ai-farm
ENV_FILE=/etc/ai-farm/ai-farm.env
DATA_DIR=/var/lib/ai-farm

[ "$(id -u)" = "0" ] || { echo "请用 root 运行"; exit 1; }
command -v node >/dev/null || { echo "未找到 node，请先安装 Node 22"; exit 1; }
echo "node $(node -v) / 域名 $DOMAIN"

# 1) 代码：已有则更新，没有则克隆
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch --quiet origin main
  git -C "$APP_DIR" checkout --quiet main
  git -C "$APP_DIR" pull --quiet --ff-only origin main
elif [ -d /opt/AI-Farm/.git ]; then
  git -C /opt/AI-Farm fetch --quiet origin main
  git -C /opt/AI-Farm checkout --quiet main
  git -C /opt/AI-Farm pull --quiet --ff-only origin main
  ln -sfn /opt/AI-Farm "$APP_DIR"
else
  git clone --quiet "$REPO_URL" "$APP_DIR"
fi
echo "代码版本: $(git -C "$APP_DIR" rev-parse --short HEAD)"

# 2) 系统用户与目录
id aifarm >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin aifarm
install -d -o aifarm -g aifarm -m 700 "$DATA_DIR"
install -d -o root -g aifarm -m 750 /etc/ai-farm

# 3) 令牌与环境文件（仅首次生成，重跑不覆盖）
NEW_TOKENS=0
if [ ! -f "$ENV_FILE" ]; then
  TOKEN_ADMIN="$(openssl rand -hex 32)"
  TOKEN_MEMBER="$(openssl rand -hex 32)"
  TOKEN_EXEC_ENG="$(openssl rand -hex 32)"
  TOKEN_EXEC_ACC="$(openssl rand -hex 32)"
  umask 077
  cat > "$ENV_FILE" <<EOF
AI_FARM_MEMBER_TOKENS={"$TOKEN_ADMIN":{"memberId":"admin","accessRole":"admin","workspace":"engineering"},"$TOKEN_MEMBER":{"memberId":"member1","accessRole":"member","workspace":"accounting"},"$TOKEN_EXEC_ENG":{"memberId":"win-eng-01","accessRole":"executor","workspace":"engineering"},"$TOKEN_EXEC_ACC":{"memberId":"win-acc-01","accessRole":"executor","workspace":"accounting"}}
AI_FARM_DATA_DIR=$DATA_DIR
AI_FARM_HOST=127.0.0.1
AI_FARM_PORT=8787
AI_FARM_LEASE_MS=300000
EOF
  chown root:aifarm "$ENV_FILE"
  chmod 640 "$ENV_FILE"
  NEW_TOKENS=1
else
  echo "环境文件已存在，保留原令牌不覆盖: $ENV_FILE"
fi

# 4) systemd 服务
install -m 644 "$APP_DIR/deploy/systemd/ai-farm.service" /etc/systemd/system/ai-farm.service
systemctl daemon-reload
systemctl enable --now ai-farm
sleep 2
systemctl --no-pager --lines=5 status ai-farm || true

# 5) Caddy
if ! command -v caddy >/dev/null; then
  apt-get update -qq
  apt-get install -y -qq caddy
fi
install -m 644 "$APP_DIR/deploy/caddy/Caddyfile.example" /etc/caddy/Caddyfile
systemctl enable --now caddy
systemctl reload caddy || systemctl restart caddy

# 6) 防火墙
if command -v ufw >/dev/null; then
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw --force enable >/dev/null
  ufw status | head -8
fi

# 7) 验证（本地 + 公网 HTTPS；证书签发可能需要等几十秒）
echo "--- 本地健康检查（无令牌应 401）---"
curl -s -o /dev/null -w "127.0.0.1:8787/healthz -> %{http_code}\n" http://127.0.0.1:8787/healthz || true
echo "--- HTTPS 健康检查（无令牌应 401，说明证书与反代通）---"
for i in 1 2 3 4 5 6; do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://$DOMAIN/healthz" || echo 000)"
  echo "https://$DOMAIN/healthz -> $code"
  [ "$code" = "401" ] && break
  sleep 10
done

if [ "$NEW_TOKENS" = "1" ]; then
  cat <<EOF

================ 令牌（只显示这一次，立即存密码管理器，勿截图勿发聊天）================
管理员 admin（engineering）:        $TOKEN_ADMIN
成员 member1（accounting）:        $TOKEN_MEMBER
执行器 win-eng-01（engineering）:  $TOKEN_EXEC_ENG
执行器 win-acc-01（accounting）:   $TOKEN_EXEC_ACC
================================================================================
EOF
fi
echo "部署完成。服务: systemctl status ai-farm caddy；日志: journalctl -u ai-farm -n 50"

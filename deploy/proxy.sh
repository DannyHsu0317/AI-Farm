#!/usr/bin/env bash
# AI Farm VPS 代理安装：sing-box VLESS + Reality（TCP 8443，避开 Caddy 的 443）
# 客户端：Shadowrocket / Clash Meta 均支持。幂等：已有配置不覆盖、不重新生成凭据。
# 客户端链接只在首次安装时打印一次，含凭据，不要截图/不要发聊天，存入密码管理器。
set -euo pipefail

PORT="${PORT:-8443}"
SNI="${SNI:-www.microsoft.com}"
CONF_DIR=/etc/sing-box
CONF="$CONF_DIR/config.json"

[ "$(id -u)" = "0" ] || { echo "请用 root 运行"; exit 1; }

# 1) 安装 sing-box（官方安装脚本）
if ! command -v sing-box >/dev/null; then
  curl -fsSL https://sing-box.app/install.sh | sh
fi
sing-box version | head -1

# 2) 生成配置（仅首次）
NEW=0
if [ ! -f "$CONF_DIR/client.txt" ]; then
  # sing-box 官方包自带默认 config.json（无 client.txt），备份后生成我们的配置
  [ -f "$CONF" ] && cp -a "$CONF" "$CONF.default-backup"
  install -d -m 700 "$CONF_DIR"
  UUID="$(sing-box generate uuid)"
  KEYS="$(sing-box generate reality-keypair)"
  PRIV="$(echo "$KEYS" | awk -F': ' '/PrivateKey/{print $2}')"
  PUB="$(echo "$KEYS" | awk -F': ' '/PublicKey/{print $2}')"
  SID="$(openssl rand -hex 8)"
  HY2_PASS="$(openssl rand -hex 16)"
  umask 077
  cat > "$CONF" <<EOF
{
  "log": { "level": "warn" },
  "inbounds": [
    {
      "type": "vless",
      "tag": "vless-in",
      "listen": "::",
      "listen_port": $PORT,
      "users": [ { "uuid": "$UUID", "flow": "xtls-rprx-vision" } ],
      "tls": {
        "enabled": true,
        "server_name": "$SNI",
        "reality": {
          "enabled": true,
          "handshake": { "server": "$SNI", "server_port": 443 },
          "private_key": "$PRIV",
          "short_id": [ "$SID" ]
        }
      }
    }
  ],
  "outbounds": [ { "type": "direct", "tag": "direct" } ]
}
EOF
  chmod 600 "$CONF"
  # 客户端参数存一份 root-only，方便日后找回（不进仓库）
  cat > "$CONF_DIR/client.txt" <<EOF
uuid=$UUID
public_key=$PUB
short_id=$SID
port=$PORT
sni=$SNI
hy2_password=$HY2_PASS
EOF
  chmod 600 "$CONF_DIR/client.txt"
  NEW=1
else
  echo "配置已存在，保留原凭据: $CONF（客户端参数在 $CONF_DIR/client.txt）"
  # shellcheck disable=SC1091
  . "$CONF_DIR/client.txt"
  UUID="$uuid"; PUB="$public_key"; SID="$short_id"; PORT="$port"; SNI="$sni"; HY2_PASS="${hy2_password:-}"
fi

# 2.5) Hysteria2 入站（UDP，同端口；抗丢包，单连接吞吐通常远高于 TCP Reality）
if [ -z "${HY2_PASS:-}" ]; then
  HY2_PASS="$(openssl rand -hex 16)"
  echo "hy2_password=$HY2_PASS" >> "$CONF_DIR/client.txt"
  chmod 600 "$CONF_DIR/client.txt"
fi
if [ ! -f "$CONF_DIR/hy2-cert.pem" ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$CONF_DIR/hy2-key.pem" -out "$CONF_DIR/hy2-cert.pem" \
    -days 3650 -subj "/CN=$SNI" -addext "subjectAltName=DNS:$SNI" >/dev/null 2>&1
  chmod 600 "$CONF_DIR/hy2-key.pem" "$CONF_DIR/hy2-cert.pem"
fi
python3 - "$CONF" "$PORT" "$HY2_PASS" "$CONF_DIR" <<'PY'
import json, sys
conf, port, password, conf_dir = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
d = json.load(open(conf))
inbounds = d.setdefault('inbounds', [])
if not any(i.get('tag') == 'hy2-in' for i in inbounds):
    inbounds.append({
        'type': 'hysteria2', 'tag': 'hy2-in', 'listen': '::', 'listen_port': port,
        'users': [{'name': 'user', 'password': password}],
        'tls': {'enabled': True, 'alpn': ['h3'],
                'certificate_path': conf_dir + '/hy2-cert.pem',
                'key_path': conf_dir + '/hy2-key.pem'}
    })
    json.dump(d, open(conf, 'w'), indent=2)
    print('已添加 Hysteria2 入站 UDP', port)
else:
    print('Hysteria2 入站已存在')
PY
chmod 600 "$CONF"

# 3) 校验 + 服务（官方脚本已装 systemd unit；没有则自建）
sing-box check -c "$CONF"
if ! systemctl list-unit-files | grep -q '^sing-box\.service'; then
  cat > /etc/systemd/system/sing-box.service <<'EOF'
[Unit]
Description=sing-box service
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
ExecStart=/usr/bin/sing-box run -c /etc/sing-box/config.json
Restart=on-failure
RestartSec=5
LimitNOFILE=infinity
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
fi
systemctl enable --now sing-box
systemctl restart sing-box
sleep 1
systemctl --no-pager --lines=3 status sing-box || true

# 4) 防火墙
if command -v ufw >/dev/null; then
  ufw allow "$PORT"/tcp >/dev/null
  ufw allow "$PORT"/udp >/dev/null
  ufw status | grep -E "$PORT|Status" || true
fi

IP="${SERVER_IP:-$(curl -fsS4 --max-time 10 https://api.ipify.org || hostname -I | awk '{print $1}' || true)}"
SERVER_ADDR="${IP:-<YOUR_VPS_IP>}"

# 生成可直接导入 Clash Verge 的本地配置文件（root-only，含凭据）
cat > "$CONF_DIR/clash.yaml" <<EOF2
mixed-port: 7897
allow-lan: false
mode: rule
log-level: info
geodata-mode: true
geo-auto-update: true
geo-update-interval: 24
geox-url:
  geoip: https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.dat
  geosite: https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat
  mmdb: https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/country.mmdb
proxies:
  - name: RackNerd-LA
    type: vless
    server: $SERVER_ADDR
    port: $PORT
    uuid: $UUID
    network: tcp
    tls: true
    udp: true
    flow: xtls-rprx-vision
    servername: $SNI
    client-fingerprint: chrome
    reality-opts:
      public-key: $PUB
      short-id: $SID
  - name: RackNerd-Hy2
    type: hysteria2
    server: $SERVER_ADDR
    port: $PORT
    password: $HY2_PASS
    sni: $SNI
    skip-cert-verify: true
    up: "100 Mbps"
    down: "200 Mbps"
proxy-groups:
  - name: PROXY
    type: select
    proxies: [RackNerd-Hy2, RackNerd-LA, DIRECT]
rules:
  - GEOSITE,private,DIRECT
  - GEOSITE,category-ads-all,REJECT
  - GEOSITE,google,PROXY
  - GEOSITE,openai,PROXY
  - GEOSITE,cn,DIRECT
  - GEOIP,private,DIRECT,no-resolve
  - GEOIP,CN,DIRECT
  - MATCH,PROXY
EOF2
chmod 600 "$CONF_DIR/clash.yaml"

if [ "$NEW" = "1" ]; then
  cat <<EOF

================ 客户端导入（只显示这一次，勿截图勿发聊天）================
Shadowrocket：复制下面整行链接，在 App 里从剪贴板导入：
vless://$UUID@$IP:$PORT?encryption=none&flow=xtls-rprx-vision&security=reality&sni=$SNI&fp=chrome&pbk=$PUB&sid=$SID&type=tcp#RackNerd-LA

Clash Meta 节点片段（粘到 proxies: 下）：
  - name: RackNerd-LA
    type: vless
    server: $IP
    port: $PORT
    uuid: $UUID
    network: tcp
    tls: true
    udp: true
    flow: xtls-rprx-vision
    servername: $SNI
    client-fingerprint: chrome
    reality-opts:
      public-key: $PUB
      short-id: $SID
================================================================================
EOF
fi
echo "代理部署完成。服务: systemctl status sing-box；日志: journalctl -u sing-box -n 50"

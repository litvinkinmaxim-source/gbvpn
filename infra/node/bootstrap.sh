#!/usr/bin/env bash
# GBVPN node bootstrap: Xray (VLESS-Reality [+ WS behind a CDN]) + optional
# Hysteria2 (UDP) + the node agent. Run as root on a fresh Ubuntu 22.04/24.04:
#
#   AGENT_TOKEN=... bash bootstrap.sh
#
# Optional transports:
#   WS_DOMAIN=ws.example.com   adds VLESS+WS on 127.0.0.1:18080 behind Caddy on
#                              :8443 (Cloudflare-proxied), for when the node IP
#                              itself is blocked.
#   HY2_DOMAIN=udp.example.com adds Hysteria2 on UDP/443 with HTTP auth through
#                              the agent and per-user traffic stats. Port hopping
#                              defaults to 20000-52000 (HY2_PORT_HOPPING).
set -euo pipefail

REALITY_PORT="${REALITY_PORT:-443}"
REALITY_DEST="${REALITY_DEST:-www.microsoft.com:443}"
REALITY_SNI="${REALITY_SNI:-www.microsoft.com}"
AGENT_PORT="${AGENT_PORT:-10086}"
AGENT_TOKEN="${AGENT_TOKEN:-$(openssl rand -hex 24)}"
WS_DOMAIN="${WS_DOMAIN:-}"
WS_PATH="${WS_PATH:-/ws}"
ACME_EMAIL="${ACME_EMAIL:-}"
HY2_DOMAIN="${HY2_DOMAIN:-}"
HY2_PORT="${HY2_PORT:-443}"
# Client-side hop range. The server still listens on HY2_PORT; the firewall and
# NAT redirect every UDP port in this range to that listener.
HY2_PORT_HOPPING="${HY2_PORT_HOPPING:-20000-52000}"
HY2_STATS_PORT="${HY2_STATS_PORT:-9999}"
HYSTERIA_SECRET="${HYSTERIA_SECRET:-$(openssl rand -hex 24)}"
GBVPN_RAW="${GBVPN_RAW:-https://raw.githubusercontent.com/OWNER/GBVPN/main}"
NODE_HOSTNAME="${NODE_HOSTNAME:-$(hostname -f)}"

echo "==> system prep"
export DEBIAN_FRONTEND=noninteractive
# unattended-upgrades often holds the dpkg lock on a fresh VPS; wait for it
# instead of failing the whole bootstrap.
APT="apt-get -o DPkg::Lock::Timeout=300"
$APT update -qq
$APT install -y -qq curl wget unzip jq ca-certificates openssl gnupg ufw >/dev/null

echo "==> BBR"
modprobe tcp_bbr || true
printf 'net.core.default_qdisc=fq\nnet.ipv4.tcp_congestion_control=bbr\n' > /etc/sysctl.d/99-bbr.conf
sysctl --system >/dev/null

echo "==> install xray"
curl -fsSL https://github.com/XTLS/Xray-install/raw/main/install-release.sh -o /tmp/xray-install.sh
# The upstream installer logs to stdout; keep the log and show it when it fails.
if ! bash /tmp/xray-install.sh install > /tmp/xray-install.log 2>&1; then
  echo "ERROR: xray install failed, last lines:" >&2
  tail -n 40 /tmp/xray-install.log >&2
  exit 1
fi
command -v xray >/dev/null || { echo "ERROR: xray binary not found after install" >&2; exit 1; }
xray version

echo "==> reality keys"
X25519_OUT="$(/usr/local/bin/xray x25519)"
# Xray has shipped both "Private key/Public key" and "PrivateKey/Password" formats.
PRIVATE_KEY="$(printf '%s\n' "$X25519_OUT" | awk -F': *' '/[Pp]rivate/ {print $2; exit}' | tr -d '[:space:]')"
PUBLIC_KEY="$(printf '%s\n' "$X25519_OUT" | awk -F': *' '/([Pp]ublic|[Pp]assword)/ {print $2; exit}' | tr -d '[:space:]')"
if [ -z "$PRIVATE_KEY" ] || [ -z "$PUBLIC_KEY" ]; then
  echo "ERROR: cannot parse 'xray x25519' output, refusing to write a broken config:" >&2
  printf '%s\n' "$X25519_OUT" >&2
  exit 1
fi
SHORT_ID="$(openssl rand -hex 8)"
install -d -m 700 /etc/gbvpn
cat > /etc/gbvpn/node.env <<EOF
PUBLIC_KEY=${PUBLIC_KEY}
SHORT_ID=${SHORT_ID}
WS_DOMAIN=${WS_DOMAIN}
WS_PATH=${WS_PATH}
HY2_DOMAIN=${HY2_DOMAIN}
HYSTERIA_SECRET=${HYSTERIA_SECRET}
EOF

echo "==> xray config"
WS_INBOUND=""
if [ -n "$WS_DOMAIN" ]; then
  WS_INBOUND=$(cat <<EOF
    ,
    {
      "tag": "vless-ws",
      "listen": "127.0.0.1",
      "port": 18080,
      "protocol": "vless",
      "settings": { "clients": [], "decryption": "none" },
      "streamSettings": {
        "network": "ws",
        "security": "none",
        "wsSettings": { "path": "${WS_PATH}" }
      },
      "sniffing": { "enabled": true, "destOverride": ["http", "tls", "quic"] }
    }
EOF
)
fi

cat > /usr/local/etc/xray/config.json <<EOF
{
  "log": { "loglevel": "warning" },
  "stats": {},
  "api": {
    "tag": "api",
    "listen": "127.0.0.1:10085",
    "services": ["StatsService", "HandlerService"]
  },
  "policy": {
    "levels": {
      "0": { "statsUserUplink": true, "statsUserDownlink": true, "statsUserOnline": true }
    },
    "system": { "statsOutboundUplink": true, "statsOutboundDownlink": true }
  },
  "inbounds": [
    {
      "tag": "vless-reality",
      "listen": "0.0.0.0",
      "port": ${REALITY_PORT},
      "protocol": "vless",
      "settings": { "clients": [], "decryption": "none" },
      "streamSettings": {
        "network": "tcp",
        "security": "reality",
        "realitySettings": {
          "show": false,
          "target": "${REALITY_DEST}",
          "xver": 0,
          "serverNames": ["${REALITY_SNI}"],
          "privateKey": "${PRIVATE_KEY}",
          "shortIds": ["${SHORT_ID}"]
        }
      },
      "sniffing": { "enabled": true, "destOverride": ["http", "tls", "quic"] }
    }${WS_INBOUND}
  ],
  "outbounds": [
    { "protocol": "freedom", "tag": "direct" },
    { "protocol": "blackhole", "tag": "block" }
  ]
}
EOF

# Catch schema mistakes here instead of leaving xray in a restart loop.
if ! xray run -test -c /usr/local/etc/xray/config.json > /tmp/xray-config-test.log 2>&1; then
  echo "ERROR: xray rejected the generated config:" >&2
  cat /tmp/xray-config-test.log >&2
  exit 1
fi

echo "==> node agent"
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
mkdir -p /opt/gbvpn-agent /var/lib/gbvpn-agent
# Prefer the agent.js sitting next to this script (the repo is private, so the
# raw.githubusercontent fallback only works for a public mirror).
LOCAL_AGENT="$(dirname "$0")/agent.js"
if [ -f "$LOCAL_AGENT" ]; then
  cp "$LOCAL_AGENT" /opt/gbvpn-agent/agent.js
else
  curl -fsSL "${GBVPN_RAW}/infra/node/agent.js" -o /opt/gbvpn-agent/agent.js || {
    echo "ERROR: cannot fetch agent.js. Copy it next to bootstrap.sh or set GBVPN_RAW to a reachable URL." >&2
    exit 1
  }
fi

HY2_ENV=""
if [ -n "$HY2_DOMAIN" ]; then
  HY2_ENV="Environment=HYSTERIA_TRAFFIC_URL=http://127.0.0.1:${HY2_STATS_PORT}/traffic
Environment=HYSTERIA_SECRET=${HYSTERIA_SECRET}"
fi

cat > /etc/systemd/system/gbvpn-agent.service <<EOF
[Unit]
Description=GBVPN node agent
After=network.target xray.service

[Service]
Environment=XRAY_API_SERVER=127.0.0.1:10085
Environment=AGENT_TOKEN=${AGENT_TOKEN}
Environment=AGENT_PORT=${AGENT_PORT}
Environment=USERS_FILE=/var/lib/gbvpn-agent/users.json
${HY2_ENV}
ExecStart=/usr/bin/node /opt/gbvpn-agent/agent.js
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

if [ -n "$WS_DOMAIN" ]; then
  echo "==> caddy for WS on :8443 (CDN origin)"
  apt-get -o DPkg::Lock::Timeout=300 install -y -qq debian-keyring debian-archive-keyring apt-transport-https >/dev/null
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get -o DPkg::Lock::Timeout=300 update -qq && apt-get -o DPkg::Lock::Timeout=300 install -y -qq caddy >/dev/null
  cat > /etc/caddy/Caddyfile <<EOF
${WS_DOMAIN}:8443 {
    tls ${ACME_EMAIL}
    handle ${WS_PATH}* {
        reverse_proxy 127.0.0.1:18080
    }
    respond 404
}
EOF
  systemctl enable caddy >/dev/null
  systemctl restart caddy
  ufw allow 8443/tcp >/dev/null
fi

if [ -n "$HY2_DOMAIN" ]; then
  echo "==> hysteria2 (UDP/${HY2_PORT}, HTTP auth through the agent)"
  bash -c "$(curl -fsSL https://get.hy2.sh/)"
  cat > /etc/hysteria/config.yaml <<EOF
listen: :${HY2_PORT}

acme:
  domains:
    - ${HY2_DOMAIN}
  email: ${ACME_EMAIL:-admin@${HY2_DOMAIN}}

auth:
  type: http
  http:
    url: http://127.0.0.1:${AGENT_PORT}/auth

trafficStats:
  listen: 127.0.0.1:${HY2_STATS_PORT}
  secret: ${HYSTERIA_SECRET}

masquerade:
  type: proxy
  proxy:
    url: https://www.bing.com
    rewriteHost: true
EOF
  systemctl enable hysteria-server >/dev/null || systemctl enable hysteria-server.service >/dev/null || true
  systemctl restart hysteria-server || systemctl restart hysteria-server.service
  ufw allow ${HY2_PORT}/udp >/dev/null

  # Port hopping: open the UDP range and redirect it to the Hysteria2 listener.
  HY2_HOP_START="${HY2_PORT_HOPPING%-*}"
  HY2_HOP_END="${HY2_PORT_HOPPING#*-}"
  if [ -n "$HY2_HOP_START" ] && [ -n "$HY2_HOP_END" ] && [ "$HY2_HOP_START" != "$HY2_PORT_HOPPING" ]; then
    echo "==> hysteria2 port hopping UDP/${HY2_PORT_HOPPING} -> ${HY2_PORT}"
    ufw allow "${HY2_HOP_START}:${HY2_HOP_END}/udp" >/dev/null
    $APT install -y -qq iptables >/dev/null || true
    apply_hy2_porthop() {
      local ipt="$1"
      command -v "$ipt" >/dev/null 2>&1 || return 0
      "$ipt" -t nat -C PREROUTING -p udp --dport "${HY2_HOP_START}:${HY2_HOP_END}" -j REDIRECT --to-ports "${HY2_PORT}" 2>/dev/null \
        || "$ipt" -t nat -A PREROUTING -p udp --dport "${HY2_HOP_START}:${HY2_HOP_END}" -j REDIRECT --to-ports "${HY2_PORT}"
    }
    apply_hy2_porthop iptables
    apply_hy2_porthop ip6tables
    cat > /etc/systemd/system/gbvpn-hy2-porthop.service <<EOF
[Unit]
Description=GBVPN Hysteria2 UDP port-hopping redirect
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'iptables -t nat -C PREROUTING -p udp --dport ${HY2_HOP_START}:${HY2_HOP_END} -j REDIRECT --to-ports ${HY2_PORT} 2>/dev/null || iptables -t nat -A PREROUTING -p udp --dport ${HY2_HOP_START}:${HY2_HOP_END} -j REDIRECT --to-ports ${HY2_PORT}; ip6tables -t nat -C PREROUTING -p udp --dport ${HY2_HOP_START}:${HY2_HOP_END} -j REDIRECT --to-ports ${HY2_PORT} 2>/dev/null || ip6tables -t nat -A PREROUTING -p udp --dport ${HY2_HOP_START}:${HY2_HOP_END} -j REDIRECT --to-ports ${HY2_PORT} || true'

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl enable gbvpn-hy2-porthop.service >/dev/null
    systemctl restart gbvpn-hy2-porthop.service || true
  fi
fi

echo "==> firewall"
ufw allow 22/tcp >/dev/null
ufw allow ${REALITY_PORT}/tcp >/dev/null
ufw allow ${AGENT_PORT}/tcp >/dev/null
ufw --force enable >/dev/null

echo "==> start services"
systemctl daemon-reload
systemctl enable xray >/dev/null || true
systemctl restart xray
systemctl enable gbvpn-agent >/dev/null
systemctl restart gbvpn-agent

REALITY_ENTRY=$(cat <<EOF
{"id":"reality","label":"Основной · Reality","weight":100,"reality":{"host":"${NODE_HOSTNAME}","port":${REALITY_PORT},"sni":"${REALITY_SNI}","publicKey":"${PUBLIC_KEY}","shortId":"${SHORT_ID}"}}
EOF
)
PROFILES="${REALITY_ENTRY}"
if [ -n "$WS_DOMAIN" ]; then
  PROFILES="${PROFILES},{\"id\":\"ws-cdn\",\"label\":\"Резерв · CDN\",\"weight\":50,\"wsCdn\":{\"host\":\"${WS_DOMAIN}\",\"port\":443,\"path\":\"${WS_PATH}\",\"wsHost\":\"${WS_DOMAIN}\"}}"
fi
if [ -n "$HY2_DOMAIN" ]; then
  PROFILES="${PROFILES},{\"id\":\"hysteria2\",\"label\":\"UDP · Hysteria2\",\"weight\":10,\"hysteria2\":{\"host\":\"${HY2_DOMAIN}\",\"port\":${HY2_PORT},\"sni\":\"${HY2_DOMAIN}\",\"portHopping\":\"${HY2_PORT_HOPPING}\"}}"
fi

cat <<EOF

Node ready.
  agent health: http://${NODE_HOSTNAME}:${AGENT_PORT}/health

Paste into the control plane .env:

NODES_JSON='[{"id":"node1","url":"http://${NODE_HOSTNAME}:${AGENT_PORT}"}]'
AGENT_TOKEN=${AGENT_TOKEN}
PROFILES_JSON='[${PROFILES}]'

${WS_DOMAIN:+WS: point Cloudflare (proxied) for ${WS_DOMAIN} at this host and set origin port 8443 + Full(strict) TLS.}
${HY2_DOMAIN:+HY2: keep UDP/${HY2_PORT} and hop range ${HY2_PORT_HOPPING}/udp open, certificates are issued by hysteria via ACME for ${HY2_DOMAIN}.}

Facts: /etc/gbvpn/node.env
EOF
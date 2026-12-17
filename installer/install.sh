#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: sudo bash installer/install.sh"
  exit 1
fi

OPENWA_DIR="/opt/openwa"
PORTAL_DIR="/opt/openwa-portal"
REPO_URL="https://github.com/rmyndharis/OpenWA.git"

apt-get update
apt-get install -y ca-certificates curl gnupg git whiptail rsync

# Node 22
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# Docker
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker

# Clone OpenWA
if [ ! -d "$OPENWA_DIR/.git" ]; then
  rm -rf "$OPENWA_DIR"
  git clone "$REPO_URL" "$OPENWA_DIR"
else
  cd "$OPENWA_DIR"
  # The dashboard menu override is reapplied below; drop it so the pull is clean.
  git checkout -- dashboard/src/components/Layout.tsx dashboard/src/components/Layout.css dashboard/src/pages/Sessions.tsx 2>/dev/null || true
  git pull --ff-only
fi
cd "$OPENWA_DIR"

# Dashboard override: adds the portal pages to the OpenWA sidebar. Pinned to the
# OpenWA release it was written against; on a newer checkout the stock menu is
# kept rather than risking a build against changed component code.
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OVERRIDES_DIR="$SRC_DIR/installer/overrides"
if [ -f "$OVERRIDES_DIR/Layout.tsx" ] && [ "$(git rev-parse --short HEAD)" = "2ebdf495b" ]; then
  cp "$OVERRIDES_DIR/Layout.tsx" dashboard/src/components/Layout.tsx
  cp "$OVERRIDES_DIR/Layout.css" dashboard/src/components/Layout.css
  cp "$OVERRIDES_DIR/Sessions.tsx" dashboard/src/pages/Sessions.tsx
  echo "Dashboard portal menu applied."
else
  echo "Dashboard portal menu not applied (OpenWA version differs or override missing)."
fi

PUBLIC_PORT=$(whiptail --inputbox "Public portal port" 8 40 2785 3>&1 1>&2 2>&3)
BACKEND_PORT=2786

# OpenWA .env
if [ ! -f .env ]; then
  cat > .env <<EOF
BIND_HOST=127.0.0.1
API_PORT=$BACKEND_PORT
NODE_ENV=production
TZ=UTC
TRUSTED_PROXIES=127.0.0.1,172.16.0.0/12
CSP_UPGRADE_INSECURE_REQUESTS=false
EOF
else
  grep -q '^BIND_HOST=' .env && sed -i "s|^BIND_HOST=.*|BIND_HOST=127.0.0.1|" .env || echo 'BIND_HOST=127.0.0.1' >> .env
  grep -q '^API_PORT=' .env && sed -i "s|^API_PORT=.*|API_PORT=$BACKEND_PORT|" .env || echo "API_PORT=$BACKEND_PORT" >> .env
  # The portal proxies same-origin HTTP: trust its forwarded headers and stop
  # the dashboard CSP from upgrading assets to https (blank page over plain HTTP).
  grep -q '^TRUSTED_PROXIES=' .env && sed -i "s|^TRUSTED_PROXIES=.*|TRUSTED_PROXIES=127.0.0.1,172.16.0.0/12|" .env || echo 'TRUSTED_PROXIES=127.0.0.1,172.16.0.0/12' >> .env
  grep -q '^CSP_UPGRADE_INSECURE_REQUESTS=' .env && sed -i "s|^CSP_UPGRADE_INSECURE_REQUESTS=.*|CSP_UPGRADE_INSECURE_REQUESTS=false|" .env || echo 'CSP_UPGRADE_INSECURE_REQUESTS=false' >> .env
fi

# A non-zero compose exit (a plugin warning, a stopped one-shot service) does
# not mean the API is down: only judge by the container. Killing the script here
# used to leave the portal half-installed.
if ! docker compose -f docker-compose.dev.yml up -d --build; then
  docker ps --format '{{.Names}}' | grep -q '^openwa-api$' || { echo "OpenWA gagal start"; exit 1; }
fi

# Portal setup
mkdir -p "$PORTAL_DIR"
rsync -a --exclude node_modules --exclude .git --exclude data "$SRC_DIR/portal/" "$PORTAL_DIR/" 2>/dev/null || cp -r "$SRC_DIR/portal"/* "$PORTAL_DIR"/
cd "$PORTAL_DIR"
if [ ! -f .env ]; then
  SECRET=$(openssl rand -hex 32)
  cat > .env <<EOF
PORT=$PUBLIC_PORT
SESSION_SECRET=$SECRET
DB_PATH=$PORTAL_DIR/data/portal.db
BACKEND_URL=http://127.0.0.1:$BACKEND_PORT
NODE_ENV=production
EOF
fi
mkdir -p data
npm install --omit=dev

# systemd keeps the portal running (and restarts it after reboot). No admin
# account is seeded here: the first visitor creates it on the login page.
cat > /etc/systemd/system/openwa-portal.service <<EOF
[Unit]
Description=OpenWA Auth Portal
After=network.target docker.service
Wants=docker.service

[Service]
Type=simple
WorkingDirectory=$PORTAL_DIR
EnvironmentFile=$PORTAL_DIR/.env
ExecStart=$(command -v node) $PORTAL_DIR/src/server.js
Restart=always
RestartSec=3
User=root

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable openwa-portal
systemctl restart openwa-portal

# "Installed" means it answers. A missing file or a bad .env used to leave a
# dead portal behind a successful-looking install, so prove it serves first.
PORTAL_PORT=$(grep -m1 '^PORT=' "$PORTAL_DIR/.env" | cut -d= -f2-)
PORTAL_PORT=${PORTAL_PORT:-$PUBLIC_PORT}
PORTAL_OK=0
for i in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:$PORTAL_PORT/login" >/dev/null 2>&1; then
    PORTAL_OK=1
    break
  fi
  sleep 2
done
if [ "$PORTAL_OK" -ne 1 ]; then
  echo "Portal tidak merespons di http://127.0.0.1:$PORTAL_PORT/login. Log terakhir:"
  journalctl -u openwa-portal -n 30 --no-pager || true
  exit 1
fi
echo "Portal OK: http://127.0.0.1:$PORTAL_PORT/login"

# firewall
if command -v ufw >/dev/null; then
  ufw allow "${PUBLIC_PORT}/tcp" || true
fi

echo "Waiting for OpenWA backend..."
BACKEND_OK=0
for i in $(seq 1 60); do
  if docker exec openwa-api curl -sf http://localhost:2785/api/health/ready >/dev/null 2>&1; then
    BACKEND_OK=1
    break
  fi
  sleep 5
done
[ "$BACKEND_OK" -eq 1 ] || echo "Peringatan: OpenWA backend belum healthy. Cek: docker logs openwa-api"

API_KEY=""
if docker exec openwa-api test -f /app/data/.api-key 2>/dev/null; then
  API_KEY="$(docker exec openwa-api cat /app/data/.api-key)"
fi

echo ""
echo "Installed."
echo "Portal (login): http://<server-ip>:$PORTAL_PORT"
echo "OpenWA backend:  http://127.0.0.1:$BACKEND_PORT (internal)"
if [ -n "$API_KEY" ]; then
  echo "OpenWA Admin API key: $API_KEY"
else
  echo "OpenWA Admin API key: docker exec openwa-api cat /app/data/.api-key"
fi
echo "Portal: login pertama membuat akun admin, lalu menu /portal/users"
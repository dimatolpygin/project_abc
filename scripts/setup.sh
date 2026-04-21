#!/usr/bin/env bash
set -eo pipefail

REPO_URL="https://github.com/dimatolpygin/project_abc"
APP_DIR="/opt/video-save-bot"

echo "=== Video Save Bot — одноразовая установка сервера ==="

# ── 1. Системные пакеты ──────────────────────────────────────────────────────

echo "[1/7] Устанавливаем Node.js 24, ffmpeg, Docker, PM2..."

curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs ffmpeg

# Docker
if ! command -v docker &>/dev/null; then
  curl -fsSL https://get.docker.com | sudo bash
fi
sudo usermod -aG docker "$USER"

# Docker Compose plugin
sudo apt-get install -y docker-compose-plugin

# PM2
sudo npm install -g pm2

# ── 2. yt-dlp ────────────────────────────────────────────────────────────────

echo "[2/7] Устанавливаем yt-dlp..."
sudo curl -L "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp" \
  -o /usr/local/bin/yt-dlp
sudo chmod +x /usr/local/bin/yt-dlp

# ── 3. Клонируем репозиторий ─────────────────────────────────────────────────

echo "[3/7] Клонируем репозиторий в $APP_DIR..."
if [ -d "$APP_DIR" ]; then
  echo "  Директория уже существует, пропускаем клонирование."
else
  sudo git clone "$REPO_URL" "$APP_DIR"
  sudo chown -R "$USER":"$USER" "$APP_DIR"
fi
cd "$APP_DIR"

# ── 4. Создаём .env ──────────────────────────────────────────────────────────

echo "[4/7] Настройка переменных окружения..."
echo "Введите значения для следующих переменных (Enter — пропустить):"

read -rp "  BOT_TOKEN: " BOT_TOKEN </dev/tty
read -rp "  TELEGRAM_API_ID: " TELEGRAM_API_ID </dev/tty
read -rp "  TELEGRAM_API_HASH: " TELEGRAM_API_HASH </dev/tty
read -rp "  SUPABASE_URL (https://xxx.supabase.co): " SUPABASE_URL </dev/tty
read -rp "  SUPABASE_SERVICE_ROLE_KEY: " SUPABASE_SERVICE_ROLE_KEY </dev/tty
read -rp "  PROXY_URL (socks5://user:pass@host:1080): " PROXY_URL </dev/tty
read -rp "  REDIS_HOST (xxx.upstash.io): " REDIS_HOST </dev/tty
read -rp "  REDIS_PORT (6379): " REDIS_PORT </dev/tty
read -rsp "  REDIS_PASSWORD: " REDIS_PASSWORD </dev/tty
echo ""

REDIS_PORT="${REDIS_PORT:-6379}"

cat > .env <<EOF
# Telegram
BOT_TOKEN=${BOT_TOKEN}
TELEGRAM_API_ID=${TELEGRAM_API_ID}
TELEGRAM_API_HASH=${TELEGRAM_API_HASH}
TELEGRAM_LOCAL_API_BASE=http://localhost:8081
TELEGRAM_FILE_PATH_BASE=/shared/media

# Supabase
SUPABASE_URL=${SUPABASE_URL}
SUPABASE_SERVICE_ROLE_KEY=${SUPABASE_SERVICE_ROLE_KEY}

# Proxy
PROXY_URL=${PROXY_URL}

# Redis (через gost TCP-туннель на localhost:16379)
REDIS_URL=redis://:${REDIS_PASSWORD}@localhost:16379
REDIS_HOST=${REDIS_HOST}
REDIS_PORT=${REDIS_PORT}

# yt-dlp proxy
YTDLP_PROXY=${PROXY_URL}

# App
DOWNLOAD_DIR=./downloads
NODE_ENV=production
EOF

echo "  .env создан."

# ── 5. Сборка ─────────────────────────────────────────────────────────────────

echo "[5/7] npm ci && npm run build..."
npm ci
npm run build

# ── 6. Telegram Bot API + gost (Docker) ──────────────────────────────────────

echo "[6/7] Запускаем контейнеры (gost + Telegram Bot API)..."
docker compose up -d

# ── 7. PM2 ───────────────────────────────────────────────────────────────────

echo "[7/7] Запускаем процессы через PM2..."
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup | tail -1 | sudo bash -

echo ""
echo "=== Готово! Проверьте статус: ==="
echo "  pm2 status"
echo "  pm2 logs bot --lines 20"
echo "  docker ps"
echo ""
echo "=== Проверка прокси: ==="
echo "  curl -x http://localhost:3128 https://api.ipify.org   # должен вернуть IP прокси"
echo "  redis-cli -p 16379 ping                               # должен вернуть PONG"

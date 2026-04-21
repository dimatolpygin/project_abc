#!/usr/bin/env bash
set -euo pipefail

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

read -rp "  BOT_TOKEN: " BOT_TOKEN
read -rp "  TELEGRAM_API_ID: " TELEGRAM_API_ID
read -rp "  TELEGRAM_API_HASH: " TELEGRAM_API_HASH
read -rp "  SUPABASE_URL (https://xxx.supabase.co): " SUPABASE_URL
read -rp "  SUPABASE_SERVICE_ROLE_KEY: " SUPABASE_SERVICE_ROLE_KEY
read -rp "  REDIS_URL (redis://...): " REDIS_URL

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

# Redis
REDIS_URL=${REDIS_URL}

# App
DOWNLOAD_DIR=./downloads
NODE_ENV=production
EOF

echo "  .env создан."

# ── 5. Сборка ─────────────────────────────────────────────────────────────────

echo "[5/7] npm ci && npm run build..."
npm ci
npm run build

# ── 6. Telegram Bot API (Docker) ─────────────────────────────────────────────

echo "[6/7] Запускаем Telegram Bot API контейнер..."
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

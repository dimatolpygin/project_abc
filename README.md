# Video Save Bot

Telegram-бот для скачивания одиночных видео и аудио через локальный `telegram-bot-api --local`, чтобы отправлять файлы до `2000 MB` без стандартного лимита Bot API на `50 MB`.

## Что внутри

- `bot`: long polling, UX, валидация ссылок, постановка задач в очередь.
- `worker`: скачивание через `yt-dlp`, конвертация через `ffmpeg`, загрузка файла через локальный Bot API.
- `Supabase`: хранение пользователей и задач.
- `Redis + BullMQ`: очередь и rate limit.
- `telegram-bot-api`: локальный HTTP-сервер Telegram Bot API в `--local` режиме.

## Быстрый старт

1. Скопируйте `.env.example` в `.env` и заполните токены, `SUPABASE_SERVICE_ROLE_KEY`, `TELEGRAM_API_ID` и `TELEGRAM_API_HASH`.
2. Один раз разлогиньте бота с официального Bot API:

```bash
npm run logout-official-bot
```

3. Установите зависимости:

```bash
npm install
```

4. Примените SQL из [supabase/migrations/202604180001_init_video_bot.sql](/D:/claude/video_save_bot/supabase/migrations/202604180001_init_video_bot.sql:1) к локальной базе.
5. Поднимите сервисы:

```bash
docker compose up --build
```

## Основные сценарии

- Пользователь присылает ссылку на YouTube, RuTube или поддерживаемый `yt-dlp` сайт.
- Бот проверяет, что это одиночное публичное видео.
- Бот показывает кнопки `Видео 720p`, `Лучшее видео <= 2GB`, `MP3`.
- Worker скачивает файл, при необходимости конвертирует в `mp3` или remux'ит в `mp4`, затем отправляет его как `document` или `audio`.

## Полезные команды

```bash
npm run dev:bot
npm run dev:worker
npm run build
npm run test
```

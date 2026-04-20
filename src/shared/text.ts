import { formatDuration } from "./url.js";
import type { DownloadRequestCache } from "./types.js";

export function buildHelpText(): string {
  return [
    "Пришлите ссылку на одиночное видео YouTube, RuTube или другой сайт, который поддерживает yt-dlp.",
    "После проверки ссылки я покажу совместимые качества MP4/H.264 для Windows и отдельную кнопку MP3.",
    "",
    "Ограничения v1:",
    "• только публичные одиночные ролики",
    "• без плейлистов и live",
    "• один активный job на пользователя"
  ].join("\n");
}

export function buildRequestCard(request: DownloadRequestCache): string {
  return [
    `Найдено видео: ${request.title}`,
    `Платформа: ${request.platform}`,
    `Длительность: ${formatDuration(request.durationSeconds)}`,
    "",
    "Выберите качество для скачивания:"
  ].join("\n");
}

export function truncateCaption(text: string, maxLength = 900): string {
  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength - 1)}…`;
}

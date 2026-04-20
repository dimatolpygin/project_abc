import { formatDuration } from "./url.js";
import type { AudioTrackOption, DownloadRequestCache, QualityOption, RequestedMode } from "./types.js";

export function buildHelpText(): string {
  return [
    "Пришлите ссылку на одиночное видео YouTube, RuTube или другой сайт, который поддерживает yt-dlp.",
    "После проверки ссылки я покажу карточку ролика, совместимые качества MP4/H.264 и кнопку для аудио.",
    "Если у ролика есть поддержка нескольких дорожек, можно выбрать язык аудио: English или Русский.",
    "",
    "Ограничения v1:",
    "• только публичные одиночные ролики",
    "• без плейлистов и live",
    "• один активный job на пользователя"
  ].join("\n");
}

export function buildRequestCard(request: DownloadRequestCache): string {
  const details = request.durationSeconds ? ` • ${formatDuration(request.durationSeconds)}` : "";
  return `🍿 ${request.title}${details}`;
}

export function buildLanguageSelectionCard(
  request: DownloadRequestCache,
  requestedMode: RequestedMode,
  selectedQuality: QualityOption | null
): string {
  if (requestedMode === "audio_mp3") {
    return `🎧 ${request.title}\n\nВыберите язык аудио`;
  }

  return `🎧 ${request.title}\n\nВыберите язык аудиодорожки для ${selectedQuality?.height ?? "видео"}p`;
}

function languageBadge(audioTrack: AudioTrackOption | null): string {
  if (!audioTrack) {
    return "";
  }

  return audioTrack.language === "ru" ? " 🇷🇺" : " 🇬🇧";
}

function escapeHtml(text: string): string {
  return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

export function buildDeliveredCaption(input: {
  title: string;
  sourceUrl: string;
  qualityLabel: string | null;
  audioTrack: AudioTrackOption | null;
  requestedMode: RequestedMode;
}): string {
  const lines = [`🍿 <code>${escapeHtml(input.title)}</code>`, "", `🔗 ${input.sourceUrl}`];

  if (input.requestedMode === "audio_mp3") {
    lines.push(`🎵 MP3${languageBadge(input.audioTrack)}`);
  } else if (input.qualityLabel) {
    lines.push(`🎬 ${input.qualityLabel}${languageBadge(input.audioTrack)}`);
  }

  lines.push(`\n<b>Автор_бота:</b> <a href="https://kwork.ru/user/anastasia_n8n_dev">anastasia_n8n_dev</a>`);
  return lines.join("\n");
}

export function truncateCaption(text: string, maxLength = 900): string {
  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength - 1)}…`;
}

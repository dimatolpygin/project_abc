import { formatBytes } from "./url.js";
import {
  encodeCallbackData,
  type AudioTrackOption,
  type DownloadRequestCache,
  type QualityOption,
  type RequestedMode
} from "./types.js";

export interface InlineKeyboardButton {
  text: string;
  callback_data: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

function qualityButtonLabel(option: QualityOption, cachedKeys: Set<string>): string {
  const keyPrefix = `video_quality:${option.requestedQuality}:`;
  const isCached = [...cachedKeys].some((cachedKey) => cachedKey.startsWith(keyPrefix));

  if (isCached) {
    return `🎬 ${option.label} (⚡)`;
  }

  if (option.estimatedSizeBytes) {
    return `🎬 ${option.label} (~${formatBytes(option.estimatedSizeBytes)})`;
  }

  return `🎬 ${option.label}`;
}

export function buildMainKeyboard(
  requestId: string,
  qualityOptions: QualityOption[],
  cachedKeys: Set<string>
): InlineKeyboardMarkup {
  const now = Date.now();
  const rows: InlineKeyboardButton[][] = [];

  for (let index = 0; index < qualityOptions.length; index += 2) {
    const left = qualityOptions[index];
    const right = qualityOptions[index + 1];

    if (!left) {
      continue;
    }

    const row: InlineKeyboardButton[] = [{
      text: qualityButtonLabel(left, cachedKeys),
      callback_data: encodeCallbackData({
        version: "1",
        requestId,
        action: "go",
        mode: "video_quality",
        optionId: left.id,
        audioLanguage: null,
        issuedAt: now
      })
    }];

    if (right) {
      row.push({
        text: qualityButtonLabel(right, cachedKeys),
        callback_data: encodeCallbackData({
          version: "1",
          requestId,
          action: "go",
          mode: "video_quality",
          optionId: right.id,
          audioLanguage: null,
          issuedAt: now
        })
      });
    }

    rows.push(row);
  }

  const audioCached = cachedKeys.has("audio_mp3::");
  rows.push([{
    text: audioCached ? "🎵 Audio (⚡)" : "🎵 Audio",
    callback_data: encodeCallbackData({
      version: "1",
      requestId,
      action: "go",
      mode: "audio_mp3",
      optionId: null,
      audioLanguage: null,
      issuedAt: now
    })
  }]);

  return { inline_keyboard: rows };
}

export function buildAudioLanguageKeyboard(
  requestId: string,
  requestedMode: RequestedMode,
  selectedQuality: QualityOption | null,
  audioTrackOptions: AudioTrackOption[]
): InlineKeyboardMarkup {
  const now = Date.now();
  const rows: InlineKeyboardButton[][] = [];

  for (let index = 0; index < audioTrackOptions.length; index += 2) {
    const left = audioTrackOptions[index];
    const right = audioTrackOptions[index + 1];

    if (!left) {
      continue;
    }

    const row: InlineKeyboardButton[] = [{
      text: left.label,
      callback_data: encodeCallbackData({
        version: "1",
        requestId,
        action: "go",
        mode: requestedMode,
        optionId: selectedQuality?.id ?? null,
        audioLanguage: left.language,
        issuedAt: now
      })
    }];

    if (right) {
      row.push({
        text: right.label,
        callback_data: encodeCallbackData({
          version: "1",
          requestId,
          action: "go",
          mode: requestedMode,
          optionId: selectedQuality?.id ?? null,
          audioLanguage: right.language,
          issuedAt: now
        })
      });
    }

    rows.push(row);
  }

  rows.push([{
    text: "↩ Back",
    callback_data: encodeCallbackData({
      version: "1",
      requestId,
      action: "back",
      mode: null,
      optionId: null,
      audioLanguage: null,
      issuedAt: now
    })
  }]);

  return { inline_keyboard: rows };
}

export function buildRequestCacheKey(
  request: DownloadRequestCache,
  requestedMode: RequestedMode,
  selectedQuality: QualityOption | null,
  selectedAudioTrack: AudioTrackOption | null
): string {
  const qualityLabel = requestedMode === "video_quality" ? selectedQuality?.requestedQuality ?? "" : "";
  const audioLanguage = selectedAudioTrack?.language ?? "";
  return `${requestedMode}:${qualityLabel}:${audioLanguage}`;
}

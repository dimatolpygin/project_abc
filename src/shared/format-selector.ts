import { UserVisibleError } from "./errors.js";
import type {
  AudioLanguage,
  AudioTrackOption,
  QualityOption,
  RequestedMode,
  VideoFormat,
  VideoMetadata
} from "./types.js";

export interface DownloadPlan {
  mode: RequestedMode;
  formatSelector: string;
  outputKind: "video" | "audio";
  targetExtension: "mp4" | "mp3";
  videoProcessing?: "direct" | "transcode";
}

interface RankedQualityOption extends Omit<QualityOption, "id"> {
  rank: number;
  score: number;
}

const COMPATIBLE_VIDEO_CODEC_PREFIXES = ["avc1", "h264"];
const COMPATIBLE_AUDIO_CODEC_PREFIXES = ["mp4a", "aac"];
const VIDEO_OPTIONS_ERROR_MESSAGE =
  "Для этого ролика не найдено совместимых MP4/H.264 вариантов. Попробуйте другой ролик или другое видео.";

function startsWithAny(value: string | null | undefined, prefixes: string[]): boolean {
  if (!value) {
    return false;
  }

  const normalized = value.toLowerCase();
  return prefixes.some((prefix) => normalized.startsWith(prefix));
}

function isMp4CompatibleContainer(format: VideoFormat): boolean {
  const ext = format.ext?.toLowerCase() ?? "";
  const container = format.container?.toLowerCase() ?? "";
  return ext === "mp4" || ext === "m4a" || container.includes("mp4") || container.includes("m4a");
}

function hasVideo(format: VideoFormat): boolean {
  if (format.hasVideo !== undefined) {
    return format.hasVideo;
  }

  return Boolean(format.videoCodec) && format.videoCodec !== "none";
}

function hasAudio(format: VideoFormat): boolean {
  if (format.hasAudio !== undefined) {
    return format.hasAudio;
  }

  return Boolean(format.audioCodec) && format.audioCodec !== "none";
}

function hasKnownHeight(format: VideoFormat): format is VideoFormat & { height: number } {
  return typeof format.height === "number" && format.height > 0;
}

function isCompatibleVideoFormat(format: VideoFormat): boolean {
  if (!hasVideo(format) || !isMp4CompatibleContainer(format)) return false;
  const codec = format.videoCodec;
  if (!codec) return true; // неизвестный кодек в MP4-контейнере — допускаем
  return startsWithAny(codec, COMPATIBLE_VIDEO_CODEC_PREFIXES);
}

function isCompatibleAudioFormat(format: VideoFormat): boolean {
  if (!hasAudio(format) || !isMp4CompatibleContainer(format)) return false;
  const codec = format.audioCodec;
  if (!codec) return true; // неизвестный кодек в MP4-контейнере — допускаем
  return startsWithAny(codec, COMPATIBLE_AUDIO_CODEC_PREFIXES);
}

function isCompatibleProgressiveFormat(format: VideoFormat): boolean {
  return isCompatibleVideoFormat(format) && isCompatibleAudioFormat(format);
}

function isCompatibleVideoOnlyFormat(format: VideoFormat): boolean {
  return isCompatibleVideoFormat(format) && !hasAudio(format);
}

function isCompatibleAudioOnlyFormat(format: VideoFormat): boolean {
  return isCompatibleAudioFormat(format) && !hasVideo(format);
}

function isDownloadableProgressiveFormat(format: VideoFormat): boolean {
  return hasKnownHeight(format) && hasVideo(format) && hasAudio(format);
}

function isDownloadableVideoOnlyFormat(format: VideoFormat): boolean {
  return hasKnownHeight(format) && hasVideo(format) && !hasAudio(format);
}

function isDownloadableAudioOnlyFormat(format: VideoFormat): boolean {
  return hasAudio(format) && !hasVideo(format);
}

function scoreFormat(format: VideoFormat): number {
  const languageScore = format.languagePreference ?? 0;
  return (languageScore * 100_000_000) + ((format.tbrKbps ?? 0) * 10_000) + (format.filesizeBytes ?? 0);
}

function knownCombinedSize(left: number | null | undefined, right: number | null | undefined): number | null {
  if (typeof left !== "number" || typeof right !== "number") {
    return null;
  }

  return left + right;
}

function isWithinUploadLimit(estimatedSizeBytes: number | null, maxUploadBytes: number): boolean {
  return estimatedSizeBytes === null || estimatedSizeBytes <= maxUploadBytes;
}

function normalizeAudioLanguage(language: string | null | undefined): AudioLanguage | null {
  if (!language) {
    return null;
  }

  const normalized = language.toLowerCase();
  if (normalized.startsWith("en")) {
    return "en";
  }

  if (normalized.startsWith("ru")) {
    return "ru";
  }

  return null;
}

function buildAudioTrackLabel(language: AudioLanguage): string {
  if (language === "en") {
    return "🇬🇧 English";
  }

  return "🇷🇺 Русский";
}

function compareAudioFormats(left: VideoFormat, right: VideoFormat): number {
  return scoreFormat(right) - scoreFormat(left);
}

function compareQualityCandidates(left: RankedQualityOption, right: RankedQualityOption): number {
  if (left.rank !== right.rank) {
    return right.rank - left.rank;
  }

  if ((left.estimatedSizeBytes ?? -1) !== (right.estimatedSizeBytes ?? -1)) {
    return (right.estimatedSizeBytes ?? -1) - (left.estimatedSizeBytes ?? -1);
  }

  return right.score - left.score;
}

function buildRankedOption(
  option: Omit<QualityOption, "id">,
  rank: number,
  videoScore: number,
  audioScore: number
): RankedQualityOption {
  return {
    ...option,
    rank,
    score: videoScore + audioScore
  };
}

function pickBestCompatibleAudio(formats: VideoFormat[]): VideoFormat | null {
  const compatibleAudioFormats = formats
    .filter(isCompatibleAudioOnlyFormat)
    .sort(compareAudioFormats);

  return compatibleAudioFormats[0] ?? null;
}

function pickBestDownloadAudio(formats: VideoFormat[]): VideoFormat | null {
  const audioFormats = formats
    .filter(isDownloadableAudioOnlyFormat)
    .sort(compareAudioFormats);

  return audioFormats[0] ?? null;
}

function getQualityRank(source: QualityOption["source"], supportsLanguageSelection: boolean, usesSeparateAudio: boolean): number {
  if (source === "progressive") {
    return 4;
  }

  if (source === "separate") {
    return supportsLanguageSelection ? 5 : 3;
  }

  return usesSeparateAudio ? 2 : 1;
}

function toVideoCodec(format: VideoFormat): string {
  return format.videoCodec ?? "unknown";
}

export function buildAudioTrackOptions(metadata: VideoMetadata, maxUploadBytes: number): AudioTrackOption[] {
  const byLanguage = new Map<AudioLanguage, VideoFormat>();

  for (const format of metadata.formats.filter(isCompatibleAudioOnlyFormat)) {
    const language = normalizeAudioLanguage(format.language ?? null);
    if (!language) {
      continue;
    }

    if (!isWithinUploadLimit(format.filesizeBytes ?? null, maxUploadBytes)) {
      continue;
    }

    const current = byLanguage.get(language);
    if (!current || compareAudioFormats(current, format) > 0) {
      byLanguage.set(language, format);
    }
  }

  return [...byLanguage.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([language, format], index) => ({
      id: `l${index}`,
      language,
      label: buildAudioTrackLabel(language),
      requestedLanguage: language,
      formatId: format.formatId,
      audioCodec: format.audioCodec ?? null,
      filesizeBytes: format.filesizeBytes ?? null
    }));
}

export function buildQualityOptions(
  metadata: VideoMetadata,
  maxUploadBytes: number,
  audioTrackOptions: AudioTrackOption[] = buildAudioTrackOptions(metadata, maxUploadBytes)
): QualityOption[] {
  const grouped = new Map<number, RankedQualityOption>();
  const bestCompatibleAudio = pickBestCompatibleAudio(metadata.formats);
  const bestDownloadAudio = pickBestDownloadAudio(metadata.formats);
  const supportsLanguageSelection = audioTrackOptions.length > 0;
  const allowTranscodeFallback = metadata.platform !== "youtube";

  for (const format of metadata.formats) {
    const height = format.height ?? null;
    if (!height) {
      continue;
    }

    if (isCompatibleProgressiveFormat(format)) {
      const estimatedSizeBytes = format.filesizeBytes ?? null;
      if (!isWithinUploadLimit(estimatedSizeBytes, maxUploadBytes)) {
        continue;
      }

      const option = buildRankedOption(
        {
          label: `${height}p`,
          requestedQuality: `${height}p mp4/h264`,
          height,
          estimatedSizeBytes,
          videoFormatId: format.formatId,
          defaultAudioFormatId: null,
          defaultAudioLanguage: null,
          videoCodec: toVideoCodec(format),
          audioCodec: format.audioCodec ?? null,
          source: "progressive",
          supportsAudioSelection: false
        },
        getQualityRank("progressive", supportsLanguageSelection, false),
        scoreFormat(format),
        0
      );

      const current = grouped.get(height);
      if (!current || compareQualityCandidates(current, option) > 0) {
        grouped.set(height, option);
      }

      continue;
    }

    if (isCompatibleVideoOnlyFormat(format) && bestCompatibleAudio) {
      const estimatedSizeBytes = knownCombinedSize(format.filesizeBytes ?? null, bestCompatibleAudio.filesizeBytes ?? null);
      if (!isWithinUploadLimit(estimatedSizeBytes, maxUploadBytes)) {
        continue;
      }

      const defaultAudioLanguage = normalizeAudioLanguage(bestCompatibleAudio.language ?? null);
      const option = buildRankedOption(
        {
          label: `${height}p`,
          requestedQuality: `${height}p mp4/h264`,
          height,
          estimatedSizeBytes,
          videoFormatId: format.formatId,
          defaultAudioFormatId: bestCompatibleAudio.formatId,
          defaultAudioLanguage,
          videoCodec: toVideoCodec(format),
          audioCodec: bestCompatibleAudio.audioCodec ?? null,
          source: "separate",
          supportsAudioSelection: supportsLanguageSelection
        },
        getQualityRank("separate", supportsLanguageSelection, true),
        scoreFormat(format),
        scoreFormat(bestCompatibleAudio)
      );

      const current = grouped.get(height);
      if (!current || compareQualityCandidates(current, option) > 0) {
        grouped.set(height, option);
      }

      continue;
    }

    if (!allowTranscodeFallback) {
      continue;
    }

    if (isDownloadableVideoOnlyFormat(format) && bestDownloadAudio) {
      const estimatedSizeBytes = knownCombinedSize(format.filesizeBytes ?? null, bestDownloadAudio.filesizeBytes ?? null);
      if (!isWithinUploadLimit(estimatedSizeBytes, maxUploadBytes)) {
        continue;
      }

      const option = buildRankedOption(
        {
          label: `${height}p`,
          requestedQuality: `${height}p mp4/h264`,
          height,
          estimatedSizeBytes,
          videoFormatId: format.formatId,
          defaultAudioFormatId: bestDownloadAudio.formatId,
          defaultAudioLanguage: null,
          videoCodec: toVideoCodec(format),
          audioCodec: bestDownloadAudio.audioCodec ?? null,
          source: "transcode",
          supportsAudioSelection: false
        },
        getQualityRank("transcode", supportsLanguageSelection, true),
        scoreFormat(format),
        scoreFormat(bestDownloadAudio)
      );

      const current = grouped.get(height);
      if (!current || compareQualityCandidates(current, option) > 0) {
        grouped.set(height, option);
      }

      continue;
    }

    if (isDownloadableProgressiveFormat(format)) {
      const estimatedSizeBytes = format.filesizeBytes ?? null;
      if (!isWithinUploadLimit(estimatedSizeBytes, maxUploadBytes)) {
        continue;
      }

      const option = buildRankedOption(
        {
          label: `${height}p`,
          requestedQuality: `${height}p mp4/h264`,
          height,
          estimatedSizeBytes,
          videoFormatId: format.formatId,
          defaultAudioFormatId: null,
          defaultAudioLanguage: null,
          videoCodec: toVideoCodec(format),
          audioCodec: format.audioCodec ?? null,
          source: "transcode",
          supportsAudioSelection: false
        },
        getQualityRank("transcode", supportsLanguageSelection, false),
        scoreFormat(format),
        0
      );

      const current = grouped.get(height);
      if (!current || compareQualityCandidates(current, option) > 0) {
        grouped.set(height, option);
      }
    }
  }

  return [...grouped.values()]
    .sort((left, right) => right.height - left.height || compareQualityCandidates(left, right))
    .map(({ rank: _rank, score: _score, ...option }, index) => ({
      ...option,
      id: `q${index}`
    }));
}

export function assertHasQualityOptions(
  metadata: VideoMetadata,
  maxUploadBytes: number,
  audioTrackOptions: AudioTrackOption[] = buildAudioTrackOptions(metadata, maxUploadBytes)
): QualityOption[] {
  const qualityOptions = buildQualityOptions(metadata, maxUploadBytes, audioTrackOptions);

  if (qualityOptions.length === 0) {
    throw new UserVisibleError(VIDEO_OPTIONS_ERROR_MESSAGE);
  }

  return qualityOptions;
}

export function shouldPromptForAudioLanguage(selectedQuality: QualityOption, audioTrackOptions: AudioTrackOption[]): boolean {
  return selectedQuality.source === "separate" && selectedQuality.supportsAudioSelection && audioTrackOptions.length > 0;
}

export function getQualityOptionById(qualityOptions: QualityOption[], optionId: string | null): QualityOption {
  const option = qualityOptions.find((qualityOption) => qualityOption.id === optionId);

  if (!option) {
    throw new UserVisibleError("Выбранное качество больше недоступно. Пришлите ссылку заново.");
  }

  return option;
}

export function getAudioTrackByLanguage(
  audioTrackOptions: AudioTrackOption[],
  audioLanguage: AudioLanguage | null
): AudioTrackOption {
  const option = audioTrackOptions.find((audioTrackOption) => audioTrackOption.language === audioLanguage);

  if (!option) {
    throw new UserVisibleError("Выбранная аудиодорожка больше недоступна. Пришлите ссылку заново.");
  }

  return option;
}

export function formatRequestedQualityLabel(
  selectedQuality: QualityOption | null,
  selectedAudioTrack: AudioTrackOption | null,
  requestedMode: RequestedMode
): string | null {
  if (requestedMode === "audio_mp3") {
    return selectedAudioTrack ? `mp3 ${selectedAudioTrack.language}` : "mp3";
  }

  if (!selectedQuality) {
    return null;
  }

  const resolvedLanguage = selectedAudioTrack?.language ?? selectedQuality.defaultAudioLanguage;
  return resolvedLanguage ? `${selectedQuality.height}p ${resolvedLanguage}` : `${selectedQuality.height}p`;
}

export function selectDownloadPlan(
  requestedMode: RequestedMode,
  maxUploadBytes: number,
  selectedQuality: QualityOption | null = null,
  selectedAudioTrack: AudioTrackOption | null = null
): DownloadPlan {
  switch (requestedMode) {
    case "video_quality": {
      if (!selectedQuality) {
        throw new UserVisibleError("Не удалось определить выбранное качество видео.");
      }

      if (!isWithinUploadLimit(selectedQuality.estimatedSizeBytes, maxUploadBytes)) {
        throw new UserVisibleError("Выбранное качество превышает лимит отправки в 2 GB.");
      }

      const resolvedAudioFormatId = selectedAudioTrack?.formatId ?? selectedQuality.defaultAudioFormatId;

      return {
        mode: requestedMode,
        formatSelector: resolvedAudioFormatId
          ? `${selectedQuality.videoFormatId}+${resolvedAudioFormatId}`
          : selectedQuality.videoFormatId,
        outputKind: "video",
        targetExtension: "mp4",
        videoProcessing: selectedQuality.source === "transcode" ? "transcode" : "direct"
      };
    }
    case "audio_mp3":
      return {
        mode: requestedMode,
        formatSelector: selectedAudioTrack?.formatId ?? "bestaudio/best",
        outputKind: "audio",
        targetExtension: "mp3"
      };
  }
}

export function assertWithinUploadLimit(fileSizeBytes: number, maxUploadBytes: number): void {
  if (fileSizeBytes > maxUploadBytes) {
    throw new UserVisibleError("Итоговый файл превысил лимит в 2 GB и не может быть отправлен через бота.");
  }
}

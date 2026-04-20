import { UserVisibleError } from "./errors.js";
import type { QualityOption, RequestedMode, VideoFormat, VideoMetadata } from "./types.js";

export interface DownloadPlan {
  mode: RequestedMode;
  formatSelector: string;
  outputKind: "video" | "audio";
  targetExtension: "mp4" | "mp3";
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

function isCompatibleVideoFormat(format: VideoFormat): boolean {
  return hasVideo(format) && startsWithAny(format.videoCodec, COMPATIBLE_VIDEO_CODEC_PREFIXES) && isMp4CompatibleContainer(format);
}

function isCompatibleAudioFormat(format: VideoFormat): boolean {
  return hasAudio(format) && startsWithAny(format.audioCodec, COMPATIBLE_AUDIO_CODEC_PREFIXES) && isMp4CompatibleContainer(format);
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

function formatEstimatedSize(sizeBytes: number): string {
  const megabytes = sizeBytes / (1024 * 1024);

  if (megabytes >= 1024) {
    const gigabytes = megabytes / 1024;
    return `${gigabytes.toFixed(gigabytes >= 10 ? 0 : 1)} GB`;
  }

  return `${Math.max(1, Math.round(megabytes))} MB`;
}

function buildOptionLabel(height: number, estimatedSizeBytes: number | null): string {
  if (!estimatedSizeBytes) {
    return `${height}p`;
  }

  return `${height}p (~${formatEstimatedSize(estimatedSizeBytes)})`;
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

function scoreFormat(format: VideoFormat): number {
  return (format.tbrKbps ?? 0) * 10_000 + (format.filesizeBytes ?? 0);
}

function rankQualityOption(option: Omit<QualityOption, "id">, videoScore: number, audioScore: number): RankedQualityOption {
  const rank = option.source === "progressive" ? 2 : 1;
  return {
    ...option,
    rank,
    score: videoScore + audioScore
  };
}

function compareRankedOptions(left: RankedQualityOption, right: RankedQualityOption): number {
  if (left.rank !== right.rank) {
    return right.rank - left.rank;
  }

  if ((left.estimatedSizeBytes ?? -1) !== (right.estimatedSizeBytes ?? -1)) {
    return (right.estimatedSizeBytes ?? -1) - (left.estimatedSizeBytes ?? -1);
  }

  return right.score - left.score;
}

function pickBestCompatibleAudio(formats: VideoFormat[]): VideoFormat | null {
  const compatibleAudioFormats = formats
    .filter(isCompatibleAudioOnlyFormat)
    .sort((left, right) => scoreFormat(right) - scoreFormat(left));

  return compatibleAudioFormats[0] ?? null;
}

export function buildQualityOptions(metadata: VideoMetadata, maxUploadBytes: number): QualityOption[] {
  const grouped = new Map<number, RankedQualityOption>();
  const bestAudio = pickBestCompatibleAudio(metadata.formats);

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

      const option = rankQualityOption(
        {
          label: buildOptionLabel(height, estimatedSizeBytes),
          requestedQuality: `${height}p mp4/h264`,
          height,
          estimatedSizeBytes,
          videoFormatId: format.formatId,
          audioFormatId: null,
          videoCodec: format.videoCodec ?? "avc1",
          audioCodec: format.audioCodec ?? null,
          source: "progressive"
        },
        scoreFormat(format),
        0
      );

      const current = grouped.get(height);
      if (!current || compareRankedOptions(current, option) > 0) {
        grouped.set(height, option);
      }

      continue;
    }

    if (isCompatibleVideoOnlyFormat(format) && bestAudio) {
      const estimatedSizeBytes = knownCombinedSize(format.filesizeBytes ?? null, bestAudio.filesizeBytes ?? null);
      if (!isWithinUploadLimit(estimatedSizeBytes, maxUploadBytes)) {
        continue;
      }

      const option = rankQualityOption(
        {
          label: buildOptionLabel(height, estimatedSizeBytes),
          requestedQuality: `${height}p mp4/h264`,
          height,
          estimatedSizeBytes,
          videoFormatId: format.formatId,
          audioFormatId: bestAudio.formatId,
          videoCodec: format.videoCodec ?? "avc1",
          audioCodec: bestAudio.audioCodec ?? null,
          source: "separate"
        },
        scoreFormat(format),
        scoreFormat(bestAudio)
      );

      const current = grouped.get(height);
      if (!current || compareRankedOptions(current, option) > 0) {
        grouped.set(height, option);
      }
    }
  }

  const ordered = [...grouped.values()]
    .sort((left, right) => right.height - left.height || compareRankedOptions(left, right))
    .map(({ rank: _rank, score: _score, ...option }, index) => ({
      ...option,
      id: `q${index}`
    }));

  return ordered;
}

export function assertHasQualityOptions(metadata: VideoMetadata, maxUploadBytes: number): QualityOption[] {
  const qualityOptions = buildQualityOptions(metadata, maxUploadBytes);

  if (qualityOptions.length === 0) {
    throw new UserVisibleError(VIDEO_OPTIONS_ERROR_MESSAGE);
  }

  return qualityOptions;
}

export function getQualityOptionById(qualityOptions: QualityOption[], optionId: string | null): QualityOption {
  const option = qualityOptions.find((qualityOption) => qualityOption.id === optionId);

  if (!option) {
    throw new UserVisibleError("Выбранное качество больше недоступно. Пришлите ссылку заново.");
  }

  return option;
}

export function selectDownloadPlan(
  requestedMode: RequestedMode,
  maxUploadBytes: number,
  selectedQuality: QualityOption | null = null
): DownloadPlan {
  switch (requestedMode) {
    case "video_quality": {
      if (!selectedQuality) {
        throw new UserVisibleError("Не удалось определить выбранное качество видео.");
      }

      if (!isWithinUploadLimit(selectedQuality.estimatedSizeBytes, maxUploadBytes)) {
        throw new UserVisibleError("Выбранное качество превышает лимит отправки в 2 GB.");
      }

      return {
        mode: requestedMode,
        formatSelector: selectedQuality.audioFormatId
          ? `${selectedQuality.videoFormatId}+${selectedQuality.audioFormatId}`
          : selectedQuality.videoFormatId,
        outputKind: "video",
        targetExtension: "mp4"
      };
    }
    case "audio_mp3":
      return {
        mode: requestedMode,
        formatSelector: "bestaudio/best",
        outputKind: "audio",
        targetExtension: "mp3"
      };
  }
}

export function assertWithinUploadLimit(fileSizeBytes: number, maxUploadBytes: number): void {
  if (fileSizeBytes > maxUploadBytes) {
    throw new UserVisibleError("РС‚РѕРіРѕРІС‹Р№ С„Р°Р№Р» РїСЂРµРІС‹СЃРёР» Р»РёРјРёС‚ РІ 2 GB Рё РЅРµ РјРѕР¶РµС‚ Р±С‹С‚СЊ РѕС‚РїСЂР°РІР»РµРЅ С‡РµСЂРµР· Р±РѕС‚Р°.");
  }
}

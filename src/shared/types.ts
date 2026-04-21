import { z } from "zod";

function parseTelegramUserIdList(raw: string | undefined): number[] {
  if (!raw?.trim()) {
    return [];
  }

  const values = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .map((item) => Number(item));

  const invalid = values.find((value) => !Number.isSafeInteger(value) || value <= 0);
  if (invalid !== undefined) {
    throw new Error("ADMIN_TELEGRAM_USER_IDS must be a comma-separated list of positive integers");
  }

  return [...new Set(values)];
}

export const RequestedModeSchema = z.enum([
  "video_quality",
  "audio_mp3",
]);

export const CallbackActionSchema = z.enum([
  "go",
  "back",
]);

export const AudioLanguageSchema = z.enum([
  "en",
  "ru",
]);

export const JobStatusSchema = z.enum([
  "queued",
  "downloading",
  "converting",
  "uploading",
  "done",
  "failed",
]);

export const PlatformSchema = z.enum(["youtube", "rutube", "generic"]);
export const SaveModeSchema = z.enum(["on", "off"]);

export const EnvSchema = z.object({
  BOT_TOKEN: z.string().min(1),
  TELEGRAM_LOCAL_API_BASE: z.string().url().default("http://localhost:8081"),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  REDIS_URL: z.string().min(1),
  DOWNLOAD_DIR: z.string().default("./downloads"),
  SAVE: SaveModeSchema.default("on"),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(2000),
  PREPARE_CONCURRENCY: z.coerce.number().int().positive().default(2),
  JOB_CONCURRENCY: z.coerce.number().int().positive().default(1),
  JOB_TTL_HOURS: z.coerce.number().int().positive().default(6),
  CALLBACK_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  RATE_LIMIT_ACTIVE_PER_USER: z.coerce.number().int().positive().default(1),
  RATE_LIMIT_WINDOW_REQUESTS: z.coerce.number().int().positive().default(3),
  RATE_LIMIT_WINDOW_MINUTES: z.coerce.number().int().positive().default(10),
  QUEUE_GLOBAL_MAX_WAITING: z.coerce.number().int().nonnegative().default(300),
  USER_DAILY_JOB_LIMIT: z.coerce.number().int().nonnegative().default(10),
  JOB_RETRY_ATTEMPTS: z.coerce.number().int().nonnegative().default(2),
  JOB_RETRY_BACKOFF_MS: z.coerce.number().int().positive().default(30_000),
  ACTIVE_JOB_HEARTBEAT_SECONDS: z.coerce.number().int().positive().default(90),
  ADMIN_TELEGRAM_USER_IDS: z.string().optional().transform(parseTelegramUserIdList),
  YTDLP_PATH: z.string().optional(),
  FFMPEG_PATH: z.string().optional(),
  YTDLP_CONFIG_FILE: z.string().optional(),
  YTDLP_COOKIES_FILE: z.string().optional(),
  YTDLP_COOKIES_FROM_BROWSER: z.string().optional(),
  YTDLP_PROXY: z.string().optional(),
  YTDLP_JS_RUNTIME: z.string().optional(),
  TELEGRAM_FILE_PATH_BASE: z.string().optional(),
  PROXY_URL: z.string().optional()
});

export const BotTokenEnvSchema = z.object({
  BOT_TOKEN: z.string().min(1)
});

export const CallbackPayloadSchema = z.object({
  version: z.literal("1"),
  requestId: z.string().uuid(),
  action: CallbackActionSchema,
  mode: RequestedModeSchema.nullable(),
  optionId: z.string().regex(/^q\d+$/u).nullable(),
  audioLanguage: AudioLanguageSchema.nullable(),
  issuedAt: z.number().int().positive()
}).superRefine((value, ctx) => {
  if (value.action === "back") {
    if (value.mode !== null || value.optionId !== null || value.audioLanguage !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Back callback must not include mode, optionId or audioLanguage"
      });
    }

    return;
  }

  if (value.mode === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Go callback requires mode",
      path: ["mode"]
    });
    return;
  }

  if (value.mode === "video_quality" && !value.optionId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Video quality callback requires optionId",
      path: ["optionId"]
    });
  }

  if (value.mode === "audio_mp3" && value.optionId !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Audio callback must not include optionId",
      path: ["optionId"]
    });
  }
});

export const VideoFormatSchema = z.object({
  formatId: z.string(),
  ext: z.string().nullable().optional(),
  container: z.string().nullable().optional(),
  width: z.number().int().nullable().optional(),
  height: z.number().int().nullable().optional(),
  filesizeBytes: z.number().int().positive().nullable().optional(),
  videoCodec: z.string().nullable().optional(),
  audioCodec: z.string().nullable().optional(),
  hasVideo: z.boolean().optional(),
  hasAudio: z.boolean().optional(),
  formatNote: z.string().nullable().optional(),
  protocol: z.string().nullable().optional(),
  tbrKbps: z.number().nullable().optional(),
  language: z.string().nullable().optional(),
  languagePreference: z.number().nullable().optional()
});

export const AudioTrackOptionSchema = z.object({
  id: z.string().regex(/^l\d+$/u),
  language: AudioLanguageSchema,
  label: z.string().min(1),
  requestedLanguage: z.string().min(1),
  formatId: z.string().min(1),
  audioCodec: z.string().nullable(),
  filesizeBytes: z.number().int().positive().nullable()
});

export const QualityOptionSchema = z.object({
  id: z.string().regex(/^q\d+$/u),
  label: z.string().min(1),
  requestedQuality: z.string().min(1),
  height: z.number().int().positive(),
  estimatedSizeBytes: z.number().int().positive().nullable(),
  videoFormatId: z.string().min(1),
  defaultAudioFormatId: z.string().nullable(),
  defaultAudioLanguage: AudioLanguageSchema.nullable(),
  videoCodec: z.string().min(1),
  audioCodec: z.string().nullable(),
  source: z.enum(["progressive", "separate", "transcode"]),
  supportsAudioSelection: z.boolean()
});

export const VideoMetadataSchema = z.object({
  sourceUrl: z.string().url(),
  originalUrl: z.string().url(),
  title: z.string().min(1),
  durationSeconds: z.number().int().nonnegative().nullable(),
  thumbnailUrl: z.string().url().nullable(),
  platform: PlatformSchema,
  extractorKey: z.string().nullable(),
  uploader: z.string().nullable(),
  isLive: z.boolean(),
  availability: z.string().nullable(),
  formats: z.array(VideoFormatSchema)
});

export const DownloadRequestCacheSchema = z.object({
  requestId: z.string().uuid(),
  telegramUserId: z.number().int().positive(),
  sourceUrl: z.string().url(),
  title: z.string().min(1),
  durationSeconds: z.number().int().nonnegative().nullable(),
  thumbnailUrl: z.string().url().nullable(),
  platform: PlatformSchema,
  extractorKey: z.string().nullable(),
  qualityOptions: z.array(QualityOptionSchema),
  audioTrackOptions: z.array(AudioTrackOptionSchema),
  createdAt: z.string().datetime()
});

const QueueChatIdSchema = z.union([z.number().int(), z.string()]);

export const PrepareJobPayloadSchema = z.object({
  requestId: z.string().uuid(),
  telegramUserId: z.number().int().positive(),
  chatId: QueueChatIdSchema,
  sourceUrl: z.string().url(),
  checkingMessageId: z.number().int().positive(),
  correlationId: z.string().min(1)
});

export const QueueJobPayloadSchema = z.object({
  jobId: z.string().uuid(),
  requestId: z.string().uuid(),
  telegramUserId: z.number().int().positive(),
  chatId: QueueChatIdSchema,
  sourceUrl: z.string().url(),
  requestedMode: RequestedModeSchema,
  selectedQuality: QualityOptionSchema.nullable(),
  selectedAudioTrack: AudioTrackOptionSchema.nullable(),
  statusMessageId: z.number().int().positive(),
  correlationId: z.string().min(1),
  sourceTitle: z.string().min(1)
}).superRefine((value, ctx) => {
  if (value.requestedMode === "video_quality" && !value.selectedQuality) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Video jobs require selectedQuality",
      path: ["selectedQuality"]
    });
  }

  if (value.requestedMode === "audio_mp3" && value.selectedQuality !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Audio jobs must not include selectedQuality",
      path: ["selectedQuality"]
    });
  }
});

export type Env = z.infer<typeof EnvSchema>;
export type BotTokenEnv = z.infer<typeof BotTokenEnvSchema>;
export type RequestedMode = z.infer<typeof RequestedModeSchema>;
export type CallbackAction = z.infer<typeof CallbackActionSchema>;
export type AudioLanguage = z.infer<typeof AudioLanguageSchema>;
export type JobStatus = z.infer<typeof JobStatusSchema>;
export type Platform = z.infer<typeof PlatformSchema>;
export type SaveMode = z.infer<typeof SaveModeSchema>;
export type CallbackPayload = z.infer<typeof CallbackPayloadSchema>;
export type VideoFormat = z.infer<typeof VideoFormatSchema>;
export type AudioTrackOption = z.infer<typeof AudioTrackOptionSchema>;
export type QualityOption = z.infer<typeof QualityOptionSchema>;
export type VideoMetadata = z.infer<typeof VideoMetadataSchema>;
export type DownloadRequestCache = z.infer<typeof DownloadRequestCacheSchema>;
export type PrepareJobPayload = z.infer<typeof PrepareJobPayloadSchema>;
export type QueueJobPayload = z.infer<typeof QueueJobPayloadSchema>;
export interface ActiveJobLease {
  jobId: string;
  telegramUserId: number;
  heartbeatAt: string;
}

const CALLBACK_ACTION_TO_CODE: Record<CallbackAction, string> = {
  go: "g",
  back: "b"
};

const CALLBACK_CODE_TO_ACTION: Record<string, CallbackAction> = {
  g: "go",
  b: "back"
};

const CALLBACK_MODE_TO_CODE: Record<RequestedMode, string> = {
  video_quality: "vq",
  audio_mp3: "a"
};

const CALLBACK_CODE_TO_MODE: Record<string, RequestedMode> = {
  vq: "video_quality",
  a: "audio_mp3"
};

export function encodeCallbackData(payload: CallbackPayload): string {
  return [
    payload.version,
    payload.requestId,
    CALLBACK_ACTION_TO_CODE[payload.action],
    payload.mode ? CALLBACK_MODE_TO_CODE[payload.mode] : "-",
    payload.optionId ?? "-",
    payload.audioLanguage ?? "-",
    String(payload.issuedAt)
  ].join("|");
}

export function decodeCallbackData(raw: string): CallbackPayload | null {
  const [version, requestId, actionCode, modeCode, optionId, audioLanguage, issuedAt] = raw.split("|");

  const parsed = CallbackPayloadSchema.safeParse({
    version,
    requestId,
    action: CALLBACK_CODE_TO_ACTION[actionCode ?? ""],
    mode: modeCode && modeCode !== "-" ? CALLBACK_CODE_TO_MODE[modeCode] : null,
    optionId: optionId && optionId !== "-" ? optionId : null,
    audioLanguage: audioLanguage && audioLanguage !== "-" ? audioLanguage : null,
    issuedAt: Number(issuedAt)
  });

  return parsed.success ? parsed.data : null;
}

export function maxUploadBytesFromEnv(env: Env): number {
  return env.MAX_UPLOAD_MB * 1024 * 1024;
}

export function isAdminTelegramUser(env: Env, telegramUserId: number): boolean {
  return env.ADMIN_TELEGRAM_USER_IDS.includes(telegramUserId);
}

export function shouldDeleteDownloads(env: Env): boolean {
  return env.SAVE === "on";
}

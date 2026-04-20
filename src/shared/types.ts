import { z } from "zod";

export const RequestedModeSchema = z.enum([
  "video_quality",
  "audio_mp3",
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

export const EnvSchema = z.object({
  BOT_TOKEN: z.string().min(1),
  TELEGRAM_LOCAL_API_BASE: z.string().url().default("http://localhost:8081"),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  REDIS_URL: z.string().min(1),
  DOWNLOAD_DIR: z.string().default("./downloads"),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(2000),
  JOB_CONCURRENCY: z.coerce.number().int().positive().default(2),
  JOB_TTL_HOURS: z.coerce.number().int().positive().default(6),
  CALLBACK_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  RATE_LIMIT_ACTIVE_PER_USER: z.coerce.number().int().positive().default(1),
  RATE_LIMIT_WINDOW_REQUESTS: z.coerce.number().int().positive().default(3),
  RATE_LIMIT_WINDOW_MINUTES: z.coerce.number().int().positive().default(10),
  YTDLP_PATH: z.string().optional(),
  FFMPEG_PATH: z.string().optional(),
  YTDLP_CONFIG_FILE: z.string().optional(),
  YTDLP_COOKIES_FILE: z.string().optional(),
  YTDLP_PROXY: z.string().optional(),
  YTDLP_JS_RUNTIME: z.string().optional(),
  TELEGRAM_FILE_PATH_BASE: z.string().optional()
});

export const BotTokenEnvSchema = z.object({
  BOT_TOKEN: z.string().min(1)
});

export const CallbackPayloadSchema = z.object({
  version: z.literal("1"),
  requestId: z.string().uuid(),
  mode: RequestedModeSchema,
  optionId: z.string().regex(/^q\d+$/u).nullable(),
  issuedAt: z.number().int().positive()
}).superRefine((value, ctx) => {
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
  tbrKbps: z.number().nullable().optional()
});

export const QualityOptionSchema = z.object({
  id: z.string().regex(/^q\d+$/u),
  label: z.string().min(1),
  requestedQuality: z.string().min(1),
  height: z.number().int().positive(),
  estimatedSizeBytes: z.number().int().positive().nullable(),
  videoFormatId: z.string().min(1),
  audioFormatId: z.string().nullable(),
  videoCodec: z.string().min(1),
  audioCodec: z.string().nullable(),
  source: z.enum(["progressive", "separate"])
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
  createdAt: z.string().datetime()
});

export const QueueJobPayloadSchema = z.object({
  jobId: z.string().uuid(),
  requestId: z.string().uuid(),
  telegramUserId: z.number().int().positive(),
  chatId: z.union([z.number().int(), z.string()]),
  sourceUrl: z.string().url(),
  requestedMode: RequestedModeSchema,
  selectedQuality: QualityOptionSchema.nullable(),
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
export type JobStatus = z.infer<typeof JobStatusSchema>;
export type Platform = z.infer<typeof PlatformSchema>;
export type CallbackPayload = z.infer<typeof CallbackPayloadSchema>;
export type VideoFormat = z.infer<typeof VideoFormatSchema>;
export type QualityOption = z.infer<typeof QualityOptionSchema>;
export type VideoMetadata = z.infer<typeof VideoMetadataSchema>;
export type DownloadRequestCache = z.infer<typeof DownloadRequestCacheSchema>;
export type QueueJobPayload = z.infer<typeof QueueJobPayloadSchema>;

const CALLBACK_MODE_TO_CODE: Record<RequestedMode, string> = {
  video_quality: "vq",
  audio_mp3: "a"
};

const CALLBACK_CODE_TO_MODE: Record<string, RequestedMode> = {
  vq: "video_quality",
  a: "audio_mp3"
};

export function encodeCallbackData(payload: CallbackPayload): string {
  return `${payload.version}|${payload.requestId}|${CALLBACK_MODE_TO_CODE[payload.mode]}|${payload.optionId ?? "-"}|${payload.issuedAt}`;
}

export function decodeCallbackData(raw: string): CallbackPayload | null {
  const [version, requestId, modeCode, optionId, issuedAt] = raw.split("|");

  const parsed = CallbackPayloadSchema.safeParse({
    version,
    requestId,
    mode: CALLBACK_CODE_TO_MODE[modeCode ?? ""],
    optionId: optionId && optionId !== "-" ? optionId : null,
    issuedAt: Number(issuedAt)
  });

  return parsed.success ? parsed.data : null;
}

export function maxUploadBytesFromEnv(env: Env): number {
  return env.MAX_UPLOAD_MB * 1024 * 1024;
}

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Logger } from "pino";
import { resolveFfmpegPath, resolveYtDlpPath } from "./binaries.js";
import { UserVisibleError } from "./errors.js";
import { assertWithinUploadLimit, selectDownloadPlan } from "./format-selector.js";
import { detectPlatform } from "./url.js";
import type { AudioTrackOption, Env, QualityOption, RequestedMode, VideoFormat, VideoMetadata } from "./types.js";
import { VideoMetadataSchema } from "./types.js";

interface DownloadMediaInput {
  env: Env;
  sourceUrl: string;
  requestedMode: RequestedMode;
  selectedQuality?: QualityOption | null;
  selectedAudioTrack?: AudioTrackOption | null;
  jobId: string;
  logger: Logger;
  onProgress?: (progressPercent: number) => Promise<void> | void;
}

export interface DownloadResult {
  localPath: string;
  fileName: string;
  fileSizeBytes: number;
  outputKind: "video" | "audio";
}

interface ProcessResult {
  stdout: string;
  stderr: string;
}

interface ProgressProcessResult {
  detectedFile: string | null;
}

interface YTDlpProgress {
  percent?: number;
}

interface YTDlpProcessEmitter {
  ytDlpProcess?: ChildProcessWithoutNullStreams;
  once(event: "close", listener: (code: number | null) => void): this;
  once(event: "error", listener: (error: Error) => void): this;
  on(event: "progress", listener: (progress: YTDlpProgress) => void): this;
}

interface YTDlpWrapInstance {
  exec(ytDlpArguments?: string[]): YTDlpProcessEmitter;
}

type YTDlpWrapConstructor = new (binaryPath?: string) => YTDlpWrapInstance;

const YOUTUBE_AUTH_COOKIE_NAMES = ["LOGIN_INFO", "SID", "HSID", "SSID", "SAPISID", "APISID", "__Secure-1PSID", "__Secure-3PSID"];

const YTDLP_PROCESS_ERROR_MESSAGE = "Не удалось обработать видео через yt-dlp/ffmpeg.";
const YTDLP_BROWSER_COOKIES_ERROR_MESSAGE =
  "Не удалось прочитать cookies из браузера. Бот настроен на работу через cookies.txt: отключите --cookies-from-browser и используйте файл cookies.";
const YTDLP_COOKIES_FILE_ERROR_MESSAGE =
  "Не удалось прочитать файл cookies.txt. Проверьте путь, формат Netscape и права доступа к файлу.";
const YTDLP_YOUTUBE_AUTH_ERROR_MESSAGE =
  "YouTube запросил авторизацию, но текущие cookies.txt не подошли. Обновите cookies и попробуйте снова.";

const require = createRequire(import.meta.url);
const YTDlpWrapModule = require("yt-dlp-wrap-plus") as
  | YTDlpWrapConstructor
  | { default: YTDlpWrapConstructor };
const YTDlpWrapClass: YTDlpWrapConstructor =
  typeof YTDlpWrapModule === "function" ? YTDlpWrapModule : YTDlpWrapModule.default;

function buildYtDlpWrap(env: Env): YTDlpWrapInstance {
  return new YTDlpWrapClass(resolveYtDlpPath(env));
}

function shouldUseCookiesForPlatform(platform: string | null): boolean {
  return platform === "youtube";
}

function shouldUseCookiesForUrl(sourceUrl: string): boolean {
  return shouldUseCookiesForPlatform(detectPlatform(sourceUrl, null));
}

function buildCommonArgs(env: Env, options: { includeCookies: boolean }): string[] {
  const args: string[] = [];

  if (env.YTDLP_CONFIG_FILE?.trim()) {
    args.push("--config-location", env.YTDLP_CONFIG_FILE.trim());
  }

  if (options.includeCookies && env.YTDLP_COOKIES_FILE?.trim()) {
    args.push("--cookies", env.YTDLP_COOKIES_FILE.trim());
  }

  if (env.YTDLP_PROXY?.trim()) {
    args.push("--proxy", env.YTDLP_PROXY.trim());
  }

  if (env.YTDLP_JS_RUNTIME?.trim()) {
    args.push("--js-runtimes", env.YTDLP_JS_RUNTIME.trim());
  }

  return args;
}

function collectYtDlpErrorText(error: unknown, stderr: string): string {
  const parts = [stderr];

  if (error instanceof Error && error.message) {
    parts.push(error.message);
  } else if (typeof error === "string") {
    parts.push(error);
  }

  return parts.filter((part) => part.length > 0).join("\n");
}

export function mapYtDlpErrorToUserMessage(error: unknown, stderr: string): string {
  const combined = collectYtDlpErrorText(error, stderr);
  const normalized = combined.toLowerCase();

  const youtubeAuthMarkers = [
    "sign in to confirm you're not a bot",
    "sign in to confirm you’re not a bot",
    "sign in to confirm you�re not a bot",
    "use --cookies-from-browser or --cookies",
    "cookies are no longer valid",
    "please sign in",
    "login required",
    "members-only",
    "private video",
    "age-restricted"
  ];

  if (youtubeAuthMarkers.some((marker) => normalized.includes(marker))) {
    return YTDLP_YOUTUBE_AUTH_ERROR_MESSAGE;
  }

  if (
    normalized.includes("could not copy chrome cookie database") ||
    normalized.includes("browser cookie database")
  ) {
    return YTDLP_BROWSER_COOKIES_ERROR_MESSAGE;
  }

  if (
    normalized.includes("cookies.txt") ||
    normalized.includes("cookie file") ||
    normalized.includes("cookies file") ||
    normalized.includes("netscape format")
  ) {
    const cookieFileFailureMarkers = [
      "does not exist",
      "not found",
      "no such file",
      "failed to open",
      "permission denied",
      "could not read",
      "cannot read",
      "unable to read",
      "netscape format"
    ];

    if (cookieFileFailureMarkers.some((marker) => normalized.includes(marker))) {
      return YTDLP_COOKIES_FILE_ERROR_MESSAGE;
    }
  }

  return YTDLP_PROCESS_ERROR_MESSAGE;
}

function isYoutubeAuthError(error: unknown, stderr: string): boolean {
  return mapYtDlpErrorToUserMessage(error, stderr) === YTDLP_YOUTUBE_AUTH_ERROR_MESSAGE;
}

async function buildYoutubeCookiesDiagnostic(env: Env): Promise<string | null> {
  const cookiesPath = env.YTDLP_COOKIES_FILE?.trim();
  if (!cookiesPath) {
    return null;
  }

  try {
    const raw = await fs.readFile(cookiesPath, "utf8");
    const youtubeNames = new Set<string>();
    const googleNames = new Set<string>();

    for (const line of raw.split(/\r?\n/u)) {
      if (!line || line.startsWith("#")) {
        continue;
      }

      const parts = line.split("\t");
      if (parts.length < 7) {
        continue;
      }

      const domain = parts[0]?.toLowerCase() ?? "";
      const name = parts[5] ?? "";

      if (domain === "youtube.com" || domain === ".youtube.com") {
        youtubeNames.add(name);
      }

      if (domain === "google.com" || domain === ".google.com") {
        googleNames.add(name);
      }
    }

    const youtubeMissing = YOUTUBE_AUTH_COOKIE_NAMES.filter((name) => !youtubeNames.has(name));
    if (youtubeMissing.length === 0) {
      return null;
    }

    const youtubePresent = [...youtubeNames].filter((name) => YOUTUBE_AUTH_COOKIE_NAMES.includes(name)).sort();
    const googlePresent = [...googleNames].filter((name) => YOUTUBE_AUTH_COOKIE_NAMES.includes(name)).sort();

    const youtubePresentText = youtubePresent.length > 0 ? youtubePresent.join(", ") : "нет";
    const googlePresentText = googlePresent.length > 0 ? googlePresent.join(", ") : "нет";

    return [
      "Похоже, экспорт cookies неполный для YouTube.",
      `Для youtube.com нашлись: ${youtubePresentText}.`,
      `Для google.com нашлись: ${googlePresentText}.`,
      `Для youtube.com не хватает: ${youtubeMissing.join(", ")}. Обычно это значит, что cookies экспортированы не из того профиля или экспортер не забрал все auth-cookie.`
    ].join(" ");
  } catch {
    return null;
  }
}

async function mapYtDlpErrorToUserMessageWithDiagnostics(error: unknown, stderr: string, env: Env): Promise<string> {
  const baseMessage = mapYtDlpErrorToUserMessage(error, stderr);

  if (!isYoutubeAuthError(error, stderr)) {
    return baseMessage;
  }

  const diagnostic = await buildYoutubeCookiesDiagnostic(env);
  if (!diagnostic) {
    return baseMessage;
  }

  return `${baseMessage} ${diagnostic}`;
}

function parseFilenameFromChunk(chunk: string, onDetected: (filename: string) => void): void {
  for (const line of chunk.split(/\r|\n/u)) {
    const mergeMatch = line.match(/Merging formats into "(.+?)"/u);
    const mergedFile = mergeMatch?.[1];
    if (mergedFile) {
      onDetected(mergedFile);
    }

    const destinationMatch = line.match(/\[download\] Destination: (.+)/u);
    const destinationFile = destinationMatch?.[1]?.trim();
    if (destinationFile) {
      onDetected(destinationFile);
    }

    const postProcessMatch = line.match(/\[(?:ExtractAudio|Metadata|EmbedThumbnail|ffmpeg)\] Destination: (.+)/u);
    const postProcessedFile = postProcessMatch?.[1]?.trim();
    if (postProcessedFile) {
      onDetected(postProcessedFile);
    }
  }
}

function runProcessForOutput(
  ytdlp: YTDlpWrapInstance,
  args: string[],
  env: Env,
  logger: Logger,
  sourceUrl: string
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    logger.info({ args }, "Running yt-dlp");

    const proc = ytdlp.exec(args);
    const stdoutStream = proc.ytDlpProcess?.stdout;
    const stderrStream = proc.ytDlpProcess?.stderr;

    if (!stdoutStream || !stderrStream) {
      reject(new Error("yt-dlp stdout/stderr streams are unavailable."));
      return;
    }

    let stdout = "";
    let stderr = "";

    stdoutStream.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });

    stderrStream.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    proc.once("close", () => {
      resolve({ stdout, stderr });
    });

    proc.once("error", (error: Error) => {
      logger.error({ args, error, stderr, sourceUrl }, "yt-dlp process failed");
      void mapYtDlpErrorToUserMessageWithDiagnostics(error, stderr, env)
        .then((message) => reject(new UserVisibleError(message)))
        .catch(() => reject(new UserVisibleError(mapYtDlpErrorToUserMessage(error, stderr))));
    });
  });
}

function runProcessWithProgress(
  ytdlp: YTDlpWrapInstance,
  args: string[],
  env: Env,
  logger: Logger,
  sourceUrl: string,
  onProgress?: (progressPercent: number) => Promise<void> | void
): Promise<ProgressProcessResult> {
  return new Promise((resolve, reject) => {
    logger.info({ args }, "Running yt-dlp");

    const proc = ytdlp.exec(args);
    const stdoutStream = proc.ytDlpProcess?.stdout;
    const stderrStream = proc.ytDlpProcess?.stderr;

    if (!stdoutStream || !stderrStream) {
      reject(new Error("yt-dlp stdout/stderr streams are unavailable."));
      return;
    }

    let stdout = "";
    let stderr = "";
    let detectedFile: string | null = null;
    let lastReportedProgress = 0;

    const onDetected = (filePath: string): void => {
      if (filePath.length > 0) {
        detectedFile = filePath;
      }
    };

    stdoutStream.on("data", (chunk: Buffer | string) => {
      const text = chunk.toString();
      stdout += text;
      parseFilenameFromChunk(text, onDetected);
    });

    stderrStream.on("data", (chunk: Buffer | string) => {
      const text = chunk.toString();
      stderr += text;
      parseFilenameFromChunk(text, onDetected);
    });

    proc.on("progress", ({ percent }: YTDlpProgress) => {
      if (typeof percent !== "number" || Number.isNaN(percent)) {
        return;
      }

      const progress = Math.round(percent);
      if (progress - lastReportedProgress < 10 && progress < 100) {
        return;
      }

      lastReportedProgress = progress;
      void Promise.resolve(onProgress?.(progress)).catch((error: unknown) => {
        logger.warn({ error, progress }, "Download progress callback failed");
      });
    });

    proc.once("close", () => {
      resolve({ detectedFile });
    });

    proc.once("error", (error: Error) => {
      logger.error({ args, error, stderr, stdout, detectedFile, sourceUrl }, "yt-dlp process failed");
      void mapYtDlpErrorToUserMessageWithDiagnostics(error, stderr, env)
        .then((message) => reject(new UserVisibleError(message)))
        .catch(() => reject(new UserVisibleError(mapYtDlpErrorToUserMessage(error, stderr))));
    });
  });
}

function simplifyFormats(rawFormats: unknown[]): VideoFormat[] {
  return rawFormats
    .filter((format): format is Record<string, unknown> => Boolean(format && typeof format === "object"))
    .map((format) => ({
      formatId: String(format.format_id ?? ""),
      ext: typeof format.ext === "string" ? format.ext : null,
      container: typeof format.container === "string" ? format.container : null,
      width: typeof format.width === "number" ? format.width : null,
      height: typeof format.height === "number" ? format.height : null,
      filesizeBytes:
        typeof format.filesize === "number"
          ? format.filesize
          : typeof format.filesize_approx === "number"
            ? format.filesize_approx
            : null,
      videoCodec: typeof format.vcodec === "string" ? format.vcodec : null,
      audioCodec: typeof format.acodec === "string" ? format.acodec : null,
      hasVideo: typeof format.vcodec === "string" && format.vcodec !== "none",
      hasAudio: typeof format.acodec === "string" && format.acodec !== "none",
      formatNote: typeof format.format_note === "string" ? format.format_note : null,
      protocol: typeof format.protocol === "string" ? format.protocol : null,
      tbrKbps: typeof format.tbr === "number" ? format.tbr : null,
      language: typeof format.language === "string" ? format.language : null,
      languagePreference: typeof format.language_preference === "number" ? format.language_preference : null
    }));
}

export async function fetchMetadata(sourceUrl: string, env: Env, logger: Logger): Promise<VideoMetadata> {
  const ytdlp = buildYtDlpWrap(env);
  const args = [
    "--dump-single-json",
    "--no-playlist",
    "--skip-download",
    "--no-warnings",
    "--no-check-formats",
    ...buildCommonArgs(env, { includeCookies: shouldUseCookiesForUrl(sourceUrl) }),
    sourceUrl
  ];

  const result = await runProcessForOutput(ytdlp, args, env, logger, sourceUrl);
  let raw: Record<string, unknown>;

  try {
    raw = JSON.parse(result.stdout) as Record<string, unknown>;
  } catch (error) {
    logger.error({ error, stdout: result.stdout, stderr: result.stderr, sourceUrl }, "Failed to parse yt-dlp metadata");
    throw new UserVisibleError("Не удалось разобрать ответ yt-dlp для этого видео.");
  }

  if (raw._type === "playlist" || Array.isArray(raw.entries)) {
    throw new UserVisibleError("Плейлисты и каналы пока не поддерживаются. Пришлите ссылку на один ролик.");
  }

  const isLive = Boolean(raw.is_live) || raw.live_status === "is_live";
  if (isLive) {
    throw new UserVisibleError("Live-трансляции пока не поддерживаются.");
  }

  const availability = typeof raw.availability === "string" ? raw.availability : null;
  if (availability && availability !== "public") {
    throw new UserVisibleError("Поддерживаются только публичные видео без подписки и дополнительных разрешений.");
  }

  const metadata = VideoMetadataSchema.parse({
    sourceUrl,
    originalUrl: typeof raw.webpage_url === "string" ? raw.webpage_url : sourceUrl,
    title: typeof raw.title === "string" ? raw.title : "Без названия",
    durationSeconds: typeof raw.duration === "number" ? Math.round(raw.duration) : null,
    thumbnailUrl: typeof raw.thumbnail === "string" ? raw.thumbnail : null,
    platform: detectPlatform(sourceUrl, typeof raw.extractor_key === "string" ? raw.extractor_key : null),
    extractorKey: typeof raw.extractor_key === "string" ? raw.extractor_key : null,
    uploader: typeof raw.uploader === "string" ? raw.uploader : null,
    isLive,
    availability,
    formats: simplifyFormats(Array.isArray(raw.formats) ? raw.formats : [])
  });

  return metadata;
}

function buildOutputTemplate(outputDir: string): string {
  return path.join(outputDir, "%(title).120B [%(id)s].%(ext)s");
}

async function findLargestMediaFile(outputDir: string): Promise<string> {
  const entries = await fs.readdir(outputDir, { withFileTypes: true });

  const candidates = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const extension = path.extname(entry.name).toLowerCase();
        if ([".part", ".ytdl", ".json", ".jpg", ".jpeg", ".png", ".webp", ".description", ".srt", ".vtt"].includes(extension)) {
          return null;
        }

        const fullPath = path.join(outputDir, entry.name);
        const stats = await fs.stat(fullPath);
        return { fullPath, size: stats.size };
      })
  );

  const largest = candidates
    .filter((candidate): candidate is { fullPath: string; size: number } => candidate !== null)
    .sort((left, right) => right.size - left.size)[0];

  if (!largest) {
    throw new UserVisibleError("yt-dlp не создал итоговый файл.");
  }

  return largest.fullPath;
}

export async function downloadMedia(input: DownloadMediaInput): Promise<DownloadResult> {
  const maxUploadBytes = input.env.MAX_UPLOAD_MB * 1024 * 1024;
  const plan = selectDownloadPlan(
    input.requestedMode,
    maxUploadBytes,
    input.selectedQuality ?? null,
    input.selectedAudioTrack ?? null
  );
  const outputDir = path.join(input.env.DOWNLOAD_DIR, input.jobId);
  const ytdlp = buildYtDlpWrap(input.env);
  const ffmpegPath = resolveFfmpegPath(input.env);

  await fs.mkdir(outputDir, { recursive: true });

  const args = [
    "--no-playlist",
    "--newline",
    "--restrict-filenames",
    "--no-warnings",
    "--no-check-formats",
    "--ffmpeg-location",
    ffmpegPath,
    "-o",
    buildOutputTemplate(outputDir),
    "-f",
    plan.formatSelector,
    ...buildCommonArgs(input.env, { includeCookies: shouldUseCookiesForUrl(input.sourceUrl) })
  ];

  if (plan.outputKind === "audio") {
    args.push("-x", "--audio-format", "mp3", "--audio-quality", "0", "--embed-thumbnail");
  } else {
    args.push("--merge-output-format", "mp4", "--remux-video", "mp4");
  }

  args.push(input.sourceUrl);

  const { detectedFile } = await runProcessWithProgress(ytdlp, args, input.env, input.logger, input.sourceUrl, input.onProgress);
  const localPath = detectedFile ?? (await findLargestMediaFile(outputDir));
  const fileName = path.basename(localPath);
  const stats = await fs.stat(localPath);

  assertWithinUploadLimit(stats.size, maxUploadBytes);

  return {
    localPath,
    fileName,
    fileSizeBytes: stats.size,
    outputKind: plan.outputKind
  };
}

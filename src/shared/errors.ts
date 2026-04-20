export class UserVisibleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserVisibleError";
  }
}

const PERMANENT_JOB_ERROR_CODES = new Set([
  "unsupported_playlist",
  "unsupported_live",
  "unsupported_private",
  "youtube_auth",
  "upload_limit_exceeded",
  "daily_quota_exceeded",
  "active_job_limit",
  "queue_overloaded",
  "invalid_callback",
  "invalid_selection"
]);

export function toUserMessage(error: unknown): string {
  if (error instanceof UserVisibleError) {
    return error.message;
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "Операция завершилась с ошибкой. Попробуйте ещё раз позже.";
}

export function inferJobErrorCode(error: unknown): string {
  const normalized = toUserMessage(error).toLowerCase();

  if (normalized.includes("плейлист") || normalized.includes("playlist")) {
    return "unsupported_playlist";
  }

  if (normalized.includes("live")) {
    return "unsupported_live";
  }

  if (
    normalized.includes("публичн") ||
    normalized.includes("private video") ||
    normalized.includes("members-only")
  ) {
    return "unsupported_private";
  }

  if (normalized.includes("авторизац") || normalized.includes("cookies")) {
    return "youtube_auth";
  }

  if (
    normalized.includes("2 gb") ||
    (normalized.includes("лимит") && normalized.includes("отправ"))
  ) {
    return "upload_limit_exceeded";
  }

  if (normalized.includes("дневн") && normalized.includes("лимит")) {
    return "daily_quota_exceeded";
  }

  if (normalized.includes("активн") && normalized.includes("задач")) {
    return "active_job_limit";
  }

  if (normalized.includes("сервис занят")) {
    return "queue_overloaded";
  }

  if (normalized.includes("кнопк") || normalized.includes("некорректн")) {
    return "invalid_callback";
  }

  if (normalized.includes("выбранн") && normalized.includes("недоступ")) {
    return "invalid_selection";
  }

  if (normalized.includes("telegram api error")) {
    return "telegram_api_error";
  }

  if (
    normalized.includes("yt-dlp") ||
    normalized.includes("ffmpeg") ||
    normalized.includes("ожидания")
  ) {
    return "transient_download_error";
  }

  return "unknown_error";
}

export function isRetriableJobError(error: unknown): boolean {
  return !PERMANENT_JOB_ERROR_CODES.has(inferJobErrorCode(error));
}

import assert from "node:assert/strict";
import { inferJobErrorCode, isRetriableJobError, UserVisibleError } from "../dist/shared/errors.js";
import { parseTelegramUserIdFromLeaseKey } from "../dist/shared/state-cache.js";
import { EnvSchema, PrepareJobPayloadSchema } from "../dist/shared/types.js";

function run(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}

run("prepare payload schema accepts queued metadata preparation jobs", () => {
  const parsed = PrepareJobPayloadSchema.safeParse({
    requestId: "75d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    telegramUserId: 321,
    chatId: "321",
    sourceUrl: "https://www.youtube.com/watch?v=abc",
    checkingMessageId: 17,
    correlationId: "321:321:req"
  });

  assert.equal(parsed.success, true);
});

run("env schema exposes multi-user scaling defaults", () => {
  const parsed = EnvSchema.parse({
    BOT_TOKEN: "123:abc",
    TELEGRAM_LOCAL_API_BASE: "http://localhost:8081",
    SUPABASE_URL: "http://localhost:8000",
    SUPABASE_SERVICE_ROLE_KEY: "service-role",
    REDIS_URL: "redis://localhost:6379"
  });

  assert.equal(parsed.PREPARE_CONCURRENCY, 2);
  assert.equal(parsed.JOB_CONCURRENCY, 1);
  assert.equal(parsed.USER_DAILY_JOB_LIMIT, 10);
  assert.equal(parsed.ACTIVE_JOB_HEARTBEAT_SECONDS, 90);
  assert.equal(parsed.SAVE, "on");
  assert.deepEqual(parsed.ADMIN_TELEGRAM_USER_IDS, []);
});

run("env schema parses admin whitelist", () => {
  const parsed = EnvSchema.parse({
    BOT_TOKEN: "123:abc",
    TELEGRAM_LOCAL_API_BASE: "http://localhost:8081",
    SUPABASE_URL: "http://localhost:8000",
    SUPABASE_SERVICE_ROLE_KEY: "service-role",
    REDIS_URL: "redis://localhost:6379",
    ADMIN_TELEGRAM_USER_IDS: "123, 456,123"
  });

  assert.deepEqual(parsed.ADMIN_TELEGRAM_USER_IDS, [123, 456]);
});

run("env schema parses SAVE=off", () => {
  const parsed = EnvSchema.parse({
    BOT_TOKEN: "123:abc",
    TELEGRAM_LOCAL_API_BASE: "http://localhost:8081",
    SUPABASE_URL: "http://localhost:8000",
    SUPABASE_SERVICE_ROLE_KEY: "service-role",
    REDIS_URL: "redis://localhost:6379",
    SAVE: "off"
  });

  assert.equal(parsed.SAVE, "off");
});

run("lease key parser extracts telegram user ids", () => {
  assert.equal(parseTelegramUserIdFromLeaseKey("video-save:active-job:12345"), 12345);
  assert.equal(parseTelegramUserIdFromLeaseKey("video-save:active-job:not-a-number"), null);
});

run("retry classifier keeps quota errors permanent", () => {
  const error = new UserVisibleError("дневной лимит в 10 загрузок исчерпан");
  assert.equal(inferJobErrorCode(error), "daily_quota_exceeded");
  assert.equal(isRetriableJobError(error), false);
});

run("retry classifier keeps transient download errors retriable", () => {
  const error = new UserVisibleError("Не удалось обработать видео через yt-dlp/ffmpeg.");
  assert.equal(inferJobErrorCode(error), "transient_download_error");
  assert.equal(isRetriableJobError(error), true);
});

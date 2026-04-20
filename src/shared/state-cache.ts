import crypto from "node:crypto";
import type { Redis } from "ioredis";
import { DownloadRequestCacheSchema, type DownloadRequestCache } from "./types.js";

const REQUEST_PREFIX = "video-save:request";
const CLAIM_PREFIX = "video-save:claim";
const RATE_WINDOW_PREFIX = "video-save:window";
const ACTIVE_JOB_PREFIX = "video-save:active-job";

const RENEW_ACTIVE_JOB_LEASE_SCRIPT = `
  local current = redis.call("GET", KEYS[1])
  if current == ARGV[1] then
    redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2])
    return 1
  end

  return 0
`;

const RELEASE_ACTIVE_JOB_LEASE_SCRIPT = `
  local current = redis.call("GET", KEYS[1])
  if current == ARGV[1] then
    return redis.call("DEL", KEYS[1])
  end

  return 0
`;

export function buildCorrelationId(chatId: number | string, telegramUserId: number, requestId: string): string {
  return `${chatId}:${telegramUserId}:${requestId}`;
}

function buildActiveJobLeaseKey(telegramUserId: number): string {
  return `${ACTIVE_JOB_PREFIX}:${telegramUserId}`;
}

export async function cacheDownloadRequest(redis: Redis, request: DownloadRequestCache, ttlSeconds: number): Promise<void> {
  await redis.set(
    `${REQUEST_PREFIX}:${request.requestId}`,
    JSON.stringify(request),
    "EX",
    ttlSeconds
  );
}

export async function getCachedDownloadRequest(redis: Redis, requestId: string): Promise<DownloadRequestCache | null> {
  const raw = await redis.get(`${REQUEST_PREFIX}:${requestId}`);
  if (!raw) {
    return null;
  }

  return DownloadRequestCacheSchema.parse(JSON.parse(raw));
}

export async function claimRequest(redis: Redis, requestId: string, ttlSeconds: number): Promise<boolean> {
  const result = await redis.set(`${CLAIM_PREFIX}:${requestId}`, "1", "EX", ttlSeconds, "NX");
  return result === "OK";
}

export async function releaseRequestClaim(redis: Redis, requestId: string): Promise<void> {
  await redis.del(`${CLAIM_PREFIX}:${requestId}`);
}

export function isCallbackExpired(issuedAt: number, ttlMinutes: number, nowMs = Date.now()): boolean {
  return issuedAt + ttlMinutes * 60_000 < nowMs;
}

export function pruneWindowEntries(entries: number[], nowMs: number, windowMs: number): number[] {
  return entries.filter((entry) => entry >= nowMs - windowMs);
}

export async function registerRequestInWindow(
  redis: Redis,
  telegramUserId: number,
  maxRequests: number,
  windowMinutes: number
): Promise<{ ok: true } | { ok: false; retryAfterSeconds: number }> {
  const key = `${RATE_WINDOW_PREFIX}:${telegramUserId}`;
  const now = Date.now();
  const windowMs = windowMinutes * 60_000;

  await redis.zremrangebyscore(key, "-inf", now - windowMs);
  const currentCount = await redis.zcard(key);

  if (currentCount >= maxRequests) {
    const oldest = await redis.zrange(key, 0, 0, "WITHSCORES");
    const score = Number(oldest[1] ?? now);
    const retryAfterSeconds = Math.max(1, Math.ceil((score + windowMs - now) / 1000));
    return { ok: false, retryAfterSeconds };
  }

  await redis.zadd(key, now, `${now}:${crypto.randomUUID()}`);
  await redis.expire(key, Math.ceil(windowMs / 1000));

  return { ok: true };
}

export async function acquireActiveJobLease(
  redis: Redis,
  telegramUserId: number,
  jobId: string,
  ttlSeconds: number
): Promise<boolean> {
  const result = await redis.set(buildActiveJobLeaseKey(telegramUserId), jobId, "EX", ttlSeconds, "NX");
  return result === "OK";
}

export async function renewActiveJobLease(
  redis: Redis,
  telegramUserId: number,
  jobId: string,
  ttlSeconds: number
): Promise<boolean> {
  const result = await redis.eval(
    RENEW_ACTIVE_JOB_LEASE_SCRIPT,
    1,
    buildActiveJobLeaseKey(telegramUserId),
    jobId,
    String(ttlSeconds)
  );
  return Number(result) === 1;
}

export async function releaseActiveJobLease(redis: Redis, telegramUserId: number, jobId: string): Promise<void> {
  await redis.eval(
    RELEASE_ACTIVE_JOB_LEASE_SCRIPT,
    1,
    buildActiveJobLeaseKey(telegramUserId),
    jobId
  );
}

export function parseTelegramUserIdFromLeaseKey(key: string): number | null {
  if (!key.startsWith(`${ACTIVE_JOB_PREFIX}:`)) {
    return null;
  }

  const rawUserId = key.slice(`${ACTIVE_JOB_PREFIX}:`.length);
  const telegramUserId = Number(rawUserId);
  return Number.isSafeInteger(telegramUserId) && telegramUserId > 0 ? telegramUserId : null;
}

export async function listActiveJobLeaseKeys(redis: Redis): Promise<string[]> {
  const keys: string[] = [];
  let cursor = "0";

  do {
    const [nextCursor, batch] = await redis.scan(cursor, "MATCH", `${ACTIVE_JOB_PREFIX}:*`, "COUNT", 100);
    cursor = nextCursor;
    keys.push(...batch);
  } while (cursor !== "0");

  return keys;
}

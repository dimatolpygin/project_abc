import crypto from "node:crypto";
import type { Redis } from "ioredis";
import { DownloadRequestCacheSchema, type DownloadRequestCache } from "./types.js";

const REQUEST_PREFIX = "video-save:request";
const CLAIM_PREFIX = "video-save:claim";
const RATE_WINDOW_PREFIX = "video-save:window";
const ACTIVE_PREFIX = "video-save:active";

export function buildCorrelationId(chatId: number | string, telegramUserId: number, requestId: string): string {
  return `${chatId}:${telegramUserId}:${requestId}`;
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

export async function acquireActiveSlot(
  redis: Redis,
  telegramUserId: number,
  maxActiveJobs: number,
  ttlHours: number
): Promise<boolean> {
  const key = `${ACTIVE_PREFIX}:${telegramUserId}`;
  const current = await redis.incr(key);

  if (current === 1) {
    await redis.expire(key, ttlHours * 3600);
  }

  if (current > maxActiveJobs) {
    await redis.decr(key);
    return false;
  }

  return true;
}

export async function releaseActiveSlot(redis: Redis, telegramUserId: number): Promise<void> {
  const key = `${ACTIVE_PREFIX}:${telegramUserId}`;
  const current = await redis.decr(key);

  if (current <= 0) {
    await redis.del(key);
  }
}

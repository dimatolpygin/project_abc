import { UnrecoverableError, Worker, type Job } from "bullmq";
import { loadConfig } from "../shared/config.js";
import { fetchMetadata } from "../shared/downloader.js";
import { isRetriableJobError, toUserMessage } from "../shared/errors.js";
import { assertHasQualityOptions, buildAudioTrackOptions } from "../shared/format-selector.js";
import { createLogger } from "../shared/logging.js";
import { buildMainKeyboard } from "../shared/request-card.js";
import { createPrepareQueue, PREPARE_QUEUE_NAME } from "../shared/queue.js";
import { createRedisClient } from "../shared/redis.js";
import { AppRepository } from "../shared/repositories.js";
import { cacheDownloadRequest } from "../shared/state-cache.js";
import { createSupabaseClient } from "../shared/supabase.js";
import { LocalTelegramApiClient } from "../shared/telegram-local-api.js";
import { buildRequestCard } from "../shared/text.js";
import { PrepareJobPayloadSchema, type DownloadRequestCache, type PrepareJobPayload } from "../shared/types.js";

import { setupGlobalProxy } from '../shared/proxy.js';

const env = loadConfig();
if (env.PROXY_URL) setupGlobalProxy(env.PROXY_URL);
const logger = createLogger("prepare-worker");
const redis = createRedisClient(env.REDIS_URL);
const queue = createPrepareQueue(redis);
const repository = new AppRepository(createSupabaseClient(env));
const telegram = new LocalTelegramApiClient({
  baseUrl: env.TELEGRAM_LOCAL_API_BASE,
  botToken: env.BOT_TOKEN
});

function willRetry(job: Job<PrepareJobPayload>): boolean {
  const attempts = typeof job.opts.attempts === "number" ? job.opts.attempts : 1;
  return job.attemptsMade + 1 < attempts;
}

async function renderPreparedRequest(request: DownloadRequestCache, chatId: number | string, checkingMessageId: number): Promise<void> {
  const caption = buildRequestCard(request);
  const cachedKeys = await repository.findCachedKeysForUrl(request.sourceUrl).catch(() => new Set<string>());
  const replyMarkup = buildMainKeyboard(request.requestId, request.qualityOptions, cachedKeys);

  if (request.thumbnailUrl) {
    try {
      await telegram.sendPhotoByUrl(chatId, request.thumbnailUrl, caption, replyMarkup);
      await telegram.deleteMessage(chatId, checkingMessageId).catch(() => undefined);
      return;
    } catch (error) {
      logger.warn({ error, thumbnailUrl: request.thumbnailUrl, requestId: request.requestId }, "Unable to send request thumbnail by URL, falling back to text card");
    }
  }

  await telegram.editMessageText(chatId, checkingMessageId, caption, replyMarkup);
}

async function processPrepareJob(job: Job<PrepareJobPayload>): Promise<void> {
  const payload = PrepareJobPayloadSchema.parse(job.data);
  const childLogger = logger.child({
    requestId: payload.requestId,
    correlationId: payload.correlationId
  });

  const metadata = await fetchMetadata(payload.sourceUrl, env, childLogger.child({ sourceUrl: payload.sourceUrl }));
  const maxUploadBytes = env.MAX_UPLOAD_MB * 1024 * 1024;
  const audioTrackOptions = buildAudioTrackOptions(metadata, maxUploadBytes);
  const qualityOptions = assertHasQualityOptions(metadata, maxUploadBytes, audioTrackOptions);

  const request: DownloadRequestCache = {
    requestId: payload.requestId,
    telegramUserId: payload.telegramUserId,
    sourceUrl: payload.sourceUrl,
    title: metadata.title,
    durationSeconds: metadata.durationSeconds,
    thumbnailUrl: metadata.thumbnailUrl,
    platform: metadata.platform,
    extractorKey: metadata.extractorKey,
    qualityOptions,
    audioTrackOptions,
    createdAt: new Date().toISOString()
  };

  await cacheDownloadRequest(redis, request, env.CALLBACK_TTL_MINUTES * 60);
  await renderPreparedRequest(request, payload.chatId, payload.checkingMessageId);
}

const worker = new Worker(
  PREPARE_QUEUE_NAME,
  async (job) => {
    try {
      await processPrepareJob(job);
    } catch (error) {
      const retrying = isRetriableJobError(error) && willRetry(job);

      if (!retrying) {
        await telegram.editMessageText(job.data.chatId, job.data.checkingMessageId, toUserMessage(error)).catch((editError) => {
          logger.warn({ error: editError, requestId: job.data.requestId }, "Unable to update failed prepare message");
        });
      }

      if (!isRetriableJobError(error)) {
        throw new UnrecoverableError(toUserMessage(error));
      }

      throw error;
    }
  },
  {
    connection: redis,
    concurrency: env.PREPARE_CONCURRENCY
  }
);

worker.on("completed", (job) => {
  logger.info({ requestId: job.id }, "Prepare job completed");
});

worker.on("failed", (job, error) => {
  logger.error({ requestId: job?.id, error }, "Prepare job failed");
});

async function shutdown(): Promise<void> {
  await worker.close();
  await queue.close();
  await redis.quit();
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { UnrecoverableError, Worker, type Job } from "bullmq";
import type { Logger } from "pino";
import { loadConfig } from "../shared/config.js";
import { startCleanupLoop } from "../shared/cleanup.js";
import { downloadMedia } from "../shared/downloader.js";
import { inferJobErrorCode, isRetriableJobError, toUserMessage } from "../shared/errors.js";
import { formatRequestedQualityLabel } from "../shared/format-selector.js";
import { createLogger } from "../shared/logging.js";
import { createDownloadQueue, DOWNLOAD_QUEUE_NAME } from "../shared/queue.js";
import { createRedisClient } from "../shared/redis.js";
import { AppRepository } from "../shared/repositories.js";
import {
  listActiveJobLeaseKeys,
  parseTelegramUserIdFromLeaseKey,
  releaseActiveJobLease,
  renewActiveJobLease
} from "../shared/state-cache.js";
import { createSupabaseClient } from "../shared/supabase.js";
import { LocalTelegramApiClient } from "../shared/telegram-local-api.js";
import { buildDeliveredCaption, truncateCaption } from "../shared/text.js";
import { QueueJobPayloadSchema, shouldDeleteDownloads, type QueueJobPayload } from "../shared/types.js";

import { setupGlobalProxy } from '../shared/proxy.js';

const env = loadConfig();
if (env.PROXY_URL) setupGlobalProxy(env.PROXY_URL);
const logger = createLogger("worker");
const redis = createRedisClient(env.REDIS_URL);
const queue = createDownloadQueue(redis);
const repository = new AppRepository(createSupabaseClient(env));
const telegram = new LocalTelegramApiClient({
  baseUrl: env.TELEGRAM_LOCAL_API_BASE,
  botToken: env.BOT_TOKEN
});
const workerId = process.env.WORKER_ID?.trim() || `download-${crypto.randomUUID().slice(0, 8)}`;

function buildProgressBar(progressPercent: number): string {
  const clamped = Math.max(0, Math.min(100, progressPercent));
  const filled = Math.round(clamped / 5);
  const empty = 20 - filled;
  return `${"#".repeat(filled)}${"-".repeat(empty)} ${clamped}%`;
}

function willRetry(job: Job<QueueJobPayload>): boolean {
  const attempts = typeof job.opts.attempts === "number" ? job.opts.attempts : 1;
  return job.attemptsMade + 1 < attempts;
}

async function editStatusMessage(chatId: number | string, messageId: number, text: string): Promise<void> {
  try {
    await telegram.editMessageText(chatId, messageId, text);
  } catch (error) {
    logger.warn({ error, chatId, messageId }, "Unable to update status message");
  }
}

async function removeJobDirectory(filePath: string): Promise<void> {
  const jobDir = path.dirname(filePath);
  await fs.rm(jobDir, { recursive: true, force: true });
}

function startLeaseHeartbeat(payload: QueueJobPayload, childLogger: Logger): () => void {
  const intervalMs = Math.max(5_000, Math.floor(env.ACTIVE_JOB_HEARTBEAT_SECONDS * 500));
  let inFlight = false;

  const timer = setInterval(() => {
    if (inFlight) {
      return;
    }

    inFlight = true;
    void renewActiveJobLease(
      redis,
      payload.telegramUserId,
      payload.jobId,
      env.ACTIVE_JOB_HEARTBEAT_SECONDS
    )
      .then((renewed) => {
        if (!renewed) {
          childLogger.warn("Active job lease heartbeat was lost");
        }
      })
      .catch((error: unknown) => {
        childLogger.warn({ error }, "Failed to renew active job lease");
      })
      .finally(() => {
        inFlight = false;
      });
  }, intervalMs);

  return () => clearInterval(timer);
}

async function reconcileActiveJobLeases(): Promise<void> {
  const leaseKeys = await listActiveJobLeaseKeys(redis);

  for (const key of leaseKeys) {
    const telegramUserId = parseTelegramUserIdFromLeaseKey(key);
    if (!telegramUserId) {
      continue;
    }

    const jobId = await redis.get(key);
    if (!jobId) {
      continue;
    }

    let status: Awaited<ReturnType<AppRepository["getDownloadJobStatus"]>> | "__error__";
    try {
      status = await repository.getDownloadJobStatus(jobId);
    } catch (error) {
      logger.warn({ error, jobId, telegramUserId }, "Unable to read job status during lease reconciliation");
      status = "__error__";
    }

    if (status === "__error__") {
      continue;
    }

    if (status === null || status === "done" || status === "failed") {
      await releaseActiveJobLease(redis, telegramUserId, jobId).catch((error: unknown) => {
        logger.warn({ error, jobId, telegramUserId }, "Unable to release stale active job lease");
      });
    }
  }
}

async function processJob(job: Job<QueueJobPayload>): Promise<void> {
  const payload = QueueJobPayloadSchema.parse(job.data);
  const startedAt = Date.now();
  const childLogger = logger.child({
    jobId: payload.jobId,
    correlationId: payload.correlationId,
    requestedMode: payload.requestedMode,
    workerId,
    attempt: job.attemptsMade + 1
  });

  let localPathToCleanup: string | null = null;
  let lastProgressText: string | null = null;
  let shouldReleaseLease = false;
  const stopLeaseHeartbeat = startLeaseHeartbeat(payload, childLogger);

  const cacheQualityLabel = payload.selectedQuality?.requestedQuality ?? "";
  const cacheAudioLanguage = payload.selectedAudioTrack?.language ?? "";

  const caption = truncateCaption(buildDeliveredCaption({
    title: payload.sourceTitle,
    sourceUrl: payload.sourceUrl,
    qualityLabel: formatRequestedQualityLabel(payload.selectedQuality, payload.selectedAudioTrack, payload.requestedMode),
    audioTrack: payload.selectedAudioTrack,
    requestedMode: payload.requestedMode
  }));

  await repository.updateDownloadJob(payload.jobId, {
    attemptCount: job.attemptsMade + 1,
    workerId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    errorText: null,
    errorCode: null
  });

  try {
    const cached = await repository.findMediaCache(
      payload.sourceUrl,
      payload.requestedMode,
      cacheQualityLabel,
      cacheAudioLanguage
    ).catch(() => null);

    if (cached) {
      childLogger.info({ fileId: cached.telegramFileId }, "Cache hit, sending cached file_id");
      await editStatusMessage(payload.chatId, payload.statusMessageId, `⚡ Из кэша...\n${buildProgressBar(100)}`);

      if (cached.outputKind === "audio") {
        await telegram.sendAudioByFileId(payload.chatId, cached.telegramFileId, caption);
      } else {
        await telegram.sendVideoByFileId(payload.chatId, cached.telegramFileId, caption);
      }

      await repository.updateDownloadJob(payload.jobId, {
        status: "done",
        progress: 100,
        finishedAt: new Date().toISOString()
      });
      await editStatusMessage(payload.chatId, payload.statusMessageId, `✅ Готово!\n${buildProgressBar(100)}`);
      shouldReleaseLease = true;
      childLogger.info({ durationMs: Date.now() - startedAt, cacheHit: true }, "Job completed");
      return;
    }

    await repository.updateDownloadJob(payload.jobId, {
      status: "downloading",
      progress: 10
    });
    await editStatusMessage(payload.chatId, payload.statusMessageId, `⬇️ Скачиваю...\n${buildProgressBar(10)}`);

    const download = await downloadMedia({
      env,
      sourceUrl: payload.sourceUrl,
      requestedMode: payload.requestedMode,
      selectedQuality: payload.selectedQuality,
      selectedAudioTrack: payload.selectedAudioTrack,
      jobId: payload.jobId,
      logger: childLogger,
      onProgress: async (progressPercent) => {
        const normalizedProgress = Math.min(80, Math.max(15, progressPercent));
        await repository.updateDownloadJob(payload.jobId, {
          status: "downloading",
          progress: normalizedProgress
        });

        const progressText = `⬇️ Скачиваю...\n${buildProgressBar(normalizedProgress)}`;
        if (progressText !== lastProgressText) {
          lastProgressText = progressText;
          await editStatusMessage(payload.chatId, payload.statusMessageId, progressText);
        }
      }
    });

    localPathToCleanup = download.localPath;

    await repository.updateDownloadJob(payload.jobId, {
      status: download.outputKind === "audio" ? "converting" : "uploading",
      progress: download.outputKind === "audio" ? 85 : 90,
      localFilePath: download.localPath,
      fileSizeBytes: download.fileSizeBytes
    });

    await editStatusMessage(
      payload.chatId,
      payload.statusMessageId,
      download.outputKind === "audio"
        ? `🎵 Готовлю MP3...\n${buildProgressBar(90)}`
        : `📤 Отправляю в Telegram...\n${buildProgressBar(95)}`
    );

    childLogger.info({ localPath: download.localPath }, "Uploading file to local Telegram Bot API");

    let fileId: string;
    if (download.outputKind === "audio") {
      fileId = await telegram.sendAudioFromPath(payload.chatId, download.localPath, caption);
    } else {
      fileId = await telegram.sendVideoFromPath(payload.chatId, download.localPath, caption);
    }

    if (fileId) {
      await repository.saveMediaCache(
        payload.sourceUrl,
        payload.requestedMode,
        cacheQualityLabel,
        cacheAudioLanguage,
        fileId,
        download.outputKind
      ).catch((error: unknown) => childLogger.warn({ error }, "Failed to save media cache"));
    }

    await repository.updateDownloadJob(payload.jobId, {
      status: "done",
      progress: 100,
      finishedAt: new Date().toISOString()
    });
    await editStatusMessage(payload.chatId, payload.statusMessageId, `✅ Готово!\n${buildProgressBar(100)}`);
    shouldReleaseLease = true;
    childLogger.info({ durationMs: Date.now() - startedAt, cacheHit: false }, "Job completed");
  } catch (error) {
    const errorText = toUserMessage(error);
    const errorCode = inferJobErrorCode(error);
    const retrying = isRetriableJobError(error) && willRetry(job);

    childLogger.error({ error, errorCode, retrying }, "Job failed");

    if (retrying) {
      await repository.updateDownloadJob(payload.jobId, {
        status: "queued",
        errorText,
        errorCode
      });
      await editStatusMessage(
        payload.chatId,
        payload.statusMessageId,
        `⏳ Временная ошибка, повторяю...\n${errorText}`
      );
    } else {
      await repository.updateDownloadJob(payload.jobId, {
        status: "failed",
        progress: 100,
        errorText,
        errorCode,
        finishedAt: new Date().toISOString()
      });
      await editStatusMessage(payload.chatId, payload.statusMessageId, `Ошибка: ${errorText}`);
      shouldReleaseLease = true;
    }

    if (!isRetriableJobError(error)) {
      throw new UnrecoverableError(errorText);
    }

    throw error;
  } finally {
    stopLeaseHeartbeat();

    if (shouldReleaseLease) {
      await releaseActiveJobLease(redis, payload.telegramUserId, payload.jobId).catch((error: unknown) => {
        childLogger.warn({ error }, "Failed to release active job lease");
      });
    }

    if (localPathToCleanup && shouldDeleteDownloads(env)) {
      await removeJobDirectory(localPathToCleanup).catch((error) => {
        childLogger.warn({ error, localPathToCleanup }, "Failed to cleanup media directory");
      });
    }
  }
}

const cleanupTimer = startCleanupLoop(
  env.DOWNLOAD_DIR,
  env.JOB_TTL_HOURS,
  logger,
  shouldDeleteDownloads(env)
);
const reconcileTimer = setInterval(() => {
  void reconcileActiveJobLeases().catch((error: unknown) => {
    logger.warn({ error }, "Lease reconciliation failed");
  });
}, 60_000);

const worker = new Worker(
  DOWNLOAD_QUEUE_NAME,
  async (job) => {
    await processJob(job);
  },
  {
    connection: redis,
    concurrency: env.JOB_CONCURRENCY
  }
);

worker.on("ready", () => {
  void reconcileActiveJobLeases().catch((error: unknown) => {
    logger.warn({ error }, "Initial lease reconciliation failed");
  });
});

worker.on("completed", (job) => {
  logger.info({ jobId: job.id }, "Job completed");
});

worker.on("failed", (job, error) => {
  logger.error({ jobId: job?.id, error }, "Job failed");
});

async function shutdown(): Promise<void> {
  clearInterval(cleanupTimer);
  clearInterval(reconcileTimer);
  await worker.close();
  await queue.close();
  await redis.quit();
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

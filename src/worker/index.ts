import { promises as fs } from "node:fs";
import path from "node:path";
import { Worker } from "bullmq";
import { loadConfig } from "../shared/config.js";
import { startCleanupLoop } from "../shared/cleanup.js";
import { downloadMedia } from "../shared/downloader.js";
import { toUserMessage } from "../shared/errors.js";
import { formatRequestedQualityLabel } from "../shared/format-selector.js";
import { createLogger } from "../shared/logging.js";
import { createDownloadQueue, DOWNLOAD_QUEUE_NAME } from "../shared/queue.js";
import { createRedisClient } from "../shared/redis.js";
import { AppRepository } from "../shared/repositories.js";
import { releaseActiveSlot } from "../shared/state-cache.js";
import { createSupabaseClient } from "../shared/supabase.js";
import { LocalTelegramApiClient } from "../shared/telegram-local-api.js";
import { buildDeliveredCaption, truncateCaption } from "../shared/text.js";
import { QueueJobPayloadSchema, type QueueJobPayload } from "../shared/types.js";

const env = loadConfig();
const logger = createLogger("worker");
const redis = createRedisClient(env.REDIS_URL);
const queue = createDownloadQueue(redis);
const repository = new AppRepository(createSupabaseClient(env));
const telegram = new LocalTelegramApiClient({
  baseUrl: env.TELEGRAM_LOCAL_API_BASE,
  botToken: env.BOT_TOKEN
});

function buildProgressBar(progressPercent: number): string {
  const clamped = Math.max(0, Math.min(100, progressPercent));
  const filled = Math.round(clamped / 10);
  return `[${"#".repeat(filled)}${".".repeat(10 - filled)}] ${clamped}%`;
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

async function processJob(payload: QueueJobPayload): Promise<void> {
  const childLogger = logger.child({
    jobId: payload.jobId,
    correlationId: payload.correlationId,
    requestedMode: payload.requestedMode
  });

  let localPathToCleanup: string | null = null;
  let lastProgressText: string | null = null;

  try {
    await repository.updateDownloadJob(payload.jobId, {
      status: "downloading",
      progress: 10
    });
    await editStatusMessage(payload.chatId, payload.statusMessageId, "Скачиваю исходный файл...");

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

        const progressText = `Скачиваю исходный файл...\n${buildProgressBar(normalizedProgress)}`;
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
      download.outputKind === "audio" ? "Готовлю MP3 и отправляю в Telegram..." : "Отправляю видео в Telegram..."
    );

    const caption = truncateCaption(buildDeliveredCaption({
      title: payload.sourceTitle,
      sourceUrl: payload.sourceUrl,
      qualityLabel: formatRequestedQualityLabel(payload.selectedQuality, payload.selectedAudioTrack, payload.requestedMode),
      audioTrack: payload.selectedAudioTrack,
      requestedMode: payload.requestedMode
    }));

    childLogger.info({ localPath: download.localPath }, "Uploading file to local Telegram Bot API");

    if (download.outputKind === "audio") {
      await telegram.sendAudioFromPath(payload.chatId, download.localPath, caption);
    } else {
      await telegram.sendVideoFromPath(payload.chatId, download.localPath, caption);
    }

    await repository.updateDownloadJob(payload.jobId, {
      status: "done",
      progress: 100
    });
    await editStatusMessage(payload.chatId, payload.statusMessageId, "Готово. Файл отправлен.");
  } catch (error) {
    childLogger.error({ error }, "Job failed");
    await repository.updateDownloadJob(payload.jobId, {
      status: "failed",
      progress: 100,
      errorText: toUserMessage(error)
    });
    await editStatusMessage(payload.chatId, payload.statusMessageId, `Ошибка: ${toUserMessage(error)}`);
    throw error;
  } finally {
    await releaseActiveSlot(redis, payload.telegramUserId);

    if (localPathToCleanup) {
      await removeJobDirectory(localPathToCleanup).catch((error) => {
        childLogger.warn({ error, localPathToCleanup }, "Failed to cleanup media directory");
      });
    }
  }
}

const cleanupTimer = startCleanupLoop(env.DOWNLOAD_DIR, env.JOB_TTL_HOURS, logger);

const worker = new Worker(
  DOWNLOAD_QUEUE_NAME,
  async (job) => {
    const payload = QueueJobPayloadSchema.parse(job.data);
    await processJob(payload);
  },
  {
    connection: redis,
    concurrency: env.JOB_CONCURRENCY
  }
);

worker.on("completed", (job) => {
  logger.info({ jobId: job.id }, "Job completed");
});

worker.on("failed", (job, error) => {
  logger.error({ jobId: job?.id, error }, "Job failed");
});

async function shutdown(): Promise<void> {
  clearInterval(cleanupTimer);
  await worker.close();
  await queue.close();
  await redis.quit();
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

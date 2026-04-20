import crypto from "node:crypto";
import { Bot, InlineKeyboard } from "grammy";
import { loadConfig } from "../shared/config.js";
import { fetchMetadata } from "../shared/downloader.js";
import { toUserMessage } from "../shared/errors.js";
import { assertHasQualityOptions, getQualityOptionById } from "../shared/format-selector.js";
import { createLogger } from "../shared/logging.js";
import { createDownloadQueue } from "../shared/queue.js";
import { createRedisClient } from "../shared/redis.js";
import { AppRepository } from "../shared/repositories.js";
import {
  acquireActiveSlot,
  buildCorrelationId,
  cacheDownloadRequest,
  claimRequest,
  getCachedDownloadRequest,
  isCallbackExpired,
  registerRequestInWindow,
  releaseActiveSlot,
  releaseRequestClaim
} from "../shared/state-cache.js";
import { createSupabaseClient } from "../shared/supabase.js";
import { buildHelpText, buildRequestCard } from "../shared/text.js";
import {
  decodeCallbackData,
  encodeCallbackData,
  QueueJobPayloadSchema,
  type DownloadRequestCache,
  type QualityOption
} from "../shared/types.js";
import { extractFirstUrl, looksLikePlaylistUrl, normalizeSourceUrl } from "../shared/url.js";

const env = loadConfig();
const logger = createLogger("bot");
const redis = createRedisClient(env.REDIS_URL);
const queue = createDownloadQueue(redis);
const repository = new AppRepository(createSupabaseClient(env));
const maxUploadBytes = env.MAX_UPLOAD_MB * 1024 * 1024;

const bot = new Bot(env.BOT_TOKEN, {
  client: {
    apiRoot: env.TELEGRAM_LOCAL_API_BASE
  }
});

function buildKeyboard(requestId: string, qualityOptions: QualityOption[]): InlineKeyboard {
  const now = Date.now();
  const keyboard = new InlineKeyboard();

  for (const qualityOption of qualityOptions) {
    keyboard
      .text(
        qualityOption.label,
        encodeCallbackData({
          version: "1",
          requestId,
          mode: "video_quality",
          optionId: qualityOption.id,
          issuedAt: now
        })
      )
      .row();
  }

  return keyboard.text(
    "MP3",
    encodeCallbackData({
      version: "1",
      requestId,
      mode: "audio_mp3",
      optionId: null,
      issuedAt: now
    })
  );
}

async function upsertTelegramUser(input: { id: number; username?: string; first_name?: string }): Promise<void> {
  await repository.upsertBotUser({
    telegramUserId: input.id,
    username: input.username ?? null,
    firstName: input.first_name ?? null
  });
}

bot.command("start", async (ctx) => {
  if (ctx.from) {
    await upsertTelegramUser(ctx.from);
  }
  await ctx.reply(buildHelpText());
});

bot.command("help", async (ctx) => {
  if (ctx.from) {
    await upsertTelegramUser(ctx.from);
  }
  await ctx.reply(buildHelpText());
});

bot.on("message:text", async (ctx) => {
  await upsertTelegramUser(ctx.from);

  if (ctx.message.text.startsWith("/")) {
    return;
  }

  const foundUrl = extractFirstUrl(ctx.message.text);
  if (!foundUrl) {
    await ctx.reply("Пришлите ссылку на видео, и я подготовлю список доступных качеств.");
    return;
  }

  let normalizedUrl: string;

  try {
    normalizedUrl = normalizeSourceUrl(foundUrl);
  } catch {
    await ctx.reply("Не получилось разобрать ссылку. Проверьте формат URL и попробуйте ещё раз.");
    return;
  }

  if (looksLikePlaylistUrl(normalizedUrl)) {
    await ctx.reply("Плейлисты и каналы пока не поддерживаются. Нужна ссылка на один ролик.");
    return;
  }

  const checkingMessage = await ctx.reply("Проверяю ссылку и доступные качества...");

  try {
    const metadata = await fetchMetadata(normalizedUrl, env, logger.child({ sourceUrl: normalizedUrl }));
    const qualityOptions = assertHasQualityOptions(metadata, maxUploadBytes);
    const requestId = crypto.randomUUID();
    const request: DownloadRequestCache = {
      requestId,
      telegramUserId: ctx.from.id,
      sourceUrl: normalizedUrl,
      title: metadata.title,
      durationSeconds: metadata.durationSeconds,
      thumbnailUrl: metadata.thumbnailUrl,
      platform: metadata.platform,
      extractorKey: metadata.extractorKey,
      qualityOptions,
      createdAt: new Date().toISOString()
    };

    await cacheDownloadRequest(redis, request, env.CALLBACK_TTL_MINUTES * 60);

    await ctx.api.editMessageText(ctx.chat.id, checkingMessage.message_id, buildRequestCard(request), {
      reply_markup: buildKeyboard(requestId, qualityOptions)
    });
  } catch (error) {
    await ctx.api.editMessageText(ctx.chat.id, checkingMessage.message_id, toUserMessage(error));
  }
});

bot.on("callback_query:data", async (ctx) => {
  const chatId = ctx.chat?.id;
  if (!chatId) {
    await ctx.answerCallbackQuery({ text: "Не удалось определить чат для этой задачи.", show_alert: true });
    return;
  }

  const callback = decodeCallbackData(ctx.callbackQuery.data);
  if (!callback) {
    await ctx.answerCallbackQuery({ text: "Некорректная кнопка.", show_alert: true });
    return;
  }

  if (isCallbackExpired(callback.issuedAt, env.CALLBACK_TTL_MINUTES)) {
    await ctx.answerCallbackQuery({ text: "Кнопка устарела. Пришлите ссылку ещё раз.", show_alert: true });
    return;
  }

  const request = await getCachedDownloadRequest(redis, callback.requestId);
  if (!request) {
    await ctx.answerCallbackQuery({ text: "Ссылка уже протухла. Пришлите её ещё раз.", show_alert: true });
    return;
  }

  if (request.telegramUserId !== ctx.from.id) {
    await ctx.answerCallbackQuery({ text: "Эта кнопка привязана к другому пользователю.", show_alert: true });
    return;
  }

  const claimed = await claimRequest(redis, request.requestId, env.CALLBACK_TTL_MINUTES * 60);
  if (!claimed) {
    await ctx.answerCallbackQuery({ text: "Эта ссылка уже обрабатывается.", show_alert: true });
    return;
  }

  try {
    const selectedQuality = callback.mode === "video_quality"
      ? getQualityOptionById(request.qualityOptions, callback.optionId)
      : null;

    const inWindow = await registerRequestInWindow(
      redis,
      ctx.from.id,
      env.RATE_LIMIT_WINDOW_REQUESTS,
      env.RATE_LIMIT_WINDOW_MINUTES
    );

    if (!inWindow.ok) {
      await releaseRequestClaim(redis, request.requestId);
      await ctx.answerCallbackQuery({
        text: `Слишком много запросов. Повторите через ${inWindow.retryAfterSeconds} сек.`,
        show_alert: true
      });
      return;
    }

    const activeSlot = await acquireActiveSlot(
      redis,
      ctx.from.id,
      env.RATE_LIMIT_ACTIVE_PER_USER,
      env.JOB_TTL_HOURS
    );

    if (!activeSlot) {
      await releaseRequestClaim(redis, request.requestId);
      await ctx.answerCallbackQuery({
        text: "У вас уже есть активная задача. Дождитесь её завершения.",
        show_alert: true
      });
      return;
    }

    const statusMessage = await ctx.reply("Ставлю задачу в очередь...");

    const createdJob = await repository.createDownloadJob({
      telegramUserId: ctx.from.id,
      chatId,
      sourceUrl: request.sourceUrl,
      sourceTitle: request.title,
      platform: request.platform,
      requestedMode: callback.mode,
      requestedQuality: selectedQuality?.requestedQuality ?? null,
      status: "queued",
      progress: 0,
      statusMessageId: statusMessage.message_id
    });

    const queuePayload = QueueJobPayloadSchema.parse({
      jobId: createdJob.id,
      requestId: request.requestId,
      telegramUserId: ctx.from.id,
      chatId,
      sourceUrl: request.sourceUrl,
      requestedMode: callback.mode,
      selectedQuality,
      statusMessageId: statusMessage.message_id,
      correlationId: buildCorrelationId(chatId, ctx.from.id, request.requestId),
      sourceTitle: request.title
    });

    await queue.add(`download:${createdJob.id}`, queuePayload, {
      jobId: createdJob.id,
      removeOnComplete: 500,
      removeOnFail: 500
    });

    const callbackMessageId = ctx.callbackQuery.message?.message_id;
    if (callbackMessageId) {
      await ctx.api.editMessageReplyMarkup(chatId, callbackMessageId).catch(() => undefined);
    }

    await ctx.api.editMessageText(chatId, statusMessage.message_id, "Задача поставлена в очередь.");
    await ctx.answerCallbackQuery({ text: "Скачивание запущено." });
  } catch (error) {
    await releaseRequestClaim(redis, request.requestId);
    await releaseActiveSlot(redis, ctx.from.id);
    await ctx.answerCallbackQuery({ text: toUserMessage(error), show_alert: true });
  }
});

bot.catch((error) => {
  logger.error({ error }, "Bot update processing failed");
});

async function bootstrap(): Promise<void> {
  logger.info("Starting bot long polling");
  await bot.start();
}

async function shutdown(): Promise<void> {
  logger.info("Stopping bot");
  await bot.stop();
  await queue.close();
  await redis.quit();
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

void bootstrap();

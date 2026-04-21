import crypto from "node:crypto";
import { Bot, type Context } from "grammy";
import { loadConfig } from "../shared/config.js";
import { inferJobErrorCode, toUserMessage } from "../shared/errors.js";
import {
  formatRequestedQualityLabel,
  getAudioTrackByLanguage,
  getQualityOptionById,
  shouldPromptForAudioLanguage
} from "../shared/format-selector.js";
import { createLogger } from "../shared/logging.js";
import { buildAudioLanguageKeyboard, buildMainKeyboard } from "../shared/request-card.js";
import {
  buildRetryableJobOptions,
  createDownloadQueue,
  createPrepareQueue,
  getManagedQueueBacklogSize,
  isManagedQueueBackedUp
} from "../shared/queue.js";
import { createRedisClient } from "../shared/redis.js";
import { AppRepository } from "../shared/repositories.js";
import {
  acquireActiveJobLease,
  buildCorrelationId,
  claimRequest,
  getCachedDownloadRequest,
  isCallbackExpired,
  registerRequestInWindow,
  releaseActiveJobLease,
  releaseRequestClaim
} from "../shared/state-cache.js";
import { createSupabaseClient } from "../shared/supabase.js";
import { buildHelpText, buildLanguageSelectionCard, buildRequestCard } from "../shared/text.js";
import {
  decodeCallbackData,
  PrepareJobPayloadSchema,
  QueueJobPayloadSchema,
  type DownloadRequestCache,
  type QualityOption,
  type RequestedMode,
  isAdminTelegramUser
} from "../shared/types.js";
import { extractFirstUrl, looksLikePlaylistUrl, normalizeSourceUrl } from "../shared/url.js";

import { setupGlobalProxy } from '../shared/proxy.js';

const env = loadConfig();
if (env.PROXY_URL) setupGlobalProxy(env.PROXY_URL);
const logger = createLogger("bot");
const redis = createRedisClient(env.REDIS_URL);
const prepareQueue = createPrepareQueue(redis);
const downloadQueue = createDownloadQueue(redis);
const repository = new AppRepository(createSupabaseClient(env));

const bot = new Bot(env.BOT_TOKEN, {
  client: {
    apiRoot: env.TELEGRAM_LOCAL_API_BASE
  }
});

type BotContext = Context;

async function upsertTelegramUser(input: { id: number; username?: string; first_name?: string }): Promise<void> {
  await repository.upsertBotUser({
    telegramUserId: input.id,
    username: input.username ?? null,
    firstName: input.first_name ?? null
  });
}

function isAdminUser(telegramUserId: number): boolean {
  return isAdminTelegramUser(env, telegramUserId);
}

function buildDailyQuotaExceededText(limit: number): string {
  return `Дневной лимит в ${limit} загрузок исчерпан. Попробуйте снова завтра.`;
}

function buildQueueBusyText(): string {
  return "Сервис сейчас занят. Попробуйте позже, когда очередь станет короче.";
}

function buildRateLimitExceededText(retryAfterSeconds: number): string {
  return `Слишком много запросов подряд. Повторите попытку через ${retryAfterSeconds} сек.`;
}

async function getRecentDailyJobCount(telegramUserId: number): Promise<number> {
  const sinceIso = new Date(Date.now() - 24 * 3600_000).toISOString();
  return repository.countRecentDownloadJobsForUser(telegramUserId, sinceIso);
}

async function isDailyQuotaExceeded(telegramUserId: number): Promise<boolean> {
  if (env.USER_DAILY_JOB_LIMIT === 0) {
    return false;
  }

  const recentJobs = await getRecentDailyJobCount(telegramUserId);
  return recentJobs >= env.USER_DAILY_JOB_LIMIT;
}

async function isGlobalBackpressureActive(): Promise<boolean> {
  return isManagedQueueBackedUp(
    [prepareQueue, downloadQueue],
    env.QUEUE_GLOBAL_MAX_WAITING
  );
}

async function updateCardView(
  ctx: BotContext,
  chatId: number | string,
  request: DownloadRequestCache,
  view:
    | { kind: "main" }
    | { kind: "language"; requestedMode: RequestedMode; selectedQuality: QualityOption | null }
): Promise<void> {
  const message = ctx.callbackQuery?.message;
  if (!message) {
    return;
  }

  const caption = view.kind === "main"
    ? buildRequestCard(request)
    : buildLanguageSelectionCard(request, view.requestedMode, view.selectedQuality);

  const cachedKeys = view.kind === "main"
    ? await repository.findCachedKeysForUrl(request.sourceUrl).catch(() => new Set<string>())
    : new Set<string>();
  const replyMarkup = view.kind === "main"
    ? buildMainKeyboard(request.requestId, request.qualityOptions, cachedKeys)
    : buildAudioLanguageKeyboard(request.requestId, view.requestedMode, view.selectedQuality, request.audioTrackOptions);

  if ("photo" in message && Array.isArray(message.photo)) {
    await ctx.api.editMessageCaption(chatId, message.message_id, {
      caption,
      reply_markup: replyMarkup
    });
    return;
  }

  await ctx.api.editMessageText(chatId, message.message_id, caption, {
    reply_markup: replyMarkup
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
  const adminUser = isAdminUser(ctx.from.id);

  if (ctx.message.text.startsWith("/")) {
    return;
  }

  const foundUrl = extractFirstUrl(ctx.message.text);
  if (!foundUrl) {
    await ctx.reply("Пришлите ссылку на видео, и я подготовлю карточку со всеми доступными вариантами.");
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

  if (!adminUser) {
    const inWindow = await registerRequestInWindow(
      redis,
      ctx.from.id,
      env.RATE_LIMIT_WINDOW_REQUESTS,
      env.RATE_LIMIT_WINDOW_MINUTES
    );
    if (!inWindow.ok) {
      logger.warn({
        telegramUserId: ctx.from.id,
        retryAfterSeconds: inWindow.retryAfterSeconds
      }, "Window rate limit exceeded");
      await ctx.reply(buildRateLimitExceededText(inWindow.retryAfterSeconds));
      return;
    }
  }

  if (!adminUser && await isDailyQuotaExceeded(ctx.from.id)) {
    const recentJobs = await getRecentDailyJobCount(ctx.from.id).catch(() => null);
    logger.warn({
      telegramUserId: ctx.from.id,
      recentJobs,
      dailyLimit: env.USER_DAILY_JOB_LIMIT
    }, "Daily quota exceeded on incoming link");
    await ctx.reply(buildDailyQuotaExceededText(env.USER_DAILY_JOB_LIMIT));
    return;
  }

  if (!adminUser && await isGlobalBackpressureActive()) {
    const backlog = await getManagedQueueBacklogSize([prepareQueue, downloadQueue]).catch(() => null);
    logger.warn({
      telegramUserId: ctx.from.id,
      backlog,
      queueGlobalMaxWaiting: env.QUEUE_GLOBAL_MAX_WAITING
    }, "Queue backpressure active");
    await ctx.reply(buildQueueBusyText());
    return;
  }

  const checkingMessage = await ctx.reply("Проверяю ссылку и доступные качества...");
  const requestId = crypto.randomUUID();

  try {
    const preparePayload = PrepareJobPayloadSchema.parse({
      requestId,
      telegramUserId: ctx.from.id,
      chatId: ctx.chat.id,
      sourceUrl: normalizedUrl,
      checkingMessageId: checkingMessage.message_id,
      correlationId: buildCorrelationId(ctx.chat.id, ctx.from.id, requestId)
    });

    await prepareQueue.add(
      `prepare:${requestId}`,
      preparePayload,
      buildRetryableJobOptions(requestId, env)
    );
  } catch (error) {
    logger.error({ error, telegramUserId: ctx.from.id, sourceUrl: normalizedUrl }, "Failed to enqueue prepare job");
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

  if (callback.action === "back") {
    await updateCardView(ctx, chatId, request, { kind: "main" });
    await ctx.answerCallbackQuery();
    return;
  }

  if (!callback.mode) {
    await ctx.answerCallbackQuery({ text: "Не удалось понять действие кнопки.", show_alert: true });
    return;
  }

  let activeJobId: string | null = null;
  let requestClaimed = false;
  const adminUser = isAdminUser(ctx.from.id);

  try {
    const selectedQuality = callback.mode === "video_quality"
      ? getQualityOptionById(request.qualityOptions, callback.optionId)
      : null;

    const needsLanguagePrompt = callback.mode === "video_quality"
      ? selectedQuality !== null && shouldPromptForAudioLanguage(selectedQuality, request.audioTrackOptions)
      : request.audioTrackOptions.length > 0;

    if (needsLanguagePrompt && callback.audioLanguage === null) {
      await updateCardView(ctx, chatId, request, {
        kind: "language",
        requestedMode: callback.mode,
        selectedQuality
      });
      await ctx.answerCallbackQuery({ text: "Выберите язык аудио." });
      return;
    }

    const selectedAudioTrack = callback.audioLanguage
      ? getAudioTrackByLanguage(request.audioTrackOptions, callback.audioLanguage)
      : null;

    const claimed = await claimRequest(redis, request.requestId, env.CALLBACK_TTL_MINUTES * 60);
    if (!claimed) {
      await ctx.answerCallbackQuery({ text: "Эта ссылка уже обрабатывается.", show_alert: true });
      return;
    }
    requestClaimed = true;

    if (!adminUser && await isDailyQuotaExceeded(ctx.from.id)) {
      const recentJobs = await getRecentDailyJobCount(ctx.from.id).catch(() => null);
      logger.warn({
        telegramUserId: ctx.from.id,
        recentJobs,
        dailyLimit: env.USER_DAILY_JOB_LIMIT,
        requestId: request.requestId
      }, "Daily quota exceeded on callback");
      await releaseRequestClaim(redis, request.requestId);
      requestClaimed = false;
      await ctx.answerCallbackQuery({
        text: buildDailyQuotaExceededText(env.USER_DAILY_JOB_LIMIT),
        show_alert: true
      });
      return;
    }

    if (!adminUser && await isGlobalBackpressureActive()) {
      const backlog = await getManagedQueueBacklogSize([prepareQueue, downloadQueue]).catch(() => null);
      logger.warn({
        telegramUserId: ctx.from.id,
        backlog,
        queueGlobalMaxWaiting: env.QUEUE_GLOBAL_MAX_WAITING,
        requestId: request.requestId
      }, "Queue backpressure active on callback");
      await releaseRequestClaim(redis, request.requestId);
      requestClaimed = false;
      await ctx.answerCallbackQuery({ text: buildQueueBusyText(), show_alert: true });
      return;
    }

    activeJobId = crypto.randomUUID();
    if (!adminUser) {
      const leaseAcquired = await acquireActiveJobLease(
        redis,
        ctx.from.id,
        activeJobId,
        env.JOB_TTL_HOURS * 3600
      );

      if (!leaseAcquired) {
        logger.warn({
          telegramUserId: ctx.from.id,
          requestId: request.requestId
        }, "Active job lease acquisition rejected");
        await releaseRequestClaim(redis, request.requestId);
        requestClaimed = false;
        activeJobId = null;
        await ctx.answerCallbackQuery({
          text: "У вас уже есть активная задача. Дождитесь её завершения.",
          show_alert: true
        });
        return;
      }
    }

    const statusMessage = await ctx.reply("Подготавливаю загрузку...");

    await repository.createDownloadJob({
      id: activeJobId,
      telegramUserId: ctx.from.id,
      chatId,
      sourceUrl: request.sourceUrl,
      sourceTitle: request.title,
      platform: request.platform,
      requestedMode: callback.mode,
      requestedQuality: formatRequestedQualityLabel(selectedQuality, selectedAudioTrack, callback.mode),
      status: "queued",
      progress: 0,
      statusMessageId: statusMessage.message_id
    });

    const queuePayload = QueueJobPayloadSchema.parse({
      jobId: activeJobId,
      requestId: request.requestId,
      telegramUserId: ctx.from.id,
      chatId,
      sourceUrl: request.sourceUrl,
      requestedMode: callback.mode,
      selectedQuality,
      selectedAudioTrack,
      statusMessageId: statusMessage.message_id,
      correlationId: buildCorrelationId(chatId, ctx.from.id, request.requestId),
      sourceTitle: request.title
    });

    await downloadQueue.add(
      `download:${activeJobId}`,
      queuePayload,
      buildRetryableJobOptions(activeJobId, env)
    );

    const callbackMessageId = ctx.callbackQuery.message?.message_id;
    if (callbackMessageId) {
      await ctx.api.editMessageReplyMarkup(chatId, callbackMessageId).catch(() => undefined);
    }

    await ctx.api.editMessageText(chatId, statusMessage.message_id, "В очереди...");
    await ctx.answerCallbackQuery({ text: "Скачивание запущено." });
  } catch (error) {
    logger.error({
      error,
      telegramUserId: ctx.from.id,
      requestId: request.requestId,
      activeJobId
    }, "Callback handling failed");

    if (activeJobId) {
      await releaseActiveJobLease(redis, ctx.from.id, activeJobId);
      await repository.updateDownloadJob(activeJobId, {
        status: "failed",
        progress: 100,
        errorText: toUserMessage(error),
        errorCode: inferJobErrorCode(error),
        finishedAt: new Date().toISOString()
      }).catch(() => undefined);
    }

    if (requestClaimed) {
      await releaseRequestClaim(redis, request.requestId);
    }

    await ctx.answerCallbackQuery({ text: toUserMessage(error), show_alert: true });
  }
});

bot.catch((error) => {
  logger.error({ error }, "Bot update processing failed");
});

async function bootstrap(): Promise<void> {
  logger.info({
    adminTelegramUserIdsCount: env.ADMIN_TELEGRAM_USER_IDS.length,
    userDailyJobLimit: env.USER_DAILY_JOB_LIMIT,
    queueGlobalMaxWaiting: env.QUEUE_GLOBAL_MAX_WAITING,
    rateLimitWindowRequests: env.RATE_LIMIT_WINDOW_REQUESTS,
    rateLimitWindowMinutes: env.RATE_LIMIT_WINDOW_MINUTES
  }, "Starting bot long polling");
  await bot.start();
}

async function shutdown(): Promise<void> {
  logger.info("Stopping bot");
  await bot.stop();
  await prepareQueue.close();
  await downloadQueue.close();
  await redis.quit();
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

void bootstrap();

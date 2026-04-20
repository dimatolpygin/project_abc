import crypto from "node:crypto";
import { Bot, InlineKeyboard, InputFile, type Context } from "grammy";
import { loadConfig } from "../shared/config.js";
import { fetchMetadata } from "../shared/downloader.js";
import { toUserMessage } from "../shared/errors.js";
import {
  assertHasQualityOptions,
  buildAudioTrackOptions,
  formatRequestedQualityLabel,
  getAudioTrackByLanguage,
  getQualityOptionById,
  shouldPromptForAudioLanguage
} from "../shared/format-selector.js";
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
import { buildHelpText, buildLanguageSelectionCard, buildRequestCard } from "../shared/text.js";
import {
  decodeCallbackData,
  encodeCallbackData,
  QueueJobPayloadSchema,
  type AudioTrackOption,
  type DownloadRequestCache,
  type QualityOption,
  type RequestedMode
} from "../shared/types.js";
import { extractFirstUrl, formatBytes, looksLikePlaylistUrl, normalizeSourceUrl } from "../shared/url.js";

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

type BotContext = Context;

function buildThumbnailFileName(url: string, contentType: string | null): string {
  const extensionFromType = contentType?.split(";")[0]?.trim().split("/")[1];
  if (extensionFromType) {
    return `thumbnail.${extensionFromType}`;
  }

  try {
    const pathname = new URL(url).pathname;
    const extension = pathname.split(".").pop();
    if (extension) {
      return `thumbnail.${extension}`;
    }
  } catch {
    // ignore URL parse failures and fall back to jpg
  }

  return "thumbnail.jpg";
}

async function sendThumbnailAsUpload(
  ctx: BotContext,
  thumbnailUrl: string,
  caption: string,
  replyMarkup: InlineKeyboard
): Promise<boolean> {
  const response = await fetch(thumbnailUrl);
  if (!response.ok) {
    return false;
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) {
    return false;
  }

  const contentType = response.headers.get("content-type");
  await ctx.replyWithPhoto(
    new InputFile(buffer, buildThumbnailFileName(thumbnailUrl, contentType)),
    {
      caption,
      reply_markup: replyMarkup
    }
  );

  return true;
}

function qualityButtonLabel(option: QualityOption, cachedKeys: Set<string>): string {
  const keyPrefix = `video_quality:${option.requestedQuality}:`;
  const isCached = [...cachedKeys].some((k) => k.startsWith(keyPrefix));
  if (isCached) {
    return `🎬 ${option.label} (⚡️)`;
  }
  if (option.estimatedSizeBytes) {
    return `🎬 ${option.label} (~${formatBytes(option.estimatedSizeBytes)})`;
  }
  return `🎬 ${option.label}`;
}

function buildMainKeyboard(requestId: string, qualityOptions: QualityOption[], cachedKeys: Set<string>): InlineKeyboard {
  const now = Date.now();
  const keyboard = new InlineKeyboard();

  for (let index = 0; index < qualityOptions.length; index += 2) {
    const left = qualityOptions[index];
    const right = qualityOptions[index + 1];

    if (!left) {
      continue;
    }

    keyboard.text(
      qualityButtonLabel(left, cachedKeys),
      encodeCallbackData({
        version: "1",
        requestId,
        action: "go",
        mode: "video_quality",
        optionId: left.id,
        audioLanguage: null,
        issuedAt: now
      })
    );

    if (right) {
      keyboard.text(
        qualityButtonLabel(right, cachedKeys),
        encodeCallbackData({
          version: "1",
          requestId,
          action: "go",
          mode: "video_quality",
          optionId: right.id,
          audioLanguage: null,
          issuedAt: now
        })
      );
    }

    keyboard.row();
  }

  const audioCached = cachedKeys.has("audio_mp3::");
  return keyboard.text(
    audioCached ? "🎵 Audio (⚡️)" : "🎵 Audio",
    encodeCallbackData({
      version: "1",
      requestId,
      action: "go",
      mode: "audio_mp3",
      optionId: null,
      audioLanguage: null,
      issuedAt: now
    })
  );
}

function buildAudioLanguageKeyboard(
  requestId: string,
  requestedMode: RequestedMode,
  selectedQuality: QualityOption | null,
  audioTrackOptions: AudioTrackOption[]
): InlineKeyboard {
  const now = Date.now();
  const keyboard = new InlineKeyboard();

  for (let index = 0; index < audioTrackOptions.length; index += 2) {
    const left = audioTrackOptions[index];
    const right = audioTrackOptions[index + 1];

    if (!left) {
      continue;
    }

    keyboard.text(
      left.label,
      encodeCallbackData({
        version: "1",
        requestId,
        action: "go",
        mode: requestedMode,
        optionId: selectedQuality?.id ?? null,
        audioLanguage: left.language,
        issuedAt: now
      })
    );

    if (right) {
      keyboard.text(
        right.label,
        encodeCallbackData({
          version: "1",
          requestId,
          action: "go",
          mode: requestedMode,
          optionId: selectedQuality?.id ?? null,
          audioLanguage: right.language,
          issuedAt: now
        })
      );
    }

    keyboard.row();
  }

  return keyboard.text(
    "↩ Back",
    encodeCallbackData({
      version: "1",
      requestId,
      action: "back",
      mode: null,
      optionId: null,
      audioLanguage: null,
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

async function sendOrUpdateRequestCard(
  ctx: BotContext,
  chatId: number | string,
  request: DownloadRequestCache,
  checkingMessageId: number
): Promise<void> {
  const caption = buildRequestCard(request);
  const cachedKeys = await repository.findCachedKeysForUrl(request.sourceUrl).catch(() => new Set<string>());
  const replyMarkup = buildMainKeyboard(request.requestId, request.qualityOptions, cachedKeys);

  if (request.thumbnailUrl) {
    try {
      await ctx.replyWithPhoto(request.thumbnailUrl, {
        caption,
        reply_markup: replyMarkup
      });
      await ctx.api.deleteMessage(chatId, checkingMessageId).catch(() => undefined);
      return;
    } catch (error) {
      logger.warn({ error, thumbnailUrl: request.thumbnailUrl }, "Unable to send request thumbnail by URL, trying upload fallback");

      try {
        const sent = await sendThumbnailAsUpload(ctx, request.thumbnailUrl, caption, replyMarkup);
        if (sent) {
          await ctx.api.deleteMessage(chatId, checkingMessageId).catch(() => undefined);
          return;
        }
      } catch (uploadError) {
        logger.warn({ error: uploadError, thumbnailUrl: request.thumbnailUrl }, "Unable to upload request thumbnail, falling back to text card");
      }
    }
  }

  await ctx.api.editMessageText(chatId, checkingMessageId, caption, {
    reply_markup: replyMarkup
  });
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

  const backCachedKeys = view.kind === "main"
    ? await repository.findCachedKeysForUrl(request.sourceUrl).catch(() => new Set<string>())
    : new Set<string>();
  const replyMarkup = view.kind === "main"
    ? buildMainKeyboard(request.requestId, request.qualityOptions, backCachedKeys)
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

  const checkingMessage = await ctx.reply("Проверяю ссылку и доступные качества...");

  try {
    const metadata = await fetchMetadata(normalizedUrl, env, logger.child({ sourceUrl: normalizedUrl }));
    const audioTrackOptions = buildAudioTrackOptions(metadata, maxUploadBytes);
    const qualityOptions = assertHasQualityOptions(metadata, maxUploadBytes, audioTrackOptions);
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
      audioTrackOptions,
      createdAt: new Date().toISOString()
    };

    await cacheDownloadRequest(redis, request, env.CALLBACK_TTL_MINUTES * 60);
    await sendOrUpdateRequestCard(ctx, ctx.chat.id, request, checkingMessage.message_id);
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

  if (callback.action === "back") {
      await updateCardView(ctx, chatId, request, { kind: "main" });
    await ctx.answerCallbackQuery();
    return;
  }

  if (!callback.mode) {
    await ctx.answerCallbackQuery({ text: "Не удалось понять действие кнопки.", show_alert: true });
    return;
  }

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

    const statusMessage = await ctx.reply("🔍 Подготавливаю загрузку...");

    const createdJob = await repository.createDownloadJob({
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
      jobId: createdJob.id,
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

    await queue.add(`download:${createdJob.id}`, queuePayload, {
      jobId: createdJob.id,
      removeOnComplete: 500,
      removeOnFail: 500
    });

    const callbackMessageId = ctx.callbackQuery.message?.message_id;
    if (callbackMessageId) {
      await ctx.api.editMessageReplyMarkup(chatId, callbackMessageId).catch(() => undefined);
    }

    await ctx.api.editMessageText(chatId, statusMessage.message_id, "⏳ В очереди...");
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

import assert from "node:assert/strict";
import { mapYtDlpErrorToUserMessage } from "../dist/shared/downloader.js";
import { toUserMessage, UserVisibleError } from "../dist/shared/errors.js";
import {
  assertHasQualityOptions,
  assertWithinUploadLimit,
  buildAudioTrackOptions,
  buildQualityOptions,
  formatRequestedQualityLabel,
  selectDownloadPlan
} from "../dist/shared/format-selector.js";
import { isCallbackExpired, pruneWindowEntries } from "../dist/shared/state-cache.js";
import { decodeCallbackData, encodeCallbackData, QueueJobPayloadSchema } from "../dist/shared/types.js";
import { detectPlatform, extractFirstUrl, looksLikePlaylistUrl, normalizeSourceUrl } from "../dist/shared/url.js";

function run(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}

const sampleQuality = {
  id: "q0",
  label: "720p",
  requestedQuality: "720p mp4/h264",
  height: 720,
  estimatedSizeBytes: 130 * 1024 * 1024,
  videoFormatId: "136",
  defaultAudioFormatId: "140",
  defaultAudioLanguage: "en",
  videoCodec: "avc1.4d401f",
  audioCodec: "mp4a.40.2",
  source: "separate",
  supportsAudioSelection: true
};

const sampleAudioTrack = {
  id: "l0",
  language: "ru",
  label: "🇷🇺 Русский",
  requestedLanguage: "ru",
  formatId: "251-ru",
  audioCodec: "opus",
  filesizeBytes: 12 * 1024 * 1024
};

const baseMetadata = {
  sourceUrl: "https://www.youtube.com/watch?v=abc",
  originalUrl: "https://www.youtube.com/watch?v=abc",
  title: "Demo",
  durationSeconds: 60,
  thumbnailUrl: null,
  platform: "youtube",
  extractorKey: "Youtube",
  uploader: "Uploader",
  isLive: false,
  availability: "public",
  formats: [
    {
      formatId: "18",
      ext: "mp4",
      container: "mp4_dash",
      width: 640,
      height: 360,
      filesizeBytes: 50 * 1024 * 1024,
      videoCodec: "avc1.42001E",
      audioCodec: "mp4a.40.2",
      hasVideo: true,
      hasAudio: true,
      tbrKbps: 500,
      language: "en-US",
      languagePreference: 10
    },
    {
      formatId: "135",
      ext: "mp4",
      container: "mp4_dash",
      width: 854,
      height: 480,
      filesizeBytes: 70 * 1024 * 1024,
      videoCodec: "avc1.4d401e",
      audioCodec: "none",
      hasVideo: true,
      hasAudio: false,
      tbrKbps: 800,
      language: null,
      languagePreference: null
    },
    {
      formatId: "136",
      ext: "mp4",
      container: "mp4_dash",
      width: 1280,
      height: 720,
      filesizeBytes: 120 * 1024 * 1024,
      videoCodec: "avc1.4d401f",
      audioCodec: "none",
      hasVideo: true,
      hasAudio: false,
      tbrKbps: 1500,
      language: null,
      languagePreference: null
    },
    {
      formatId: "398",
      ext: "mp4",
      container: "mp4_dash",
      width: 1280,
      height: 720,
      filesizeBytes: 80 * 1024 * 1024,
      videoCodec: "av01.0.05M.08",
      audioCodec: "none",
      hasVideo: true,
      hasAudio: false,
      tbrKbps: 1800,
      language: null,
      languagePreference: null
    },
    {
      formatId: "137",
      ext: "mp4",
      container: "mp4_dash",
      width: 1920,
      height: 1080,
      filesizeBytes: 220 * 1024 * 1024,
      videoCodec: "avc1.640028",
      audioCodec: "none",
      hasVideo: true,
      hasAudio: false,
      tbrKbps: 3000,
      language: null,
      languagePreference: null
    },
    {
      formatId: "140",
      ext: "m4a",
      container: "m4a_dash",
      width: null,
      height: null,
      filesizeBytes: 10 * 1024 * 1024,
      videoCodec: "none",
      audioCodec: "mp4a.40.2",
      hasVideo: false,
      hasAudio: true,
      tbrKbps: 128,
      language: "en-US",
      languagePreference: 10
    },
    {
      formatId: "251-ru",
      ext: "m4a",
      container: "m4a_dash",
      width: null,
      height: null,
      filesizeBytes: 12 * 1024 * 1024,
      videoCodec: "none",
      audioCodec: "aac",
      hasVideo: false,
      hasAudio: true,
      tbrKbps: 144,
      language: "ru",
      languagePreference: -1
    }
  ]
};

run("extractFirstUrl", () => {
  assert.equal(extractFirstUrl("скачай https://youtu.be/abc123 пожалуйста"), "https://youtu.be/abc123");
});

run("normalizeSourceUrl youtube short", () => {
  assert.equal(normalizeSourceUrl("https://youtu.be/abc123"), "https://www.youtube.com/watch?v=abc123");
});

run("normalizeSourceUrl youtube watch", () => {
  assert.equal(
    normalizeSourceUrl("https://www.youtube.com/watch?v=abc123&list=qwe"),
    "https://www.youtube.com/watch?v=abc123"
  );
});

run("normalizeSourceUrl rutube", () => {
  assert.equal(
    normalizeSourceUrl("https://rutube.ru/video/abcdef123456/?pl_type=source"),
    "https://rutube.ru/video/abcdef123456/"
  );
});

run("detectPlatform", () => {
  assert.equal(detectPlatform("https://www.youtube.com/watch?v=abc", null), "youtube");
  assert.equal(detectPlatform("https://rutube.ru/video/abc/", null), "rutube");
  assert.equal(detectPlatform("https://example.com/video", "Generic"), "generic");
});

run("looksLikePlaylistUrl", () => {
  assert.equal(looksLikePlaylistUrl("https://www.youtube.com/playlist?list=123"), true);
  assert.equal(looksLikePlaylistUrl("https://www.youtube.com/watch?v=123"), false);
});

run("encode/decode callback for video quality", () => {
  const raw = encodeCallbackData({
    version: "1",
    requestId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    action: "go",
    mode: "video_quality",
    optionId: "q0",
    audioLanguage: null,
    issuedAt: 1_700_000_000_000
  });

  assert.deepEqual(decodeCallbackData(raw), {
    version: "1",
    requestId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    action: "go",
    mode: "video_quality",
    optionId: "q0",
    audioLanguage: null,
    issuedAt: 1_700_000_000_000
  });
});

run("encode/decode back callback", () => {
  const raw = encodeCallbackData({
    version: "1",
    requestId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    action: "back",
    mode: null,
    optionId: null,
    audioLanguage: null,
    issuedAt: 1_700_000_000_000
  });

  assert.deepEqual(decodeCallbackData(raw), {
    version: "1",
    requestId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    action: "back",
    mode: null,
    optionId: null,
    audioLanguage: null,
    issuedAt: 1_700_000_000_000
  });
});

run("queue payload accepts selected audio track", () => {
  const parsed = QueueJobPayloadSchema.safeParse({
    jobId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    requestId: "75d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    telegramUserId: 123,
    chatId: 123,
    sourceUrl: "https://www.youtube.com/watch?v=abc",
    requestedMode: "video_quality",
    selectedQuality: sampleQuality,
    selectedAudioTrack: sampleAudioTrack,
    statusMessageId: 55,
    correlationId: "123:123:req",
    sourceTitle: "Demo"
  });

  assert.equal(parsed.success, true);
});

run("callback expiration", () => {
  assert.equal(isCallbackExpired(1_700_000_000_000, 15, 1_700_000_901_000), true);
  assert.equal(isCallbackExpired(1_700_000_000_000, 15, 1_700_000_200_000), false);
});

run("window pruning", () => {
  assert.deepEqual(pruneWindowEntries([1000, 2000, 9000], 10_000, 3_000), [9000]);
});

run("buildAudioTrackOptions returns ru and en", () => {
  assert.deepEqual(
    buildAudioTrackOptions(baseMetadata, 2 * 1024 * 1024 * 1024).map((option) => option.language),
    ["en", "ru"]
  );
});

run("buildQualityOptions returns compatible h264 heights", () => {
  assert.deepEqual(
    buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024, buildAudioTrackOptions(baseMetadata, 2 * 1024 * 1024 * 1024))
      .map((option) => option.height),
    [1080, 720, 480, 360]
  );
});

run("selectDownloadPlan exact selector for video quality", () => {
  const plan = selectDownloadPlan("video_quality", 2 * 1024 * 1024 * 1024, sampleQuality, sampleAudioTrack);
  assert.equal(plan.outputKind, "video");
  assert.equal(plan.targetExtension, "mp4");
  assert.equal(plan.formatSelector, "136+251-ru");
});

run("selectDownloadPlan exact selector for language-specific mp3", () => {
  const plan = selectDownloadPlan("audio_mp3", 2 * 1024 * 1024 * 1024, null, sampleAudioTrack);
  assert.equal(plan.outputKind, "audio");
  assert.equal(plan.targetExtension, "mp3");
  assert.equal(plan.formatSelector, "251-ru");
});

run("formatRequestedQualityLabel", () => {
  assert.equal(formatRequestedQualityLabel(sampleQuality, sampleAudioTrack, "video_quality"), "720p ru");
  assert.equal(formatRequestedQualityLabel(null, sampleAudioTrack, "audio_mp3"), "mp3 ru");
});

run("assertHasQualityOptions rejects incompatible sets", () => {
  const incompatibleMetadata = {
    ...baseMetadata,
    formats: baseMetadata.formats.filter((format) => format.formatId === "398")
  };

  assert.throws(
    () => assertHasQualityOptions(incompatibleMetadata, 2 * 1024 * 1024 * 1024),
    UserVisibleError
  );
});

run("assertWithinUploadLimit", () => {
  assert.throws(() => assertWithinUploadLimit(2_500, 2_000), UserVisibleError);
});

run("mapYtDlpErrorToUserMessage browser cookies", () => {
  const message = mapYtDlpErrorToUserMessage(
    new Error("ERROR: Could not copy Chrome cookie database."),
    "ERROR: Could not copy Chrome cookie database."
  );

  assert.equal(
    message,
    "Не удалось прочитать cookies из браузера. Бот настроен на работу через cookies.txt: отключите --cookies-from-browser и используйте файл cookies."
  );
});

run("mapYtDlpErrorToUserMessage cookies file", () => {
  const message = mapYtDlpErrorToUserMessage(
    new Error("ERROR: cannot read cookie file"),
    "ERROR: cannot read cookie file ./cookies.txt"
  );

  assert.equal(
    message,
    "Не удалось прочитать файл cookies.txt. Проверьте путь, формат Netscape и права доступа к файлу."
  );
});

run("mapYtDlpErrorToUserMessage youtube auth", () => {
  const message = mapYtDlpErrorToUserMessage(
    new Error("Sign in to confirm you're not a bot"),
    "ERROR: Sign in to confirm you're not a bot"
  );

  assert.equal(
    message,
    "YouTube запросил авторизацию, но текущие cookies.txt не подошли. Обновите cookies и попробуйте снова."
  );
});

run("mapYtDlpErrorToUserMessage generic", () => {
  const message = mapYtDlpErrorToUserMessage(new Error("ffmpeg crashed"), "ERROR: ffmpeg crashed");
  assert.equal(message, "Не удалось обработать видео через yt-dlp/ffmpeg.");
});

run("toUserMessage passes user-visible text through", () => {
  assert.equal(toUserMessage(new UserVisibleError("Понятная ошибка")), "Понятная ошибка");
});

run("toUserMessage fallback is readable", () => {
  assert.equal(toUserMessage({}), "Операция завершилась с ошибкой. Попробуйте ещё раз позже.");
});

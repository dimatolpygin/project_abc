import assert from "node:assert/strict";
import test from "node:test";
import {
  assertHasQualityOptions,
  assertWithinUploadLimit,
  buildAudioTrackOptions,
  buildQualityOptions,
  formatRequestedQualityLabel,
  getAudioTrackByLanguage,
  selectDownloadPlan,
  shouldPromptForAudioLanguage
} from "../src/shared/format-selector.js";
import { UserVisibleError } from "../src/shared/errors.js";
import type { AudioTrackOption, QualityOption, VideoMetadata } from "../src/shared/types.js";

const baseMetadata: VideoMetadata = {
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

function optionByHeight(options: QualityOption[], height: number): QualityOption {
  const option = options.find((candidate) => candidate.height === height);
  assert.ok(option, `expected quality option for ${height}p`);
  return option;
}

function audioByLanguage(options: AudioTrackOption[], language: "ru" | "en"): AudioTrackOption {
  const option = options.find((candidate) => candidate.language === language);
  assert.ok(option, `expected audio track for ${language}`);
  return option;
}

test("builds ru and en audio track options", () => {
  const audioTrackOptions = buildAudioTrackOptions(baseMetadata, 2 * 1024 * 1024 * 1024);

  assert.deepEqual(audioTrackOptions.map((option) => option.language), ["en", "ru"]);
});

test("prefers separate h264 video when selectable audio tracks exist", () => {
  const audioTrackOptions = buildAudioTrackOptions(baseMetadata, 2 * 1024 * 1024 * 1024);
  const qualityOptions = buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024, audioTrackOptions);
  const option = optionByHeight(qualityOptions, 720);

  assert.equal(option.source, "separate");
  assert.equal(option.videoFormatId, "136");
  assert.equal(option.supportsAudioSelection, true);
});

test("omits av1-only candidates at the same height", () => {
  const av1OnlyMetadata: VideoMetadata = {
    ...baseMetadata,
    formats: baseMetadata.formats.filter((format) => format.formatId !== "136")
  };

  const options = buildQualityOptions(av1OnlyMetadata, 2 * 1024 * 1024 * 1024, buildAudioTrackOptions(av1OnlyMetadata, 2 * 1024 * 1024 * 1024));
  assert.equal(options.some((option) => option.height === 720), false);
});

test("prompts for audio language on separate video with language options", () => {
  const audioTrackOptions = buildAudioTrackOptions(baseMetadata, 2 * 1024 * 1024 * 1024);
  const qualityOption = optionByHeight(buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024, audioTrackOptions), 720);

  assert.equal(shouldPromptForAudioLanguage(qualityOption, audioTrackOptions), true);
});

test("selects exact selector for video quality with chosen language track", () => {
  const audioTrackOptions = buildAudioTrackOptions(baseMetadata, 2 * 1024 * 1024 * 1024);
  const qualityOption = optionByHeight(buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024, audioTrackOptions), 720);
  const ruAudio = getAudioTrackByLanguage(audioTrackOptions, "ru");
  const plan = selectDownloadPlan("video_quality", 2 * 1024 * 1024 * 1024, qualityOption, ruAudio);

  assert.equal(plan.formatSelector, "136+251-ru");
});

test("selects exact selector for audio mode with chosen language track", () => {
  const audioTrackOptions = buildAudioTrackOptions(baseMetadata, 2 * 1024 * 1024 * 1024);
  const ruAudio = audioByLanguage(audioTrackOptions, "ru");
  const plan = selectDownloadPlan("audio_mp3", 2 * 1024 * 1024 * 1024, null, ruAudio);

  assert.equal(plan.formatSelector, "251-ru");
});

test("formats requested quality label with selected language", () => {
  const audioTrackOptions = buildAudioTrackOptions(baseMetadata, 2 * 1024 * 1024 * 1024);
  const qualityOption = optionByHeight(buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024, audioTrackOptions), 720);
  const ruAudio = audioByLanguage(audioTrackOptions, "ru");

  assert.equal(formatRequestedQualityLabel(qualityOption, ruAudio, "video_quality"), "720p ru");
  assert.equal(formatRequestedQualityLabel(null, ruAudio, "audio_mp3"), "mp3 ru");
});

test("throws when no compatible mp4 h264 qualities are available", () => {
  const incompatibleMetadata: VideoMetadata = {
    ...baseMetadata,
    formats: baseMetadata.formats.filter((format) => format.formatId === "398")
  };

  assert.throws(
    () => assertHasQualityOptions(incompatibleMetadata, 2 * 1024 * 1024 * 1024),
    UserVisibleError
  );
});

test("throws when file size exceeds upload limit", () => {
  assert.throws(() => assertWithinUploadLimit(2_500, 2_000), UserVisibleError);
});

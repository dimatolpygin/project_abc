import assert from "node:assert/strict";
import test from "node:test";
import {
  assertHasQualityOptions,
  assertWithinUploadLimit,
  buildQualityOptions,
  selectDownloadPlan
} from "../src/shared/format-selector.js";
import { UserVisibleError } from "../src/shared/errors.js";
import type { QualityOption, VideoMetadata } from "../src/shared/types.js";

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
      tbrKbps: 500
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
      tbrKbps: 800
    },
    {
      formatId: "480p-progressive",
      ext: "mp4",
      container: "mp4_dash",
      width: 854,
      height: 480,
      filesizeBytes: 75 * 1024 * 1024,
      videoCodec: "avc1.4d401e",
      audioCodec: "mp4a.40.2",
      hasVideo: true,
      hasAudio: true,
      tbrKbps: 900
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
      tbrKbps: 1500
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
      tbrKbps: 1800
    },
    {
      formatId: "247",
      ext: "webm",
      container: "webm_dash",
      width: 1280,
      height: 720,
      filesizeBytes: 90 * 1024 * 1024,
      videoCodec: "vp9",
      audioCodec: "none",
      hasVideo: true,
      hasAudio: false,
      tbrKbps: 1700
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
      tbrKbps: 3000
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
      tbrKbps: 128
    }
  ]
};

function optionByHeight(options: QualityOption[], height: number): QualityOption {
  const option = options.find((candidate) => candidate.height === height);
  assert.ok(option, `expected quality option for ${height}p`);
  return option;
}

test("builds dynamic list of compatible h264 qualities", () => {
  const options = buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024);

  assert.deepEqual(
    options.map((option) => option.height),
    [1080, 720, 480, 360]
  );
});

test("prefers avc1 over av1 at the same height", () => {
  const option = optionByHeight(buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024), 720);
  assert.equal(option.videoFormatId, "136");
  assert.equal(option.videoCodec.startsWith("avc1"), true);
});

test("omits a height when only av1 is available", () => {
  const av1OnlyMetadata: VideoMetadata = {
    ...baseMetadata,
    formats: baseMetadata.formats.filter((format) => format.formatId !== "136")
  };

  const options = buildQualityOptions(av1OnlyMetadata, 2 * 1024 * 1024 * 1024);
  assert.equal(options.some((option) => option.height === 720), false);
});

test("prefers progressive mp4 over split formats at the same height", () => {
  const option = optionByHeight(buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024), 480);
  assert.equal(option.source, "progressive");
  assert.equal(option.videoFormatId, "480p-progressive");
  assert.equal(option.audioFormatId, null);
});

test("hides known oversize options from the quality list", () => {
  const oversizedMetadata: VideoMetadata = {
    ...baseMetadata,
    formats: baseMetadata.formats.map((format) =>
      format.formatId === "137"
        ? { ...format, filesizeBytes: 3 * 1024 * 1024 * 1024 }
        : format
    )
  };

  const options = buildQualityOptions(oversizedMetadata, 2 * 1024 * 1024 * 1024);
  assert.equal(options.some((option) => option.height === 1080), false);
});

test("throws when no compatible mp4 h264 qualities are available", () => {
  const incompatibleMetadata: VideoMetadata = {
    ...baseMetadata,
    formats: baseMetadata.formats.filter((format) => format.formatId === "398" || format.formatId === "247")
  };

  assert.throws(
    () => assertHasQualityOptions(incompatibleMetadata, 2 * 1024 * 1024 * 1024),
    UserVisibleError
  );
});

test("builds exact selector for a chosen split quality", () => {
  const option = optionByHeight(buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024), 720);
  const plan = selectDownloadPlan("video_quality", 2 * 1024 * 1024 * 1024, option);

  assert.equal(plan.outputKind, "video");
  assert.equal(plan.targetExtension, "mp4");
  assert.equal(plan.formatSelector, "136+140");
});

test("builds exact selector for a chosen progressive quality", () => {
  const option = optionByHeight(buildQualityOptions(baseMetadata, 2 * 1024 * 1024 * 1024), 480);
  const plan = selectDownloadPlan("video_quality", 2 * 1024 * 1024 * 1024, option);

  assert.equal(plan.formatSelector, "480p-progressive");
});

test("returns mp3 plan for audio mode", () => {
  const plan = selectDownloadPlan("audio_mp3", 2 * 1024 * 1024 * 1024, null);
  assert.equal(plan.outputKind, "audio");
  assert.equal(plan.targetExtension, "mp3");
});

test("throws when file size exceeds upload limit", () => {
  assert.throws(() => assertWithinUploadLimit(2_500, 2_000), UserVisibleError);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeCallbackData,
  encodeCallbackData,
  QueueJobPayloadSchema,
  type QualityOption
} from "../src/shared/types.js";
import { isCallbackExpired, pruneWindowEntries } from "../src/shared/state-cache.js";

const sampleQuality: QualityOption = {
  id: "q0",
  label: "720p (~130 MB)",
  requestedQuality: "720p mp4/h264",
  height: 720,
  estimatedSizeBytes: 130 * 1024 * 1024,
  videoFormatId: "136",
  audioFormatId: "140",
  videoCodec: "avc1.4d401f",
  audioCodec: "mp4a.40.2",
  source: "separate"
};

test("encodes and decodes callback payload for video quality", () => {
  const raw = encodeCallbackData({
    version: "1",
    requestId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    mode: "video_quality",
    optionId: "q0",
    issuedAt: 1_700_000_000_000
  });

  assert.deepEqual(decodeCallbackData(raw), {
    version: "1",
    requestId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    mode: "video_quality",
    optionId: "q0",
    issuedAt: 1_700_000_000_000
  });
});

test("encodes and decodes callback payload for audio", () => {
  const raw = encodeCallbackData({
    version: "1",
    requestId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    mode: "audio_mp3",
    optionId: null,
    issuedAt: 1_700_000_000_000
  });

  assert.deepEqual(decodeCallbackData(raw), {
    version: "1",
    requestId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    mode: "audio_mp3",
    optionId: null,
    issuedAt: 1_700_000_000_000
  });
});

test("queue payload requires selected quality for video jobs", () => {
  const parsed = QueueJobPayloadSchema.safeParse({
    jobId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    requestId: "75d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    telegramUserId: 123,
    chatId: 123,
    sourceUrl: "https://www.youtube.com/watch?v=abc",
    requestedMode: "video_quality",
    selectedQuality: null,
    statusMessageId: 55,
    correlationId: "123:123:req",
    sourceTitle: "Demo"
  });

  assert.equal(parsed.success, false);
});

test("queue payload accepts selected quality for video jobs", () => {
  const parsed = QueueJobPayloadSchema.safeParse({
    jobId: "74d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    requestId: "75d5d3bf-76d4-4c6c-85d8-0b87f9ebf7a5",
    telegramUserId: 123,
    chatId: 123,
    sourceUrl: "https://www.youtube.com/watch?v=abc",
    requestedMode: "video_quality",
    selectedQuality: sampleQuality,
    statusMessageId: 55,
    correlationId: "123:123:req",
    sourceTitle: "Demo"
  });

  assert.equal(parsed.success, true);
});

test("rejects expired callbacks", () => {
  assert.equal(isCallbackExpired(1_700_000_000_000, 15, 1_700_000_901_000), true);
  assert.equal(isCallbackExpired(1_700_000_000_000, 15, 1_700_000_200_000), false);
});

test("prunes window entries outside the rate limit period", () => {
  assert.deepEqual(pruneWindowEntries([1000, 2000, 9000], 10_000, 3_000), [9000]);
});

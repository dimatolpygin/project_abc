import assert from "node:assert/strict";
import test from "node:test";
import { detectPlatform, extractFirstUrl, looksLikePlaylistUrl, normalizeSourceUrl } from "../src/shared/url.js";

test("extracts first url from message text", () => {
  assert.equal(extractFirstUrl("скачай https://youtu.be/abc123 пожалуйста"), "https://youtu.be/abc123");
});

test("normalizes youtube short links", () => {
  assert.equal(normalizeSourceUrl("https://youtu.be/abc123"), "https://www.youtube.com/watch?v=abc123");
});

test("normalizes youtube watch urls", () => {
  assert.equal(
    normalizeSourceUrl("https://www.youtube.com/watch?v=abc123&list=qwe"),
    "https://www.youtube.com/watch?v=abc123"
  );
});

test("normalizes rutube video urls", () => {
  assert.equal(
    normalizeSourceUrl("https://rutube.ru/video/abcdef123456/?pl_type=source"),
    "https://rutube.ru/video/abcdef123456/"
  );
});

test("detects supported platforms", () => {
  assert.equal(detectPlatform("https://www.youtube.com/watch?v=abc", null), "youtube");
  assert.equal(detectPlatform("https://rutube.ru/video/abc/", null), "rutube");
  assert.equal(detectPlatform("https://example.com/video", "Generic"), "generic");
});

test("marks playlist-like urls", () => {
  assert.equal(looksLikePlaylistUrl("https://www.youtube.com/playlist?list=123"), true);
  assert.equal(looksLikePlaylistUrl("https://www.youtube.com/watch?v=123"), false);
});

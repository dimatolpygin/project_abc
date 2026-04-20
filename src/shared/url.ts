import { PlatformSchema, type Platform } from "./types.js";

const URL_PATTERN = /https?:\/\/[^\s]+/i;

export function extractFirstUrl(text: string): string | null {
  const match = text.match(URL_PATTERN);
  return match?.[0] ?? null;
}

export function normalizeSourceUrl(raw: string): string {
  const url = new URL(raw.trim());
  url.hash = "";

  if (url.hostname === "youtu.be") {
    const id = url.pathname.replaceAll("/", "");
    if (id) {
      return `https://www.youtube.com/watch?v=${id}`;
    }
  }

  if (url.hostname.endsWith("youtube.com")) {
    if (url.pathname.startsWith("/watch")) {
      const id = url.searchParams.get("v");
      if (id) {
        return `https://www.youtube.com/watch?v=${id}`;
      }
    }

    if (url.pathname.startsWith("/shorts/")) {
      const id = url.pathname.split("/").filter(Boolean)[1];
      if (id) {
        return `https://www.youtube.com/shorts/${id}`;
      }
    }
  }

  if (url.hostname.endsWith("rutube.ru") && url.pathname.startsWith("/video/")) {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length >= 2) {
      return `https://rutube.ru/video/${parts[1]}/`;
    }
  }

  return url.toString();
}

export function looksLikePlaylistUrl(rawUrl: string): boolean {
  const url = new URL(rawUrl);
  const platform = detectPlatform(rawUrl, null);

  if (platform !== PlatformSchema.enum.youtube) {
    return false;
  }

  if (url.searchParams.has("list")) {
    return true;
  }

  return [
    "/playlist",
    "/channel/",
    "/c/",
    "/@",
    "/feed/",
    "/videos"
  ].some((segment) => url.pathname.startsWith(segment));
}

export function detectPlatform(sourceUrl: string, extractorKey?: string | null): Platform {
  const url = new URL(sourceUrl);
  const host = url.hostname.toLowerCase();
  const extractor = extractorKey?.toLowerCase() ?? "";

  if (host.includes("youtube.com") || host.includes("youtu.be") || extractor.includes("youtube")) {
    return PlatformSchema.enum.youtube;
  }

  if (host.includes("rutube.ru") || extractor.includes("rutube")) {
    return PlatformSchema.enum.rutube;
  }

  return PlatformSchema.enum.generic;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(1)} ГБ`;
  if (bytes >= 1_048_576) return `${Math.round(bytes / 1_048_576)} МБ`;
  return `${Math.round(bytes / 1024)} КБ`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null) {
    return "неизвестно";
  }

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;

  const parts = [hours, minutes, remainingSeconds]
    .filter((value, index) => value > 0 || index > 0)
    .map((value) => value.toString().padStart(2, "0"));

  return parts.join(":");
}

import { existsSync } from "node:fs";
import path from "node:path";
import type { Env } from "./types.js";

function bundledBinaryPath(name: string): string {
  const extension = process.platform === "win32" ? ".exe" : "";
  return path.resolve(process.cwd(), "bin", `${name}${extension}`);
}

export function resolveFfmpegPath(env: Env): string {
  if (env.FFMPEG_PATH?.trim()) return env.FFMPEG_PATH;
  const bundled = bundledBinaryPath("ffmpeg");
  if (existsSync(bundled)) return bundled;
  return "ffmpeg";
}

export function resolveYtDlpPath(env: Env): string {
  if (env.YTDLP_PATH?.trim()) return env.YTDLP_PATH;
  const bundled = bundledBinaryPath("yt-dlp");
  if (!existsSync(bundled)) throw new Error("yt-dlp не найден. Запустите setup.bat или укажите YTDLP_PATH.");
  return bundled;
}

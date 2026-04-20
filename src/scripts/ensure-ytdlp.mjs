import { chmod, mkdir, access, writeFile } from "node:fs/promises";
import path from "node:path";

const skipDownload = process.env.YTDLP_SKIP_DOWNLOAD === "true";
if (skipDownload) {
  console.log("Skipping yt-dlp download because YTDLP_SKIP_DOWNLOAD=true");
  process.exit(0);
}

const extension = process.platform === "win32" ? ".exe" : "";
const fileName = `yt-dlp${extension}`;
const targetDir = path.resolve(process.cwd(), "bin");
const targetPath = path.join(targetDir, fileName);
const releaseUrl =
  process.env.YTDLP_DOWNLOAD_URL ??
  `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${fileName}`;

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

if (await fileExists(targetPath)) {
  console.log(`yt-dlp already present at ${targetPath}`);
  process.exit(0);
}

await mkdir(targetDir, { recursive: true });

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 60_000);

try {
  console.log(`Downloading yt-dlp from ${releaseUrl}`);
  const response = await fetch(releaseUrl, {
    redirect: "follow",
    signal: controller.signal
  });

  if (!response.ok || !response.body) {
    throw new Error(`Unable to download yt-dlp: ${response.status} ${response.statusText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  await writeFile(targetPath, Buffer.from(arrayBuffer));
} catch (error) {
  if (error?.name === "AbortError") {
    throw new Error("Timed out while downloading yt-dlp from GitHub.");
  }

  throw error;
} finally {
  clearTimeout(timeout);
}

if (process.platform !== "win32") {
  await chmod(targetPath, 0o755);
}

console.log(`yt-dlp downloaded to ${targetPath}`);

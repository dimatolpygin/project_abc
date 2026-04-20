import { promises as fs } from "node:fs";
import path from "node:path";
import type { Logger } from "pino";

async function deleteExpiredDirectories(downloadDir: string, ttlHours: number, logger: Logger): Promise<void> {
  await fs.mkdir(downloadDir, { recursive: true });
  const entries = await fs.readdir(downloadDir, { withFileTypes: true });
  const expiresBefore = Date.now() - ttlHours * 3600_000;

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const fullPath = path.join(downloadDir, entry.name);
    const stats = await fs.stat(fullPath);

    if (stats.mtimeMs >= expiresBefore) {
      continue;
    }

    logger.info({ fullPath }, "Removing expired download directory");
    await fs.rm(fullPath, { recursive: true, force: true });
  }
}

export function startCleanupLoop(downloadDir: string, ttlHours: number, logger: Logger): NodeJS.Timeout {
  const interval = 30 * 60_000;

  const run = async (): Promise<void> => {
    try {
      await deleteExpiredDirectories(downloadDir, ttlHours, logger);
    } catch (error) {
      logger.error({ error }, "Cleanup loop failed");
    }
  };

  void run();
  return setInterval(() => void run(), interval);
}

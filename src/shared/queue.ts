import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { QueueJobPayload } from "./types.js";

export const DOWNLOAD_QUEUE_NAME = "download_jobs";

export function createDownloadQueue(connection: Redis): Queue<QueueJobPayload> {
  return new Queue<QueueJobPayload>(DOWNLOAD_QUEUE_NAME, { connection });
}

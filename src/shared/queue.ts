import { Queue, type BaseJobOptions } from "bullmq";
import type { Redis } from "ioredis";
import type { Env, PrepareJobPayload, QueueJobPayload } from "./types.js";

export const PREPARE_QUEUE_NAME = "prepare_requests";
export const DOWNLOAD_QUEUE_NAME = "download_jobs";

export function createPrepareQueue(connection: Redis): Queue<PrepareJobPayload> {
  return new Queue<PrepareJobPayload>(PREPARE_QUEUE_NAME, { connection });
}

export function createDownloadQueue(connection: Redis): Queue<QueueJobPayload> {
  return new Queue<QueueJobPayload>(DOWNLOAD_QUEUE_NAME, { connection });
}

export function buildRetryableJobOptions(jobId: string, env: Env): BaseJobOptions {
  return {
    jobId,
    attempts: env.JOB_RETRY_ATTEMPTS + 1,
    backoff: {
      type: "fixed",
      delay: env.JOB_RETRY_BACKOFF_MS
    },
    removeOnComplete: 500,
    removeOnFail: 500
  };
}

interface QueueBacklogSource {
  getJobCounts(...types: Array<"waiting" | "prioritized" | "delayed">): Promise<Record<string, number>>;
}

export async function getManagedQueueBacklogSize(queues: QueueBacklogSource[]): Promise<number> {
  const counts = await Promise.all(
    queues.map((queue) => queue.getJobCounts("waiting", "prioritized", "delayed"))
  );

  return counts.reduce((total, count) => (
    total +
    (count.waiting ?? 0) +
    (count.prioritized ?? 0) +
    (count.delayed ?? 0)
  ), 0);
}

export async function isManagedQueueBackedUp(
  queues: QueueBacklogSource[],
  maxWaitingJobs: number
): Promise<boolean> {
  if (maxWaitingJobs <= 0) {
    return false;
  }

  return (await getManagedQueueBacklogSize(queues)) >= maxWaitingJobs;
}

import type { SupabaseClient } from "@supabase/supabase-js";
import type { JobStatus, RequestedMode, Platform } from "./types.js";

export interface BotUserUpsertInput {
  telegramUserId: number;
  username?: string | null;
  firstName?: string | null;
}

export interface CreateDownloadJobInput {
  id: string;
  telegramUserId: number;
  chatId: number | string;
  sourceUrl: string;
  sourceTitle: string;
  platform: Platform;
  requestedMode: RequestedMode;
  requestedQuality: string | null;
  status: JobStatus;
  progress: number;
  statusMessageId: number;
}

export interface UpdateDownloadJobInput {
  status?: JobStatus;
  progress?: number;
  errorText?: string | null;
  localFilePath?: string | null;
  fileSizeBytes?: number | null;
  attemptCount?: number;
  workerId?: string | null;
  queuedAt?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  errorCode?: string | null;
}

export interface MediaCacheEntry {
  telegramFileId: string;
  outputKind: "video" | "audio";
}

export class AppRepository {
  constructor(private readonly supabase: SupabaseClient) {}

  async upsertBotUser(input: BotUserUpsertInput): Promise<void> {
    const { error } = await this.supabase.from("bot_users").upsert(
      {
        telegram_user_id: input.telegramUserId,
        username: input.username ?? null,
        first_name: input.firstName ?? null,
        last_seen_at: new Date().toISOString(),
        is_blocked: false
      },
      { onConflict: "telegram_user_id" }
    );

    if (error) {
      throw error;
    }
  }

  async createDownloadJob(input: CreateDownloadJobInput): Promise<{ id: string }> {
    const { data, error } = await this.supabase
      .from("download_jobs")
      .insert({
        id: input.id,
        telegram_user_id: input.telegramUserId,
        chat_id: String(input.chatId),
        source_url: input.sourceUrl,
        source_title: input.sourceTitle,
        platform: input.platform,
        requested_mode: input.requestedMode,
        requested_quality: input.requestedQuality,
        status: input.status,
        progress: input.progress,
        status_message_id: input.statusMessageId
      })
      .select("id")
      .single();

    if (error) {
      throw error;
    }

    return data;
  }

  async countRecentDownloadJobsForUser(telegramUserId: number, sinceIso: string): Promise<number> {
    const { count, error } = await this.supabase
      .from("download_jobs")
      .select("*", { count: "exact", head: true })
      .eq("telegram_user_id", telegramUserId)
      .gte("created_at", sinceIso);

    if (error) {
      throw error;
    }

    return count ?? 0;
  }

  async findCachedKeysForUrl(sourceUrl: string): Promise<Set<string>> {
    const { data } = await this.supabase
      .from("media_cache")
      .select("requested_mode, quality_label, audio_language")
      .eq("source_url", sourceUrl);

    const keys = new Set<string>();
    for (const row of data ?? []) {
      keys.add(`${row.requested_mode as string}:${row.quality_label as string}:${row.audio_language as string}`);
    }
    return keys;
  }

  async findMediaCache(
    sourceUrl: string,
    requestedMode: string,
    qualityLabel: string,
    audioLanguage: string
  ): Promise<MediaCacheEntry | null> {
    const { data, error } = await this.supabase
      .from("media_cache")
      .select("telegram_file_id, output_kind")
      .eq("source_url", sourceUrl)
      .eq("requested_mode", requestedMode)
      .eq("quality_label", qualityLabel)
      .eq("audio_language", audioLanguage)
      .maybeSingle();

    if (error || !data) return null;
    return {
      telegramFileId: data.telegram_file_id as string,
      outputKind: data.output_kind as "video" | "audio"
    };
  }

  async saveMediaCache(
    sourceUrl: string,
    requestedMode: string,
    qualityLabel: string,
    audioLanguage: string,
    telegramFileId: string,
    outputKind: "video" | "audio"
  ): Promise<void> {
    const { error } = await this.supabase.from("media_cache").upsert(
      {
        source_url: sourceUrl,
        requested_mode: requestedMode,
        quality_label: qualityLabel,
        audio_language: audioLanguage,
        telegram_file_id: telegramFileId,
        output_kind: outputKind
      },
      { onConflict: "source_url,requested_mode,quality_label,audio_language" }
    );

    if (error) throw error;
  }

  async updateDownloadJob(jobId: string, patch: UpdateDownloadJobInput): Promise<void> {
    const payload: Record<string, unknown> = {};

    if (patch.status !== undefined) payload.status = patch.status;
    if (patch.progress !== undefined) payload.progress = patch.progress;
    if (patch.errorText !== undefined) payload.error_text = patch.errorText;
    if (patch.localFilePath !== undefined) payload.local_file_path = patch.localFilePath;
    if (patch.fileSizeBytes !== undefined) payload.file_size_bytes = patch.fileSizeBytes;
    if (patch.attemptCount !== undefined) payload.attempt_count = patch.attemptCount;
    if (patch.workerId !== undefined) payload.worker_id = patch.workerId;
    if (patch.queuedAt !== undefined) payload.queued_at = patch.queuedAt;
    if (patch.startedAt !== undefined) payload.started_at = patch.startedAt;
    if (patch.finishedAt !== undefined) payload.finished_at = patch.finishedAt;
    if (patch.errorCode !== undefined) payload.error_code = patch.errorCode;

    if (Object.keys(payload).length === 0) {
      return;
    }

    const { error } = await this.supabase.from("download_jobs").update(payload).eq("id", jobId);

    if (error) {
      throw error;
    }
  }

  async getDownloadJobStatus(jobId: string): Promise<JobStatus | null> {
    const { data, error } = await this.supabase
      .from("download_jobs")
      .select("status")
      .eq("id", jobId)
      .maybeSingle();

    if (error) {
      throw error;
    }

    return (data?.status as JobStatus | undefined) ?? null;
  }
}

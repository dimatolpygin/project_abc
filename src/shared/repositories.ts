import type { SupabaseClient } from "@supabase/supabase-js";
import type { JobStatus, RequestedMode, Platform } from "./types.js";

export interface BotUserUpsertInput {
  telegramUserId: number;
  username?: string | null;
  firstName?: string | null;
}

export interface CreateDownloadJobInput {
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

  async updateDownloadJob(jobId: string, patch: UpdateDownloadJobInput): Promise<void> {
    const payload: Record<string, unknown> = {};

    if (patch.status !== undefined) payload.status = patch.status;
    if (patch.progress !== undefined) payload.progress = patch.progress;
    if (patch.errorText !== undefined) payload.error_text = patch.errorText;
    if (patch.localFilePath !== undefined) payload.local_file_path = patch.localFilePath;
    if (patch.fileSizeBytes !== undefined) payload.file_size_bytes = patch.fileSizeBytes;

    const { error } = await this.supabase.from("download_jobs").update(payload).eq("id", jobId);

    if (error) {
      throw error;
    }
  }
}

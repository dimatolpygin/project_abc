create extension if not exists pgcrypto;

create table if not exists public.bot_users (
  telegram_user_id bigint primary key,
  username text null,
  first_name text null,
  last_seen_at timestamptz not null default now(),
  is_blocked boolean not null default false
);

create table if not exists public.download_jobs (
  id uuid primary key default gen_random_uuid(),
  telegram_user_id bigint not null references public.bot_users (telegram_user_id) on delete cascade,
  chat_id text not null,
  source_url text not null,
  source_title text not null,
  platform text not null,
  requested_mode text not null,
  requested_quality text null,
  status text not null,
  progress integer not null default 0,
  error_text text null,
  local_file_path text null,
  file_size_bytes bigint null,
  status_message_id integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint download_jobs_platform_check check (platform in ('youtube', 'rutube', 'generic')),
  constraint download_jobs_mode_check check (requested_mode in ('video_720', 'video_best', 'audio_mp3')),
  constraint download_jobs_status_check check (status in ('queued', 'downloading', 'converting', 'uploading', 'done', 'failed')),
  constraint download_jobs_progress_check check (progress between 0 and 100)
);

create index if not exists download_jobs_user_idx on public.download_jobs (telegram_user_id, created_at desc);
create index if not exists download_jobs_status_idx on public.download_jobs (status, created_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_download_jobs_updated_at on public.download_jobs;
create trigger trg_download_jobs_updated_at
before update on public.download_jobs
for each row
execute function public.set_updated_at();

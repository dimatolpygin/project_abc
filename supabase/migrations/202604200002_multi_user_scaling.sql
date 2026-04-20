create table if not exists public.media_cache (
  source_url text not null,
  requested_mode text not null,
  quality_label text not null default '',
  audio_language text not null default '',
  telegram_file_id text not null,
  output_kind text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (source_url, requested_mode, quality_label, audio_language),
  constraint media_cache_output_kind_check check (output_kind in ('video', 'audio'))
);

drop trigger if exists trg_media_cache_updated_at on public.media_cache;
create trigger trg_media_cache_updated_at
before update on public.media_cache
for each row
execute function public.set_updated_at();

alter table public.download_jobs
  add column if not exists attempt_count integer not null default 0,
  add column if not exists worker_id text null,
  add column if not exists queued_at timestamptz null default now(),
  add column if not exists started_at timestamptz null,
  add column if not exists finished_at timestamptz null,
  add column if not exists error_code text null;

update public.download_jobs
set queued_at = created_at
where queued_at is null;

alter table public.download_jobs
alter column queued_at set not null;

create index if not exists download_jobs_user_status_idx
on public.download_jobs (telegram_user_id, status, created_at desc);

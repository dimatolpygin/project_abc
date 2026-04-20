alter table public.download_jobs
drop constraint if exists download_jobs_mode_check;

update public.download_jobs
set requested_mode = 'video_quality'
where requested_mode in ('video_720', 'video_best');

alter table public.download_jobs
add constraint download_jobs_mode_check
check (requested_mode in ('video_quality', 'audio_mp3'));

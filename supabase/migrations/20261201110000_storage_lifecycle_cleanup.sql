begin;

alter table public.posts
  add column if not exists hidden_at timestamptz;

update public.posts
set hidden_at = coalesce(deleted_at, now())
where status = 'hidden'
  and hidden_at is null;

create index if not exists posts_hidden_at_cleanup_idx
  on public.posts (hidden_at)
  where status = 'hidden';

create or replace function public.track_post_hidden_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'hidden' then
    if old.status is distinct from new.status then
      new.hidden_at := now();
    elsif new.hidden_at is null then
      new.hidden_at := now();
    end if;
  else
    new.hidden_at := null;
    delete from public.storage_cleanup_queue
    where source_post_id = new.id;
  end if;
  return new;
end;
$$;

revoke all on function public.track_post_hidden_at() from public, anon, authenticated;

drop trigger if exists posts_track_hidden_at on public.posts;
create trigger posts_track_hidden_at
  before update of status, hidden_at on public.posts
  for each row execute function public.track_post_hidden_at();

create table if not exists public.storage_cleanup_queue (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null check (
    bucket_id in ('post-images', 'post-videos', 'post-video-thumbnails')
  ),
  object_path text not null check (length(object_path) between 1 and 1024),
  source_post_id uuid,
  delete_after timestamptz not null,
  created_at timestamptz not null default now(),
  unique (bucket_id, object_path)
);

create index if not exists storage_cleanup_queue_due_idx
  on public.storage_cleanup_queue (delete_after, created_at);

alter table public.storage_cleanup_queue enable row level security;
revoke all on public.storage_cleanup_queue from public, anon, authenticated;
grant select, delete on public.storage_cleanup_queue to service_role;

create table if not exists public.system_logs (
  id bigint generated always as identity primary key,
  event_name text not null check (length(btrim(event_name)) between 1 and 100),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists system_logs_created_at_idx
  on public.system_logs (created_at desc);

alter table public.system_logs enable row level security;
revoke all on public.system_logs from public, anon, authenticated;
grant insert, select on public.system_logs to service_role;
grant usage, select on sequence public.system_logs_id_seq to service_role;

create or replace function public.capture_deleted_post_media()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.storage_cleanup_queue (
    bucket_id,
    object_path,
    source_post_id,
    delete_after
  )
  select 'post-images', old.image_path, old.id, now() + interval '30 days'
  where old.image_path is not null
  on conflict (bucket_id, object_path) do nothing;

  insert into public.storage_cleanup_queue (
    bucket_id,
    object_path,
    source_post_id,
    delete_after
  )
  select 'post-images', image.image_path, old.id, now() + interval '30 days'
  from public.post_images as image
  where image.post_id = old.id
  on conflict (bucket_id, object_path) do nothing;

  insert into public.storage_cleanup_queue (
    bucket_id,
    object_path,
    source_post_id,
    delete_after
  )
  select 'post-videos', video.url, old.id, now() + interval '30 days'
  from public.post_videos as video
  where video.post_id = old.id
  on conflict (bucket_id, object_path) do nothing;

  insert into public.storage_cleanup_queue (
    bucket_id,
    object_path,
    source_post_id,
    delete_after
  )
  select 'post-video-thumbnails', video.thumbnail_url, old.id, now() + interval '30 days'
  from public.post_videos as video
  where video.post_id = old.id
  on conflict (bucket_id, object_path) do nothing;

  return old;
end;
$$;

revoke all on function public.capture_deleted_post_media() from public, anon, authenticated;

drop trigger if exists posts_capture_deleted_media on public.posts;
create trigger posts_capture_deleted_media
  before delete on public.posts
  for each row execute function public.capture_deleted_post_media();

create or replace function public.enqueue_expired_hidden_post_media()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  queued_count integer;
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'Service authorization is required.'
      using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.posts as post
    where post.status = 'hidden'
      and post.hidden_at <= now() - interval '30 days'
      and post.image_path is not null
      and post.image_path !~* '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](jpg|png|webp)$'
  ) or exists (
    select 1
    from public.post_images as image
    join public.posts as post on post.id = image.post_id
    where post.status = 'hidden'
      and post.hidden_at <= now() - interval '30 days'
      and image.image_path !~* '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](jpg|png|webp)$'
  ) or exists (
    select 1
    from public.post_videos as video
    join public.posts as post on post.id = video.post_id
    where post.status = 'hidden'
      and post.hidden_at <= now() - interval '30 days'
      and (
        video.url !~* '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](mp4|webm)$'
        or video.thumbnail_url !~* '^[0-9a-f-]{36}/[0-9a-f-]{36}[.]jpg$'
      )
  ) then
    raise exception 'An expired hidden post contains an invalid storage path.'
      using errcode = '22023';
  end if;

  with eligible_posts as (
    select post.id, post.image_path
    from public.posts as post
    where post.status = 'hidden'
      and post.hidden_at <= now() - interval '30 days'
  ),
  media as (
    select 'post-images'::text as bucket_id, post.image_path as object_path, post.id as post_id
    from eligible_posts as post
    where post.image_path is not null
      and post.image_path ~* '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](jpg|png|webp)$'
    union
    select 'post-images', image.image_path, image.post_id
    from public.post_images as image
    join eligible_posts as post on post.id = image.post_id
    where image.image_path ~* '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](jpg|png|webp)$'
    union
    select 'post-videos', video.url, video.post_id
    from public.post_videos as video
    join eligible_posts as post on post.id = video.post_id
    where video.url ~* '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](mp4|webm)$'
    union
    select 'post-video-thumbnails', video.thumbnail_url, video.post_id
    from public.post_videos as video
    join eligible_posts as post on post.id = video.post_id
    where video.thumbnail_url ~* '^[0-9a-f-]{36}/[0-9a-f-]{36}[.]jpg$'
  )
  insert into public.storage_cleanup_queue as queued (bucket_id, object_path, source_post_id, delete_after)
  select media.bucket_id, media.object_path, media.post_id, now()
  from media
  on conflict (bucket_id, object_path) do update
    set delete_after = least(queued.delete_after, excluded.delete_after),
        source_post_id = coalesce(queued.source_post_id, excluded.source_post_id);

  get diagnostics queued_count = row_count;
  return queued_count;
end;
$$;

revoke all on function public.enqueue_expired_hidden_post_media() from public, anon, authenticated;
grant execute on function public.enqueue_expired_hidden_post_media() to service_role;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid from cron.job where jobname = 'cleanup-orphaned-media-daily'
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;

  perform cron.schedule(
    'cleanup-orphaned-media-daily',
    '40 3 * * *',
    $job$
      select net.http_post(
        url := (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'supabase_url'
        ) || '/functions/v1/cleanup-media',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            select decrypted_secret
            from vault.decrypted_secrets
            where name = 'service_role_key'
          )
        ),
        body := jsonb_build_object('source', 'pg_cron')
      );
    $job$
  );
end;
$$;

notify pgrst, 'reload schema';
commit;

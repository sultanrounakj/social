begin;

create table if not exists public.post_videos (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null unique references public.posts (id) on delete cascade,
  url text not null unique,
  thumbnail_url text not null unique,
  duration_seconds numeric(5, 2) not null,
  width integer not null,
  height integer not null,
  created_at timestamptz not null default now(),
  constraint post_videos_duration_range check (duration_seconds > 0 and duration_seconds <= 90),
  constraint post_videos_width_range check (width > 0 and width <= 8192),
  constraint post_videos_height_range check (height > 0 and height <= 8192)
);

create index if not exists post_videos_created_at_idx
  on public.post_videos (created_at desc);

alter table public.post_videos enable row level security;
revoke all on public.post_videos from public, anon, authenticated;
grant select on public.post_videos to authenticated;

create or replace function public.can_view_social_post_video(target_post_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
    and (select public.can_view_social_post(target_post_id))
    and exists (
      select 1
      from public.posts as post
      where post.id = target_post_id
        and not exists (
          select 1
          from public.user_mutes as mute
          where mute.muter_id = (select auth.uid())
            and mute.muted_id = post.author_id
        )
    );
$$;

revoke all on function public.can_view_social_post_video(uuid) from public, anon, authenticated;
grant execute on function public.can_view_social_post_video(uuid) to authenticated;

create or replace function public.can_view_social_video_object(
  target_bucket_id text,
  target_object_name text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.post_videos as video
    where (
      (target_bucket_id = 'post-videos' and video.url = target_object_name)
      or (
        target_bucket_id = 'post-video-thumbnails'
        and video.thumbnail_url = target_object_name
      )
    )
      and (select public.can_view_social_post_video(video.post_id))
  );
$$;

revoke all on function public.can_view_social_video_object(text, text) from public, anon, authenticated;
grant execute on function public.can_view_social_video_object(text, text) to authenticated;

drop policy if exists post_videos_select_visible on public.post_videos;
create policy post_videos_select_visible
  on public.post_videos
  for select
  to authenticated
  using ((select public.can_view_social_post_video(post_videos.post_id)));

drop policy if exists post_videos_insert_own_verified on public.post_videos;
create policy post_videos_insert_own_verified
  on public.post_videos
  for insert
  to authenticated
  with check (
    (select public.is_verified())
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
    and exists (
      select 1
      from public.posts as post
      where post.id = post_videos.post_id
        and post.author_id = (select auth.uid())
    )
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'post-videos',
  'post-videos',
  false,
  52428800,
  array['video/mp4', 'video/webm']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'post-video-thumbnails',
  'post-video-thumbnails',
  false,
  1048576,
  array['image/jpeg']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists post_videos_storage_select_visible on storage.objects;
create policy post_videos_storage_select_visible
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id in ('post-videos', 'post-video-thumbnails')
    and (select public.can_view_social_video_object(bucket_id, name))
  );

drop policy if exists post_videos_storage_insert_own on storage.objects;
create policy post_videos_storage_insert_own
  on storage.objects
  for insert
  to authenticated
  with check (
    (
      bucket_id = 'post-videos'
      and name ~* (
        '^' || (select auth.uid())::text
        || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|webm)$'
      )
      and (select public.is_verified())
      and (
        (select public.is_genz_social_member())
        or (select public.is_admin())
      )
    )
    or (
      bucket_id = 'post-video-thumbnails'
      and name ~* (
        '^' || (select auth.uid())::text
        || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'
      )
      and (select public.is_verified())
      and (
        (select public.is_genz_social_member())
        or (select public.is_admin())
      )
    )
  );

drop policy if exists post_videos_storage_delete_own on storage.objects;
create policy post_videos_storage_delete_own
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id in ('post-videos', 'post-video-thumbnails')
    and name like ((select auth.uid())::text || '/%')
  );

drop policy if exists post_videos_guard_anon_access on storage.objects;
create policy post_videos_guard_anon_access
  on storage.objects
  as restrictive
  for all
  to anon
  using (bucket_id not in ('post-videos', 'post-video-thumbnails'))
  with check (bucket_id not in ('post-videos', 'post-video-thumbnails'));

drop policy if exists post_videos_guard_authenticated_select on storage.objects;
create policy post_videos_guard_authenticated_select
  on storage.objects
  as restrictive
  for select
  to authenticated
  using (
    bucket_id not in ('post-videos', 'post-video-thumbnails')
    or (select public.can_view_social_video_object(bucket_id, name))
  );

drop policy if exists post_videos_guard_authenticated_insert on storage.objects;
create policy post_videos_guard_authenticated_insert
  on storage.objects
  as restrictive
  for insert
  to authenticated
  with check (
    bucket_id not in ('post-videos', 'post-video-thumbnails')
    or (
      name like ((select auth.uid())::text || '/%')
      and (select public.is_verified())
      and (
        (select public.is_genz_social_member())
        or (select public.is_admin())
      )
    )
  );

drop policy if exists post_videos_guard_authenticated_update on storage.objects;
create policy post_videos_guard_authenticated_update
  on storage.objects
  as restrictive
  for update
  to authenticated
  using (bucket_id not in ('post-videos', 'post-video-thumbnails'))
  with check (bucket_id not in ('post-videos', 'post-video-thumbnails'));

drop policy if exists post_videos_guard_authenticated_delete on storage.objects;
create policy post_videos_guard_authenticated_delete
  on storage.objects
  as restrictive
  for delete
  to authenticated
  using (
    bucket_id not in ('post-videos', 'post-video-thumbnails')
    or name like ((select auth.uid())::text || '/%')
  );

create or replace function public.get_social_reels(p_limit integer default 40)
returns table (
  post_id uuid,
  author_id uuid,
  author_name text,
  author_avatar_url text,
  title text,
  excerpt text,
  video_url text,
  thumbnail_url text,
  duration_seconds numeric,
  width integer,
  height integer,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null
    or not (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
  then
    raise exception 'Social sign-in is required' using errcode = '42501';
  end if;

  return query
  select post.id,
         post.author_id,
         coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
         profile.avatar_url,
         post.title,
         post.excerpt,
         video.url,
         video.thumbnail_url,
         video.duration_seconds,
         video.width,
         video.height,
         video.created_at
  from public.post_videos as video
  join public.posts as post on post.id = video.post_id
  join public.profiles as profile on profile.id = post.author_id
  where post.status = 'published'
    and (select public.can_view_social_post_video(post.id))
    and not (select public.is_social_user_blocked(post.author_id))
  order by video.created_at desc
  limit least(greatest(coalesce(p_limit, 40), 1), 100);
end;
$$;

revoke all on function public.get_social_reels(integer) from public, anon, authenticated;
grant execute on function public.get_social_reels(integer) to authenticated;

do $$
declare
  publication_covers_all_tables boolean;
begin
  select puballtables
  into publication_covers_all_tables
  from pg_catalog.pg_publication
  where pubname = 'supabase_realtime';

  if not found then
    raise exception 'Supabase Realtime publication is missing';
  end if;

  if not publication_covers_all_tables
    and not exists (
      select 1
      from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'post_videos'
    )
  then
    execute 'alter publication supabase_realtime add table public.post_videos';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;

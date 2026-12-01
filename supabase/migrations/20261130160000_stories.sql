begin;

do $$
begin
  create type public.story_media_type as enum ('image', 'video');
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.stories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  media_url text not null,
  media_type public.story_media_type not null,
  caption text not null default '',
  expires_at timestamptz not null default (now() + interval '24 hours'),
  created_at timestamptz not null default now(),
  constraint stories_media_path_matches_owner check (
    media_url ~* (
      '^' || user_id::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|mp4|webm|mov)$'
    )
  ),
  constraint stories_caption_length check (length(caption) <= 420),
  constraint stories_expire_within_24_hours check (
    expires_at > created_at
    and expires_at <= created_at + interval '24 hours'
  )
);

create index if not exists stories_user_created_idx
  on public.stories (user_id, created_at desc);
create index if not exists stories_expiration_idx
  on public.stories (expires_at);

create table if not exists public.story_views (
  story_id uuid not null references public.stories (id) on delete cascade,
  viewer_id uuid not null references public.profiles (id) on delete cascade,
  viewed_at timestamptz not null default now(),
  constraint story_views_story_viewer_unique unique (story_id, viewer_id)
);

create index if not exists story_views_story_viewed_idx
  on public.story_views (story_id, viewed_at desc);

alter table public.stories enable row level security;
alter table public.story_views enable row level security;

revoke all on public.stories, public.story_views from public, anon, authenticated;
grant select on public.stories, public.story_views to authenticated;

create or replace function public.can_view_social_story(target_story_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
    and exists (
      select 1
      from public.stories as story
      where story.id = target_story_id
        and story.expires_at > now()
        and (select public.can_view_social_profile(story.user_id))
        and not (select public.is_social_user_blocked(story.user_id))
        and not exists (
          select 1
          from public.user_mutes as mute
          where mute.muter_id = (select auth.uid())
            and mute.muted_id = story.user_id
        )
    );
$$;

revoke all on function public.can_view_social_story(uuid) from public, anon, authenticated;
grant execute on function public.can_view_social_story(uuid) to authenticated;

create or replace function public.can_view_social_story_media(target_media_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.stories as story
    where story.media_url = target_media_path
      and story.expires_at > now()
      and (select public.can_view_social_story(story.id))
  );
$$;

revoke all on function public.can_view_social_story_media(text) from public, anon, authenticated;
grant execute on function public.can_view_social_story_media(text) to authenticated;

drop policy if exists stories_select_visible on public.stories;
create policy stories_select_visible
  on public.stories
  for select
  to authenticated
  using ((select public.can_view_social_story(stories.id)));

drop policy if exists stories_insert_own_verified on public.stories;
create policy stories_insert_own_verified
  on public.stories
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_verified())
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
  );

drop policy if exists story_views_select_own on public.story_views;
create policy story_views_select_own
  on public.story_views
  for select
  to authenticated
  using (
    viewer_id = (select auth.uid())
    and (select public.can_view_social_story(story_views.story_id))
  );

drop policy if exists story_views_insert_own on public.story_views;
create policy story_views_insert_own
  on public.story_views
  for insert
  to authenticated
  with check (
    viewer_id = (select auth.uid())
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
    and (select public.can_view_social_story(story_views.story_id))
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'stories',
  'stories',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists stories_read_visible on storage.objects;
create policy stories_read_visible
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'stories'
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and (select public.can_view_social_story_media(storage.objects.name))
  );

drop policy if exists stories_guard_anon_access on storage.objects;
create policy stories_guard_anon_access
  on storage.objects
  as restrictive
  for all
  to anon
  using (bucket_id <> 'stories')
  with check (bucket_id <> 'stories');

drop policy if exists stories_guard_authenticated_select on storage.objects;
create policy stories_guard_authenticated_select
  on storage.objects
  as restrictive
  for select
  to authenticated
  using (
    bucket_id <> 'stories'
    or (
      ((select public.is_genz_social_member()) or (select public.is_admin()))
      and (select public.can_view_social_story_media(storage.objects.name))
    )
  );

drop policy if exists stories_guard_authenticated_insert on storage.objects;
create policy stories_guard_authenticated_insert
  on storage.objects
  as restrictive
  for insert
  to authenticated
  with check (bucket_id <> 'stories');

drop policy if exists stories_guard_authenticated_update on storage.objects;
create policy stories_guard_authenticated_update
  on storage.objects
  as restrictive
  for update
  to authenticated
  using (bucket_id <> 'stories')
  with check (bucket_id <> 'stories');

drop policy if exists stories_guard_authenticated_delete on storage.objects;
create policy stories_guard_authenticated_delete
  on storage.objects
  as restrictive
  for delete
  to authenticated
  using (bucket_id <> 'stories');

create or replace function public.get_social_stories()
returns table (
  story_id uuid,
  user_id uuid,
  display_name text,
  avatar_url text,
  media_url text,
  media_type text,
  caption text,
  created_at timestamptz,
  expires_at timestamptz,
  viewed_by_me boolean,
  view_count bigint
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
  select story.id,
    story.user_id,
    coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
    profile.avatar_url,
    story.media_url,
    story.media_type::text,
    story.caption,
    story.created_at,
    story.expires_at,
    exists (
      select 1
      from public.story_views as view_row
      where view_row.story_id = story.id
        and view_row.viewer_id = v_user_id
    ),
    case
      when story.user_id = v_user_id then (
        select count(*)::bigint
        from public.story_views as view_row
        where view_row.story_id = story.id
          and not (select public.is_social_user_blocked(view_row.viewer_id))
          and not exists (
            select 1
            from public.user_mutes as mute
            where (mute.muter_id = v_user_id and mute.muted_id = view_row.viewer_id)
               or (mute.muter_id = view_row.viewer_id and mute.muted_id = v_user_id)
          )
      )
      else 0::bigint
    end
  from public.stories as story
  join public.profiles as profile on profile.id = story.user_id
  where story.expires_at > now()
    and (select public.can_view_social_profile(story.user_id))
    and not (select public.is_social_user_blocked(story.user_id))
    and not exists (
      select 1
      from public.user_mutes as mute
      where mute.muter_id = v_user_id
        and mute.muted_id = story.user_id
    )
  order by story.created_at desc
  limit 1000;
end;
$$;

create or replace function public.get_social_story_viewers(p_story_id uuid)
returns table (
  viewer_id uuid,
  display_name text,
  avatar_url text,
  viewed_at timestamptz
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
    or not exists (
      select 1
      from public.stories as story
      where story.id = p_story_id
        and story.user_id = v_user_id
        and story.expires_at > now()
    )
  then
    raise exception 'Only the owner can view this story’s viewer list'
      using errcode = '42501';
  end if;

  return query
  select case
      when (select public.can_view_social_profile(profile.id)) then profile.id
      else null::uuid
    end,
    case
      when (select public.can_view_social_profile(profile.id))
        then coalesce(nullif(btrim(profile.full_name), ''), 'Community member')
      else 'Private viewer'
    end,
    case
      when (select public.can_view_social_profile(profile.id)) then profile.avatar_url
      else null::text
    end,
    view_row.viewed_at
  from public.story_views as view_row
  join public.profiles as profile on profile.id = view_row.viewer_id
  where view_row.story_id = p_story_id
    and not (select public.is_social_user_blocked(profile.id))
    and not exists (
      select 1
      from public.user_mutes as mute
      where (mute.muter_id = v_user_id and mute.muted_id = profile.id)
         or (mute.muter_id = profile.id and mute.muted_id = v_user_id)
    )
  order by view_row.viewed_at desc;
end;
$$;

revoke all on function public.get_social_stories() from public, anon, authenticated;
revoke all on function public.get_social_story_viewers(uuid) from public, anon, authenticated;
grant execute on function public.get_social_stories() to authenticated;
grant execute on function public.get_social_story_viewers(uuid) to authenticated;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid from cron.job where jobname = 'cleanup-expired-stories-daily'
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;

  perform cron.schedule(
    'cleanup-expired-stories-daily',
    '0 3 * * *',
    $job$
      select net.http_post(
        url := (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'supabase_url'
        ) || '/functions/v1/cleanup-stories',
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

begin;

create or replace function public.get_social_event_host(target_event_id uuid)
returns table (
  host_name text,
  host_avatar_url text,
  page_name text,
  page_slug text,
  page_avatar_url text
)
language sql
stable
security definer
set search_path = ''
as $$
  select case
           when page.id is not null then page.name
           when (select public.can_view_social_profile(event.host_id))
             then coalesce(nullif(btrim(profile.full_name), ''), 'Tejoc member')
           else 'Tejoc member'
         end,
         case
           when page.id is not null then page.avatar_url
           when (select public.can_view_social_profile(event.host_id))
             then profile.avatar_url
           else null
         end,
         page.name,
         page.slug,
         page.avatar_url
  from public.events as event
  join public.profiles as profile on profile.id = event.host_id
  left join public.pages as page on page.id = event.page_id
  where event.id = target_event_id;
$$;

create or replace function public.list_social_event_attendees(target_event_id uuid)
returns table (
  display_name text,
  username text,
  avatar_url text,
  status public.social_event_rsvp_status
)
language sql
stable
security definer
set search_path = ''
as $$
  select case
           when (select public.can_view_social_profile(profile.id))
             then coalesce(nullif(btrim(profile.full_name), ''), 'Tejoc member')
           else 'Private attendee'
         end,
         case
           when (select public.can_view_social_profile(profile.id)) then profile.username
           else null
         end,
         case
           when (select public.can_view_social_profile(profile.id)) then profile.avatar_url
           else null
         end,
         rsvp.status
  from public.event_rsvps as rsvp
  join public.profiles as profile on profile.id = rsvp.user_id
  where rsvp.event_id = target_event_id
    and rsvp.status in ('going', 'interested')
    and not (select public.is_social_user_blocked(rsvp.user_id))
    and (
      (select auth.uid()) is null
      or not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = (select auth.uid())
          and mute.muted_id = rsvp.user_id
      )
    )
  order by case rsvp.status when 'going' then 0 else 1 end, rsvp.updated_at desc
  limit 100;
$$;

create or replace function public.get_public_profile_seo()
returns table (
  id uuid,
  handle text,
  display_name text,
  bio text,
  avatar_url text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    profile.id,
    lower(profile.username),
    coalesce(
      nullif(btrim(profile.full_name), ''),
      nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
      'Tejoc member'
    ),
    coalesce(profile.bio, ''),
    profile.avatar_url
  from public.profiles as profile
  join auth.users as auth_user on auth_user.id = profile.id
  where profile.role = 'genz'
    and not profile.is_private
    and profile.username ~ '^[a-zA-Z0-9_]{3,20}$';
$$;

create or replace function public.get_public_profile_seo_by_handle(p_handle text)
returns table (
  id uuid,
  handle text,
  display_name text,
  bio text,
  avatar_url text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    profile.id,
    lower(profile.username),
    coalesce(
      nullif(btrim(profile.full_name), ''),
      nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
      'Tejoc member'
    ),
    coalesce(profile.bio, ''),
    profile.avatar_url
  from public.profiles as profile
  join auth.users as auth_user on auth_user.id = profile.id
  where profile.role = 'genz'
    and not profile.is_private
    and profile.username ~ '^[a-zA-Z0-9_]{3,20}$'
    and lower(profile.username) = lower(btrim(p_handle));
$$;

create or replace function public.admin_get_online_users()
returns table (
  user_id uuid,
  username text,
  display_name text,
  current_page text,
  last_seen_at timestamptz,
  ip_address text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access is required'
      using errcode = '42501';
  end if;

  return query
  with latest_presence as (
    select distinct on (log.user_id)
      log.user_id,
      log.metadata,
      log.ip_address,
      log.created_at
    from public.user_activity_logs as log
    where log.action_type in ('view_page', 'presence_ping')
      and log.created_at >= now() - interval '5 minutes'
    order by log.user_id, log.created_at desc, log.id desc
  )
  select
    presence.user_id,
    profile.username,
    coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
    coalesce(presence.metadata ->> 'page', 'Tejoc'),
    presence.created_at,
    presence.ip_address
  from latest_presence as presence
  left join public.profiles as profile on profile.id = presence.user_id
  where not exists (
    select 1
    from public.user_activity_logs as logout
    where logout.user_id = presence.user_id
      and logout.action_type = 'logout'
      and logout.created_at > presence.created_at
  )
  order by presence.created_at desc
  limit 200;
end;
$$;

notify pgrst, 'reload schema';
commit;

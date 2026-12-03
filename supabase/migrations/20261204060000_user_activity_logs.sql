begin;

create table if not exists public.user_activity_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  action_type text not null check (
    action_type in (
      'login', 'view_page', 'presence_ping', 'create_post', 'join_group',
      'request_group_access', 'logout'
    )
  ),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  ip_address text check (ip_address is null or length(ip_address) <= 64),
  created_at timestamptz not null default now()
);

create index if not exists user_activity_logs_created_idx
  on public.user_activity_logs (created_at desc);
create index if not exists user_activity_logs_user_created_idx
  on public.user_activity_logs (user_id, created_at desc);
create index if not exists user_activity_logs_action_created_idx
  on public.user_activity_logs (action_type, created_at desc);

alter table public.user_activity_logs enable row level security;
revoke all on public.user_activity_logs from public, anon, authenticated;
grant select on public.user_activity_logs to authenticated;
grant select, insert on public.user_activity_logs to service_role;

drop policy if exists "Admins can read user activity logs" on public.user_activity_logs;
create policy "Admins can read user activity logs"
  on public.user_activity_logs
  for select
  to authenticated
  using ((select public.is_admin()));

create or replace function public.admin_list_user_activity(
  p_user_id uuid default null,
  p_action_type text default null,
  p_since timestamptz default null,
  p_before timestamptz default null,
  p_limit integer default 100
)
returns table (
  log_id uuid,
  user_id uuid,
  username text,
  display_name text,
  action_type text,
  metadata jsonb,
  ip_address text,
  created_at timestamptz,
  is_online boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 200);
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access is required'
      using errcode = '42501';
  end if;

  if p_action_type is not null and p_action_type not in (
    'login', 'view_page', 'create_post', 'join_group', 'request_group_access', 'logout'
  ) then
    raise exception 'Invalid activity action type';
  end if;

  return query
  select
    activity.id,
    activity.user_id,
    profile.username,
    coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
    activity.action_type,
    activity.metadata,
    activity.ip_address,
    activity.created_at,
    coalesce(
      presence.last_seen_at > coalesce(presence.last_logout_at, '-infinity'::timestamptz)
        and presence.last_seen_at >= now() - interval '5 minutes',
      false
    )
  from public.user_activity_logs as activity
  left join public.profiles as profile on profile.id = activity.user_id
  left join lateral (
    select
      max(log.created_at) filter (
        where log.action_type in ('view_page', 'presence_ping')
      ) as last_seen_at,
      max(log.created_at) filter (where log.action_type = 'logout') as last_logout_at
    from public.user_activity_logs as log
    where log.user_id = activity.user_id
  ) as presence on true
  where activity.action_type <> 'presence_ping'
    and (p_user_id is null or activity.user_id = p_user_id)
    and (p_action_type is null or activity.action_type = p_action_type)
    and (p_since is null or activity.created_at >= p_since)
    and (p_before is null or activity.created_at < p_before)
  order by activity.created_at desc, activity.id desc
  limit v_limit;
end;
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
    coalesce(presence.metadata ->> 'page', 'iConi'),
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

revoke all on function public.admin_list_user_activity(uuid, text, timestamptz, timestamptz, integer)
  from public, anon, authenticated;
revoke all on function public.admin_get_online_users()
  from public, anon, authenticated;
grant execute on function public.admin_list_user_activity(uuid, text, timestamptz, timestamptz, integer)
  to authenticated;
grant execute on function public.admin_get_online_users()
  to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'user_activity_logs'
    )
  then
    alter publication supabase_realtime add table public.user_activity_logs;
  end if;
end;
$$;

create extension if not exists pg_cron with schema pg_catalog;

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid from cron.job where jobname = 'clean-user-activity-logs'
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;

  perform cron.schedule(
    'clean-user-activity-logs',
    '20 3 * * *',
    $job$
      delete from public.user_activity_logs
      where created_at < now() - interval '90 days';
    $job$
  );
end;
$$;

commit;

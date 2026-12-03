begin;

do $$
begin
  create type public.roast_toast_type as enum ('roast', 'toast');
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.roast_toast_opt_ins (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  opted_in boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.roast_toast_events (
  id uuid primary key default gen_random_uuid(),
  target_user_id uuid not null references public.profiles (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  type public.roast_toast_type not null,
  text text not null check (length(btrim(text)) between 1 and 100),
  created_at timestamptz not null default now(),
  constraint roast_toast_no_self_events check (target_user_id <> sender_id)
);

grant usage on type public.roast_toast_type to authenticated, service_role;

create index if not exists roast_toast_events_target_created_idx
  on public.roast_toast_events (target_user_id, created_at desc);

alter table public.roast_toast_opt_ins enable row level security;
alter table public.roast_toast_events enable row level security;
revoke all on public.roast_toast_opt_ins, public.roast_toast_events from public, anon, authenticated;
grant select, insert, update, delete on public.roast_toast_opt_ins to service_role;
grant select, insert on public.roast_toast_events to service_role;

alter table public.xp_awards
  drop constraint if exists xp_awards_action_check;
alter table public.xp_awards
  add constraint xp_awards_action_check
  check (action in (
    'post', 'comment', 'like_received',
    'roast_received', 'toast_received', 'roast_sent'
  ));

insert into public.badges (id, name, icon_url, description)
values
  ('roast-master', 'Roast Master', null, 'Received ten playful roasts on the Roast Board.'),
  ('sweetheart', 'Sweetheart', null, 'Received ten thoughtful toasts on the Roast Board.')
on conflict (id) do nothing;

alter table public.notifications
  drop constraint if exists notifications_type_check;
alter table public.notifications
  add constraint notifications_type_check
  check (type in (
    'follow_request', 'follow', 'follow_accepted', 'like', 'comment',
    'message', 'mention', 'screenshot_alert', 'roast', 'toast'
  ));

create or replace function public.list_roast_toast_board()
returns table (
  target_user_id uuid,
  username text,
  display_name text,
  avatar_url text,
  event_id uuid,
  event_type public.roast_toast_type,
  event_text text,
  event_created_at timestamptz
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
    or not (select public.is_genz_social_member())
    or not (select public.is_verified())
  then
    raise exception 'A verified community account is required to view the Roast Board'
      using errcode = '42501';
  end if;

  return query
  with board as (
    select
      profile.id,
      profile.username,
      profile.full_name,
      profile.avatar_url,
      row_number() over (
        order by pg_catalog.md5(current_date::text || profile.id::text)
      ) as daily_rank
    from public.roast_toast_opt_ins as opt_in
    join public.profiles as profile on profile.id = opt_in.user_id
    where opt_in.opted_in
      and profile.role = 'genz'
      and profile.deleted_at is null
      and (select public.can_view_social_profile(profile.id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = v_user_id
          and mute.muted_id = profile.id
      )
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = profile.id
          and mute.muted_id = v_user_id
      )
  ),
  daily_board as (
    select *
    from board
    where daily_rank <= 12
  )
  select
    daily_board.id,
    daily_board.username,
    coalesce(nullif(btrim(daily_board.full_name), ''), daily_board.username, 'Community member'),
    daily_board.avatar_url,
    recent_event.id,
    recent_event.type,
    recent_event.text,
    recent_event.created_at
  from daily_board
  left join lateral (
    select event.id, event.type, event.text, event.created_at
    from public.roast_toast_events as event
    where event.target_user_id = daily_board.id
    order by event.created_at desc
    limit 3
  ) as recent_event on true
  order by daily_board.daily_rank, recent_event.created_at desc nulls last;
end;
$$;

revoke all on function public.list_roast_toast_board() from public, anon, authenticated;
grant execute on function public.list_roast_toast_board() to authenticated;

create or replace function public.award_roast_toast_xp(
  p_user_id uuid,
  p_action text,
  p_event_id uuid,
  p_points integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_award_id uuid;
  v_total_xp integer;
  v_level integer;
begin
  if p_user_id is null
    or p_event_id is null
    or not (
      (p_action = 'roast_received' and p_points = 2)
      or (p_action = 'toast_received' and p_points = 5)
      or (p_action = 'roast_sent' and p_points = 1)
    )
  then
    raise exception 'Invalid Roast & Toast XP award';
  end if;

  insert into public.xp_awards (user_id, action, source_id, points)
  values (p_user_id, p_action, p_event_id, p_points)
  on conflict (user_id, action, source_id) do nothing
  returning id into v_award_id;

  if v_award_id is null then
    return;
  end if;

  update public.profiles
  set xp_points = xp_points + p_points,
      level = public.social_level_for_xp(xp_points + p_points)
  where id = p_user_id
  returning xp_points, level into v_total_xp, v_level;

  if not found then
    raise exception 'Could not award XP to a missing profile';
  end if;

  update public.xp_awards
  set total_xp = v_total_xp,
      level = v_level
  where id = v_award_id;
end;
$$;

revoke all on function public.award_roast_toast_xp(uuid, text, uuid, integer)
  from public, anon, authenticated;

create or replace function public.require_roast_toast_opt_in()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.roast_toast_opt_ins as opt_in
    where opt_in.user_id = new.target_user_id
      and opt_in.opted_in
  ) then
    raise exception 'That person is not on the Roast Board' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.require_roast_toast_opt_in() from public, anon, authenticated;

drop trigger if exists roast_toast_events_require_opt_in on public.roast_toast_events;
create trigger roast_toast_events_require_opt_in
  before insert on public.roast_toast_events
  for each row
  execute function public.require_roast_toast_opt_in();

create or replace function public.process_roast_toast_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_received_count bigint;
begin
  if new.type = 'roast' then
    perform public.award_roast_toast_xp(new.target_user_id, 'roast_received', new.id, 2);
    perform public.award_roast_toast_xp(new.sender_id, 'roast_sent', new.id, 1);
  else
    perform public.award_roast_toast_xp(new.target_user_id, 'toast_received', new.id, 5);
  end if;

  select count(*)
  into v_received_count
  from public.roast_toast_events as event
  where event.target_user_id = new.target_user_id
    and event.type = new.type;

  if new.type = 'roast' and v_received_count >= 10 then
    insert into public.user_badges (user_id, badge_id)
    values (new.target_user_id, 'roast-master')
    on conflict do nothing;
  elsif new.type = 'toast' and v_received_count >= 10 then
    insert into public.user_badges (user_id, badge_id)
    values (new.target_user_id, 'sweetheart')
    on conflict do nothing;
  end if;

  insert into public.notifications (recipient_id, actor_id, type)
  values (new.target_user_id, new.sender_id, new.type::text);

  return new;
end;
$$;

revoke all on function public.process_roast_toast_event() from public, anon, authenticated;

drop trigger if exists roast_toast_events_process on public.roast_toast_events;
create trigger roast_toast_events_process
  after insert on public.roast_toast_events
  for each row
  execute function public.process_roast_toast_event();

notify pgrst, 'reload schema';
commit;

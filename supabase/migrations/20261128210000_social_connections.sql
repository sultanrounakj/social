begin;

alter table public.profiles
  add column if not exists bio text not null default '',
  add column if not exists is_private boolean not null default false;

alter table public.profiles
  drop constraint if exists profiles_bio_length_check;
alter table public.profiles
  add constraint profiles_bio_length_check
  check (length(btrim(bio)) <= 280);

update public.profiles as profile
set is_private = true
from auth.users as auth_user
where auth_user.id = profile.id
  and auth_user.raw_user_meta_data ->> 'private_profile' = 'true'
  and not profile.is_private;

create or replace function public.sync_profile_privacy_from_auth()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
  set is_private = coalesce(new.raw_user_meta_data ->> 'private_profile' = 'true', false)
  where id = new.id;

  return new;
end;
$$;

revoke all on function public.sync_profile_privacy_from_auth() from public, anon, authenticated;

drop trigger if exists social_profile_privacy_after_auth_insert on auth.users;
create trigger social_profile_privacy_after_auth_insert
  after insert on auth.users
  for each row
  execute function public.sync_profile_privacy_from_auth();

create table if not exists public.social_connections (
  id uuid primary key default gen_random_uuid(),
  follower_id uuid not null references public.profiles (id) on delete cascade,
  followee_id uuid not null references public.profiles (id) on delete cascade,
  status text not null check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint social_connections_no_self_follow check (follower_id <> followee_id),
  constraint social_connections_pair_unique unique (follower_id, followee_id)
);

create index if not exists social_connections_follower_status_idx
  on public.social_connections (follower_id, status);
create index if not exists social_connections_followee_status_idx
  on public.social_connections (followee_id, status);

alter table public.social_connections enable row level security;

drop policy if exists social_connections_read_participant on public.social_connections;
create policy social_connections_read_participant
  on public.social_connections
  for select
  to authenticated
  using (
    (follower_id = (select auth.uid()) or followee_id = (select auth.uid()))
    and (select public.is_genz_social_member())
  );

grant select on public.social_connections to authenticated;
grant update (bio, is_private) on public.profiles to authenticated;

create or replace function public.search_social_profiles(search_text text)
returns table (
  user_id uuid,
  display_name text,
  handle text,
  bio text,
  avatar_url text,
  is_private boolean,
  request_status text,
  direction text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    profile.id,
    coalesce(
      nullif(btrim(profile.full_name), ''),
      nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
      'Community member'
    ),
    profile.username,
    case
      when not profile.is_private
        or relation.status = 'accepted'
      then profile.bio
      else ''
    end,
    profile.avatar_url,
    profile.is_private,
    relation.status,
    relation.direction
  from public.profiles as profile
  join auth.users as auth_user on auth_user.id = profile.id
  left join lateral (
    select
      connection.status,
      case
        when connection.follower_id = (select auth.uid()) then 'outgoing'
        else 'incoming'
      end as direction
    from public.social_connections as connection
    where (connection.follower_id = (select auth.uid()) and connection.followee_id = profile.id)
       or (connection.follower_id = profile.id and connection.followee_id = (select auth.uid()))
    order by (connection.status = 'accepted') desc, connection.created_at desc
    limit 1
  ) as relation on true
  where profile.role = 'genz'
    and profile.id <> (select auth.uid())
    and (select public.is_genz_social_member())
    and length(btrim(coalesce(search_text, ''))) between 2 and 80
    and (
      strpos(lower(coalesce(profile.full_name, '')), lower(btrim(search_text))) > 0
      or strpos(lower(coalesce(auth_user.raw_user_meta_data ->> 'display_name', '')), lower(btrim(search_text))) > 0
      or strpos(lower(coalesce(profile.username, '')), lower(btrim(search_text))) > 0
    )
  order by coalesce(
    nullif(btrim(profile.full_name), ''),
    nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
    'Community member'
  )
  limit 20;
$$;

create or replace function public.list_social_connections()
returns table (
  connection_id uuid,
  person_id uuid,
  direction text,
  status text,
  display_name text,
  handle text,
  avatar_url text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    connection.id,
    person.id,
    case when connection.follower_id = (select auth.uid()) then 'outgoing' else 'incoming' end,
    connection.status,
    coalesce(
      nullif(btrim(person.full_name), ''),
      nullif(btrim(person_user.raw_user_meta_data ->> 'display_name'), ''),
      'Community member'
    ),
    person.username,
    person.avatar_url
  from public.social_connections as connection
  join public.profiles as person
    on person.id = case
      when connection.follower_id = (select auth.uid()) then connection.followee_id
      else connection.follower_id
    end
  join auth.users as person_user on person_user.id = person.id
  where (connection.follower_id = (select auth.uid()) or connection.followee_id = (select auth.uid()))
    and person.role = 'genz'
    and (select public.is_genz_social_member());
$$;

create or replace function public.follow_social_user(target_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  follow_status text;
  target_is_private boolean := false;
begin
  if (select auth.uid()) is null or not (select public.is_genz_social_member()) then
    raise exception 'A community account is required to follow members';
  end if;
  if target_user_id = (select auth.uid()) then
    raise exception 'You cannot follow your own account';
  end if;
  if not exists (
    select 1
    from public.profiles
    where id = target_user_id and role = 'genz'
  ) then
    raise exception 'Community member was not found';
  end if;

  select profile.is_private
  into target_is_private
  from public.profiles as profile
  where profile.id = target_user_id;

  follow_status := case when target_is_private then 'pending' else 'accepted' end;

  insert into public.social_connections (follower_id, followee_id, status)
  values ((select auth.uid()), target_user_id, follow_status)
  on conflict (follower_id, followee_id)
  do update set
    status = case
      when public.social_connections.status = 'accepted' then 'accepted'
      else excluded.status
    end,
    updated_at = now();

  select connection.status
  into follow_status
  from public.social_connections as connection
  where connection.follower_id = (select auth.uid())
    and connection.followee_id = target_user_id;
  return follow_status;
end;
$$;

create or replace function public.unfollow_social_user(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not (select public.is_genz_social_member()) then
    raise exception 'A community account is required to manage connections';
  end if;

  delete from public.social_connections
  where follower_id = (select auth.uid())
    and followee_id = target_user_id;
  return found;
end;
$$;

create or replace function public.respond_social_follow_request(requester_id uuid, accept_request boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not (select public.is_genz_social_member()) then
    raise exception 'A community account is required to manage requests';
  end if;

  if accept_request then
    update public.social_connections
    set status = 'accepted',
        updated_at = now()
    where follower_id = requester_id
      and followee_id = (select auth.uid())
      and status = 'pending';
    return found;
  end if;

  delete from public.social_connections
  where follower_id = requester_id
    and followee_id = (select auth.uid())
    and status = 'pending';
  return found;
end;
$$;

revoke all on function public.search_social_profiles(text) from public, anon, authenticated;
revoke all on function public.list_social_connections() from public, anon, authenticated;
revoke all on function public.follow_social_user(uuid) from public, anon, authenticated;
revoke all on function public.unfollow_social_user(uuid) from public, anon, authenticated;
revoke all on function public.respond_social_follow_request(uuid, boolean) from public, anon, authenticated;

grant execute on function public.search_social_profiles(text) to authenticated;
grant execute on function public.list_social_connections() to authenticated;
grant execute on function public.follow_social_user(uuid) to authenticated;
grant execute on function public.unfollow_social_user(uuid) to authenticated;
grant execute on function public.respond_social_follow_request(uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
commit;

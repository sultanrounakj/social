begin;

alter table public.profiles
  add column if not exists username text;

with candidate_usernames as (
  select
    id,
    lower(btrim(coalesce(
      nullif(btrim(raw_user_meta_data ->> 'username'), ''),
      nullif(btrim(raw_user_meta_data ->> 'handle'), '')
    ))) as username
  from auth.users
),
unique_usernames as (
  select username
  from candidate_usernames
  where username ~ '^[a-z0-9_]{3,20}$'
  group by username
  having count(*) = 1
)
update public.profiles as profile
set username = candidate.username
from candidate_usernames as candidate
join unique_usernames as unique_name using (username)
where profile.id = candidate.id
  and profile.username is null;

create unique index if not exists profiles_username_ci_unique
  on public.profiles (lower(username))
  where username is not null;

create table if not exists public.username_login_attempts (
  fingerprint text primary key check (fingerprint ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz not null,
  attempt_count integer not null check (attempt_count > 0)
);

create index if not exists username_login_attempts_window_idx
  on public.username_login_attempts (window_started_at);

alter table public.username_login_attempts enable row level security;
revoke all on public.username_login_attempts from public, anon, authenticated;
grant select, insert, update, delete on public.username_login_attempts to service_role;
grant select on public.profiles to service_role;

create or replace function public.consume_username_login_rate_limit(
  p_ip_fingerprint text,
  p_username_fingerprint text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_ip_attempts integer;
  v_username_attempts integer;
begin
  if p_ip_fingerprint !~ '^[0-9a-f]{64}$'
     or p_username_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid login rate-limit fingerprint';
  end if;

  insert into public.username_login_attempts as attempt (
    fingerprint,
    window_started_at,
    attempt_count
  )
  values (p_ip_fingerprint, v_now, 1)
  on conflict (fingerprint) do update
  set
    window_started_at = case
      when attempt.window_started_at <= v_now - interval '15 minutes' then v_now
      else attempt.window_started_at
    end,
    attempt_count = case
      when attempt.window_started_at <= v_now - interval '15 minutes' then 1
      else attempt.attempt_count + 1
    end
  returning attempt_count into v_ip_attempts;

  if v_ip_attempts = 1 then
    delete from public.username_login_attempts
    where window_started_at <= v_now - interval '24 hours';
  end if;

  if v_ip_attempts > 30 then
    return false;
  end if;

  insert into public.username_login_attempts as attempt (
    fingerprint,
    window_started_at,
    attempt_count
  )
  values (p_username_fingerprint, v_now, 1)
  on conflict (fingerprint) do update
  set
    window_started_at = case
      when attempt.window_started_at <= v_now - interval '15 minutes' then v_now
      else attempt.window_started_at
    end,
    attempt_count = case
      when attempt.window_started_at <= v_now - interval '15 minutes' then 1
      else attempt.attempt_count + 1
    end
  returning attempt_count into v_username_attempts;

  return v_username_attempts <= 5;
end;
$$;

revoke all on function public.consume_username_login_rate_limit(text, text)
  from public, anon, authenticated;
grant execute on function public.consume_username_login_rate_limit(text, text)
  to service_role;

create or replace function public.sync_profile_username_from_auth()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_username text;
begin
  v_username := lower(btrim(coalesce(
    nullif(btrim(new.raw_user_meta_data ->> 'username'), ''),
    nullif(btrim(new.raw_user_meta_data ->> 'handle'), ''),
    ''
  )));

  if v_username = '' then
    update public.profiles
    set username = null
    where id = new.id;
    return new;
  end if;

  if v_username !~ '^[a-z0-9_]{3,20}$' then
    raise exception 'Username must be 3–20 letters, numbers, or underscores';
  end if;

  insert into public.profiles (id, username)
  values (new.id, v_username)
  on conflict (id) do update
  set username = excluded.username;

  return new;
end;
$$;

revoke all on function public.sync_profile_username_from_auth()
  from public, anon, authenticated;

drop trigger if exists sync_profile_username_after_insert on auth.users;
create trigger sync_profile_username_after_insert
  after insert on auth.users
  for each row
  execute function public.sync_profile_username_from_auth();

drop trigger if exists sync_profile_username_after_metadata_update on auth.users;
create trigger sync_profile_username_after_metadata_update
  after update of raw_user_meta_data on auth.users
  for each row
  execute function public.sync_profile_username_from_auth();

commit;

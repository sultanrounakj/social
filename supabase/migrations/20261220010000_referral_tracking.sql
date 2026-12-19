begin;

alter table public.profiles
  add column if not exists referral_code text,
  add column if not exists referred_by text,
  add column if not exists last_active_at timestamptz not null default now();

do $$
declare
  profile_id uuid;
  candidate text;
begin
  for profile_id in
    select id
    from public.profiles
    where referral_code is null or referral_code !~ '^[A-Z0-9]{6,8}$'
  loop
    loop
      select string_agg(
        substr('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', floor(random() * 36)::integer + 1, 1),
        ''
      )
      into candidate
      from generate_series(1, 8);

      perform pg_advisory_xact_lock(hashtextextended(candidate, 0));

      exit when not exists (
        select 1
        from public.profiles
        where referral_code = candidate
          and id <> profile_id
      );
    end loop;

    update public.profiles
    set referral_code = candidate
    where id = profile_id;
  end loop;
end;
$$;

alter table public.profiles
  alter column referral_code set not null;
alter table public.profiles
  add constraint profiles_referral_code_format
  check (referral_code ~ '^[A-Z0-9]{6,8}$');

create unique index if not exists profiles_referral_code_key
  on public.profiles (referral_code);

create or replace function public.ensure_profile_referral_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate text;
begin
  if new.referral_code is null or new.referral_code !~ '^[A-Z0-9]{6,8}$' then
    loop
      select string_agg(
        substr('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', floor(random() * 36)::integer + 1, 1),
        ''
      )
      into candidate
      from generate_series(1, 8);

      perform pg_advisory_xact_lock(hashtextextended(candidate, 0));

      exit when not exists (
        select 1
        from public.profiles
        where referral_code = candidate
          and id is distinct from new.id
      );
    end loop;

    new.referral_code := candidate;
  elsif exists (
    select 1
    from public.profiles
    where referral_code = new.referral_code
      and id is distinct from new.id
  ) then
    raise exception 'Referral code already exists'
      using errcode = '23505';
  end if;

  return new;
end;
$$;

revoke all on function public.ensure_profile_referral_code() from public, anon, authenticated;

drop trigger if exists profiles_ensure_referral_code on public.profiles;
create trigger profiles_ensure_referral_code
  before insert or update of referral_code on public.profiles
  for each row
  execute function public.ensure_profile_referral_code();

create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references public.profiles (id) on delete cascade,
  referee_id uuid not null unique references public.profiles (id) on delete cascade,
  referral_code text not null,
  source text not null check (source in ('web', 'apk')),
  created_at timestamptz not null default now(),
  last_active_at timestamptz,
  constraint referrals_no_self_referral check (referrer_id <> referee_id),
  constraint referrals_referrer_referee_unique unique (referrer_id, referee_id),
  constraint referrals_code_format check (referral_code ~ '^[A-Z0-9_-]{3,20}$')
);

create index if not exists referrals_referrer_created_at_idx
  on public.referrals (referrer_id, created_at desc);
create index if not exists referrals_source_created_at_idx
  on public.referrals (source, created_at desc);

alter table public.referrals enable row level security;
revoke all on public.referrals from anon, authenticated;
grant select on public.referrals to authenticated;

drop policy if exists referrals_read_own_or_admin on public.referrals;
create policy referrals_read_own_or_admin
  on public.referrals
  for select
  to authenticated
  using (
    referrer_id = (select auth.uid())
    or (select public.is_admin())
  );

create or replace function public.create_referral_for_signup(
  p_referee_id uuid,
  p_referral_code text,
  p_source text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_code text := upper(btrim(coalesce(p_referral_code, '')));
  referrer_profile_id uuid;
  referee_last_active_at timestamptz;
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'Only the signup service can create referral records'
      using errcode = '42501';
  end if;

  if p_referee_id is null
     or normalized_code !~ '^[A-Z0-9_-]{3,20}$'
     or p_source is null
     or p_source not in ('web', 'apk') then
    return false;
  end if;

  select id
  into referrer_profile_id
  from public.profiles
  where referral_code = normalized_code;

  if referrer_profile_id is null or referrer_profile_id = p_referee_id then
    return false;
  end if;

  select last_active_at
  into referee_last_active_at
  from public.profiles
  where id = p_referee_id
    and referred_by is null
  for update;

  if not found then
    return false;
  end if;

  update public.profiles
  set referred_by = normalized_code
  where id = p_referee_id
    and referred_by is null;

  if not found then
    return false;
  end if;

  insert into public.referrals (
    referrer_id,
    referee_id,
    referral_code,
    source,
    last_active_at
  )
  values (
    referrer_profile_id,
    p_referee_id,
    normalized_code,
    p_source,
    referee_last_active_at
  )
  on conflict (referee_id) do nothing;

  return found;
end;
$$;

revoke all on function public.create_referral_for_signup(uuid, text, text) from public, anon, authenticated;
grant execute on function public.create_referral_for_signup(uuid, text, text) to service_role;

create or replace function public.sync_referral_last_active_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.last_active_at is distinct from old.last_active_at then
    update public.referrals
    set last_active_at = new.last_active_at
    where referee_id = new.id;
  end if;

  return new;
end;
$$;

revoke all on function public.sync_referral_last_active_at() from public, anon, authenticated;

drop trigger if exists profiles_sync_referral_last_active_at on public.profiles;
create trigger profiles_sync_referral_last_active_at
  after update of last_active_at on public.profiles
  for each row
  execute function public.sync_referral_last_active_at();

create or replace function public.touch_profile_activity()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return false;
  end if;

  update public.profiles
  set last_active_at = now()
  where id = (select auth.uid())
    and last_active_at <= now() - interval '5 minutes';

  return found;
end;
$$;

revoke all on function public.touch_profile_activity() from public, anon;
grant execute on function public.touch_profile_activity() to authenticated;

create or replace function public.get_admin_referral_report()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  report jsonb;
begin
  if (select auth.uid()) is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required'
      using errcode = '42501';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'referrer_id', referrer.id,
        'referrer_name', referrer.full_name,
        'referrer_email', referrer.email,
        'referrer_code', referrer.referral_code,
        'referee_id', referee.id,
        'referee_name', referee.full_name,
        'referee_email', referee.email,
        'source', referral.source,
        'created_at', referral.created_at,
        'last_active_at', referral.last_active_at
      )
      order by referral.created_at desc, referral.id
    ),
    '[]'::jsonb
  )
  into report
  from public.referrals as referral
  join public.profiles as referrer on referrer.id = referral.referrer_id
  join public.profiles as referee on referee.id = referral.referee_id;

  return report;
end;
$$;

revoke all on function public.get_admin_referral_report() from public, anon;
grant execute on function public.get_admin_referral_report() to authenticated;

notify pgrst, 'reload schema';
commit;

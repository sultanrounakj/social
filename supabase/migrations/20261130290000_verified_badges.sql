begin;

alter table public.profiles
  add column if not exists verified_at timestamptz,
  add column if not exists verification_reason text;

alter table public.pages
  add column if not exists verified_at timestamptz,
  add column if not exists verification_reason text;

update public.pages
set verified_at = pg_catalog.now(),
    verification_reason = 'Previously verified'
where is_verified
  and verified_at is null;

alter table public.admin_audit_log
  drop constraint if exists admin_audit_log_target_type_check;
alter table public.admin_audit_log
  add constraint admin_audit_log_target_type_check
  check (target_type in ('post', 'comment', 'message', 'profile', 'page'));

revoke update (verified_at, verification_reason)
  on public.profiles, public.pages from public, anon, authenticated;
revoke select (verification_reason)
  on public.profiles, public.pages from public, anon, authenticated;
grant select (verified_at) on public.profiles to authenticated;
grant select (verified_at) on public.pages to anon, authenticated;

create or replace function public.get_public_verified_profiles(p_user_ids uuid[])
returns table (user_id uuid, verified_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select profile.id, profile.verified_at
  from public.profiles as profile
  where profile.verified_at is not null
    and profile.deleted_at is null
    and profile.id = any(coalesce(p_user_ids, '{}'::uuid[]))
    and cardinality(coalesce(p_user_ids, '{}'::uuid[])) <= 100;
$$;

revoke all on function public.get_public_verified_profiles(uuid[]) from public;
grant execute on function public.get_public_verified_profiles(uuid[]) to anon, authenticated;

create or replace function public.audit_social_verification_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_admin_id uuid := (select auth.uid());
  target_type text;
  verification_action text;
begin
  if current_admin_id is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required'
      using errcode = '42501';
  end if;

  target_type := case tg_table_name
    when 'profiles' then 'profile'
    when 'pages' then 'page'
    else null
  end;
  if target_type is null then
    raise exception 'Unsupported verification target'
      using errcode = '22023';
  end if;

  verification_action := case
    when new.verified_at is null then 'revoke_verification'
    else 'grant_verification'
  end;

  insert into public.admin_audit_log (admin_id, action, target_type, target_id, metadata)
  values (
    current_admin_id,
    verification_action,
    target_type,
    new.id,
    jsonb_build_object(
      'verified_at', new.verified_at,
      'previous_verified_at', old.verified_at,
      'verification_reason', new.verification_reason,
      'previous_verification_reason', old.verification_reason
    )
  );
  return new;
end;
$$;

revoke all on function public.audit_social_verification_change() from public, anon, authenticated;

drop trigger if exists profiles_audit_verification_change on public.profiles;
create trigger profiles_audit_verification_change
  after update of verified_at, verification_reason on public.profiles
  for each row
  when (
    old.verified_at is distinct from new.verified_at
    or old.verification_reason is distinct from new.verification_reason
  )
  execute function public.audit_social_verification_change();

drop trigger if exists pages_audit_verification_change on public.pages;
create trigger pages_audit_verification_change
  after update of verified_at, verification_reason on public.pages
  for each row
  when (
    old.verified_at is distinct from new.verified_at
    or old.verification_reason is distinct from new.verification_reason
  )
  execute function public.audit_social_verification_change();

create or replace function public.admin_search_verification_targets(p_query text default null)
returns table (
  target_type text,
  target_id uuid,
  display_name text,
  username text,
  verified_at timestamptz,
  verification_reason text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  normalized_query text := nullif(btrim(coalesce(p_query, '')), '');
begin
  if (select auth.uid()) is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;
  if normalized_query is not null and length(normalized_query) > 100 then
    raise exception 'Search text must be 100 characters or fewer' using errcode = '22023';
  end if;

  return query
  select 'profile'::text,
    profile.id,
    coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
    profile.username,
    profile.verified_at,
    profile.verification_reason
  from public.profiles as profile
  where profile.role = 'genz'
    and profile.deleted_at is null
    and (
      (normalized_query is null and profile.verified_at is not null)
      or (
        normalized_query is not null
        and (
          profile.username ilike '%' || normalized_query || '%'
          or profile.full_name ilike '%' || normalized_query || '%'
        )
      )
    )
  union all
  select 'page'::text,
    page.id,
    page.name,
    page.slug,
    page.verified_at,
    page.verification_reason
  from public.pages as page
  where (
    (normalized_query is null and page.verified_at is not null)
    or (
      normalized_query is not null
      and (
        page.slug ilike '%' || normalized_query || '%'
        or page.name ilike '%' || normalized_query || '%'
      )
    )
  )
  order by 3;
end;
$$;

revoke all on function public.admin_search_verification_targets(text) from public, anon, authenticated;
grant execute on function public.admin_search_verification_targets(text) to authenticated;

create or replace function public.admin_set_social_verification(
  p_target_type text,
  p_target_id uuid,
  p_is_verified boolean,
  p_reason text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  previous_verified_at timestamptz;
  previous_reason text;
  previous_page_flag boolean;
  changed boolean;
begin
  if (select auth.uid()) is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;
  if p_target_type is null
    or p_target_type not in ('profile', 'page')
    or p_target_id is null
    or p_is_verified is null
  then
    raise exception 'Choose a valid verification target and status' using errcode = '22023';
  end if;
  if normalized_reason is not null and length(normalized_reason) > 500 then
    raise exception 'Verification reason must be 500 characters or fewer' using errcode = '22023';
  end if;
  if p_is_verified and normalized_reason is null then
    raise exception 'Enter a reason before granting verification' using errcode = '22023';
  end if;

  if p_target_type = 'profile' then
    select profile.verified_at, profile.verification_reason
      into previous_verified_at, previous_reason
    from public.profiles as profile
    where profile.id = p_target_id
      and profile.role = 'genz'
      and profile.deleted_at is null
    for update;
    if not found then
      raise exception 'The profile was not found' using errcode = 'P0002';
    end if;

    changed := (previous_verified_at is not null) is distinct from p_is_verified
      or previous_reason is distinct from case when p_is_verified then normalized_reason else null end;
    update public.profiles
    set verified_at = case
          when p_is_verified then coalesce(verified_at, pg_catalog.now())
          else null
        end,
        verification_reason = case when p_is_verified then normalized_reason else null end
    where id = p_target_id;
  else
    select page.verified_at, page.verification_reason, page.is_verified
      into previous_verified_at, previous_reason, previous_page_flag
    from public.pages as page
    where page.id = p_target_id
    for update;
    if not found then
      raise exception 'The Page was not found' using errcode = 'P0002';
    end if;

    changed := (previous_verified_at is not null) is distinct from p_is_verified
      or previous_reason is distinct from case when p_is_verified then normalized_reason else null end
      or previous_page_flag is distinct from p_is_verified;
    update public.pages
    set verified_at = case
          when p_is_verified then coalesce(verified_at, pg_catalog.now())
          else null
        end,
        verification_reason = case when p_is_verified then normalized_reason else null end,
        is_verified = p_is_verified
    where id = p_target_id;
  end if;

  return changed;
end;
$$;

revoke all on function public.admin_set_social_verification(text, uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.admin_set_social_verification(text, uuid, boolean, text)
  to authenticated;

notify pgrst, 'reload schema';
commit;

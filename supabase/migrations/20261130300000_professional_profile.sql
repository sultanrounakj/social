begin;

create table if not exists public.experiences (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 120),
  company text not null check (length(btrim(company)) between 1 and 120),
  location text not null default '' check (length(location) <= 120),
  start_date date not null,
  end_date date,
  description text not null default '' check (length(description) <= 2000),
  order_index integer not null default 0,
  created_at timestamptz not null default now(),
  constraint experiences_valid_date_range check (end_date is null or end_date >= start_date)
);

create table if not exists public.educations (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  school text not null check (length(btrim(school)) between 1 and 120),
  degree text not null default '' check (length(degree) <= 120),
  field text not null default '' check (length(field) <= 120),
  start_year smallint not null check (start_year between 1900 and 2200),
  end_year smallint check (end_year is null or end_year between start_year and 2200),
  description text not null default '' check (length(description) <= 2000),
  created_at timestamptz not null default now()
);

create table if not exists public.skills (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 60),
  endorsement_count integer not null default 0 check (endorsement_count >= 0),
  created_at timestamptz not null default now(),
  constraint skills_profile_name_unique unique (profile_id, name)
);

create index if not exists experiences_profile_start_date_idx
  on public.experiences(profile_id, start_date desc, order_index);
create index if not exists educations_profile_start_year_idx
  on public.educations(profile_id, start_year desc, created_at desc);
create index if not exists skills_profile_name_idx
  on public.skills(profile_id, name);

alter table public.experiences enable row level security;
alter table public.educations enable row level security;
alter table public.skills enable row level security;

create or replace function public.can_view_professional_profile(target_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
      select 1
      from public.profiles as profile
      where profile.id = target_profile_id
        and profile.role = 'genz'
        and profile.deleted_at is null
        and not (select public.is_social_user_blocked(profile.id))
        and (
          profile.id = (select auth.uid())
          or not profile.is_private
          or exists (
            select 1
            from public.social_connections as connection
            where connection.status = 'accepted'
              and (
                (connection.follower_id = (select auth.uid()) and connection.followee_id = profile.id)
                or (connection.follower_id = profile.id and connection.followee_id = (select auth.uid()))
              )
          )
        )
    )
    and not exists (
      select 1
      from public.user_mutes as mute
      where (
        (mute.muter_id = (select auth.uid()) and mute.muted_id = target_profile_id)
        or (mute.muter_id = target_profile_id and mute.muted_id = (select auth.uid()))
      )
    );
$$;

revoke all on function public.can_view_professional_profile(uuid) from public, anon, authenticated;
grant execute on function public.can_view_professional_profile(uuid) to anon, authenticated;

drop policy if exists experiences_visible_profile_read on public.experiences;
create policy experiences_visible_profile_read
  on public.experiences
  for select
  to anon, authenticated
  using ((select public.can_view_professional_profile(profile_id)));

drop policy if exists experiences_owner_verified_insert on public.experiences;
create policy experiences_owner_verified_insert
  on public.experiences
  for insert
  to authenticated
  with check (
    profile_id = (select auth.uid())
    and (select public.is_verified())
  );

drop policy if exists experiences_owner_verified_update on public.experiences;
create policy experiences_owner_verified_update
  on public.experiences
  for update
  to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_verified()))
  with check (profile_id = (select auth.uid()) and (select public.is_verified()));

drop policy if exists experiences_owner_verified_delete on public.experiences;
create policy experiences_owner_verified_delete
  on public.experiences
  for delete
  to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_verified()));

drop policy if exists educations_visible_profile_read on public.educations;
create policy educations_visible_profile_read
  on public.educations
  for select
  to anon, authenticated
  using ((select public.can_view_professional_profile(profile_id)));

drop policy if exists educations_owner_verified_insert on public.educations;
create policy educations_owner_verified_insert
  on public.educations
  for insert
  to authenticated
  with check (
    profile_id = (select auth.uid())
    and (select public.is_verified())
  );

drop policy if exists educations_owner_verified_update on public.educations;
create policy educations_owner_verified_update
  on public.educations
  for update
  to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_verified()))
  with check (profile_id = (select auth.uid()) and (select public.is_verified()));

drop policy if exists educations_owner_verified_delete on public.educations;
create policy educations_owner_verified_delete
  on public.educations
  for delete
  to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_verified()));

drop policy if exists skills_visible_profile_read on public.skills;
create policy skills_visible_profile_read
  on public.skills
  for select
  to anon, authenticated
  using ((select public.can_view_professional_profile(profile_id)));

drop policy if exists skills_owner_verified_insert on public.skills;
create policy skills_owner_verified_insert
  on public.skills
  for insert
  to authenticated
  with check (
    profile_id = (select auth.uid())
    and (select public.is_verified())
  );

drop policy if exists skills_owner_verified_update on public.skills;
create policy skills_owner_verified_update
  on public.skills
  for update
  to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_verified()))
  with check (profile_id = (select auth.uid()) and (select public.is_verified()));

drop policy if exists skills_owner_verified_delete on public.skills;
create policy skills_owner_verified_delete
  on public.skills
  for delete
  to authenticated
  using (profile_id = (select auth.uid()) and (select public.is_verified()));

revoke all on public.experiences, public.educations, public.skills
  from public, anon, authenticated;
grant select on public.experiences, public.educations, public.skills to anon, authenticated;
grant all on public.experiences, public.educations, public.skills to service_role;

notify pgrst, 'reload schema';
commit;

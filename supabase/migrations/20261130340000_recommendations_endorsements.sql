begin;

do $$
begin
  create type public.social_recommendation_status as enum ('pending', 'approved', 'rejected');
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.recommendations (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null references public.profiles(id) on delete cascade,
  to_user_id uuid not null references public.profiles(id) on delete cascade,
  text text not null check (length(btrim(text)) between 1 and 2000),
  relationship text not null check (length(btrim(relationship)) between 1 and 120),
  status public.social_recommendation_status not null default 'pending',
  created_at timestamptz not null default now(),
  constraint recommendations_distinct_users check (from_user_id <> to_user_id),
  constraint recommendations_unique_pair unique (from_user_id, to_user_id)
);

create table if not exists public.skill_endorsements (
  skill_id uuid not null references public.skills(id) on delete cascade,
  endorser_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (skill_id, endorser_id)
);

create index if not exists recommendations_recipient_status_created_idx
  on public.recommendations(to_user_id, status, created_at desc);
create index if not exists skill_endorsements_endorser_skill_idx
  on public.skill_endorsements(endorser_id, skill_id);

alter table public.recommendations enable row level security;
alter table public.skill_endorsements enable row level security;

create or replace function public.can_view_social_recommendation(
  target_from_user_id uuid,
  target_to_user_id uuid,
  target_status public.social_recommendation_status
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles as recipient
    where recipient.id = target_to_user_id
      and recipient.role = 'genz'
      and recipient.deleted_at is null
      and (
        target_to_user_id = (select auth.uid())
        or (target_status = 'approved' and not recipient.is_private)
      )
  )
  and not (select public.is_social_user_blocked(target_from_user_id))
  and not (select public.is_social_user_blocked(target_to_user_id))
  and not exists (
    select 1
    from public.user_mutes as mute
    where (
      (mute.muter_id = (select auth.uid()) and mute.muted_id in (target_from_user_id, target_to_user_id))
      or (mute.muted_id = (select auth.uid()) and mute.muter_id in (target_from_user_id, target_to_user_id))
    )
  )
  and not exists (
    select 1
    from public.user_blocks as block
    where (block.blocker_id = target_from_user_id and block.blocked_id = target_to_user_id)
       or (block.blocker_id = target_to_user_id and block.blocked_id = target_from_user_id)
  )
  and not exists (
    select 1
    from public.user_mutes as pair_mute
    where (pair_mute.muter_id = target_from_user_id and pair_mute.muted_id = target_to_user_id)
       or (pair_mute.muter_id = target_to_user_id and pair_mute.muted_id = target_from_user_id)
  )
  and (
    target_to_user_id = (select auth.uid())
    or (
      target_status = 'approved'
      and (select public.can_view_professional_profile(target_from_user_id))
    )
  );
$$;

create or replace function public.can_view_social_skill_endorsement(
  target_skill_id uuid,
  target_endorser_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.skills as skill
    where skill.id = target_skill_id
      and (select public.can_view_professional_profile(skill.profile_id))
  )
  and not (select public.is_social_user_blocked(target_endorser_id))
  and not exists (
    select 1
    from public.user_mutes as mute
    where (
      (mute.muter_id = (select auth.uid()) and mute.muted_id = target_endorser_id)
      or (mute.muted_id = (select auth.uid()) and mute.muter_id = target_endorser_id)
    )
  )
  and not exists (
    select 1
    from public.skills as skill
    join public.user_blocks as block
      on (block.blocker_id = skill.profile_id and block.blocked_id = target_endorser_id)
      or (block.blocker_id = target_endorser_id and block.blocked_id = skill.profile_id)
    where skill.id = target_skill_id
  )
  and not exists (
    select 1
    from public.skills as skill
    join public.user_mutes as mute
      on (mute.muter_id = skill.profile_id and mute.muted_id = target_endorser_id)
      or (mute.muter_id = target_endorser_id and mute.muted_id = skill.profile_id)
    where skill.id = target_skill_id
  );
$$;

revoke all on function public.can_view_social_recommendation(uuid, uuid, public.social_recommendation_status)
  from public, anon, authenticated;
revoke all on function public.can_view_social_skill_endorsement(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.can_view_social_recommendation(uuid, uuid, public.social_recommendation_status)
  to anon, authenticated;
grant execute on function public.can_view_social_skill_endorsement(uuid, uuid)
  to anon, authenticated;

drop policy if exists recommendations_visible_read on public.recommendations;
create policy recommendations_visible_read
  on public.recommendations
  for select
  to anon, authenticated
  using (
    (select public.can_view_social_recommendation(from_user_id, to_user_id, status))
  );

drop policy if exists recommendations_verified_sender_insert on public.recommendations;
create policy recommendations_verified_sender_insert
  on public.recommendations
  for insert
  to authenticated
  with check (
    from_user_id = (select auth.uid())
    and from_user_id <> to_user_id
    and status = 'pending'
    and (select public.is_verified())
    and exists (
      select 1
      from public.profiles as recipient
      where recipient.id = to_user_id
        and recipient.role = 'genz'
        and recipient.deleted_at is null
    )
    and not (select public.is_social_user_blocked(to_user_id))
    and not exists (
      select 1
      from public.user_mutes as mute
      where (
        (mute.muter_id = (select auth.uid()) and mute.muted_id = to_user_id)
        or (mute.muted_id = (select auth.uid()) and mute.muter_id = to_user_id)
      )
    )
  );

drop policy if exists recommendations_recipient_update_pending on public.recommendations;
create policy recommendations_recipient_update_pending
  on public.recommendations
  for update
  to authenticated
  using (
    to_user_id = (select auth.uid())
    and status = 'pending'
  )
  with check (
    to_user_id = (select auth.uid())
    and status in ('approved', 'rejected')
  );

drop policy if exists skill_endorsements_visible_read on public.skill_endorsements;
create policy skill_endorsements_visible_read
  on public.skill_endorsements
  for select
  to anon, authenticated
  using (
    (select public.can_view_social_skill_endorsement(skill_id, endorser_id))
  );

drop policy if exists skill_endorsements_verified_insert on public.skill_endorsements;
create policy skill_endorsements_verified_insert
  on public.skill_endorsements
  for insert
  to authenticated
  with check (
    endorser_id = (select auth.uid())
    and (select public.is_verified())
    and exists (
      select 1
      from public.skills as skill
      where skill.id = skill_id
        and skill.profile_id <> (select auth.uid())
        and (select public.can_view_professional_profile(skill.profile_id))
    )
  );

drop policy if exists skill_endorsements_verified_owner_delete on public.skill_endorsements;
create policy skill_endorsements_verified_owner_delete
  on public.skill_endorsements
  for delete
  to authenticated
  using (
    endorser_id = (select auth.uid())
    and (select public.is_verified())
  );

create or replace function public.update_skill_endorsement_count()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.skills
    set endorsement_count = endorsement_count + 1
    where id = new.skill_id;
    return new;
  end if;

  update public.skills
  set endorsement_count = greatest(endorsement_count - 1, 0)
  where id = old.skill_id;
  return old;
end;
$$;

revoke all on function public.update_skill_endorsement_count() from public, anon, authenticated;

drop trigger if exists skill_endorsements_update_count on public.skill_endorsements;
create trigger skill_endorsements_update_count
  after insert or delete on public.skill_endorsements
  for each row execute function public.update_skill_endorsement_count();

revoke all on public.recommendations, public.skill_endorsements
  from public, anon, authenticated;
grant select on public.recommendations, public.skill_endorsements to anon, authenticated;
grant all on public.recommendations, public.skill_endorsements to service_role;

notify pgrst, 'reload schema';
commit;

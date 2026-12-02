begin;

alter table public.profiles
  add column if not exists ghost_mode boolean not null default false,
  add column if not exists is_panicked boolean not null default false,
  add column if not exists panic_pin text;

revoke select (ghost_mode, is_panicked, panic_pin),
  insert (ghost_mode, is_panicked, panic_pin),
  update (ghost_mode, is_panicked, panic_pin)
  on public.profiles
  from public, anon, authenticated;

grant select (ghost_mode, is_panicked, panic_pin),
  update (ghost_mode, is_panicked, panic_pin)
  on public.profiles
  to service_role;

create or replace function public.get_my_privacy_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'ghost_mode', profile.ghost_mode,
    'is_panicked', profile.is_panicked,
    'has_panic_pin', profile.panic_pin is not null
  )
  from public.profiles as profile
  where profile.id = (select auth.uid());
$$;

revoke all on function public.get_my_privacy_status() from public, anon, authenticated;
grant execute on function public.get_my_privacy_status() to authenticated;

create or replace function public.is_current_user_ghost_mode()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select profile.ghost_mode
    from public.profiles as profile
    where profile.id = (select auth.uid())
  ), false);
$$;

revoke all on function public.is_current_user_ghost_mode() from public, anon, authenticated;
grant execute on function public.is_current_user_ghost_mode() to authenticated;

drop policy if exists story_views_insert_own on public.story_views;
create policy story_views_insert_own
  on public.story_views
  for insert
  to authenticated
  with check (
    viewer_id = (select auth.uid())
    and not (select public.is_current_user_ghost_mode())
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
    and (select public.can_view_social_story(story_views.story_id))
  );

notify pgrst, 'reload schema';
commit;

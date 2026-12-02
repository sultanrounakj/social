begin;

create or replace function public.get_visible_social_profile_handles(p_user_ids uuid[])
returns table(user_id uuid, handle text)
language sql
stable
security definer
set search_path = ''
as $$
  select profile.id, profile.username
  from public.profiles as profile
  where profile.id = any(coalesce(p_user_ids, '{}'::uuid[]))
    and profile.role = 'genz'
    and profile.username is not null
    and (select auth.uid()) is not null
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and (select public.can_view_social_profile(profile.id))
    and not exists (
      select 1
      from public.user_mutes as mute
      where mute.muter_id = (select auth.uid())
        and mute.muted_id = profile.id
    );
$$;

revoke all on function public.get_visible_social_profile_handles(uuid[])
  from public, anon, authenticated;
grant execute on function public.get_visible_social_profile_handles(uuid[])
  to authenticated;

notify pgrst, 'reload schema';
commit;

begin;

create or replace function public.get_public_profile_seo_by_handle(p_handle text)
returns table (
  id uuid,
  handle text,
  display_name text,
  bio text,
  avatar_url text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    profile.id,
    lower(profile.username),
    coalesce(
      nullif(btrim(profile.full_name), ''),
      nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
      'iConi member'
    ),
    coalesce(profile.bio, ''),
    profile.avatar_url
  from public.profiles as profile
  join auth.users as auth_user on auth_user.id = profile.id
  where profile.role = 'genz'
    and not profile.is_private
    and profile.username ~ '^[a-zA-Z0-9_]{3,20}$'
    and lower(profile.username) = lower(btrim(p_handle));
$$;

revoke all on function public.get_public_profile_seo_by_handle(text) from public, anon, authenticated;
grant execute on function public.get_public_profile_seo_by_handle(text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;

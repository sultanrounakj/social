begin;

create or replace function public.get_admin_analytics()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_analytics jsonb;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'total_users',
    (select count(*) from public.profiles),
    'new_users_today',
    (select count(*) from public.profiles where created_at >= v_now - interval '24 hours'),
    'new_users_this_week',
    (select count(*) from public.profiles where created_at >= v_now - interval '7 days'),
    'total_posts',
    (select count(*) from public.posts where status = 'published'),
    'total_messages',
    (select count(*) from public.direct_messages),
    'active_users_today',
    (
      select count(distinct activity.user_id)
      from (
        select post.author_id as user_id
        from public.posts as post
        where post.status = 'published'
          and post.created_at >= v_now - interval '24 hours'
        union
        select message.sender_id as user_id
        from public.direct_messages as message
        where message.created_at >= v_now - interval '24 hours'
      ) as activity
    ),
    'recent_signups',
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'user_id', signup.id,
            'name', coalesce(nullif(btrim(signup.full_name), ''), 'Community member'),
            'avatar_url', signup.avatar_url,
            'created_at', signup.created_at
          )
          order by signup.created_at desc, signup.id
        )
        from (
          select profile.id, profile.full_name, profile.avatar_url, profile.created_at
          from public.profiles as profile
          order by profile.created_at desc, profile.id
          limit 5
        ) as signup
      ),
      '[]'::jsonb
    )
  )
  into v_analytics;

  return v_analytics;
end;
$$;

revoke all on function public.get_admin_analytics() from public, anon, authenticated;
grant execute on function public.get_admin_analytics() to authenticated;

commit;

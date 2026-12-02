begin;

drop function if exists public.get_social_reels(integer);

create function public.get_social_reels(p_limit integer default 40)
returns table (
  post_id uuid,
  author_id uuid,
  author_name text,
  author_username text,
  author_avatar_url text,
  title text,
  excerpt text,
  video_url text,
  thumbnail_url text,
  duration_seconds numeric,
  width integer,
  height integer,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null
    or not (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
  then
    raise exception 'Social sign-in is required' using errcode = '42501';
  end if;

  return query
  select post.id,
         post.author_id,
         coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
         profile.username,
         profile.avatar_url,
         post.title,
         post.excerpt,
         video.url,
         video.thumbnail_url,
         video.duration_seconds,
         video.width,
         video.height,
         video.created_at
  from public.post_videos as video
  join public.posts as post on post.id = video.post_id
  join public.profiles as profile on profile.id = post.author_id
  where post.status = 'published'
    and (select public.can_view_social_post_video(post.id))
    and not (select public.is_social_user_blocked(post.author_id))
  order by video.created_at desc
  limit least(greatest(coalesce(p_limit, 40), 1), 100);
end;
$$;

revoke all on function public.get_social_reels(integer) from public, anon, authenticated;
grant execute on function public.get_social_reels(integer) to authenticated;

commit;

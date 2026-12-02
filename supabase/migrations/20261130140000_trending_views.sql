begin;

alter table public.post_hashtags
  add column if not exists created_at timestamptz;
update public.post_hashtags as post_hashtag
set created_at = coalesce(post_hashtag.created_at, post.created_at, now())
from public.posts as post
where post.id = post_hashtag.post_id
  and post_hashtag.created_at is null;
alter table public.post_hashtags
  alter column created_at set default now(),
  alter column created_at set not null;

create index if not exists post_hashtags_recent_idx
  on public.post_hashtags (created_at desc, hashtag_id);
create index if not exists post_likes_created_at_idx
  on public.post_likes (created_at desc);
create index if not exists post_comments_recent_approved_idx
  on public.post_comments (created_at desc, post_id)
  where approved and not moderator_removed;
create index if not exists profiles_recent_genz_idx
  on public.profiles (created_at desc)
  where role = 'genz' and deleted_at is null;

drop function if exists public.get_new_voices(uuid, integer);
drop function if exists public.get_trending_posts(uuid, integer);
drop function if exists public.social_recent_visible_engagements(uuid);

create function public.social_recent_visible_engagements(p_viewer_id uuid)
returns table (
  post_id uuid,
  author_id uuid,
  author_name text,
  category text,
  title text,
  excerpt text,
  post_created_at timestamptz,
  like_count bigint,
  comment_count bigint,
  repost_count bigint,
  engagement_count bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with visible_posts as materialized (
    select post.id,
      post.author_id,
      post.author_name,
      post.category,
      post.title,
      post.excerpt,
      post.created_at
    from public.posts as post
    where post.status = 'published'
      and post.created_at is not null
      and (select public.can_view_social_post(post.id))
      and not (select public.is_social_user_blocked(post.author_id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = p_viewer_id
          and mute.muted_id = post.author_id
      )
  ),
  likes_by_post as (
    select likes.post_id, count(*)::bigint as like_count
    from public.post_likes as likes
    join visible_posts as post on post.id = likes.post_id
    where likes.created_at >= now() - interval '48 hours'
      and not (select public.is_social_user_blocked(likes.user_id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = p_viewer_id
          and mute.muted_id = likes.user_id
      )
    group by likes.post_id
  ),
  comments_by_post as (
    select comment.post_id, count(*)::bigint as comment_count
    from public.post_comments as comment
    join visible_posts as post on post.id = comment.post_id
    where comment.created_at >= now() - interval '48 hours'
      and comment.approved
      and not comment.moderator_removed
      and not (select public.is_social_user_blocked(comment.user_id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = p_viewer_id
          and mute.muted_id = comment.user_id
      )
    group by comment.post_id
  ),
  reposts_by_post as (
    select repost.post_id, count(*)::bigint as repost_count
    from public.reposts as repost
    join visible_posts as post on post.id = repost.post_id
    where repost.created_at >= now() - interval '48 hours'
      and (select public.can_view_social_repost(repost.user_id, repost.post_id))
    group by repost.post_id
  )
  select post.id,
    post.author_id,
    post.author_name,
    post.category,
    post.title,
    post.excerpt,
    post.created_at,
    coalesce(likes.like_count, 0)::bigint,
    coalesce(comments.comment_count, 0)::bigint,
    coalesce(reposts.repost_count, 0)::bigint,
    (
      coalesce(likes.like_count, 0)
      + coalesce(comments.comment_count, 0)
      + coalesce(reposts.repost_count, 0)
    )::bigint
  from visible_posts as post
  left join likes_by_post as likes on likes.post_id = post.id
  left join comments_by_post as comments on comments.post_id = post.id
  left join reposts_by_post as reposts on reposts.post_id = post.id;
$$;

revoke all on function public.social_recent_visible_engagements(uuid)
  from public, anon, authenticated;

create or replace function public.get_trending_hashtags(
  p_viewer_id uuid,
  p_limit integer default 10
)
returns table (
  tag text,
  usage_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_viewer_id is null or p_viewer_id is distinct from (select auth.uid()) then
    raise exception 'Trending viewer must match the authenticated user'
      using errcode = '42501';
  end if;
  if not (select public.is_genz_social_member())
    and not (select public.is_admin())
  then
    raise exception 'A community account is required to view trends'
      using errcode = '42501';
  end if;

  return query
  select hashtag.tag,
    count(post.id)::bigint as usage_count
  from public.hashtags as hashtag
  join public.post_hashtags as post_hashtag on post_hashtag.hashtag_id = hashtag.id
  join public.posts as post on post.id = post_hashtag.post_id
  where post.status = 'published'
    and post_hashtag.created_at >= now() - interval '48 hours'
    and (select public.can_view_social_post(post.id))
    and not (select public.is_social_user_blocked(post.author_id))
    and not exists (
      select 1
      from public.user_mutes as mute
      where mute.muter_id = p_viewer_id
        and mute.muted_id = post.author_id
    )
  group by hashtag.id, hashtag.tag
  order by count(post.id) desc, hashtag.tag
  limit least(greatest(coalesce(p_limit, 10), 1), 20);
end;
$$;

create or replace function public.get_trending_posts(
  p_viewer_id uuid,
  p_limit integer default 12
)
returns table (
  post_id uuid,
  author_id uuid,
  author_name text,
  category text,
  title text,
  excerpt text,
  created_at timestamptz,
  like_count bigint,
  comment_count bigint,
  repost_count bigint,
  engagement_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_viewer_id is null or p_viewer_id is distinct from (select auth.uid()) then
    raise exception 'Trending viewer must match the authenticated user'
      using errcode = '42501';
  end if;
  if not (select public.is_genz_social_member())
    and not (select public.is_admin())
  then
    raise exception 'A community account is required to view trends'
      using errcode = '42501';
  end if;

  return query
  select engagement.post_id,
    engagement.author_id,
    engagement.author_name,
    engagement.category,
    engagement.title,
    engagement.excerpt,
    engagement.post_created_at,
    engagement.like_count,
    engagement.comment_count,
    engagement.repost_count,
    engagement.engagement_count
  from public.social_recent_visible_engagements(p_viewer_id) as engagement
  where engagement.engagement_count > 0
  order by engagement.engagement_count desc, engagement.post_created_at desc
  limit least(greatest(coalesce(p_limit, 12), 1), 20);
end;
$$;

create or replace function public.get_new_voices(
  p_viewer_id uuid,
  p_limit integer default 8
)
returns table (
  user_id uuid,
  display_name text,
  username text,
  avatar_url text,
  bio text,
  created_at timestamptz,
  engagement_count bigint,
  post_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_viewer_id is null or p_viewer_id is distinct from (select auth.uid()) then
    raise exception 'Explore viewer must match the authenticated user'
      using errcode = '42501';
  end if;
  if not (select public.is_genz_social_member())
    and not (select public.is_admin())
  then
    raise exception 'A community account is required to explore'
      using errcode = '42501';
  end if;

  return query
  select profile.id,
    coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
    profile.username,
    profile.avatar_url,
    case
      when (select public.can_view_social_profile(profile.id)) then coalesce(profile.bio, '')
      else ''
    end,
    profile.created_at,
    sum(engagement.engagement_count)::bigint,
    count(distinct engagement.post_id)::bigint
  from public.profiles as profile
  join public.social_recent_visible_engagements(p_viewer_id) as engagement
    on engagement.author_id = profile.id
  where profile.role = 'genz'
    and profile.deleted_at is null
    and profile.created_at >= now() - interval '30 days'
    and (select public.can_view_social_profile(profile.id))
    and not (select public.is_social_user_blocked(profile.id))
    and not exists (
      select 1
      from public.user_mutes as mute
      where mute.muter_id = p_viewer_id
        and mute.muted_id = profile.id
    )
  group by profile.id, profile.full_name, profile.username, profile.avatar_url, profile.bio, profile.created_at
  having sum(engagement.engagement_count) > 0
  order by sum(engagement.engagement_count) desc, profile.created_at desc
  limit least(greatest(coalesce(p_limit, 8), 1), 16);
end;
$$;

revoke all on function public.get_trending_hashtags(uuid, integer)
  from public, anon, authenticated;
revoke all on function public.get_trending_posts(uuid, integer)
  from public, anon, authenticated;
revoke all on function public.get_new_voices(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.get_trending_hashtags(uuid, integer) to authenticated;
grant execute on function public.get_trending_posts(uuid, integer) to authenticated;
grant execute on function public.get_new_voices(uuid, integer) to authenticated;

notify pgrst, 'reload schema';
commit;

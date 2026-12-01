begin;

create or replace function public.can_view_social_profile(target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles as profile
    where profile.id = target_user_id
      and (
        not profile.is_private
        or profile.id = (select auth.uid())
        or (select public.is_admin())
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
  );
$$;

revoke all on function public.can_view_social_profile(uuid) from public, anon, authenticated;
grant execute on function public.can_view_social_profile(uuid) to authenticated;

drop policy if exists posts_social_read on public.posts;
create policy posts_social_read
  on public.posts
  for select
  to authenticated
  using (
    (
      status = 'published'
      and (
        (select public.is_genz_social_member())
        or (select public.is_admin())
      )
      and (
        author_id = (select auth.uid())
        or (select public.can_view_social_profile(posts.author_id))
      )
    )
    or (select public.is_admin())
  );

create or replace function public.get_social_post_interactions(p_post_ids uuid[])
returns table (
  post_id uuid,
  like_count bigint,
  liked_by_me boolean,
  comment_count bigint,
  comments jsonb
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

  if cardinality(coalesce(p_post_ids, '{}'::uuid[])) > 20 then
    raise exception 'A maximum of 20 posts can be requested';
  end if;

  return query
  select
    post.id,
    (select count(*) from public.post_likes as likes where likes.post_id = post.id),
    exists (
      select 1
      from public.post_likes as likes
      where likes.post_id = post.id and likes.user_id = v_user_id
    ),
    (select count(*) from public.post_comments as comment where comment.post_id = post.id),
    coalesce(
      (
        select jsonb_agg(comment_data.payload order by comment_data.created_at)
        from (
          select
            comment.created_at,
            jsonb_build_object(
              'id', comment.id,
              'author_name', comment.author_name,
              'body', comment.body,
              'created_at', comment.created_at
            ) as payload
          from public.post_comments as comment
          where comment.post_id = post.id
          order by comment.created_at desc
          limit 10
        ) as comment_data
      ),
      '[]'::jsonb
    )
  from public.posts as post
  where post.id = any(coalesce(p_post_ids, '{}'::uuid[]))
    and post.status = 'published'
    and (select public.can_view_social_profile(post.author_id));
end;
$$;

create or replace function public.get_social_profile(target_user_id uuid)
returns table (
  user_id uuid,
  display_name text,
  handle text,
  bio text,
  avatar_url text,
  is_private boolean,
  can_view_posts boolean,
  request_status text,
  direction text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    profile.id,
    coalesce(
      nullif(btrim(profile.full_name), ''),
      nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
      'Community member'
    ),
    profile.username,
    case
      when (select public.can_view_social_profile(profile.id))
      then profile.bio
      else ''
    end,
    profile.avatar_url,
    profile.is_private,
    (select public.can_view_social_profile(profile.id)),
    relation.status,
    relation.direction
  from public.profiles as profile
  join auth.users as auth_user on auth_user.id = profile.id
  left join lateral (
    select
      connection.status,
      case
        when connection.follower_id = (select auth.uid()) then 'outgoing'
        else 'incoming'
      end as direction
    from public.social_connections as connection
    where (connection.follower_id = (select auth.uid()) and connection.followee_id = profile.id)
       or (connection.follower_id = profile.id and connection.followee_id = (select auth.uid()))
    order by (connection.status = 'accepted') desc, connection.created_at desc
    limit 1
  ) as relation on true
  where profile.id = target_user_id
    and profile.role = 'genz'
    and (select auth.uid()) is not null
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    );
$$;

revoke all on function public.get_social_post_interactions(uuid[]) from public, anon, authenticated;
revoke all on function public.get_social_profile(uuid) from public, anon, authenticated;
grant execute on function public.get_social_post_interactions(uuid[]) to authenticated;
grant execute on function public.get_social_profile(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;

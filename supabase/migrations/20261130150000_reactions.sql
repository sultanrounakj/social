begin;

do $$
begin
  create type public.social_reaction_type as enum (
    'like',
    'love',
    'celebrate',
    'support',
    'insightful'
  );
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.reactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  type public.social_reaction_type not null,
  created_at timestamptz not null default now(),
  constraint reactions_user_post_unique unique (user_id, post_id)
);

create index if not exists reactions_post_created_idx
  on public.reactions (post_id, created_at desc);
create index if not exists reactions_recent_post_idx
  on public.reactions (created_at desc, post_id);

insert into public.reactions (user_id, post_id, type, created_at)
select likes.user_id, likes.post_id, 'like', likes.created_at
from public.post_likes as likes
on conflict (user_id, post_id) do nothing;

alter table public.reactions enable row level security;
revoke all on public.reactions from public, anon, authenticated;
grant select on public.reactions to authenticated;

create or replace function public.can_react_to_social_post(target_post_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
    and exists (
      select 1
      from public.posts as post
      where post.id = target_post_id
        and post.status = 'published'
        and (select public.can_view_social_post(post.id))
        and not (select public.is_social_user_blocked(post.author_id))
        and not exists (
          select 1
          from public.user_mutes as mute
          where mute.muter_id = (select auth.uid())
            and mute.muted_id = post.author_id
        )
    );
$$;

revoke all on function public.can_react_to_social_post(uuid) from public, anon, authenticated;
grant execute on function public.can_react_to_social_post(uuid) to authenticated;

drop policy if exists reactions_select_own on public.reactions;
create policy reactions_select_own
  on public.reactions
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists reactions_insert_own_verified on public.reactions;
create policy reactions_insert_own_verified
  on public.reactions
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
    and (select public.is_verified())
    and (select public.can_react_to_social_post(post_id))
  );

drop policy if exists reactions_update_own_verified on public.reactions;
create policy reactions_update_own_verified
  on public.reactions
  for update
  to authenticated
  using (
    user_id = (select auth.uid())
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
    and (select public.is_verified())
  )
  with check (
    user_id = (select auth.uid())
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
    and (select public.is_verified())
    and (select public.can_react_to_social_post(post_id))
  );

drop policy if exists reactions_delete_own on public.reactions;
create policy reactions_delete_own
  on public.reactions
  for delete
  to authenticated
  using (user_id = (select auth.uid()));

revoke insert, update, delete on public.post_likes from public, anon, authenticated;

drop function if exists public.get_social_post_interactions(uuid[]);
create function public.get_social_post_interactions(p_post_ids uuid[])
returns table (
  post_id uuid,
  reaction_counts jsonb,
  reaction_count bigint,
  my_reaction text,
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
    or not ((select public.is_genz_social_member()) or (select public.is_admin()))
  then
    raise exception 'Social sign-in is required' using errcode = '42501';
  end if;

  if cardinality(coalesce(p_post_ids, '{}'::uuid[])) > 20 then
    raise exception 'A maximum of 20 posts can be requested';
  end if;

  return query
  select post.id,
    jsonb_build_object(
      'like', reaction_summary.like_count,
      'love', reaction_summary.love_count,
      'celebrate', reaction_summary.celebrate_count,
      'support', reaction_summary.support_count,
      'insightful', reaction_summary.insightful_count
    ),
    reaction_summary.reaction_count,
    reaction_summary.my_reaction,
    (
      select count(*)
      from public.post_comments as comment
      where comment.post_id = post.id
        and comment.approved
        and not comment.moderator_removed
        and not (select public.is_social_user_blocked(comment.user_id))
        and not exists (
          select 1
          from public.user_mutes as mute
          where mute.muter_id = v_user_id
            and mute.muted_id = comment.user_id
        )
    ),
    coalesce(
      (
        select jsonb_agg(comment_data.payload order by comment_data.created_at)
        from (
          select comment.created_at,
            jsonb_build_object(
              'id', comment.id,
              'author_name', comment.author_name,
              'body', case
                when comment.moderator_removed then '[Comment removed by moderator]'
                else comment.body
              end,
              'created_at', comment.created_at
            ) as payload
          from public.post_comments as comment
          where comment.post_id = post.id
            and comment.approved
            and not (select public.is_social_user_blocked(comment.user_id))
            and not exists (
              select 1
              from public.user_mutes as mute
              where mute.muter_id = v_user_id
                and mute.muted_id = comment.user_id
            )
          order by comment.created_at desc
          limit 10
        ) as comment_data
      ),
      '[]'::jsonb
    )
  from public.posts as post
  cross join lateral (
    select
      count(*)::bigint as reaction_count,
      count(*) filter (where reaction.type = 'like')::bigint as like_count,
      count(*) filter (where reaction.type = 'love')::bigint as love_count,
      count(*) filter (where reaction.type = 'celebrate')::bigint as celebrate_count,
      count(*) filter (where reaction.type = 'support')::bigint as support_count,
      count(*) filter (where reaction.type = 'insightful')::bigint as insightful_count,
      max(reaction.type::text) filter (where reaction.user_id = v_user_id) as my_reaction
    from public.reactions as reaction
    where reaction.post_id = post.id
      and not (select public.is_social_user_blocked(reaction.user_id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = v_user_id
          and mute.muted_id = reaction.user_id
      )
  ) as reaction_summary
  where post.id = any(coalesce(p_post_ids, '{}'::uuid[]))
    and post.status = 'published'
    and (select public.can_view_social_post(post.id))
    and not (select public.is_social_user_blocked(post.author_id))
    and not exists (
      select 1
      from public.user_mutes as mute
      where mute.muter_id = v_user_id
        and mute.muted_id = post.author_id
    );
end;
$$;

revoke all on function public.get_social_post_interactions(uuid[])
  from public, anon, authenticated;
grant execute on function public.get_social_post_interactions(uuid[]) to authenticated;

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
  reaction_count bigint,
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
  reactions_by_post as (
    select reaction.post_id, count(*)::bigint as reaction_count
    from public.reactions as reaction
    join visible_posts as post on post.id = reaction.post_id
    where reaction.created_at >= now() - interval '48 hours'
      and not (select public.is_social_user_blocked(reaction.user_id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = p_viewer_id
          and mute.muted_id = reaction.user_id
      )
    group by reaction.post_id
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
    coalesce(reactions.reaction_count, 0)::bigint,
    coalesce(comments.comment_count, 0)::bigint,
    coalesce(reposts.repost_count, 0)::bigint,
    (
      coalesce(reactions.reaction_count, 0)
      + coalesce(comments.comment_count, 0)
      + coalesce(reposts.repost_count, 0)
    )::bigint
  from visible_posts as post
  left join reactions_by_post as reactions on reactions.post_id = post.id
  left join comments_by_post as comments on comments.post_id = post.id
  left join reposts_by_post as reposts on reposts.post_id = post.id;
$$;

revoke all on function public.social_recent_visible_engagements(uuid)
  from public, anon, authenticated;

create function public.get_trending_posts(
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
  reaction_count bigint,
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
    engagement.reaction_count,
    engagement.comment_count,
    engagement.repost_count,
    engagement.engagement_count
  from public.social_recent_visible_engagements(p_viewer_id) as engagement
  where engagement.engagement_count > 0
  order by engagement.engagement_count desc, engagement.post_created_at desc
  limit least(greatest(coalesce(p_limit, 12), 1), 20);
end;
$$;

create function public.get_new_voices(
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

revoke all on function public.get_trending_posts(uuid, integer)
  from public, anon, authenticated;
revoke all on function public.get_new_voices(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.get_trending_posts(uuid, integer) to authenticated;
grant execute on function public.get_new_voices(uuid, integer) to authenticated;

do $$
declare
  publication_covers_all_tables boolean;
begin
  select puballtables
  into publication_covers_all_tables
  from pg_catalog.pg_publication
  where pubname = 'supabase_realtime';

  if not found then
    raise exception 'Supabase Realtime publication is missing';
  end if;

  if not publication_covers_all_tables and not exists (
    select 1
    from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'reactions'
  ) then
    execute 'alter publication supabase_realtime add table public.reactions';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;

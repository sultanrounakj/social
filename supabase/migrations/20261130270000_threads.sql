begin;

alter table public.posts
  add column if not exists thread_id uuid,
  add column if not exists thread_position integer;

alter table public.posts
  drop constraint if exists posts_thread_position_pair_check;
alter table public.posts
  add constraint posts_thread_position_pair_check
  check (
    (thread_id is null and thread_position is null)
    or (
      thread_id is not null
      and thread_position between 0 and 9
    )
  );

create index if not exists posts_thread_position_idx
  on public.posts (thread_id, thread_position)
  where thread_id is not null;

create unique index if not exists posts_thread_position_unique_idx
  on public.posts (thread_id, thread_position)
  where thread_id is not null;

revoke insert (thread_id, thread_position), update (thread_id, thread_position)
  on public.posts from public, anon, authenticated;

comment on column public.posts.thread_id is
  'Thread group identifier. Each item retains normal post visibility independently; detail views omit items the viewer cannot access rather than hiding the entire thread.';
comment on column public.posts.thread_position is
  'Zero-based ordering within a thread. Position zero is the feed entry point.';

create or replace function public.get_social_feed(
  p_title_search text default null,
  p_category text default null,
  p_limit integer default 20
)
returns table (
  feed_item_id uuid,
  feed_created_at timestamptz,
  reposted_by uuid,
  reposted_name text,
  quote_text text,
  id uuid,
  author_id uuid,
  author_name text,
  author_avatar_url text,
  category text,
  title text,
  excerpt text,
  image_path text,
  image_moderation_status text,
  status text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select feed.feed_item_id,
         feed.feed_created_at,
         feed.reposted_by,
         feed.reposted_name,
         feed.quote_text,
         feed.id,
         feed.author_id,
         feed.author_name,
         feed.author_avatar_url,
         feed.category,
         feed.title,
         feed.excerpt,
         feed.image_path,
         feed.image_moderation_status,
         feed.status,
         feed.created_at
  from (
    select post.id as feed_item_id,
           post.created_at as feed_created_at,
           null::uuid as reposted_by,
           null::text as reposted_name,
           null::text as quote_text,
           post.id,
           post.author_id,
           post.author_name,
           post.author_avatar_url,
           post.category,
           post.title,
           post.excerpt,
           post.image_path,
           post.image_moderation_status::text,
           post.status,
           post.created_at
    from public.posts as post
    where post.status = 'published'
      and (post.thread_id is null or post.thread_position = 0)
      and (select public.can_view_social_post(post.id))
      and not exists (
        select 1
        from public.user_mutes
        where muter_id = (select auth.uid())
          and muted_id = post.author_id
      )
      and (nullif(btrim(p_title_search), '') is null or post.title ilike '%' || btrim(p_title_search) || '%')
      and (nullif(btrim(p_category), '') is null or post.category = btrim(p_category))

    union all

    select repost.id as feed_item_id,
           repost.created_at as feed_created_at,
           repost.user_id as reposted_by,
           coalesce(nullif(btrim(profile.full_name), ''), 'Community member') as reposted_name,
           repost.quote_text,
           post.id,
           post.author_id,
           post.author_name,
           post.author_avatar_url,
           post.category,
           post.title,
           post.excerpt,
           post.image_path,
           post.image_moderation_status::text,
           post.status,
           post.created_at
    from public.reposts as repost
    join public.posts as post on post.id = repost.post_id
    join public.profiles as profile on profile.id = repost.user_id
    where post.status = 'published'
      and (post.thread_id is null or post.thread_position = 0)
      and (select public.can_view_social_repost(repost.user_id, post.id))
      and not exists (
        select 1
        from public.user_mutes
        where muter_id = (select auth.uid())
          and muted_id = post.author_id
      )
      and (nullif(btrim(p_title_search), '') is null or post.title ilike '%' || btrim(p_title_search) || '%')
      and (nullif(btrim(p_category), '') is null or post.category = btrim(p_category))
  ) as feed
  where (select public.is_genz_social_member()) or (select public.is_admin())
  order by feed.feed_created_at desc, feed.feed_item_id
  limit least(greatest(coalesce(p_limit, 20), 1), 50);
$$;

notify pgrst, 'reload schema';
commit;

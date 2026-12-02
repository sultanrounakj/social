begin;

drop function if exists public.get_social_feed(text, text, integer);
drop function if exists public.get_social_feed(text, text, text, integer, integer);

do $$
begin
  if to_regclass('public.articles') is not null then
    execute 'create index if not exists articles_published_feed_idx on public.articles (published_at desc, id) where status = ''published''';
  end if;
end;
$$;

create function public.get_social_feed(
  p_title_search text default null,
  p_category text default null,
  p_feed_type text default 'all',
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  feed_entry_type text,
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
  created_at timestamptz,
  article_slug text,
  job_location text,
  job_is_remote boolean,
  job_employment_type text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
    or not (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
  then
    return;
  end if;

  if p_feed_type is null or p_feed_type not in ('all', 'professional', 'social') then
    raise exception 'Invalid feed type' using errcode = '22023';
  end if;

  return query
  with feed as (
    select
      'post'::text as feed_entry_type,
      post.id as feed_item_id,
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
      post.created_at,
      null::text as article_slug,
      null::text as job_location,
      null::boolean as job_is_remote,
      null::text as job_employment_type
    from public.posts as post
    where post.status = 'published'
      and (post.thread_id is null or post.thread_position = 0)
      and (select public.can_view_social_post(post.id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = (select auth.uid())
          and mute.muted_id = post.author_id
      )
      and (
        p_feed_type = 'all'
        or (
          p_feed_type = 'social'
          and post.page_id is null
          and lower(post.category) not in ('career', 'industry')
        )
        or (
          p_feed_type = 'professional'
          and (post.page_id is not null or lower(post.category) in ('career', 'industry'))
        )
      )
      and (nullif(btrim(p_title_search), '') is null or post.title ilike '%' || btrim(p_title_search) || '%')
      and (nullif(btrim(p_category), '') is null or post.category = btrim(p_category))

    union all

    select
      'post'::text,
      repost.id,
      repost.created_at,
      repost.user_id,
      coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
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
      post.created_at,
      null::text,
      null::text,
      null::boolean,
      null::text
    from public.reposts as repost
    join public.posts as post on post.id = repost.post_id
    join public.profiles as profile on profile.id = repost.user_id
    where post.status = 'published'
      and (post.thread_id is null or post.thread_position = 0)
      and (select public.can_view_social_repost(repost.user_id, post.id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = (select auth.uid())
          and mute.muted_id in (post.author_id, repost.user_id)
      )
      and (
        p_feed_type = 'all'
        or (
          p_feed_type = 'social'
          and post.page_id is null
          and lower(post.category) not in ('career', 'industry')
        )
        or (
          p_feed_type = 'professional'
          and (post.page_id is not null or lower(post.category) in ('career', 'industry'))
        )
      )
      and (nullif(btrim(p_title_search), '') is null or post.title ilike '%' || btrim(p_title_search) || '%')
      and (nullif(btrim(p_category), '') is null or post.category = btrim(p_category))

    union all

    select
      'article'::text,
      article.id,
      coalesce(article.published_at, article.created_at),
      null::uuid,
      null::text,
      null::text,
      article.id,
      article.author_id,
      coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
      profile.avatar_url,
      'Article'::text,
      article.title,
      left(article.body_md, 420),
      null::text,
      'ok'::text,
      article.status::text,
      article.created_at,
      article.slug,
      null::text,
      null::boolean,
      null::text
    from public.articles as article
    join public.profiles as profile on profile.id = article.author_id
    where p_feed_type in ('all', 'professional')
      and article.status = 'published'
      and (select public.can_view_social_article(article.id))
      and nullif(btrim(p_category), '') is null
      and (nullif(btrim(p_title_search), '') is null or article.title ilike '%' || btrim(p_title_search) || '%')

    union all

    select
      'job'::text,
      job.id,
      job.created_at,
      null::uuid,
      null::text,
      null::text,
      job.id,
      job.posted_by,
      coalesce(page.name, nullif(btrim(profile.full_name), ''), 'Community member'),
      coalesce(page.avatar_url, profile.avatar_url),
      'Job'::text,
      job.title,
      left(job.description, 420),
      null::text,
      'ok'::text,
      job.status::text,
      job.created_at,
      null::text,
      job.location,
      job.is_remote,
      job.employment_type::text
    from public.jobs as job
    join public.profiles as profile on profile.id = job.posted_by
    left join public.pages as page on page.id = job.page_id
    where p_feed_type in ('all', 'professional')
      and job.status = 'open'
      and (select public.can_view_social_job(job.id))
      and not (select public.is_social_user_blocked(job.posted_by))
      and not exists (
        select 1
        from public.user_mutes as mute
        where (
          (mute.muter_id = (select auth.uid()) and mute.muted_id = job.posted_by)
          or (mute.muter_id = job.posted_by and mute.muted_id = (select auth.uid()))
        )
      )
      and nullif(btrim(p_category), '') is null
      and (nullif(btrim(p_title_search), '') is null or job.title ilike '%' || btrim(p_title_search) || '%')
  )
  select feed.*
  from feed
  where (select public.is_genz_social_member()) or (select public.is_admin())
  order by feed.feed_created_at desc, feed.feed_entry_type, feed.feed_item_id
  limit least(greatest(coalesce(p_limit, 20), 1), 50)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke all on function public.get_social_feed(text, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.get_social_feed(text, text, text, integer, integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;

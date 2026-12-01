begin;

create table if not exists public.reposts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  quote_text text,
  created_at timestamptz not null default now(),
  constraint reposts_user_post_unique unique (user_id, post_id),
  constraint reposts_quote_text_length check (quote_text is null or length(quote_text) <= 420)
);

create index if not exists reposts_created_at_idx
  on public.reposts (created_at desc);

alter table public.reposts enable row level security;

revoke all on public.reposts from anon, authenticated;
grant select on public.reposts to authenticated;

create or replace function public.can_view_social_repost(
  target_user_id uuid,
  target_post_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select public.can_view_social_post(target_post_id))
    and (select public.can_view_social_profile(target_user_id))
    and not (select public.is_social_user_blocked(target_user_id))
    and not exists (
      select 1
      from public.user_mutes
      where muter_id = (select auth.uid())
        and muted_id = target_user_id
    );
$$;

revoke all on function public.can_view_social_repost(uuid, uuid) from public, anon, authenticated;
grant execute on function public.can_view_social_repost(uuid, uuid) to authenticated;

drop policy if exists reposts_select_visible_source on public.reposts;
create policy reposts_select_visible_source
  on public.reposts
  for select
  to authenticated
  using (
    (select public.can_view_social_repost(reposts.user_id, reposts.post_id))
  );

drop policy if exists reposts_insert_own_verified on public.reposts;
create policy reposts_insert_own_verified
  on public.reposts
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and (select public.can_view_social_post(reposts.post_id))
  );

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

revoke all on function public.get_social_feed(text, text, integer) from public, anon, authenticated;
grant execute on function public.get_social_feed(text, text, integer) to authenticated;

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

  if not publication_covers_all_tables then
    if not exists (
      select 1
      from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'reposts'
    ) then
      execute 'alter publication supabase_realtime add table public.reposts';
    end if;
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;

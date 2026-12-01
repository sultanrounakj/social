begin;

create table if not exists public.hashtags (
  id uuid primary key default gen_random_uuid(),
  tag text not null unique
    check (tag = lower(tag) and tag ~ '^[a-z0-9_]{1,50}$'),
  created_at timestamptz not null default now()
);

create table if not exists public.post_hashtags (
  post_id uuid not null references public.posts (id) on delete cascade,
  hashtag_id uuid not null references public.hashtags (id) on delete cascade,
  primary key (post_id, hashtag_id)
);

create index if not exists post_hashtags_hashtag_id_post_id_idx
  on public.post_hashtags (hashtag_id, post_id);

alter table public.hashtags enable row level security;
alter table public.post_hashtags enable row level security;

revoke all on public.hashtags, public.post_hashtags from public, anon, authenticated;
grant select on public.hashtags, public.post_hashtags to anon, authenticated;

drop policy if exists hashtags_public_read on public.hashtags;
create policy hashtags_public_read
  on public.hashtags
  for select
  to anon, authenticated
  using (true);

drop policy if exists post_hashtags_public_read on public.post_hashtags;
create policy post_hashtags_public_read
  on public.post_hashtags
  for select
  to anon, authenticated
  using (true);

create or replace function public.sync_post_hashtags()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tag text;
  v_hashtag_id uuid;
begin
  delete from public.post_hashtags
  where post_id = new.id;

  if new.author_id is null or not exists (
    select 1
    from auth.users as auth_user
    where auth_user.id = new.author_id
      and auth_user.email_confirmed_at is not null
  ) then
    return new;
  end if;

  for v_tag in
    select distinct lower(match_parts[1])
    from regexp_matches(
      concat_ws(' ', new.title, new.excerpt),
      '#([a-zA-Z0-9_]{1,50})',
      'g'
    ) as matches(match_parts)
  loop
    insert into public.hashtags (tag)
    values (v_tag)
    on conflict (tag) do nothing;

    select hashtag.id
    into v_hashtag_id
    from public.hashtags as hashtag
    where hashtag.tag = v_tag;

    insert into public.post_hashtags (post_id, hashtag_id)
    values (new.id, v_hashtag_id)
    on conflict do nothing;
  end loop;

  return new;
end;
$$;

revoke all on function public.sync_post_hashtags() from public, anon, authenticated;

drop trigger if exists posts_sync_hashtags on public.posts;
create trigger posts_sync_hashtags
  after insert or update of title, excerpt, author_id
  on public.posts
  for each row
  execute function public.sync_post_hashtags();

insert into public.hashtags (tag)
select distinct lower(match_parts[1])
from public.posts as post
join auth.users as auth_user
  on auth_user.id = post.author_id
 and auth_user.email_confirmed_at is not null
cross join lateral regexp_matches(
  concat_ws(' ', post.title, post.excerpt),
  '#([a-zA-Z0-9_]{1,50})',
  'g'
) as matches(match_parts)
on conflict (tag) do nothing;

insert into public.post_hashtags (post_id, hashtag_id)
select distinct post.id, hashtag.id
from public.posts as post
join auth.users as auth_user
  on auth_user.id = post.author_id
 and auth_user.email_confirmed_at is not null
cross join lateral regexp_matches(
  concat_ws(' ', post.title, post.excerpt),
  '#([a-zA-Z0-9_]{1,50})',
  'g'
) as matches(match_parts)
join public.hashtags as hashtag on hashtag.tag = lower(match_parts[1])
on conflict do nothing;

create or replace function public.get_social_hashtag_posts(
  p_tag text,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  total_count bigint,
  id uuid,
  author_id uuid,
  author_name text,
  category text,
  title text,
  excerpt text,
  image_path text,
  image_moderation_status text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with visible_posts as (
    select post.id,
           post.author_id,
           post.author_name,
           post.category,
           post.title,
           post.excerpt,
           post.image_path,
           post.image_moderation_status::text as image_moderation_status,
           post.created_at
    from public.hashtags as hashtag
    join public.post_hashtags as post_hashtag on post_hashtag.hashtag_id = hashtag.id
    join public.posts as post on post.id = post_hashtag.post_id
    where hashtag.tag = lower(btrim(p_tag))
      and post.status = 'published'
      and (select public.can_view_social_post(post.id))
      and not (select public.is_social_user_blocked(post.author_id))
      and not exists (
        select 1
        from public.user_mutes
        where muter_id = (select auth.uid())
          and muted_id = post.author_id
      )
      and (
        (select public.is_genz_social_member())
        or (select public.is_admin())
      )
  )
  select count(*) over ()::bigint,
         visible_posts.id,
         visible_posts.author_id,
         visible_posts.author_name,
         visible_posts.category,
         visible_posts.title,
         visible_posts.excerpt,
         visible_posts.image_path,
         visible_posts.image_moderation_status,
         visible_posts.created_at
  from visible_posts
  order by visible_posts.created_at desc, visible_posts.id
  limit least(greatest(coalesce(p_limit, 20), 1), 50)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.get_social_hashtag_posts(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.get_social_hashtag_posts(text, integer, integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;

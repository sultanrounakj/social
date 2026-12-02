begin;

create table if not exists public.post_likes (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists public.post_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  author_name text not null default 'Community member',
  body text not null check (length(btrim(body)) between 1 and 240),
  created_at timestamptz not null default now()
);

create index if not exists post_likes_post_id_idx
  on public.post_likes (post_id);
create index if not exists post_comments_post_id_created_at_idx
  on public.post_comments (post_id, created_at desc);

create or replace function public.set_social_comment_author()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  select coalesce(
    nullif(btrim(profile.full_name), ''),
    nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
    nullif(btrim(auth_user.raw_user_meta_data ->> 'full_name'), ''),
    'Community member'
  )
  into new.author_name
  from public.profiles as profile
  join auth.users as auth_user on auth_user.id = profile.id
  where profile.id = new.user_id;

  if not found then
    raise exception 'Social profile was not found';
  end if;

  return new;
end;
$$;

revoke all on function public.set_social_comment_author() from public, anon, authenticated;

drop trigger if exists post_comments_set_social_author on public.post_comments;
create trigger post_comments_set_social_author
  before insert on public.post_comments
  for each row
  execute function public.set_social_comment_author();

alter table public.post_likes enable row level security;
alter table public.post_comments enable row level security;

drop policy if exists post_likes_read_own on public.post_likes;
create policy post_likes_read_own
  on public.post_likes
  for select
  to authenticated
  using (user_id = (select auth.uid()) and (select public.is_genz_social_member()));

drop policy if exists post_likes_insert_own on public.post_likes;
create policy post_likes_insert_own
  on public.post_likes
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and exists (
      select 1
      from public.posts
      where id = post_id and status = 'published'
    )
  );

drop policy if exists post_likes_delete_own on public.post_likes;
create policy post_likes_delete_own
  on public.post_likes
  for delete
  to authenticated
  using (user_id = (select auth.uid()) and (select public.is_genz_social_member()));

drop policy if exists post_comments_social_read on public.post_comments;
create policy post_comments_social_read
  on public.post_comments
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.posts
      where id = post_id and status = 'published'
    )
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
  );

drop policy if exists post_comments_insert_own on public.post_comments;
create policy post_comments_insert_own
  on public.post_comments
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and exists (
      select 1
      from public.posts
      where id = post_id and status = 'published'
    )
  );

drop policy if exists post_comments_delete_own on public.post_comments;
create policy post_comments_delete_own
  on public.post_comments
  for delete
  to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));

revoke all on public.post_likes, public.post_comments from anon, authenticated;
grant insert, delete on public.post_likes to authenticated;
grant select (post_id, user_id) on public.post_likes to authenticated;
grant select (id, post_id, author_name, body, created_at) on public.post_comments to authenticated;
grant delete on public.post_comments to authenticated;
grant insert (post_id, user_id, body) on public.post_comments to authenticated;

drop function if exists public.get_social_post_interactions(uuid[]);
create function public.get_social_post_interactions(p_post_ids uuid[])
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
    and post.status = 'published';
end;
$$;

revoke all on function public.get_social_post_interactions(uuid[]) from public, anon, authenticated;
grant execute on function public.get_social_post_interactions(uuid[]) to authenticated;

notify pgrst, 'reload schema';
commit;

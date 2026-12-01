begin;

create table if not exists public.saved_posts (
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  saved_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

create index if not exists saved_posts_user_saved_at_idx
  on public.saved_posts (user_id, saved_at desc);

alter table public.saved_posts enable row level security;

drop policy if exists saved_posts_read_own on public.saved_posts;
create policy saved_posts_read_own
  on public.saved_posts
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists saved_posts_insert_visible_post on public.saved_posts;
create policy saved_posts_insert_visible_post
  on public.saved_posts
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and exists (
      select 1
      from public.posts as post
      where post.id = post_id
        and post.status = 'published'
        and (select public.can_view_social_profile(post.author_id))
    )
  );

drop policy if exists saved_posts_delete_own on public.saved_posts;
create policy saved_posts_delete_own
  on public.saved_posts
  for delete
  to authenticated
  using (user_id = (select auth.uid()));

revoke all on public.saved_posts from anon, authenticated;
grant select, insert, delete on public.saved_posts to authenticated;

notify pgrst, 'reload schema';
commit;

begin;

drop policy if exists post_likes_read_own on public.post_likes;
create policy post_likes_read_own
  on public.post_likes
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
  );

drop policy if exists post_likes_insert_own on public.post_likes;
create policy post_likes_insert_own
  on public.post_likes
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

drop policy if exists post_likes_delete_own on public.post_likes;
create policy post_likes_delete_own
  on public.post_likes
  for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
  );

drop policy if exists post_comments_social_read on public.post_comments;
create policy post_comments_social_read
  on public.post_comments
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.posts as post
      where post.id = post_id
        and post.status = 'published'
        and (select public.can_view_social_profile(post.author_id))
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
      from public.posts as post
      where post.id = post_id
        and post.status = 'published'
        and (select public.can_view_social_profile(post.author_id))
    )
  );

notify pgrst, 'reload schema';
commit;

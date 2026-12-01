begin;

alter table public.posts
  add column if not exists image_path text;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conrelid = 'public.posts'::regclass
      and conname = 'posts_image_path_matches_author_check'
  ) then
    alter table public.posts
      add constraint posts_image_path_matches_author_check
      check (
        image_path is null
        or image_path ~ ('^' || author_id::text || '/' || id::text || '\.(jpg|png|webp)$')
      );
  end if;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'post-images',
  'post-images',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists post_images_insert_own on storage.objects;
create policy post_images_insert_own
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'post-images'
    and (select public.is_genz_social_member())
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and array_length(storage.foldername(name), 1) = 1
    and split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$'
  );

drop policy if exists post_images_read_visible_post on storage.objects;
create policy post_images_read_visible_post
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'post-images'
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and exists (
      select 1
      from public.posts as post
      where post.image_path = name
        and post.status = 'published'
        and (select public.can_view_social_profile(post.author_id))
    )
  );

drop policy if exists post_images_delete_unattached_own on storage.objects;
create policy post_images_delete_unattached_own
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'post-images'
    and (select public.is_genz_social_member())
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not exists (
      select 1
      from public.posts as post
      where post.image_path = name
        and post.author_id = (select auth.uid())
    )
  );

drop policy if exists post_images_guard_anon_access on storage.objects;
create policy post_images_guard_anon_access
  on storage.objects
  as restrictive
  for all
  to anon
  using (bucket_id <> 'post-images')
  with check (bucket_id <> 'post-images');

drop policy if exists post_images_guard_select on storage.objects;
create policy post_images_guard_select
  on storage.objects
  as restrictive
  for select
  to authenticated
  using (
    bucket_id <> 'post-images'
    or (
      ((select public.is_genz_social_member()) or (select public.is_admin()))
      and exists (
        select 1
        from public.posts as post
        where post.image_path = name
          and post.status = 'published'
          and (select public.can_view_social_profile(post.author_id))
      )
    )
  );

drop policy if exists post_images_guard_insert on storage.objects;
create policy post_images_guard_insert
  on storage.objects
  as restrictive
  for insert
  to authenticated
  with check (
    bucket_id <> 'post-images'
    or (
      (select public.is_genz_social_member())
      and (storage.foldername(name))[1] = (select auth.uid())::text
      and array_length(storage.foldername(name), 1) = 1
      and split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$'
    )
  );

drop policy if exists post_images_guard_update on storage.objects;
create policy post_images_guard_update
  on storage.objects
  as restrictive
  for update
  to authenticated
  using (bucket_id <> 'post-images')
  with check (bucket_id <> 'post-images');

drop policy if exists post_images_guard_delete on storage.objects;
create policy post_images_guard_delete
  on storage.objects
  as restrictive
  for delete
  to authenticated
  using (
    bucket_id <> 'post-images'
    or (
      (select public.is_genz_social_member())
      and (storage.foldername(name))[1] = (select auth.uid())::text
      and not exists (
        select 1
        from public.posts as post
        where post.image_path = name
          and post.author_id = (select auth.uid())
      )
    )
  );

grant insert (id, author_id, category, title, excerpt, status, image_path)
  on public.posts to authenticated;

notify pgrst, 'reload schema';
commit;

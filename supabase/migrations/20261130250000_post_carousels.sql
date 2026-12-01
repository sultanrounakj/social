begin;

alter table public.post_images
  add column if not exists order_index integer not null default 0;

alter table public.post_images
  drop constraint if exists post_images_pkey;
alter table public.post_images
  add constraint post_images_pkey primary key (post_id, order_index);

alter table public.post_images
  drop constraint if exists post_images_order_index_check;
alter table public.post_images
  add constraint post_images_order_index_check
  check (order_index between 0 and 9);

revoke all on public.post_images from public, anon, authenticated;
grant select (post_id, image_path, order_index, moderation_status)
  on public.post_images to authenticated;

drop policy if exists post_images_insert_verified_parent on public.post_images;
create policy post_images_insert_verified_parent
  on public.post_images
  for insert
  to authenticated
  with check (
    (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.posts as post
      where post.id = post_id
        and post.author_id = (select auth.uid())
    )
  );

create or replace function public.sync_social_post_image_record()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.image_path is null then
    delete from public.post_images
    where post_id = new.id
      and order_index = 0;
    return new;
  end if;

  insert into public.post_images (post_id, image_path, order_index)
  values (new.id, new.image_path, 0)
  on conflict (post_id, order_index) do update
  set image_path = excluded.image_path,
      moderation_status = case
        when public.post_images.image_path is distinct from excluded.image_path
          then 'ok'::public.post_image_moderation_status
        else public.post_images.moderation_status
      end;

  return new;
end;
$$;

create or replace function public.sync_social_post_image_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.order_index = 0 then
      update public.posts
      set image_moderation_status = 'ok'
      where id = old.post_id;
    end if;
    return old;
  end if;

  if new.order_index = 0 then
    update public.posts
    set image_moderation_status = new.moderation_status
    where id = new.post_id;
  end if;
  return new;
end;
$$;

create or replace function public.can_view_social_post_image(target_image_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.post_images as image
    join public.posts as post on post.id = image.post_id
    where image.image_path = target_image_path
      and post.deleted_at is null
      and (
        (select public.can_view_social_post(post.id))
        or ((select public.is_admin()) and post.status = 'hidden')
      )
      and (
        image.moderation_status <> 'hidden'
        or (select public.is_admin())
      )
  );
$$;

create or replace function public.is_social_post_image_attached(target_image_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.post_images as image
    where image.image_path = target_image_path
      and split_part(target_image_path, '/', 1) = (select auth.uid())::text
  );
$$;

revoke all on function public.sync_social_post_image_record()
  from public, anon, authenticated;
revoke all on function public.sync_social_post_image_status()
  from public, anon, authenticated;
revoke all on function public.can_view_social_post_image(text)
  from public, anon, authenticated;
revoke all on function public.is_social_post_image_attached(text)
  from public, anon, authenticated;
grant execute on function public.can_view_social_post_image(text) to authenticated;
grant execute on function public.is_social_post_image_attached(text) to authenticated;

drop policy if exists post_images_delete_unattached_own on storage.objects;
create policy post_images_delete_unattached_own
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'post-images'
    and (select public.is_genz_social_member())
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and array_length(storage.foldername(name), 1) = 1
    and not exists (
      select 1
      from public.posts as post
      where post.image_path = name
        and post.author_id = (select auth.uid())
    )
    and not (select public.is_social_post_image_attached(name))
  );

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
      and not (select public.is_social_post_image_attached(name))
    )
  );

notify pgrst, 'reload schema';
commit;

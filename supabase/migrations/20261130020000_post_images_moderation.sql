begin;

do $$
begin
  create type public.post_image_moderation_status as enum ('ok', 'flagged', 'hidden');
exception
  when duplicate_object then null;
end;
$$;

alter table public.posts
  add column if not exists image_moderation_status public.post_image_moderation_status not null default 'ok';

create table if not exists public.post_images (
  post_id uuid primary key references public.posts (id) on delete cascade,
  image_path text not null unique,
  moderation_status public.post_image_moderation_status not null default 'ok',
  created_at timestamptz not null default now()
);

alter table public.post_images enable row level security;
revoke all on public.post_images from public, anon, authenticated;

drop policy if exists post_images_read_visible_post on public.post_images;
create policy post_images_read_visible_post
  on public.post_images
  for select
  to authenticated
  using ((select public.can_view_social_post(post_id)));

grant select (post_id, moderation_status) on public.post_images to authenticated;

insert into public.post_images (post_id, image_path)
select post.id, post.image_path
from public.posts as post
where post.image_path is not null
on conflict (post_id) do update
set image_path = excluded.image_path;

create or replace function public.sync_social_post_image_record()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.image_path is null then
    delete from public.post_images
    where post_id = new.id;
    return new;
  end if;

  insert into public.post_images (post_id, image_path)
  values (new.id, new.image_path)
  on conflict (post_id) do update
  set image_path = excluded.image_path,
      moderation_status = case
        when public.post_images.image_path is distinct from excluded.image_path
          then 'ok'::public.post_image_moderation_status
        else public.post_images.moderation_status
      end;

  return new;
end;
$$;

revoke all on function public.sync_social_post_image_record() from public, anon, authenticated;

drop trigger if exists posts_sync_image_record on public.posts;
create trigger posts_sync_image_record
  after insert or update of image_path on public.posts
  for each row
  execute function public.sync_social_post_image_record();

create or replace function public.sync_social_post_image_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    update public.posts
    set image_moderation_status = 'ok'
    where id = old.post_id;
    return old;
  end if;

  update public.posts
  set image_moderation_status = new.moderation_status
  where id = new.post_id;
  return new;
end;
$$;

revoke all on function public.sync_social_post_image_status() from public, anon, authenticated;

drop trigger if exists post_images_sync_status on public.post_images;
create trigger post_images_sync_status
  after insert or update of moderation_status or delete on public.post_images
  for each row
  execute function public.sync_social_post_image_status();

update public.post_images as image
set moderation_status = 'flagged'
where image.moderation_status = 'ok'
  and exists (
    select 1
    from public.post_reports as report
    where report.post_id = image.post_id
  );

create or replace function public.flag_reported_post_image()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.post_images
  set moderation_status = 'flagged'
  where post_id = new.post_id
    and moderation_status = 'ok';
  return new;
end;
$$;

revoke all on function public.flag_reported_post_image() from public, anon, authenticated;

drop trigger if exists post_reports_flag_image on public.post_reports;
create trigger post_reports_flag_image
  after insert on public.post_reports
  for each row
  execute function public.flag_reported_post_image();

create or replace function public.can_view_social_post_image(target_image_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.posts as post
    join public.post_images as image on image.post_id = post.id
    where post.image_path = target_image_path
      and image.image_path = target_image_path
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

revoke all on function public.can_view_social_post_image(text) from public, anon, authenticated;
grant execute on function public.can_view_social_post_image(text) to authenticated;

drop policy if exists post_images_read_visible_post on storage.objects;
create policy post_images_read_visible_post
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'post-images'
    and (select public.can_view_social_post_image(name))
  );

drop policy if exists post_images_guard_select on storage.objects;
create policy post_images_guard_select
  on storage.objects
  as restrictive
  for select
  to authenticated
  using (
    bucket_id <> 'post-images'
    or (select public.can_view_social_post_image(name))
  );

create or replace function public.list_reported_images()
returns table (
  item_type text,
  target_id uuid,
  post_id uuid,
  post_title text,
  author_name text,
  content text,
  image_path text,
  moderation_status text,
  reporter_name text,
  reason text,
  details text,
  report_status text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;

  return query
  with image_reports as (
    select distinct on (post.id)
      'post_image'::text as item_type,
      post.id as target_id,
      post.id as post_id,
      post.title as post_title,
      post.author_name as author_name,
      post.excerpt as content,
      image.image_path as image_path,
      image.moderation_status::text as moderation_status,
      coalesce(nullif(btrim(reporter.full_name), ''), 'Community member') as reporter_name,
      report.reason::text as reason,
      report.details as details,
      report.status::text as report_status,
      report.created_at as created_at
    from public.post_reports as report
    join public.posts as post on post.id = report.post_id
    join public.post_images as image on image.post_id = post.id
    join public.profiles as reporter on reporter.id = report.reporter_id
    where image.moderation_status in ('flagged', 'hidden')
    order by post.id, report.created_at desc
  ),
  reported_comment_links as (
    select
      'comment_link'::text as item_type,
      comment.id as target_id,
      post.id as post_id,
      post.title as post_title,
      comment.author_name as author_name,
      comment.body as content,
      null::text as image_path,
      null::text as moderation_status,
      coalesce(nullif(btrim(reporter.full_name), ''), 'Community member') as reporter_name,
      report.reason::text as reason,
      report.details as details,
      report.status::text as report_status,
      report.created_at as created_at
    from public.comment_reports as report
    join public.post_comments as comment on comment.id = report.comment_id
    join public.posts as post on post.id = comment.post_id
    join public.profiles as reporter on reporter.id = report.reporter_id
    where report.status = 'pending'
      and comment.body ~* '(https?://|www[.])'
  )
  select * from image_reports
  union all
  select * from reported_comment_links
  order by created_at desc
  limit 200;
end;
$$;

create or replace function public.resolve_reported_post_image(
  p_post_id uuid,
  p_moderation_status text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_image_path text;
  v_status public.post_image_moderation_status;
begin
  if (select auth.uid()) is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;
  if p_moderation_status not in ('ok', 'flagged', 'hidden') then
    raise exception 'Choose a valid image moderation action' using errcode = '22023';
  end if;

  v_status := p_moderation_status::public.post_image_moderation_status;
  update public.post_images
  set moderation_status = v_status
  where post_id = p_post_id
  returning image_path into v_image_path;

  if not found then
    raise exception 'The reported post image was not found';
  end if;

  insert into public.admin_audit_log (admin_id, action, target_type, target_id, metadata)
  values (
    (select auth.uid()),
    case v_status
      when 'ok' then 'approve_reported_image'
      when 'flagged' then 'blur_reported_image'
      else 'hide_reported_image'
    end,
    'post',
    p_post_id,
    jsonb_build_object('image_path', v_image_path, 'moderation_status', v_status::text)
  );

  return true;
end;
$$;

revoke all on function public.list_reported_images() from public, anon, authenticated;
revoke all on function public.resolve_reported_post_image(uuid, text) from public, anon, authenticated;
grant execute on function public.list_reported_images() to authenticated;
grant execute on function public.resolve_reported_post_image(uuid, text) to authenticated;

notify pgrst, 'reload schema';
commit;

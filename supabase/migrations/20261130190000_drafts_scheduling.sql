begin;

alter table public.posts
  add column if not exists scheduled_at timestamptz;

alter table public.posts
  drop constraint if exists posts_status_check;
alter table public.posts
  add constraint posts_status_check
  check (status in ('published', 'hidden', 'draft', 'scheduled'));

alter table public.posts
  drop constraint if exists posts_scheduled_at_required_check;
alter table public.posts
  add constraint posts_scheduled_at_required_check
  check (status <> 'scheduled' or scheduled_at is not null);

create index if not exists posts_author_status_created_idx
  on public.posts (author_id, status, created_at desc);
create index if not exists posts_scheduled_due_idx
  on public.posts (scheduled_at)
  where status = 'scheduled';

drop policy if exists posts_social_read on public.posts;
create policy posts_social_read
  on public.posts
  for select
  to authenticated
  using (
    deleted_at is null
    and (
      (
        status = 'published'
        and ((select public.is_genz_social_member()) or (select public.is_admin()))
        and (select public.can_view_social_post(posts.id))
      )
      or (
        status in ('draft', 'scheduled')
        and author_id = (select auth.uid())
      )
      or (status = 'hidden' and (select public.is_admin()))
    )
  );

drop policy if exists posts_author_insert on public.posts;
create policy posts_author_insert
  on public.posts
  for insert
  to authenticated
  with check (
    author_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and status in ('published', 'draft', 'scheduled')
    and (status <> 'scheduled' or scheduled_at > pg_catalog.now())
  );

grant insert (scheduled_at) on public.posts to authenticated;
grant update (scheduled_at) on public.posts to authenticated;

create or replace function public.validate_scheduled_social_post()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'scheduled'
    and (new.scheduled_at is null or new.scheduled_at <= pg_catalog.now())
  then
    raise exception 'Choose a future time to schedule this post' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.validate_scheduled_social_post() from public, anon, authenticated;

drop trigger if exists posts_validate_schedule on public.posts;
create trigger posts_validate_schedule
  before insert or update of status, scheduled_at on public.posts
  for each row
  execute function public.validate_scheduled_social_post();

create or replace function public.rate_limit_scheduled_post_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null
    or new.status not in ('published', 'scheduled')
    or (
      old.status is not distinct from new.status
      and old.scheduled_at is not distinct from new.scheduled_at
    )
  then
    return new;
  end if;

  if not public.check_rate_limit('user:' || v_user_id::text || ':posts', 10, 3600) then
    raise exception 'RATE_LIMIT_EXCEEDED' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.rate_limit_scheduled_post_changes() from public, anon, authenticated;

drop trigger if exists posts_scheduled_action_rate_limit on public.posts;
create trigger posts_scheduled_action_rate_limit
  before update of status, scheduled_at on public.posts
  for each row
  execute function public.rate_limit_scheduled_post_changes();

create or replace function public.filter_unpublished_post_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.post_id is not null
    and not exists (
      select 1
      from public.posts as post
      where post.id = new.post_id
        and post.status = 'published'
        and post.deleted_at is null
    )
  then
    return null;
  end if;
  return new;
end;
$$;

revoke all on function public.filter_unpublished_post_notification() from public, anon, authenticated;

drop trigger if exists notifications_filter_unpublished_post on public.notifications;
create trigger notifications_filter_unpublished_post
  before insert on public.notifications
  for each row
  execute function public.filter_unpublished_post_notification();

create or replace function public.notify_post_mentions_on_publish()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status in ('draft', 'scheduled') and new.status = 'published' then
    insert into public.notifications (recipient_id, actor_id, type, post_id)
    select mention.mentioned_user_id, mention.mentioner_id, 'mention', new.id
    from public.mentions as mention
    where mention.post_id = new.id
      and not exists (
        select 1
        from public.notifications as notification
        where notification.recipient_id = mention.mentioned_user_id
          and notification.actor_id = mention.mentioner_id
          and notification.type = 'mention'
          and notification.post_id = new.id
      );
  end if;
  return new;
end;
$$;

revoke all on function public.notify_post_mentions_on_publish() from public, anon, authenticated;

drop trigger if exists posts_notify_mentions_on_publish on public.posts;
create trigger posts_notify_mentions_on_publish
  after update of status on public.posts
  for each row
  execute function public.notify_post_mentions_on_publish();

create extension if not exists pg_cron with schema pg_catalog;

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid from cron.job where jobname = 'publish-scheduled-posts'
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;

  perform cron.schedule(
    'publish-scheduled-posts',
    '* * * * *',
    $job$
      update public.posts
      set status = 'published',
          created_at = pg_catalog.now()
      where status = 'scheduled'
        and scheduled_at <= pg_catalog.now()
        and deleted_at is null;
    $job$
  );
end;
$$;

notify pgrst, 'reload schema';
commit;

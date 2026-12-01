begin;

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  type text not null check (type in ('follow_request', 'follow', 'follow_accepted', 'like', 'comment')),
  post_id uuid references public.posts (id) on delete set null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create index if not exists notifications_recipient_created_idx
  on public.notifications (recipient_id, created_at desc);
create index if not exists notifications_unread_recipient_idx
  on public.notifications (recipient_id)
  where read_at is null;

alter table public.notifications enable row level security;

drop policy if exists notifications_read_own on public.notifications;
create policy notifications_read_own
  on public.notifications
  for select
  to authenticated
  using (recipient_id = (select auth.uid()));

drop policy if exists notifications_update_own on public.notifications;
create policy notifications_update_own
  on public.notifications
  for update
  to authenticated
  using (recipient_id = (select auth.uid()))
  with check (recipient_id = (select auth.uid()));

revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

create or replace function public.create_social_connection_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.notifications (recipient_id, actor_id, type)
    values (
      new.followee_id,
      new.follower_id,
      case when new.status = 'pending' then 'follow_request' else 'follow' end
    );
  elsif tg_op = 'UPDATE' and old.status = 'pending' and new.status = 'accepted' then
    insert into public.notifications (recipient_id, actor_id, type)
    values (new.follower_id, new.followee_id, 'follow_accepted');
  end if;

  return new;
end;
$$;

revoke all on function public.create_social_connection_notification() from public, anon, authenticated;

drop trigger if exists social_connections_create_notification on public.social_connections;
create trigger social_connections_create_notification
  after insert or update of status on public.social_connections
  for each row
  execute function public.create_social_connection_notification();

create or replace function public.create_post_like_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  post_author_id uuid;
begin
  select post.author_id
  into post_author_id
  from public.posts as post
  where post.id = new.post_id;

  if not found then
    raise exception 'The liked post could not be found';
  end if;

  if post_author_id <> new.user_id then
    insert into public.notifications (recipient_id, actor_id, type, post_id)
    values (post_author_id, new.user_id, 'like', new.post_id);
  end if;

  return new;
end;
$$;

revoke all on function public.create_post_like_notification() from public, anon, authenticated;

drop trigger if exists post_likes_create_notification on public.post_likes;
create trigger post_likes_create_notification
  after insert on public.post_likes
  for each row
  execute function public.create_post_like_notification();

create or replace function public.create_post_comment_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  post_author_id uuid;
begin
  select post.author_id
  into post_author_id
  from public.posts as post
  where post.id = new.post_id;

  if not found then
    raise exception 'The replied-to post could not be found';
  end if;

  if post_author_id <> new.user_id then
    insert into public.notifications (recipient_id, actor_id, type, post_id)
    values (post_author_id, new.user_id, 'comment', new.post_id);
  end if;

  return new;
end;
$$;

revoke all on function public.create_post_comment_notification() from public, anon, authenticated;

drop trigger if exists post_comments_create_notification on public.post_comments;
create trigger post_comments_create_notification
  after insert on public.post_comments
  for each row
  execute function public.create_post_comment_notification();

create or replace function public.list_social_notifications()
returns table (
  id uuid,
  type text,
  actor_id uuid,
  actor_name text,
  actor_handle text,
  post_id uuid,
  post_title text,
  created_at timestamptz,
  read_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    notification.id,
    notification.type,
    notification.actor_id,
    coalesce(
      nullif(btrim(actor.full_name), ''),
      nullif(btrim(actor_user.raw_user_meta_data ->> 'display_name'), ''),
      'Community member'
    ),
    actor.username,
    notification.post_id,
    post.title,
    notification.created_at,
    notification.read_at
  from public.notifications as notification
  left join public.profiles as actor on actor.id = notification.actor_id
  left join auth.users as actor_user on actor_user.id = notification.actor_id
  left join public.posts as post on post.id = notification.post_id
  where notification.recipient_id = (select auth.uid())
    and (select auth.uid()) is not null
  order by notification.created_at desc
  limit 50;
$$;

revoke all on function public.list_social_notifications() from public, anon, authenticated;
grant execute on function public.list_social_notifications() to authenticated;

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

  if not publication_covers_all_tables and not exists (
    select 1
    from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'notifications'
  ) then
    execute 'alter publication supabase_realtime add table public.notifications';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;

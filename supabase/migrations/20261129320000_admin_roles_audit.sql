begin;

alter table public.profiles
  add column if not exists is_admin boolean not null default false;

update public.profiles
set is_admin = true
where role in ('admin', 'super_admin')
  and not is_admin;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select profile.is_admin
    from public.profiles as profile
    where profile.id = (select auth.uid())
  ), false);
$$;

revoke all on function public.is_admin() from public, anon, authenticated;
grant execute on function public.is_admin() to authenticated;

revoke select on public.profiles from authenticated;
grant select (
  id,
  role,
  full_name,
  email,
  status,
  avatar_url,
  country_code,
  created_at,
  username,
  bio,
  is_private,
  ai_mate_gender
) on public.profiles to authenticated;

create table if not exists public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references public.profiles(id) on delete restrict,
  action text not null check (length(btrim(action)) between 1 and 80),
  target_type text not null check (target_type in ('post', 'comment', 'message', 'profile')),
  target_id uuid not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists admin_audit_log_created_idx
  on public.admin_audit_log(created_at desc);
create index if not exists admin_audit_log_target_idx
  on public.admin_audit_log(target_type, target_id, created_at desc);

alter table public.admin_audit_log enable row level security;

drop policy if exists admin_audit_log_admin_select on public.admin_audit_log;
create policy admin_audit_log_admin_select
  on public.admin_audit_log
  for select
  to authenticated
  using ((select public.is_admin()));

drop policy if exists admin_audit_log_admin_insert on public.admin_audit_log;
create policy admin_audit_log_admin_insert
  on public.admin_audit_log
  for insert
  to authenticated
  with check (admin_id = (select auth.uid()) and (select public.is_admin()));

revoke all on public.admin_audit_log from public, anon, authenticated;
grant select, insert on public.admin_audit_log to authenticated;

create or replace function public.audit_admin_moderation_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_admin_id uuid := (select auth.uid());
  event_action text;
  event_target_type text;
  event_target_id uuid;
  event_metadata jsonb := '{}'::jsonb;
begin
  if current_admin_id is null or not (select public.is_admin()) then
    return new;
  end if;

  if tg_table_name = 'post_reports'
    and tg_op = 'UPDATE'
    and old.status is distinct from new.status
    and new.status = 'dismissed'
  then
    event_action := 'dismiss_report';
    event_target_type := 'post';
    event_target_id := new.post_id;
    event_metadata := jsonb_build_object(
      'report_id', new.id,
      'reason', new.reason,
      'report_type', 'post'
    );
  elsif tg_table_name = 'comment_reports'
    and tg_op = 'UPDATE'
    and old.status is distinct from new.status
    and new.status = 'dismissed'
  then
    event_action := 'dismiss_report';
    event_target_type := 'comment';
    event_target_id := new.comment_id;
    event_metadata := jsonb_build_object(
      'report_id', new.id,
      'reason', new.reason,
      'report_type', 'comment'
    );
  elsif tg_table_name = 'dm_reports'
    and tg_op = 'UPDATE'
    and old.status is distinct from new.status
    and new.status = 'dismissed'
  then
    event_action := 'dismiss_report';
    event_target_type := 'message';
    event_target_id := new.message_id;
    event_metadata := jsonb_build_object(
      'report_id', new.id,
      'reason', new.reason,
      'report_type', 'message'
    );
  elsif tg_table_name = 'posts'
    and tg_op = 'UPDATE'
    and old.status is distinct from new.status
    and new.status = 'hidden'
  then
    event_action := 'hide_post';
    event_target_type := 'post';
    event_target_id := new.id;
  elsif tg_table_name = 'post_comments'
    and tg_op = 'UPDATE'
    and old.moderator_removed is distinct from new.moderator_removed
    and new.moderator_removed
  then
    event_action := 'hide_comment';
    event_target_type := 'comment';
    event_target_id := new.id;
  elsif tg_table_name = 'direct_messages'
    and tg_op = 'UPDATE'
    and old.moderator_removed is distinct from new.moderator_removed
    and new.moderator_removed
  then
    event_action := 'delete_message';
    event_target_type := 'message';
    event_target_id := new.id;
  elsif tg_table_name = 'user_blocks'
    and tg_op = 'INSERT'
  then
    event_action := 'block_user_by_admin';
    event_target_type := 'profile';
    event_target_id := new.blocked_id;
  end if;

  if event_action is not null then
    insert into public.admin_audit_log (admin_id, action, target_type, target_id, metadata)
    values (current_admin_id, event_action, event_target_type, event_target_id, event_metadata);
  end if;

  return new;
end;
$$;

revoke all on function public.audit_admin_moderation_change() from public, anon, authenticated;

drop trigger if exists post_reports_audit_dismiss on public.post_reports;
create trigger post_reports_audit_dismiss
  after update on public.post_reports
  for each row execute function public.audit_admin_moderation_change();

drop trigger if exists comment_reports_audit_dismiss on public.comment_reports;
create trigger comment_reports_audit_dismiss
  after update on public.comment_reports
  for each row execute function public.audit_admin_moderation_change();

drop trigger if exists dm_reports_audit_dismiss on public.dm_reports;
create trigger dm_reports_audit_dismiss
  after update on public.dm_reports
  for each row execute function public.audit_admin_moderation_change();

drop trigger if exists posts_audit_moderation on public.posts;
create trigger posts_audit_moderation
  after update of status on public.posts
  for each row execute function public.audit_admin_moderation_change();

drop trigger if exists comments_audit_moderation on public.post_comments;
create trigger comments_audit_moderation
  after update of moderator_removed on public.post_comments
  for each row execute function public.audit_admin_moderation_change();

drop trigger if exists direct_messages_audit_moderation on public.direct_messages;
create trigger direct_messages_audit_moderation
  after update of moderator_removed on public.direct_messages
  for each row execute function public.audit_admin_moderation_change();

drop trigger if exists user_blocks_audit_admin_block on public.user_blocks;
create trigger user_blocks_audit_admin_block
  after insert on public.user_blocks
  for each row execute function public.audit_admin_moderation_change();

create or replace function public.list_admin_audit_log()
returns table (
  audit_id uuid,
  created_at timestamptz,
  admin_id uuid,
  admin_name text,
  action text,
  target_type text,
  target_id uuid,
  metadata jsonb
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
  select audit.id,
    audit.created_at,
    audit.admin_id,
    coalesce(nullif(btrim(profile.full_name), ''), 'Administrator'),
    audit.action,
    audit.target_type,
    audit.target_id,
    audit.metadata
  from public.admin_audit_log as audit
  join public.profiles as profile on profile.id = audit.admin_id
  order by audit.created_at desc
  limit 500;
end;
$$;

revoke all on function public.list_admin_audit_log() from public, anon, authenticated;
grant execute on function public.list_admin_audit_log() to authenticated;

notify pgrst, 'reload schema';
commit;

begin;

alter table public.post_comments
  add column if not exists moderator_removed boolean not null default false,
  add column if not exists removed_at timestamptz,
  add column if not exists removed_by uuid references public.profiles(id);

alter table public.direct_messages
  add column if not exists moderator_removed boolean not null default false,
  add column if not exists removed_at timestamptz,
  add column if not exists removed_by uuid references public.profiles(id);

create table if not exists public.comment_reports (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.post_comments(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text not null check (reason in ('spam', 'harassment', 'inappropriate', 'false_information', 'other')),
  details text not null default '' check (length(details) <= 400),
  status text not null default 'pending' check (status in ('pending', 'dismissed', 'actioned')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null,
  constraint comment_reports_one_per_user unique (comment_id, reporter_id)
);

create table if not exists public.dm_reports (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.direct_messages(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text not null check (reason in ('spam', 'harassment', 'inappropriate', 'false_information', 'other')),
  details text not null default '' check (length(details) <= 400),
  status text not null default 'pending' check (status in ('pending', 'dismissed', 'actioned')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null,
  constraint dm_reports_one_per_user unique (message_id, reporter_id)
);

create index if not exists comment_reports_status_created_idx
  on public.comment_reports(status, created_at desc);
create index if not exists dm_reports_status_created_idx
  on public.dm_reports(status, created_at desc);

alter table public.comment_reports enable row level security;
alter table public.dm_reports enable row level security;

drop policy if exists comment_reports_admin_select on public.comment_reports;
create policy comment_reports_admin_select
  on public.comment_reports
  for select
  to authenticated
  using ((select public.is_admin()));

drop policy if exists comment_reports_insert_own on public.comment_reports;
create policy comment_reports_insert_own
  on public.comment_reports
  for insert
  to authenticated
  with check (
    reporter_id = (select auth.uid())
    and status = 'pending'
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
  );

drop policy if exists comment_reports_admin_update on public.comment_reports;
create policy comment_reports_admin_update
  on public.comment_reports
  for update
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists dm_reports_admin_select on public.dm_reports;
create policy dm_reports_admin_select
  on public.dm_reports
  for select
  to authenticated
  using ((select public.is_admin()));

drop policy if exists dm_reports_insert_own on public.dm_reports;
create policy dm_reports_insert_own
  on public.dm_reports
  for insert
  to authenticated
  with check (
    reporter_id = (select auth.uid())
    and status = 'pending'
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
  );

drop policy if exists dm_reports_admin_update on public.dm_reports;
create policy dm_reports_admin_update
  on public.dm_reports
  for update
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

revoke all on public.comment_reports, public.dm_reports from anon, authenticated;
grant select, insert on public.comment_reports to authenticated;
grant select, insert on public.dm_reports to authenticated;

create or replace function public.report_comment(p_comment_id uuid, p_reason text, p_details text default '')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report_id uuid;
  v_comment_author_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in to report a comment' using errcode = '42501';
  end if;
  if p_reason not in ('spam', 'harassment', 'inappropriate', 'false_information', 'other') then
    raise exception 'Choose a valid report reason';
  end if;
  if length(coalesce(p_details, '')) > 400 then
    raise exception 'Details must be 400 characters or fewer';
  end if;
  select user_id into v_comment_author_id
  from public.post_comments
  where id = p_comment_id;
  if not found then
    raise exception 'The comment was not found';
  end if;
  if v_comment_author_id = (select auth.uid()) then
    raise exception 'You cannot report your own comment';
  end if;
  if (select public.is_social_user_blocked(v_comment_author_id)) then
    raise exception 'This comment is unavailable';
  end if;

  insert into public.comment_reports (comment_id, reporter_id, reason, details)
  values (p_comment_id, (select auth.uid()), p_reason, btrim(p_details))
  on conflict (comment_id, reporter_id) do nothing
  returning id into v_report_id;
  if v_report_id is null then
    raise exception 'You have already reported this comment' using errcode = '23505';
  end if;
  return v_report_id;
end;
$$;

create or replace function public.report_direct_message(p_message_id uuid, p_reason text, p_details text default '')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report_id uuid;
  v_sender_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in to report a message' using errcode = '42501';
  end if;
  if p_reason not in ('spam', 'harassment', 'inappropriate', 'false_information', 'other') then
    raise exception 'Choose a valid report reason';
  end if;
  if length(coalesce(p_details, '')) > 400 then
    raise exception 'Details must be 400 characters or fewer';
  end if;
  select sender_id into v_sender_id
  from public.direct_messages
  where id = p_message_id;
  if not found then
    raise exception 'The message was not found';
  end if;
  if v_sender_id = (select auth.uid()) then
    raise exception 'You cannot report your own message';
  end if;
  if not exists (
    select 1
    from public.direct_messages message
    join public.direct_conversations conversation on conversation.id = message.conversation_id
    where message.id = p_message_id
      and (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
  ) then
    raise exception 'This message is unavailable';
  end if;

  insert into public.dm_reports (message_id, reporter_id, reason, details)
  values (p_message_id, (select auth.uid()), p_reason, btrim(p_details))
  on conflict (message_id, reporter_id) do nothing
  returning id into v_report_id;
  if v_report_id is null then
    raise exception 'You have already reported this message' using errcode = '23505';
  end if;
  return v_report_id;
end;
$$;

create or replace function public.list_comment_reports()
returns table (
  report_id uuid,
  comment_id uuid,
  post_id uuid,
  comment_body text,
  comment_author_id uuid,
  comment_author_name text,
  reporter_id uuid,
  reporter_name text,
  reason text,
  details text,
  status text,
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
  select report.id,
    report.comment_id,
    comments.post_id,
    case when comments.moderator_removed then 'removed by moderator' else comments.body end,
    comments.user_id,
    comments.author_name,
    report.reporter_id,
    coalesce(nullif(btrim(reporter.full_name), ''), 'Community member'),
    report.reason,
    report.details,
    report.status,
    report.created_at
  from public.comment_reports report
  join public.post_comments comments on comments.id = report.comment_id
  join public.profiles reporter on reporter.id = report.reporter_id
  order by (report.status = 'pending') desc, report.created_at desc
  limit 100;
end;
$$;

create or replace function public.list_dm_reports()
returns table (
  report_id uuid,
  message_id uuid,
  conversation_id uuid,
  message_body text,
  sender_id uuid,
  sender_name text,
  reporter_id uuid,
  reporter_name text,
  reason text,
  details text,
  status text,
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
  select report.id,
    report.message_id,
    message.conversation_id,
    case when message.moderator_removed then 'removed by moderator' else message.body end,
    message.sender_id,
    coalesce(nullif(btrim(sender.full_name), ''), 'Community member'),
    report.reporter_id,
    coalesce(nullif(btrim(reporter.full_name), ''), 'Community member'),
    report.reason,
    report.details,
    report.status,
    report.created_at
  from public.dm_reports report
  join public.direct_messages message on message.id = report.message_id
  join public.profiles sender on sender.id = message.sender_id
  join public.profiles reporter on reporter.id = report.reporter_id
  order by (report.status = 'pending') desc, report.created_at desc
  limit 100;
end;
$$;

create or replace function public.resolve_comment_report(p_report_id uuid, p_decision text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_comment_id uuid;
  v_status text;
begin
  if (select auth.uid()) is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;
  if p_decision not in ('dismiss', 'hide_comment') then
    raise exception 'Choose a valid moderation action';
  end if;
  select comment_id, status into v_comment_id, v_status
  from public.comment_reports
  where id = p_report_id
  for update;
  if not found then
    raise exception 'The comment report was not found';
  end if;
  if v_status <> 'pending' then
    return false;
  end if;
  if p_decision = 'hide_comment' then
    update public.post_comments
    set moderator_removed = true,
        removed_at = now(),
        removed_by = (select auth.uid()),
        body = '[Comment removed by moderator]'
    where id = v_comment_id;
  end if;
  update public.comment_reports
  set status = case when p_decision = 'hide_comment' then 'actioned' else 'dismissed' end,
      reviewed_at = now(),
      reviewed_by = (select auth.uid())
  where id = p_report_id;
  return true;
end;
$$;

create or replace function public.resolve_dm_report(p_report_id uuid, p_decision text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_message_id uuid;
  v_status text;
begin
  if (select auth.uid()) is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;
  if p_decision not in ('dismiss', 'delete_message') then
    raise exception 'Choose a valid moderation action';
  end if;
  select message_id, status into v_message_id, v_status
  from public.dm_reports
  where id = p_report_id
  for update;
  if not found then
    raise exception 'The DM report was not found';
  end if;
  if v_status <> 'pending' then
    return false;
  end if;
  if p_decision = 'delete_message' then
    update public.direct_messages
    set moderator_removed = true,
        removed_at = now(),
        removed_by = (select auth.uid()),
        body = '[Message removed by moderator]'
    where id = v_message_id;
  end if;
  update public.dm_reports
  set status = case when p_decision = 'delete_message' then 'actioned' else 'dismissed' end,
      reviewed_at = now(),
      reviewed_by = (select auth.uid())
  where id = p_report_id;
  return true;
end;
$$;

revoke all on function public.report_comment(uuid, text, text), public.report_direct_message(uuid, text, text),
  public.list_comment_reports(), public.list_dm_reports(),
  public.resolve_comment_report(uuid, text), public.resolve_dm_report(uuid, text)
  from public, anon, authenticated;
grant execute on function public.report_comment(uuid, text, text) to authenticated;
grant execute on function public.report_direct_message(uuid, text, text) to authenticated;
grant execute on function public.list_comment_reports() to authenticated;
grant execute on function public.list_dm_reports() to authenticated;
grant execute on function public.resolve_comment_report(uuid, text) to authenticated;
grant execute on function public.resolve_dm_report(uuid, text) to authenticated;

create or replace function public.get_social_post_interactions(p_post_ids uuid[])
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
    or not ((select public.is_genz_social_member()) or (select public.is_admin()))
  then
    raise exception 'Social sign-in is required' using errcode = '42501';
  end if;

  return query
  select post.id,
    (select count(*) from public.post_likes likes where likes.post_id = post.id),
    exists (
      select 1 from public.post_likes likes
      where likes.post_id = post.id and likes.user_id = v_user_id
    ),
    (
      select count(*) from public.post_comments comment
      where comment.post_id = post.id
        and comment.approved
        and not comment.moderator_removed
        and not (select public.is_social_user_blocked(comment.user_id))
    ),
    coalesce(
      (
        select jsonb_agg(comment_data.payload order by comment_data.created_at)
        from (
          select comment.created_at,
            jsonb_build_object(
              'id', comment.id,
              'author_name', comment.author_name,
              'body', case
                when comment.moderator_removed then '[Comment removed by moderator]'
                else comment.body
              end,
              'created_at', comment.created_at
            ) payload
          from public.post_comments comment
          where comment.post_id = post.id
            and comment.approved
            and not (select public.is_social_user_blocked(comment.user_id))
          order by comment.created_at desc
          limit 10
        ) comment_data
      ),
      '[]'::jsonb
    )
  from public.posts post
  where post.id = any(coalesce(p_post_ids, '{}'::uuid[]))
    and post.status = 'published'
    and not (select public.is_social_user_blocked(post.author_id));
end;
$$;

revoke all on function public.get_social_post_interactions(uuid[]) from public, anon, authenticated;
grant execute on function public.get_social_post_interactions(uuid[]) to authenticated;

create or replace function public.list_direct_conversations()
returns table (
  conversation_id uuid,
  other_user_id uuid,
  display_name text,
  handle text,
  last_message text,
  last_message_at timestamptz,
  unread_count bigint,
  is_request boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select conversation.id,
    person.id,
    coalesce(nullif(btrim(person.full_name), ''), 'Community member'),
    person.username,
    case
      when latest_message.moderator_removed then '[Message removed by moderator]'
      else latest_message.body
    end,
    coalesce(latest_message.created_at, conversation.created_at),
    (
      select count(*) from public.direct_messages unread
      where unread.conversation_id = conversation.id
        and unread.sender_id <> (select auth.uid())
        and unread.read_at is null
    ),
    exists (
      select 1 from public.user_restricts restriction
      where restriction.restricter_id = (select auth.uid())
        and restriction.restricted_id = person.id
    )
  from public.direct_conversations conversation
  join public.profiles person
    on person.id = case
      when conversation.user_one_id = (select auth.uid()) then conversation.user_two_id
      else conversation.user_one_id
    end
  left join lateral (
    select body, created_at, moderator_removed
    from public.direct_messages
    where conversation_id = conversation.id
    order by created_at desc
    limit 1
  ) latest_message on true
  where (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
    and not (select public.is_social_user_blocked(person.id))
    and (select public.is_genz_social_member())
  order by coalesce(latest_message.created_at, conversation.created_at) desc;
$$;

revoke all on function public.list_direct_conversations() from public, anon, authenticated;
grant execute on function public.list_direct_conversations() to authenticated;

notify pgrst, 'reload schema';
commit;

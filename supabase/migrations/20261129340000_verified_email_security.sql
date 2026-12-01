begin;

create or replace function public.is_verified()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users as auth_user
    where auth_user.id = (select auth.uid())
      and auth_user.email_confirmed_at is not null
  );
$$;

revoke all on function public.is_verified() from public, anon, authenticated;
grant execute on function public.is_verified() to authenticated;

drop policy if exists posts_author_insert on public.posts;
create policy posts_author_insert
  on public.posts
  for insert
  to authenticated
  with check (
    author_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and status = 'published'
  );

drop policy if exists posts_author_update on public.posts;
create policy posts_author_update
  on public.posts
  for update
  to authenticated
  using (
    (author_id = (select auth.uid()) and (select public.is_verified()))
    or (select public.is_admin())
  )
  with check (
    (author_id = (select auth.uid()) and (select public.is_verified()))
    or (select public.is_admin())
  );

drop policy if exists post_comments_insert_own on public.post_comments;
create policy post_comments_insert_own
  on public.post_comments
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and not exists (
      select 1 from public.posts
      where posts.id = post_id
        and (select public.is_social_user_blocked(posts.author_id))
    )
    and exists (
      select 1 from public.posts
      where id = post_id and status = 'published'
    )
  );

drop policy if exists post_images_insert_own on storage.objects;
create policy post_images_insert_own
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'post-images'
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and array_length(storage.foldername(name), 1) = 1
    and split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$'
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
      and (select public.is_verified())
      and (storage.foldername(name))[1] = (select auth.uid())::text
      and array_length(storage.foldername(name), 1) = 1
      and split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$'
    )
  );

drop policy if exists direct_conversations_read_participant on public.direct_conversations;
create policy direct_conversations_read_participant
  on public.direct_conversations
  for select
  to authenticated
  using (
    (select public.is_verified())
    and (user_one_id = (select auth.uid()) or user_two_id = (select auth.uid()))
    and not (select public.is_social_user_blocked(
      case when user_one_id = (select auth.uid()) then user_two_id else user_one_id end
    ))
  );

drop policy if exists direct_messages_read_participant on public.direct_messages;
create policy direct_messages_read_participant
  on public.direct_messages
  for select
  to authenticated
  using (
    (select public.is_verified())
    and exists (
      select 1 from public.direct_conversations as conversation
      where conversation.id = conversation_id
        and (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
        and not (select public.is_social_user_blocked(
          case when conversation.user_one_id = (select auth.uid())
            then conversation.user_two_id else conversation.user_one_id end
        ))
    )
  );

drop policy if exists direct_messages_insert_connected_participant on public.direct_messages;
create policy direct_messages_insert_connected_participant
  on public.direct_messages
  for insert
  to authenticated
  with check (
    sender_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.direct_conversations as conversation
      join public.social_connections as connection
        on connection.status = 'accepted'
       and (
         (connection.follower_id = conversation.user_one_id and connection.followee_id = conversation.user_two_id)
         or (connection.follower_id = conversation.user_two_id and connection.followee_id = conversation.user_one_id)
       )
      where conversation.id = conversation_id
        and (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
        and not (select public.is_social_user_blocked(
          case when conversation.user_one_id = (select auth.uid())
            then conversation.user_two_id else conversation.user_one_id end
        ))
    )
  );

drop policy if exists direct_messages_update_incoming_read_state on public.direct_messages;
create policy direct_messages_update_incoming_read_state
  on public.direct_messages
  for update
  to authenticated
  using (
    sender_id <> (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.direct_conversations as conversation
      where conversation.id = conversation_id
        and (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
    )
  )
  with check (
    sender_id <> (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.direct_conversations as conversation
      where conversation.id = conversation_id
        and (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
    )
  );

create or replace function public.prevent_unverified_direct_conversation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
    or not (select public.is_verified())
    or (select auth.uid()) not in (new.user_one_id, new.user_two_id)
  then
    raise exception 'Confirm your email before using direct messages' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_unverified_direct_conversation() from public, anon, authenticated;

drop trigger if exists direct_conversations_require_verified_email on public.direct_conversations;
create trigger direct_conversations_require_verified_email
  before insert on public.direct_conversations
  for each row execute function public.prevent_unverified_direct_conversation();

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
    and (select public.is_verified())
  order by coalesce(latest_message.created_at, conversation.created_at) desc;
$$;

create or replace function public.mark_direct_conversation_read(target_conversation_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  affected_rows integer;
begin
  if (select auth.uid()) is null
    or not (select public.is_genz_social_member())
    or not (select public.is_verified())
    or not exists (
      select 1
      from public.direct_conversations as conversation
      where conversation.id = target_conversation_id
        and (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
        and not (select public.is_social_user_blocked(
          case when conversation.user_one_id = (select auth.uid())
            then conversation.user_two_id else conversation.user_one_id end
        ))
    )
  then
    raise exception 'Verified community access is required for this conversation' using errcode = '42501';
  end if;

  update public.direct_messages
  set read_at = now()
  where conversation_id = target_conversation_id
    and sender_id <> (select auth.uid())
    and read_at is null;

  get diagnostics affected_rows = row_count;
  return affected_rows;
end;
$$;

create or replace function public.unread_direct_message_count()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)
  from public.direct_messages as message
  join public.direct_conversations as conversation on conversation.id = message.conversation_id
  where message.sender_id <> (select auth.uid())
    and message.read_at is null
    and (
      conversation.user_one_id = (select auth.uid())
      or conversation.user_two_id = (select auth.uid())
    )
    and (select public.is_genz_social_member())
    and (select public.is_verified());
$$;

revoke all on function public.list_direct_conversations() from public, anon, authenticated;
revoke all on function public.mark_direct_conversation_read(uuid) from public, anon, authenticated;
revoke all on function public.unread_direct_message_count() from public, anon, authenticated;
grant execute on function public.list_direct_conversations() to authenticated;
grant execute on function public.mark_direct_conversation_read(uuid) to authenticated;
grant execute on function public.unread_direct_message_count() to authenticated;

create table if not exists public.password_verification_attempts (
  user_id uuid not null references auth.users(id) on delete cascade,
  attempt_id uuid not null,
  attempted_at timestamptz not null default now(),
  primary key (user_id, attempt_id)
);

create index if not exists password_verification_attempts_recent_idx
  on public.password_verification_attempts(user_id, attempted_at desc);

alter table public.password_verification_attempts enable row level security;
revoke all on public.password_verification_attempts from public, anon, authenticated;

create table if not exists public.password_verification_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  alert_window timestamptz not null,
  created_at timestamptz not null default now(),
  email_sent_at timestamptz,
  unique (user_id, alert_window)
);

alter table public.password_verification_alerts enable row level security;
revoke all on public.password_verification_alerts from public, anon, authenticated;

create or replace function public.record_password_verification_attempt(
  p_user_id uuid,
  p_attempt_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
  v_alert_id uuid;
  v_email_sent_at timestamptz;
  v_email text;
  v_alert_window timestamptz :=
    pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'UTC') at time zone 'UTC';
begin
  if p_user_id is null or p_attempt_id is null then
    raise exception 'A user and password-attempt identifier are required' using errcode = '22023';
  end if;

  insert into public.password_verification_attempts (user_id, attempt_id)
  values (p_user_id, p_attempt_id)
  on conflict (user_id, attempt_id) do nothing;

  delete from public.password_verification_attempts
  where user_id = p_user_id
    and attempted_at < pg_catalog.now() - interval '2 days';

  select count(*) into v_count
  from public.password_verification_attempts
  where user_id = p_user_id
    and attempted_at >= pg_catalog.now() - interval '24 hours';

  if v_count < 5 then
    return jsonb_build_object('notify', false, 'attempt_count', v_count);
  end if;

  select auth_user.email into v_email
  from auth.users as auth_user
  where auth_user.id = p_user_id;

  if v_email is null then
    return jsonb_build_object('notify', false, 'attempt_count', v_count);
  end if;

  insert into public.password_verification_alerts (user_id, alert_window)
  values (p_user_id, v_alert_window)
  on conflict (user_id, alert_window) do nothing;

  select alert.id, alert.email_sent_at
  into v_alert_id, v_email_sent_at
  from public.password_verification_alerts as alert
  where alert.user_id = p_user_id
    and alert.alert_window = v_alert_window
  for update;

  return jsonb_build_object(
    'notify', v_email_sent_at is null,
    'alert_id', v_alert_id,
    'email', v_email,
    'attempt_count', v_count
  );
end;
$$;

create or replace function public.mark_password_verification_alert_sent(p_alert_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.password_verification_alerts
  set email_sent_at = pg_catalog.now()
  where id = p_alert_id
    and email_sent_at is null;
$$;

revoke all on function public.record_password_verification_attempt(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.mark_password_verification_alert_sent(uuid)
  from public, anon, authenticated;
grant execute on function public.record_password_verification_attempt(uuid, uuid)
  to service_role;
grant execute on function public.mark_password_verification_alert_sent(uuid)
  to service_role;

create or replace function public.consume_ai_mate_rate_limit()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null or not (select public.is_verified()) then
    return false;
  end if;

  return public.check_rate_limit(
    'user:' || v_user_id::text || ':ai_mates',
    20,
    86400
  );
end;
$$;

revoke all on function public.consume_ai_mate_rate_limit() from public, anon, authenticated;
grant execute on function public.consume_ai_mate_rate_limit() to authenticated;

notify pgrst, 'reload schema';
commit;

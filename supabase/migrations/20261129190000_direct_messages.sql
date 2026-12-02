begin;

alter table public.notifications
  drop constraint if exists notifications_type_check;
alter table public.notifications
  add constraint notifications_type_check
  check (type in ('follow_request', 'follow', 'follow_accepted', 'like', 'comment', 'message'));

create table if not exists public.direct_conversations (
  id uuid primary key default gen_random_uuid(),
  user_one_id uuid not null references public.profiles (id) on delete cascade,
  user_two_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint direct_conversations_distinct_users check (user_one_id < user_two_id),
  constraint direct_conversations_pair_unique unique (user_one_id, user_two_id)
);

create table if not exists public.direct_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.direct_conversations (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create index if not exists direct_messages_conversation_created_idx
  on public.direct_messages (conversation_id, created_at);
create index if not exists direct_messages_unread_idx
  on public.direct_messages (conversation_id, sender_id)
  where read_at is null;

alter table public.direct_conversations enable row level security;
alter table public.direct_messages enable row level security;

drop policy if exists direct_conversations_read_participant on public.direct_conversations;
create policy direct_conversations_read_participant
  on public.direct_conversations
  for select
  to authenticated
  using (
    (user_one_id = (select auth.uid()) or user_two_id = (select auth.uid()))
    and (select public.is_genz_social_member())
  );

drop policy if exists direct_messages_read_participant on public.direct_messages;
create policy direct_messages_read_participant
  on public.direct_messages
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.direct_conversations as conversation
      where conversation.id = conversation_id
        and (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
    )
    and (select public.is_genz_social_member())
  );

drop policy if exists direct_messages_insert_connected_participant on public.direct_messages;
create policy direct_messages_insert_connected_participant
  on public.direct_messages
  for insert
  to authenticated
  with check (
    sender_id = (select auth.uid())
    and (select public.is_genz_social_member())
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
    and exists (
      select 1
      from public.direct_conversations as conversation
      where conversation.id = conversation_id
        and (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
    )
  );

revoke all on public.direct_conversations, public.direct_messages from anon, authenticated;
grant select on public.direct_conversations to authenticated;
grant select on public.direct_messages to authenticated;
grant insert (conversation_id, sender_id, body) on public.direct_messages to authenticated;
grant update (read_at) on public.direct_messages to authenticated;

create or replace function public.create_direct_conversation(target_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  user_one uuid;
  user_two uuid;
  conversation_id uuid;
begin
  if current_user_id is null or not (select public.is_genz_social_member()) then
    raise exception 'A community account is required to send messages';
  end if;
  if target_user_id = current_user_id then
    raise exception 'You cannot message your own account';
  end if;
  if not exists (
    select 1
    from public.profiles
    where id = target_user_id and role = 'genz'
  ) then
    raise exception 'Community member was not found';
  end if;
  if not exists (
    select 1
    from public.social_connections as connection
    where connection.status = 'accepted'
      and (
        (connection.follower_id = current_user_id and connection.followee_id = target_user_id)
        or (connection.follower_id = target_user_id and connection.followee_id = current_user_id)
      )
  ) then
    raise exception 'You can message accepted connections only';
  end if;

  if current_user_id < target_user_id then
    user_one := current_user_id;
    user_two := target_user_id;
  else
    user_one := target_user_id;
    user_two := current_user_id;
  end if;

  insert into public.direct_conversations (user_one_id, user_two_id)
  values (user_one, user_two)
  on conflict (user_one_id, user_two_id) do nothing;

  select conversation.id
  into conversation_id
  from public.direct_conversations as conversation
  where conversation.user_one_id = user_one
    and conversation.user_two_id = user_two;

  if conversation_id is null then
    raise exception 'The conversation could not be created';
  end if;

  return conversation_id;
end;
$$;

drop function if exists public.list_direct_conversations();
create function public.list_direct_conversations()
returns table (
  conversation_id uuid,
  other_user_id uuid,
  display_name text,
  handle text,
  last_message text,
  last_message_at timestamptz,
  unread_count bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    conversation.id,
    person.id,
    coalesce(
      nullif(btrim(person.full_name), ''),
      nullif(btrim(person_user.raw_user_meta_data ->> 'display_name'), ''),
      'Community member'
    ),
    person.username,
    latest_message.body,
    coalesce(latest_message.created_at, conversation.created_at),
    (
      select count(*)
      from public.direct_messages as unread
      where unread.conversation_id = conversation.id
        and unread.sender_id <> (select auth.uid())
        and unread.read_at is null
    )
  from public.direct_conversations as conversation
  join public.profiles as person
    on person.id = case
      when conversation.user_one_id = (select auth.uid()) then conversation.user_two_id
      else conversation.user_one_id
    end
  join auth.users as person_user on person_user.id = person.id
  left join lateral (
    select message.body, message.created_at
    from public.direct_messages as message
    where message.conversation_id = conversation.id
    order by message.created_at desc
    limit 1
  ) as latest_message on true
  where (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
    and (select public.is_genz_social_member())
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
    or not exists (
      select 1
      from public.direct_conversations as conversation
      where conversation.id = target_conversation_id
        and (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
    )
  then
    raise exception 'You cannot access this conversation' using errcode = '42501';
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
    and (select public.is_genz_social_member());
$$;

create or replace function public.create_direct_message_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  recipient_id uuid;
begin
  select case
    when conversation.user_one_id = new.sender_id then conversation.user_two_id
    else conversation.user_one_id
  end
  into recipient_id
  from public.direct_conversations as conversation
  where conversation.id = new.conversation_id;

  if not found then
    raise exception 'The message conversation could not be found';
  end if;

  insert into public.notifications (recipient_id, actor_id, type)
  values (recipient_id, new.sender_id, 'message');

  update public.direct_conversations
  set updated_at = new.created_at
  where id = new.conversation_id;

  return new;
end;
$$;

revoke all on function public.create_direct_conversation(uuid) from public, anon, authenticated;
revoke all on function public.list_direct_conversations() from public, anon, authenticated;
revoke all on function public.mark_direct_conversation_read(uuid) from public, anon, authenticated;
revoke all on function public.unread_direct_message_count() from public, anon, authenticated;
revoke all on function public.create_direct_message_notification() from public, anon, authenticated;

grant execute on function public.create_direct_conversation(uuid) to authenticated;
grant execute on function public.list_direct_conversations() to authenticated;
grant execute on function public.mark_direct_conversation_read(uuid) to authenticated;
grant execute on function public.unread_direct_message_count() to authenticated;

drop trigger if exists direct_messages_create_notification on public.direct_messages;
create trigger direct_messages_create_notification
  after insert on public.direct_messages
  for each row
  execute function public.create_direct_message_notification();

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
      and tablename = 'direct_messages'
  ) then
    execute 'alter publication supabase_realtime add table public.direct_messages';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;

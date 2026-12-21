begin;

drop function if exists public.list_direct_conversations();

create or replace function public.list_direct_conversations()
returns table (
  conversation_id uuid,
  other_user_id uuid,
  display_name text,
  avatar_url text,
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
    person.avatar_url,
    person.username,
    case
      when latest_message.moderator_removed then '[Message removed by moderator]'
      else latest_message.body
    end,
    coalesce(latest_message.created_at, conversation.created_at),
    (
      select count(*)
      from public.direct_messages unread
      where unread.conversation_id = conversation.id
        and unread.sender_id <> (select auth.uid())
        and unread.read_at is null
    ),
    exists (
      select 1
      from public.user_restricts restriction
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

revoke all on function public.list_direct_conversations() from public, anon, authenticated;
grant execute on function public.list_direct_conversations() to authenticated;

commit;

begin;

create table if not exists public.user_blocks (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint user_blocks_distinct check (blocker_id <> blocked_id)
);

create table if not exists public.user_mutes (
  muter_id uuid not null references public.profiles(id) on delete cascade,
  muted_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (muter_id, muted_id),
  constraint user_mutes_distinct check (muter_id <> muted_id)
);

create table if not exists public.user_restricts (
  restricter_id uuid not null references public.profiles(id) on delete cascade,
  restricted_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (restricter_id, restricted_id),
  constraint user_restricts_distinct check (restricter_id <> restricted_id)
);

alter table public.user_blocks enable row level security;
alter table public.user_mutes enable row level security;
alter table public.user_restricts enable row level security;

drop policy if exists user_blocks_owner on public.user_blocks;
create policy user_blocks_owner on public.user_blocks
  for all to authenticated
  using (blocker_id = (select auth.uid()))
  with check (blocker_id = (select auth.uid()));

drop policy if exists user_mutes_owner on public.user_mutes;
create policy user_mutes_owner on public.user_mutes
  for all to authenticated
  using (muter_id = (select auth.uid()))
  with check (muter_id = (select auth.uid()));

drop policy if exists user_restricts_owner on public.user_restricts;
create policy user_restricts_owner on public.user_restricts
  for all to authenticated
  using (restricter_id = (select auth.uid()))
  with check (restricter_id = (select auth.uid()));

revoke all on public.user_blocks, public.user_mutes, public.user_restricts from anon, authenticated;
grant select, insert, delete on public.user_blocks to authenticated;
grant select, insert, delete on public.user_mutes to authenticated;
grant select, insert, delete on public.user_restricts to authenticated;

create or replace function public.is_social_user_blocked(target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_blocks
    where (blocker_id = (select auth.uid()) and blocked_id = target_user_id)
       or (blocker_id = target_user_id and blocked_id = (select auth.uid()))
  );
$$;

revoke all on function public.is_social_user_blocked(uuid) from public, anon, authenticated;
grant execute on function public.is_social_user_blocked(uuid) to authenticated;

create or replace function public.block_social_user(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
begin
  if current_user_id is null or not (select public.is_genz_social_member()) then
    raise exception 'A community account is required';
  end if;
  if target_user_id = current_user_id then
    raise exception 'You cannot block yourself';
  end if;
  if not exists (select 1 from public.profiles where id = target_user_id and role = 'genz') then
    raise exception 'Community member was not found';
  end if;

  insert into public.user_blocks (blocker_id, blocked_id)
  values (current_user_id, target_user_id)
  on conflict do nothing;

  delete from public.social_connections
  where (follower_id = current_user_id and followee_id = target_user_id)
     or (follower_id = target_user_id and followee_id = current_user_id);

  delete from public.user_restricts
  where (restricter_id = current_user_id and restricted_id = target_user_id)
     or (restricter_id = target_user_id and restricted_id = current_user_id);

  return true;
end;
$$;

create or replace function public.unblock_social_user(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.user_blocks
  where blocker_id = (select auth.uid()) and blocked_id = target_user_id;
  return found;
end;
$$;

create or replace function public.mute_social_user(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or target_user_id = (select auth.uid()) then
    raise exception 'This mute is not available';
  end if;
  insert into public.user_mutes (muter_id, muted_id)
  values ((select auth.uid()), target_user_id)
  on conflict do nothing;
  return true;
end;
$$;

create or replace function public.unmute_social_user(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.user_mutes
  where muter_id = (select auth.uid()) and muted_id = target_user_id;
  return found;
end;
$$;

create or replace function public.restrict_social_user(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or target_user_id = (select auth.uid()) then
    raise exception 'This restriction is not available';
  end if;
  insert into public.user_restricts (restricter_id, restricted_id)
  values ((select auth.uid()), target_user_id)
  on conflict do nothing;
  return true;
end;
$$;

create or replace function public.unrestrict_social_user(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.user_restricts
  where restricter_id = (select auth.uid()) and restricted_id = target_user_id;
  return found;
end;
$$;

create or replace function public.list_privacy_users()
returns table (
  category text,
  user_id uuid,
  display_name text,
  handle text
)
language sql
stable
security definer
set search_path = ''
as $$
  select 'blocked', person.id,
    coalesce(nullif(btrim(person.full_name), ''), 'Community member'),
    person.username
  from public.user_blocks row
  join public.profiles person on person.id = row.blocked_id
  where row.blocker_id = (select auth.uid())
  union all
  select 'muted', person.id,
    coalesce(nullif(btrim(person.full_name), ''), 'Community member'),
    person.username
  from public.user_mutes row
  join public.profiles person on person.id = row.muted_id
  where row.muter_id = (select auth.uid())
  union all
  select 'restricted', person.id,
    coalesce(nullif(btrim(person.full_name), ''), 'Community member'),
    person.username
  from public.user_restricts row
  join public.profiles person on person.id = row.restricted_id
  where row.restricter_id = (select auth.uid());
$$;

revoke all on function public.block_social_user(uuid), public.unblock_social_user(uuid),
  public.mute_social_user(uuid), public.unmute_social_user(uuid),
  public.restrict_social_user(uuid), public.unrestrict_social_user(uuid),
  public.list_privacy_users() from public, anon, authenticated;

grant execute on function public.block_social_user(uuid) to authenticated;
grant execute on function public.unblock_social_user(uuid) to authenticated;
grant execute on function public.mute_social_user(uuid) to authenticated;
grant execute on function public.unmute_social_user(uuid) to authenticated;
grant execute on function public.restrict_social_user(uuid) to authenticated;
grant execute on function public.unrestrict_social_user(uuid) to authenticated;
grant execute on function public.list_privacy_users() to authenticated;

alter table public.post_comments
  add column if not exists approved boolean not null default true,
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by uuid references public.profiles(id);

create or replace function public.set_social_comment_author()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_post_author_id uuid;
begin
  select coalesce(
    nullif(btrim(profile.full_name), ''),
    nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
    nullif(btrim(auth_user.raw_user_meta_data ->> 'full_name'), ''),
    'Community member'
  )
  into new.author_name
  from public.profiles as profile
  join auth.users as auth_user on auth_user.id = profile.id
  where profile.id = new.user_id;

  if not found then
    raise exception 'Social profile was not found';
  end if;

  select author_id into v_post_author_id
  from public.posts where id = new.post_id;

  new.approved := not exists (
    select 1
    from public.user_restricts
    where restricter_id = v_post_author_id
      and restricted_id = new.user_id
  );
  if new.approved then
    new.approved_at := now();
  else
    new.approved_at := null;
  end if;
  return new;
end;
$$;

drop policy if exists post_comments_social_read on public.post_comments;
create policy post_comments_social_read
  on public.post_comments
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.posts
      where posts.id = post_comments.post_id
        and posts.status = 'published'
        and not (select public.is_social_user_blocked(posts.author_id))
    )
    and (
      approved
      or user_id = (select auth.uid())
      or exists (
        select 1 from public.posts
        where posts.id = post_comments.post_id
          and posts.author_id = (select auth.uid())
      )
    )
    and not (select public.is_social_user_blocked(post_comments.user_id))
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
  );

drop policy if exists post_comments_insert_own on public.post_comments;
create policy post_comments_insert_own
  on public.post_comments
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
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

grant select (id, post_id, user_id, author_name, body, created_at, approved, approved_at, approved_by) on public.post_comments to authenticated;

create or replace function public.approve_restricted_comment(comment_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_post_author_id uuid;
begin
  select posts.author_id into v_post_author_id
  from public.post_comments comments
  join public.posts posts on posts.id = comments.post_id
  where comments.id = comment_id;

  if v_post_author_id is null or v_post_author_id <> (select auth.uid()) then
    raise exception 'Only the post author can approve this comment' using errcode = '42501';
  end if;

  update public.post_comments
  set approved = true, approved_at = now(), approved_by = (select auth.uid())
  where id = comment_id;
  return found;
end;
$$;

revoke all on function public.approve_restricted_comment(uuid) from public, anon, authenticated;
grant execute on function public.approve_restricted_comment(uuid) to authenticated;

create or replace function public.list_pending_restricted_comments()
returns table (
  comment_id uuid,
  post_id uuid,
  author_id uuid,
  author_name text,
  body text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select comments.id,
    comments.post_id,
    comments.user_id,
    comments.author_name,
    comments.body,
    comments.created_at
  from public.post_comments comments
  join public.posts posts on posts.id = comments.post_id
  where posts.author_id = (select auth.uid())
    and comments.approved = false
  order by comments.created_at desc
  limit 50;
$$;

revoke all on function public.list_pending_restricted_comments() from public, anon, authenticated;
grant execute on function public.list_pending_restricted_comments() to authenticated;

drop policy if exists posts_social_read on public.posts;
create policy posts_social_read
  on public.posts
  for select
  to authenticated
  using (
    (
      status = 'published'
      and (
        (select public.is_genz_social_member())
        or (select public.is_admin())
      )
      and not (select public.is_social_user_blocked(posts.author_id))
    )
    or (select public.is_admin())
  );

create or replace function public.follow_social_user(target_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  follow_status text;
  target_is_private boolean := false;
begin
  if (select auth.uid()) is null or not (select public.is_genz_social_member()) then
    raise exception 'A community account is required to follow members';
  end if;
  if (select public.is_social_user_blocked(target_user_id)) then
    raise exception 'This connection is unavailable' using errcode = '42501';
  end if;
  if target_user_id = (select auth.uid()) then
    raise exception 'You cannot follow your own account';
  end if;
  if not exists (select 1 from public.profiles where id = target_user_id and role = 'genz') then
    raise exception 'Community member was not found';
  end if;
  select profile.is_private into target_is_private
  from public.profiles profile where profile.id = target_user_id;
  follow_status := case when target_is_private then 'pending' else 'accepted' end;
  insert into public.social_connections (follower_id, followee_id, status)
  values ((select auth.uid()), target_user_id, follow_status)
  on conflict (follower_id, followee_id)
  do update set status = case
      when public.social_connections.status = 'accepted' then 'accepted'
      else excluded.status
    end,
    updated_at = now();
  select connection.status into follow_status
  from public.social_connections connection
  where connection.follower_id = (select auth.uid())
    and connection.followee_id = target_user_id;
  return follow_status;
end;
$$;

create or replace function public.can_view_social_profile(target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles profile
    where profile.id = target_user_id
      and not (select public.is_social_user_blocked(profile.id))
      and (
        not profile.is_private
        or profile.id = (select auth.uid())
        or (select public.is_admin())
        or exists (
          select 1 from public.social_connections connection
          where connection.status = 'accepted'
            and (
              (connection.follower_id = (select auth.uid()) and connection.followee_id = profile.id)
              or (connection.follower_id = profile.id and connection.followee_id = (select auth.uid()))
            )
        )
      )
  );
$$;

create or replace function public.get_social_profile(target_user_id uuid)
returns table (
  user_id uuid,
  display_name text,
  handle text,
  bio text,
  avatar_url text,
  is_private boolean,
  can_view_posts boolean,
  request_status text,
  direction text
)
language sql
stable
security definer
set search_path = ''
as $$
  select profile.id,
    coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
    profile.username,
    case when (select public.can_view_social_profile(profile.id)) then profile.bio else '' end,
    profile.avatar_url,
    profile.is_private,
    (select public.can_view_social_profile(profile.id)),
    relation.status,
    relation.direction
  from public.profiles profile
  left join lateral (
    select connection.status,
      case when connection.follower_id = (select auth.uid()) then 'outgoing' else 'incoming' end direction
    from public.social_connections connection
    where (connection.follower_id = (select auth.uid()) and connection.followee_id = profile.id)
       or (connection.follower_id = profile.id and connection.followee_id = (select auth.uid()))
    limit 1
  ) relation on true
  where profile.id = target_user_id
    and profile.role = 'genz'
    and not (select public.is_social_user_blocked(profile.id))
    and (select auth.uid()) is not null
    and ((select public.is_genz_social_member()) or (select public.is_admin()));
$$;

create or replace function public.search_social_profiles(search_text text)
returns table (
  user_id uuid,
  display_name text,
  handle text,
  bio text,
  avatar_url text,
  is_private boolean,
  request_status text,
  direction text
)
language sql
stable
security definer
set search_path = ''
as $$
  select profile.id,
    coalesce(nullif(btrim(profile.full_name), ''), 'Community member'),
    profile.username,
    case when not profile.is_private or relation.status = 'accepted' then profile.bio else '' end,
    profile.avatar_url,
    profile.is_private,
    relation.status,
    relation.direction
  from public.profiles profile
  join auth.users person_user on person_user.id = profile.id
  left join lateral (
    select connection.status,
      case when connection.follower_id = (select auth.uid()) then 'outgoing' else 'incoming' end direction
    from public.social_connections connection
    where (connection.follower_id = (select auth.uid()) and connection.followee_id = profile.id)
       or (connection.follower_id = profile.id and connection.followee_id = (select auth.uid()))
    limit 1
  ) relation on true
  where profile.role = 'genz'
    and profile.id <> (select auth.uid())
    and not (select public.is_social_user_blocked(profile.id))
    and (select public.is_genz_social_member())
    and length(btrim(coalesce(search_text, ''))) between 2 and 80
    and (
      strpos(lower(coalesce(profile.full_name, '')), lower(btrim(search_text))) > 0
      or strpos(lower(coalesce(person_user.raw_user_meta_data ->> 'display_name', '')), lower(btrim(search_text))) > 0
      or strpos(lower(coalesce(profile.username, '')), lower(btrim(search_text))) > 0
    )
  limit 20;
$$;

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
  if (select public.is_social_user_blocked(target_user_id)) then
    raise exception 'This conversation is unavailable' using errcode = '42501';
  end if;
  if current_user_id is null or not (select public.is_genz_social_member()) then
    raise exception 'A community account is required';
  end if;
  if target_user_id = current_user_id then
    raise exception 'You cannot message your own account';
  end if;
  if not exists (
    select 1 from public.social_connections
    where status = 'accepted'
      and (
        (follower_id = current_user_id and followee_id = target_user_id)
        or (follower_id = target_user_id and followee_id = current_user_id)
      )
  ) then
    raise exception 'You can message accepted connections only';
  end if;
  if current_user_id < target_user_id then
    user_one := current_user_id; user_two := target_user_id;
  else
    user_one := target_user_id; user_two := current_user_id;
  end if;
  insert into public.direct_conversations (user_one_id, user_two_id)
  values (user_one, user_two)
  on conflict (user_one_id, user_two_id) do nothing;
  select id into conversation_id from public.direct_conversations
  where user_one_id = user_one and user_two_id = user_two;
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
    latest_message.body,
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
    select body, created_at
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

drop policy if exists direct_conversations_read_participant on public.direct_conversations;
create policy direct_conversations_read_participant
  on public.direct_conversations
  for select
  to authenticated
  using (
    (user_one_id = (select auth.uid()) or user_two_id = (select auth.uid()))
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
    exists (
      select 1 from public.direct_conversations conversation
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
    and exists (
      select 1
      from public.direct_conversations conversation
      join public.social_connections connection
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

revoke all on function public.create_direct_conversation(uuid), public.list_direct_conversations(),
  public.can_view_social_profile(uuid), public.get_social_profile(uuid),
  public.search_social_profiles(text), public.follow_social_user(uuid)
  from public, anon, authenticated;

grant execute on function public.create_direct_conversation(uuid) to authenticated;
grant execute on function public.list_direct_conversations() to authenticated;
grant execute on function public.can_view_social_profile(uuid) to authenticated;
grant execute on function public.get_social_profile(uuid) to authenticated;
grant execute on function public.search_social_profiles(text) to authenticated;
grant execute on function public.follow_social_user(uuid) to authenticated;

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
  if cardinality(coalesce(p_post_ids, '{}'::uuid[])) > 20 then
    raise exception 'A maximum of 20 posts can be requested';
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
              'body', comment.body,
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

notify pgrst, 'reload schema';
commit;

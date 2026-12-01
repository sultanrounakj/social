begin;

create or replace function public.is_public_profile(target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles as profile
    where profile.id = target_user_id
      and profile.role = 'genz'
      and not profile.is_private
      and not (select public.is_social_user_blocked(profile.id))
  );
$$;

revoke all on function public.is_public_profile(uuid) from public, anon, authenticated;
grant execute on function public.is_public_profile(uuid) to authenticated;

create or replace function public.can_view_social_profile(target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles as profile
    where profile.id = target_user_id
      and profile.role = 'genz'
      and not (select public.is_social_user_blocked(profile.id))
      and (
        (select public.is_public_profile(profile.id))
        or profile.id = (select auth.uid())
        or (select public.is_admin())
        or exists (
          select 1
          from public.social_connections as connection
          where connection.status = 'accepted'
            and (
              (connection.follower_id = (select auth.uid()) and connection.followee_id = profile.id)
              or (connection.follower_id = profile.id and connection.followee_id = (select auth.uid()))
            )
        )
      )
  );
$$;

revoke all on function public.can_view_social_profile(uuid) from public, anon, authenticated;
grant execute on function public.can_view_social_profile(uuid) to authenticated;

create or replace function public.can_view_social_post(target_post_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.posts as post
    where post.id = target_post_id
      and post.status = 'published'
      and (select public.can_view_social_profile(post.author_id))
  );
$$;

revoke all on function public.can_view_social_post(uuid) from public, anon, authenticated;
grant execute on function public.can_view_social_post(uuid) to authenticated;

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
    where post.image_path = target_image_path
      and (select public.can_view_social_post(post.id))
  );
$$;

revoke all on function public.can_view_social_post_image(text) from public, anon, authenticated;
grant execute on function public.can_view_social_post_image(text) to authenticated;

create or replace function public.can_access_social_conversation(target_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.direct_conversations as conversation
      where conversation.id = target_conversation_id
        and (
          conversation.user_one_id = (select auth.uid())
          or conversation.user_two_id = (select auth.uid())
        )
        and not (select public.is_social_user_blocked(
          case
            when conversation.user_one_id = (select auth.uid()) then conversation.user_two_id
            else conversation.user_one_id
          end
        ))
    );
$$;

revoke all on function public.can_access_social_conversation(uuid) from public, anon, authenticated;
grant execute on function public.can_access_social_conversation(uuid) to authenticated;

create or replace function public.can_send_social_message(target_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select public.is_genz_social_member())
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
      where conversation.id = target_conversation_id
        and (
          conversation.user_one_id = (select auth.uid())
          or conversation.user_two_id = (select auth.uid())
        )
        and not (select public.is_social_user_blocked(
          case
            when conversation.user_one_id = (select auth.uid()) then conversation.user_two_id
            else conversation.user_one_id
          end
        ))
    );
$$;

revoke all on function public.can_send_social_message(uuid) from public, anon, authenticated;
grant execute on function public.can_send_social_message(uuid) to authenticated;

create or replace function public.can_report_social_comment(target_comment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and exists (
      select 1
      from public.post_comments as comment
      join public.posts as post on post.id = comment.post_id
      where comment.id = target_comment_id
        and comment.user_id <> (select auth.uid())
        and not comment.moderator_removed
        and (comment.approved or post.author_id = (select auth.uid()))
        and not (select public.is_social_user_blocked(comment.user_id))
        and (select public.can_view_social_post(post.id))
    );
$$;

revoke all on function public.can_report_social_comment(uuid) from public, anon, authenticated;
grant execute on function public.can_report_social_comment(uuid) to authenticated;

create or replace function public.can_report_social_message(target_message_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.direct_messages as message
    where message.id = target_message_id
      and message.sender_id <> (select auth.uid())
      and not message.moderator_removed
      and (select public.can_access_social_conversation(message.conversation_id))
  );
$$;

revoke all on function public.can_report_social_message(uuid) from public, anon, authenticated;
grant execute on function public.can_report_social_message(uuid) to authenticated;

drop policy if exists posts_social_read on public.posts;
create policy posts_social_read
  on public.posts
  for select
  to authenticated
  using (
    (
      status = 'published'
      and ((select public.is_genz_social_member()) or (select public.is_admin()))
      and (select public.can_view_social_post(posts.id))
    )
    or (select public.is_admin())
  );

drop policy if exists post_likes_insert_own on public.post_likes;
create policy post_likes_insert_own
  on public.post_likes
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (
      ((select public.is_genz_social_member()) and (select public.is_verified()))
      or (select public.is_admin())
    )
    and (select public.can_view_social_post(post_likes.post_id))
  );

drop policy if exists post_comments_social_read on public.post_comments;
create policy post_comments_social_read
  on public.post_comments
  for select
  to authenticated
  using (
    (select public.can_view_social_post(post_comments.post_id))
    and not (select public.is_social_user_blocked(post_comments.user_id))
    and (
      post_comments.approved
      or post_comments.user_id = (select auth.uid())
      or exists (
        select 1
        from public.posts as post
        where post.id = post_comments.post_id
          and post.author_id = (select auth.uid())
      )
    )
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
    and (select public.is_verified())
    and (select public.can_view_social_post(post_comments.post_id))
  );

drop policy if exists saved_posts_insert_visible_post on public.saved_posts;
create policy saved_posts_insert_visible_post
  on public.saved_posts
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and (select public.can_view_social_post(saved_posts.post_id))
  );

drop policy if exists post_reports_read_own_or_admin on public.post_reports;
drop policy if exists post_reports_read_admin on public.post_reports;
create policy post_reports_read_admin
  on public.post_reports
  for select
  to authenticated
  using ((select public.is_admin()));

drop policy if exists post_reports_insert_visible_post on public.post_reports;
create policy post_reports_insert_visible_post
  on public.post_reports
  for insert
  to authenticated
  with check (
    reporter_id = (select auth.uid())
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and status = 'open'
    and exists (
      select 1
      from public.posts as post
      where post.id = post_reports.post_id
        and post.author_id <> (select auth.uid())
    )
    and (select public.can_view_social_post(post_reports.post_id))
  );

drop policy if exists comment_reports_insert_own on public.comment_reports;
create policy comment_reports_insert_own
  on public.comment_reports
  for insert
  to authenticated
  with check (
    reporter_id = (select auth.uid())
    and status = 'pending'
    and (select public.can_report_social_comment(comment_reports.comment_id))
  );

drop policy if exists dm_reports_insert_own on public.dm_reports;
create policy dm_reports_insert_own
  on public.dm_reports
  for insert
  to authenticated
  with check (
    reporter_id = (select auth.uid())
    and status = 'pending'
    and (select public.can_report_social_message(dm_reports.message_id))
  );

create or replace function public.report_comment(p_comment_id uuid, p_reason text, p_details text default '')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report_id uuid;
begin
  if p_reason not in ('spam', 'harassment', 'inappropriate', 'false_information', 'other') then
    raise exception 'Choose a valid report reason';
  end if;
  if length(coalesce(p_details, '')) > 400 then
    raise exception 'Details must be 400 characters or fewer';
  end if;
  if not (select public.can_report_social_comment(p_comment_id)) then
    raise exception 'This comment is unavailable' using errcode = '42501';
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
begin
  if p_reason not in ('spam', 'harassment', 'inappropriate', 'false_information', 'other') then
    raise exception 'Choose a valid report reason';
  end if;
  if length(coalesce(p_details, '')) > 400 then
    raise exception 'Details must be 400 characters or fewer';
  end if;
  if not (select public.can_report_social_message(p_message_id)) then
    raise exception 'This message is unavailable' using errcode = '42501';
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

drop policy if exists social_connections_read_participant on public.social_connections;
create policy social_connections_read_participant
  on public.social_connections
  for select
  to authenticated
  using (
    (follower_id = (select auth.uid()) or followee_id = (select auth.uid()))
    and (select public.is_genz_social_member())
    and not (select public.is_social_user_blocked(
      case
        when follower_id = (select auth.uid()) then followee_id
        else follower_id
      end
    ))
  );

revoke all on public.social_connections from public, anon, authenticated;
grant select on public.social_connections to authenticated;

create or replace function public.follow_social_user(target_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  follow_status text;
  target_is_private boolean;
begin
  if (select auth.uid()) is null
    or not (select public.is_genz_social_member())
    or not (select public.is_verified())
  then
    raise exception 'A verified community account is required to follow members' using errcode = '42501';
  end if;
  if (select public.is_social_user_blocked(target_user_id)) then
    raise exception 'This connection is unavailable' using errcode = '42501';
  end if;
  if target_user_id = (select auth.uid()) then
    raise exception 'You cannot follow your own account';
  end if;
  if not exists (
    select 1
    from public.profiles
    where id = target_user_id
      and role = 'genz'
  ) then
    raise exception 'Community member was not found';
  end if;

  target_is_private := not (select public.is_public_profile(target_user_id));
  follow_status := case when target_is_private then 'pending' else 'accepted' end;

  insert into public.social_connections (follower_id, followee_id, status)
  values ((select auth.uid()), target_user_id, follow_status)
  on conflict (follower_id, followee_id)
  do update set
    status = case
      when public.social_connections.status = 'accepted' then 'accepted'
      else excluded.status
    end,
    updated_at = now();

  select connection.status
  into follow_status
  from public.social_connections as connection
  where connection.follower_id = (select auth.uid())
    and connection.followee_id = target_user_id;
  return follow_status;
end;
$$;

create or replace function public.respond_social_follow_request(requester_id uuid, accept_request boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not (select public.is_genz_social_member()) then
    raise exception 'A community account is required to manage requests' using errcode = '42501';
  end if;
  if requester_id is null or requester_id = (select auth.uid()) then
    raise exception 'This follow request is unavailable';
  end if;
  if (select public.is_social_user_blocked(requester_id)) then
    raise exception 'This follow request is unavailable' using errcode = '42501';
  end if;
  if accept_request and not (select public.is_verified()) then
    raise exception 'Confirm your email before accepting follow requests' using errcode = '42501';
  end if;

  if accept_request then
    update public.social_connections
    set status = 'accepted',
        updated_at = now()
    where follower_id = requester_id
      and followee_id = (select auth.uid())
      and status = 'pending';
    return found;
  end if;

  delete from public.social_connections
  where follower_id = requester_id
    and followee_id = (select auth.uid())
    and status = 'pending';
  return found;
end;
$$;

create or replace function public.list_social_connections()
returns table (
  connection_id uuid,
  person_id uuid,
  direction text,
  status text,
  display_name text,
  handle text,
  avatar_url text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    connection.id,
    person.id,
    case when connection.follower_id = (select auth.uid()) then 'outgoing' else 'incoming' end,
    connection.status,
    coalesce(
      nullif(btrim(person.full_name), ''),
      nullif(btrim(person_user.raw_user_meta_data ->> 'display_name'), ''),
      'Community member'
    ),
    person.username,
    person.avatar_url
  from public.social_connections as connection
  join public.profiles as person
    on person.id = case
      when connection.follower_id = (select auth.uid()) then connection.followee_id
      else connection.follower_id
    end
  join auth.users as person_user on person_user.id = person.id
  where (connection.follower_id = (select auth.uid()) or connection.followee_id = (select auth.uid()))
    and person.role = 'genz'
    and not (select public.is_social_user_blocked(person.id))
    and (select public.is_genz_social_member());
$$;

create or replace function public.approve_restricted_comment(comment_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_post_author_id uuid;
  v_commenter_id uuid;
begin
  if (select auth.uid()) is null
    or not (select public.is_genz_social_member())
    or not (select public.is_verified())
  then
    raise exception 'A verified community account is required to approve comments' using errcode = '42501';
  end if;

  select post.author_id, comment.user_id
  into v_post_author_id, v_commenter_id
  from public.post_comments as comment
  join public.posts as post on post.id = comment.post_id
  where comment.id = comment_id
    and not comment.moderator_removed;

  if v_post_author_id is null
    or v_post_author_id <> (select auth.uid())
    or (select public.is_social_user_blocked(v_commenter_id))
  then
    raise exception 'Only the post author can approve this available comment' using errcode = '42501';
  end if;

  update public.post_comments
  set approved = true,
      approved_at = now(),
      approved_by = (select auth.uid())
  where id = comment_id
    and not approved;
  return found;
end;
$$;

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
  select comment.id,
    comment.post_id,
    comment.user_id,
    comment.author_name,
    comment.body,
    comment.created_at
  from public.post_comments as comment
  join public.posts as post on post.id = comment.post_id
  where post.author_id = (select auth.uid())
    and comment.approved = false
    and not comment.moderator_removed
    and not (select public.is_social_user_blocked(comment.user_id))
  order by comment.created_at desc
  limit 50;
$$;

drop policy if exists direct_conversations_read_participant on public.direct_conversations;
create policy direct_conversations_read_participant
  on public.direct_conversations
  for select
  to authenticated
  using ((select public.can_access_social_conversation(direct_conversations.id)));

drop policy if exists direct_messages_read_participant on public.direct_messages;
create policy direct_messages_read_participant
  on public.direct_messages
  for select
  to authenticated
  using ((select public.can_access_social_conversation(direct_messages.conversation_id)));

drop policy if exists direct_messages_insert_connected_participant on public.direct_messages;
create policy direct_messages_insert_connected_participant
  on public.direct_messages
  for insert
  to authenticated
  with check (
    sender_id = (select auth.uid())
    and (select public.can_send_social_message(direct_messages.conversation_id))
  );

drop policy if exists direct_messages_update_incoming_read_state on public.direct_messages;
create policy direct_messages_update_incoming_read_state
  on public.direct_messages
  for update
  to authenticated
  using (
    sender_id <> (select auth.uid())
    and (select public.can_access_social_conversation(direct_messages.conversation_id))
  )
  with check (
    sender_id <> (select auth.uid())
    and (select public.can_access_social_conversation(direct_messages.conversation_id))
  );

drop policy if exists notifications_read_own on public.notifications;
create policy notifications_read_own
  on public.notifications
  for select
  to authenticated
  using (
    recipient_id = (select auth.uid())
    and (actor_id is null or not (select public.is_social_user_blocked(notifications.actor_id)))
    and (post_id is null or (select public.can_view_social_post(notifications.post_id)))
  );

drop policy if exists notifications_update_own on public.notifications;
create policy notifications_update_own
  on public.notifications
  for update
  to authenticated
  using (
    recipient_id = (select auth.uid())
    and (actor_id is null or not (select public.is_social_user_blocked(notifications.actor_id)))
    and (post_id is null or (select public.can_view_social_post(notifications.post_id)))
  )
  with check (
    recipient_id = (select auth.uid())
    and (actor_id is null or not (select public.is_social_user_blocked(notifications.actor_id)))
    and (post_id is null or (select public.can_view_social_post(notifications.post_id)))
  );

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
    and (notification.actor_id is null or not (select public.is_social_user_blocked(notification.actor_id)))
    and (notification.post_id is null or (select public.can_view_social_post(notification.post_id)))
  order by notification.created_at desc
  limit 50;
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
  join public.direct_conversations as conversation
    on conversation.id = message.conversation_id
  where message.sender_id <> (select auth.uid())
    and message.read_at is null
    and (
      conversation.user_one_id = (select auth.uid())
      or conversation.user_two_id = (select auth.uid())
    )
    and not (select public.is_social_user_blocked(
      case
        when conversation.user_one_id = (select auth.uid()) then conversation.user_two_id
        else conversation.user_one_id
      end
    ))
    and (select public.is_genz_social_member())
    and (select public.is_verified());
$$;

drop policy if exists post_images_read_visible_post on storage.objects;
create policy post_images_read_visible_post
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'post-images'
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and (select public.can_view_social_post_image(storage.objects.name))
  );

drop policy if exists post_images_guard_select on storage.objects;
create policy post_images_guard_select
  on storage.objects
  as restrictive
  for select
  to authenticated
  using (
    bucket_id <> 'post-images'
    or (
      ((select public.is_genz_social_member()) or (select public.is_admin()))
      and (select public.can_view_social_post_image(storage.objects.name))
    )
  );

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
    (select count(*) from public.post_likes as likes where likes.post_id = post.id),
    exists (
      select 1
      from public.post_likes as likes
      where likes.post_id = post.id
        and likes.user_id = v_user_id
    ),
    (
      select count(*)
      from public.post_comments as comment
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
            ) as payload
          from public.post_comments as comment
          where comment.post_id = post.id
            and comment.approved
            and not (select public.is_social_user_blocked(comment.user_id))
          order by comment.created_at desc
          limit 10
        ) as comment_data
      ),
      '[]'::jsonb
    )
  from public.posts as post
  where post.id = any(coalesce(p_post_ids, '{}'::uuid[]))
    and (select public.can_view_social_post(post.id));
end;
$$;

revoke all on function public.report_comment(uuid, text, text),
  public.report_direct_message(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.report_comment(uuid, text, text) to authenticated;
grant execute on function public.report_direct_message(uuid, text, text) to authenticated;

revoke all on function public.list_social_notifications() from public, anon, authenticated;
grant execute on function public.list_social_notifications() to authenticated;

revoke all on function public.get_social_post_interactions(uuid[]) from public, anon, authenticated;
grant execute on function public.get_social_post_interactions(uuid[]) to authenticated;

revoke all on function public.follow_social_user(uuid),
  public.respond_social_follow_request(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.follow_social_user(uuid) to authenticated;
grant execute on function public.respond_social_follow_request(uuid, boolean) to authenticated;
revoke all on function public.list_social_connections(),
  public.approve_restricted_comment(uuid),
  public.list_pending_restricted_comments(),
  public.unread_direct_message_count()
  from public, anon, authenticated;
grant execute on function public.list_social_connections() to authenticated;
grant execute on function public.approve_restricted_comment(uuid) to authenticated;
grant execute on function public.list_pending_restricted_comments() to authenticated;
grant execute on function public.unread_direct_message_count() to authenticated;

drop policy if exists user_blocks_owner on public.user_blocks;
create policy user_blocks_owner
  on public.user_blocks
  for select
  to authenticated
  using (blocker_id = (select auth.uid()));

drop policy if exists user_mutes_owner on public.user_mutes;
create policy user_mutes_owner
  on public.user_mutes
  for select
  to authenticated
  using (muter_id = (select auth.uid()));

drop policy if exists user_restricts_owner on public.user_restricts;
create policy user_restricts_owner
  on public.user_restricts
  for select
  to authenticated
  using (restricter_id = (select auth.uid()));

revoke all on public.user_blocks, public.user_mutes, public.user_restricts
  from public, anon, authenticated;
grant select on public.user_blocks, public.user_mutes, public.user_restricts to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'post-images',
  'post-images',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

notify pgrst, 'reload schema';
commit;

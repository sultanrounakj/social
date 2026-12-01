begin;

alter table public.profiles
  add column if not exists deleted_at timestamptz;

alter table public.posts
  add column if not exists deleted_at timestamptz;

alter table public.posts
  drop constraint if exists posts_author_id_fkey;
alter table public.posts
  alter column author_id drop not null;
alter table public.posts
  add constraint posts_author_id_fkey
  foreign key (author_id) references public.profiles (id) on delete set null;

alter table public.post_comments
  drop constraint if exists post_comments_user_id_fkey;
alter table public.post_comments
  alter column user_id drop not null;
alter table public.post_comments
  add constraint post_comments_user_id_fkey
  foreign key (user_id) references public.profiles (id) on delete set null;

alter table public.direct_conversations
  drop constraint if exists direct_conversations_user_one_id_fkey;
alter table public.direct_conversations
  drop constraint if exists direct_conversations_user_two_id_fkey;
alter table public.direct_conversations
  alter column user_one_id drop not null,
  alter column user_two_id drop not null;
alter table public.direct_conversations
  add constraint direct_conversations_user_one_id_fkey
    foreign key (user_one_id) references public.profiles (id) on delete set null,
  add constraint direct_conversations_user_two_id_fkey
    foreign key (user_two_id) references public.profiles (id) on delete set null;

insert into storage.buckets (id, name, public, allowed_mime_types)
values ('user-data-exports', 'user-data-exports', false, array['application/json'])
on conflict (id) do update
set name = excluded.name,
    public = false,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists user_data_exports_deny_anon on storage.objects;
create policy user_data_exports_deny_anon
  on storage.objects
  as restrictive
  for all
  to anon
  using (bucket_id <> 'user-data-exports')
  with check (bucket_id <> 'user-data-exports');

drop policy if exists user_data_exports_deny_authenticated on storage.objects;
create policy user_data_exports_deny_authenticated
  on storage.objects
  as restrictive
  for all
  to authenticated
  using (bucket_id <> 'user-data-exports')
  with check (bucket_id <> 'user-data-exports');

create or replace function public.is_genz_social_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'genz'
      and deleted_at is null
  );
$$;

revoke all on function public.is_genz_social_member() from public, anon, authenticated;
grant execute on function public.is_genz_social_member() to authenticated;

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
      and profile.deleted_at is null
  ), false);
$$;

revoke all on function public.is_admin() from public, anon, authenticated;
grant execute on function public.is_admin() to authenticated;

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
      and profile.deleted_at is null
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
      and profile.deleted_at is null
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
      and post.deleted_at is null
      and (select public.can_view_social_profile(post.author_id))
  );
$$;

revoke all on function public.can_view_social_post(uuid) from public, anon, authenticated;
grant execute on function public.can_view_social_post(uuid) to authenticated;

create or replace function public.set_social_post_author()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_author_name text;
  v_author_avatar_url text;
begin
  if new.author_id is null then
    return new;
  end if;

  select
    coalesce(
      nullif(btrim(profile.full_name), ''),
      nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(auth_user.raw_user_meta_data ->> 'full_name'), ''),
      'Community member'
    ),
    profile.avatar_url
  into v_author_name, v_author_avatar_url
  from public.profiles as profile
  join auth.users as auth_user on auth_user.id = profile.id
  where profile.id = new.author_id;

  if not found then
    raise exception 'Social profile was not found';
  end if;

  new.author_name := v_author_name;
  new.author_avatar_url := v_author_avatar_url;
  return new;
end;
$$;

revoke all on function public.set_social_post_author() from public, anon, authenticated;

drop policy if exists profiles_read_own_or_admin on public.profiles;
create policy profiles_read_own_or_admin
  on public.profiles
  for select
  to authenticated
  using (
    id = (select auth.uid())
    or ((select public.is_admin()) and deleted_at is null)
  );

drop policy if exists profiles_update_own_or_admin on public.profiles;
create policy profiles_update_own_or_admin
  on public.profiles
  for update
  to authenticated
  using (
    (id = (select auth.uid()) and deleted_at is null)
    or ((select public.is_admin()) and deleted_at is null)
  )
  with check (
    (id = (select auth.uid()) and deleted_at is null)
    or ((select public.is_admin()) and deleted_at is null)
  );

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
      or (select public.is_admin())
    )
  );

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
  select
    profile.id,
    coalesce(
      nullif(btrim(profile.full_name), ''),
      nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
      'Community member'
    ),
    profile.username,
    case
      when (select public.can_view_social_profile(profile.id))
      then profile.bio
      else ''
    end,
    profile.avatar_url,
    profile.is_private,
    (select public.can_view_social_profile(profile.id)),
    relation.status,
    relation.direction
  from public.profiles as profile
  join auth.users as auth_user on auth_user.id = profile.id
  left join lateral (
    select
      connection.status,
      case
        when connection.follower_id = (select auth.uid()) then 'outgoing'
        else 'incoming'
      end as direction
    from public.social_connections as connection
    where (connection.follower_id = (select auth.uid()) and connection.followee_id = profile.id)
       or (connection.follower_id = profile.id and connection.followee_id = (select auth.uid()))
    order by (connection.status = 'accepted') desc, connection.created_at desc
    limit 1
  ) as relation on true
  where profile.id = target_user_id
    and profile.role = 'genz'
    and profile.deleted_at is null
    and (select auth.uid()) is not null
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    );
$$;

revoke all on function public.get_social_profile(uuid) from public, anon, authenticated;
grant execute on function public.get_social_profile(uuid) to authenticated;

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
  select
    conversation.id,
    person.id,
    coalesce(nullif(btrim(person.full_name), ''), 'Deleted account'),
    person.username,
    case
      when latest_message.moderator_removed then '[Message removed by moderator]'
      else latest_message.body
    end,
    coalesce(latest_message.created_at, conversation.created_at),
    (
      select count(*)
      from public.direct_messages as unread
      where unread.conversation_id = conversation.id
        and unread.sender_id <> (select auth.uid())
        and unread.read_at is null
    ),
    exists (
      select 1
      from public.user_restricts as restriction
      where restriction.restricter_id = (select auth.uid())
        and restriction.restricted_id = person.id
    )
  from public.direct_conversations as conversation
  left join public.profiles as person
    on person.id = case
      when conversation.user_one_id = (select auth.uid()) then conversation.user_two_id
      else conversation.user_one_id
    end
    and person.deleted_at is null
  left join lateral (
    select message.body, message.created_at, message.moderator_removed
    from public.direct_messages as message
    where message.conversation_id = conversation.id
    order by message.created_at desc
    limit 1
  ) as latest_message on true
  where (conversation.user_one_id = (select auth.uid()) or conversation.user_two_id = (select auth.uid()))
    and not (select public.is_social_user_blocked(person.id))
    and (select public.is_genz_social_member())
    and (select public.is_verified())
  order by coalesce(latest_message.created_at, conversation.created_at) desc;
$$;

revoke all on function public.list_direct_conversations() from public, anon, authenticated;
grant execute on function public.list_direct_conversations() to authenticated;

create or replace function public.prepare_social_account_deletion(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role access is required' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'A user identifier is required' using errcode = '22023';
  end if;
  if exists (
    select 1
    from public.profiles as profile
    where profile.id = p_user_id
      and (profile.is_admin or profile.role in ('admin', 'super_admin'))
  ) then
    raise exception 'Administrator accounts require a separate deletion process' using errcode = '42501';
  end if;

  update public.profiles
  set deleted_at = coalesce(deleted_at, now()),
      full_name = '[deleted user]',
      email = null,
      status = 'deleted',
      avatar_url = null,
      country_code = null,
      bio = '',
      is_private = true,
      ai_mate_gender = 'unspecified'
  where id = p_user_id;

  delete from public.post_likes as likes
  using public.posts as post
  where likes.post_id = post.id
    and post.author_id = p_user_id;

  delete from public.saved_posts as saved
  using public.posts as post
  where saved.post_id = post.id
    and post.author_id = p_user_id;

  update public.posts
  set status = 'hidden',
      deleted_at = coalesce(deleted_at, now()),
      author_name = '[deleted user]',
      author_avatar_url = null,
      title = '[deleted user]',
      excerpt = '',
      image_path = null
  where author_id = p_user_id;

  update public.post_comments
  set user_id = null,
      author_name = '[deleted user]',
      body = '[deleted user]',
      approved = true,
      approved_at = coalesce(approved_at, now()),
      approved_by = null,
      moderator_removed = false
  where user_id = p_user_id;

  delete from public.direct_messages
  where sender_id = p_user_id;
end;
$$;

revoke all on function public.prepare_social_account_deletion(uuid) from public, anon, authenticated;
grant execute on function public.prepare_social_account_deletion(uuid) to service_role;

notify pgrst, 'reload schema';
commit;

begin;

alter table public.profiles
  add column if not exists avatar_url text;

revoke update (avatar_url) on public.profiles from authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars',
  'avatars',
  true,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set name = excluded.name,
    public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists avatars_public_read on storage.objects;
create policy avatars_public_read
  on storage.objects
  for select
  to public
  using (bucket_id = 'avatars');

drop policy if exists avatars_owner_insert on storage.objects;
create policy avatars_owner_insert
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and storage.filename(name) = 'avatar.webp'
  );

drop policy if exists avatars_owner_update on storage.objects;
create policy avatars_owner_update
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and storage.filename(name) = 'avatar.webp'
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and storage.filename(name) = 'avatar.webp'
  );

drop policy if exists avatars_owner_delete on storage.objects;
create policy avatars_owner_delete
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and storage.filename(name) = 'avatar.webp'
  );

drop policy if exists avatars_insert_guard on storage.objects;
create policy avatars_insert_guard
  on storage.objects
  as restrictive
  for insert
  to authenticated
  with check (
    bucket_id <> 'avatars'
    or (
      (storage.foldername(name))[1] = (select auth.uid())::text
      and storage.filename(name) = 'avatar.webp'
    )
  );

drop policy if exists avatars_update_guard on storage.objects;
create policy avatars_update_guard
  on storage.objects
  as restrictive
  for update
  to authenticated
  using (
    bucket_id <> 'avatars'
    or (
      (storage.foldername(name))[1] = (select auth.uid())::text
      and storage.filename(name) = 'avatar.webp'
    )
  )
  with check (
    bucket_id <> 'avatars'
    or (
      (storage.foldername(name))[1] = (select auth.uid())::text
      and storage.filename(name) = 'avatar.webp'
    )
  );

drop policy if exists avatars_delete_guard on storage.objects;
create policy avatars_delete_guard
  on storage.objects
  as restrictive
  for delete
  to authenticated
  using (
    bucket_id <> 'avatars'
    or (
      (storage.foldername(name))[1] = (select auth.uid())::text
      and storage.filename(name) = 'avatar.webp'
    )
  );

create or replace function public.sync_profile_avatar_to_posts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.avatar_url is distinct from old.avatar_url then
    update public.posts
    set author_avatar_url = new.avatar_url
    where author_id = new.id
      and author_avatar_url is distinct from new.avatar_url;
  end if;
  return new;
end;
$$;

drop trigger if exists sync_profile_avatar_to_posts on public.profiles;
create trigger sync_profile_avatar_to_posts
after update of avatar_url on public.profiles
for each row
execute function public.sync_profile_avatar_to_posts();

drop function if exists public.list_direct_conversations();
create function public.list_direct_conversations()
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

drop function if exists public.get_social_post_interactions(uuid[]);
create function public.get_social_post_interactions(p_post_ids uuid[])
returns table (
  post_id uuid,
  reaction_counts jsonb,
  reaction_count bigint,
  my_reaction text,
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
    jsonb_build_object(
      'like', reaction_summary.like_count,
      'love', reaction_summary.love_count,
      'celebrate', reaction_summary.celebrate_count,
      'support', reaction_summary.support_count,
      'insightful', reaction_summary.insightful_count
    ),
    reaction_summary.reaction_count,
    reaction_summary.my_reaction,
    (
      select count(*)
      from public.post_comments as comment
      where comment.post_id = post.id
        and comment.approved
        and not comment.moderator_removed
        and not (select public.is_social_user_blocked(comment.user_id))
        and not exists (
          select 1
          from public.user_mutes as mute
          where mute.muter_id = v_user_id
            and mute.muted_id = comment.user_id
        )
    ),
    coalesce(
      (
        select jsonb_agg(comment_data.payload order by comment_data.created_at)
        from (
          select comment.created_at,
            jsonb_build_object(
              'id', comment.id,
              'author_name', comment.author_name,
              'avatar_url', profile.avatar_url,
              'body', case
                when comment.moderator_removed then '[Comment removed by moderator]'
                else comment.body
              end,
              'created_at', comment.created_at
            ) as payload
          from public.post_comments as comment
          left join public.profiles as profile on profile.id = comment.user_id
          where comment.post_id = post.id
            and comment.approved
            and not (select public.is_social_user_blocked(comment.user_id))
            and not exists (
              select 1
              from public.user_mutes as mute
              where mute.muter_id = v_user_id
                and mute.muted_id = comment.user_id
            )
          order by comment.created_at desc
          limit 10
        ) as comment_data
      ),
      '[]'::jsonb
    )
  from public.posts as post
  cross join lateral (
    select
      count(*)::bigint as reaction_count,
      count(*) filter (where reaction.type = 'like')::bigint as like_count,
      count(*) filter (where reaction.type = 'love')::bigint as love_count,
      count(*) filter (where reaction.type = 'celebrate')::bigint as celebrate_count,
      count(*) filter (where reaction.type = 'support')::bigint as support_count,
      count(*) filter (where reaction.type = 'insightful')::bigint as insightful_count,
      max(reaction.type::text) filter (where reaction.user_id = v_user_id) as my_reaction
    from public.reactions as reaction
    where reaction.post_id = post.id
      and not (select public.is_social_user_blocked(reaction.user_id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = v_user_id
          and mute.muted_id = reaction.user_id
      )
  ) as reaction_summary
  where post.id = any(coalesce(p_post_ids, '{}'::uuid[]))
    and post.status = 'published'
    and (select public.can_view_social_post(post.id))
    and not (select public.is_social_user_blocked(post.author_id))
    and not exists (
      select 1
      from public.user_mutes as mute
      where mute.muter_id = v_user_id
        and mute.muted_id = post.author_id
    );
end;
$$;

revoke all on function public.get_social_post_interactions(uuid[]) from public, anon, authenticated;
grant execute on function public.get_social_post_interactions(uuid[]) to authenticated;

notify pgrst, 'reload schema';
commit;

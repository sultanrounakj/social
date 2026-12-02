begin;

do $$
begin
  create type public.post_audience as enum ('public', 'followers', 'close_friends', 'private');
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.close_friends (
  owner_id uuid not null references public.profiles (id) on delete cascade,
  friend_id uuid not null references public.profiles (id) on delete cascade,
  added_at timestamptz not null default now(),
  constraint close_friends_owner_friend_unique unique (owner_id, friend_id),
  constraint close_friends_no_self check (owner_id <> friend_id)
);

create index if not exists close_friends_friend_owner_idx
  on public.close_friends (friend_id, owner_id);

alter table public.close_friends enable row level security;
revoke all on public.close_friends from public, anon, authenticated;
grant select on public.close_friends to authenticated;
grant all on public.close_friends to service_role;

drop policy if exists close_friends_owner_read on public.close_friends;
create policy close_friends_owner_read
  on public.close_friends
  for select
  to authenticated
  using (owner_id = (select auth.uid()));

drop policy if exists close_friends_owner_verified_insert on public.close_friends;
create policy close_friends_owner_verified_insert
  on public.close_friends
  for insert
  to authenticated
  with check (
    owner_id = (select auth.uid())
    and friend_id <> (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and not (select public.is_social_user_blocked(friend_id))
    and exists (
      select 1
      from public.profiles as friend
      where friend.id = friend_id
        and friend.role = 'genz'
    )
  );

drop policy if exists close_friends_owner_verified_delete on public.close_friends;
create policy close_friends_owner_verified_delete
  on public.close_friends
  for delete
  to authenticated
  using (
    owner_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
  );

create or replace function public.list_close_friends()
returns table (
  friend_id uuid,
  display_name text,
  username text,
  avatar_url text,
  added_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    friend.id,
    coalesce(
      nullif(btrim(friend.full_name), ''),
      nullif(btrim(auth_user.raw_user_meta_data ->> 'display_name'), ''),
      'Community member'
    ),
    friend.username,
    friend.avatar_url,
    close_friend.added_at
  from public.close_friends as close_friend
  join public.profiles as friend on friend.id = close_friend.friend_id
  join auth.users as auth_user on auth_user.id = friend.id
  where close_friend.owner_id = (select auth.uid())
    and (select public.is_genz_social_member())
  order by close_friend.added_at desc, friend.id;
$$;

revoke all on function public.list_close_friends() from public, anon, authenticated;
grant execute on function public.list_close_friends() to authenticated;

alter table public.posts
  add column if not exists audience public.post_audience not null default 'public';
grant insert (audience) on public.posts to authenticated;

drop function if exists public.create_social_poll_post(uuid, text, text, text, text[], integer);
create or replace function public.create_social_poll_post(
  p_author_id uuid,
  p_question text,
  p_category text,
  p_excerpt text,
  p_options text[],
  p_duration_seconds integer,
  p_audience public.post_audience default 'public'::public.post_audience
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_post_id uuid;
  new_poll_id uuid;
begin
  if p_author_id is null
    or p_question is null
    or length(btrim(p_question)) not between 1 and 140
    or p_category is null
    or length(btrim(p_category)) not between 1 and 40
    or p_excerpt is null
    or length(p_excerpt) > 420
    or coalesce(cardinality(p_options), 0) not between 2 and 4
    or exists (
      select 1
      from unnest(p_options) as option_values(option_text)
      where option_text is null
        or length(btrim(option_text)) not between 1 and 120
    )
    or (
      select count(distinct lower(btrim(option_text)))
      from unnest(p_options) as option_values(option_text)
    ) <> cardinality(p_options)
    or p_duration_seconds is null
    or p_duration_seconds not in (86400, 259200, 604800)
    or p_audience is null
  then
    raise exception 'Invalid poll details' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from auth.users as auth_user
    join public.profiles as profile on profile.id = auth_user.id
    where auth_user.id = p_author_id
      and auth_user.email_confirmed_at is not null
      and profile.role = 'genz'
  ) then
    raise exception 'Verified community access is required' using errcode = '42501';
  end if;

  if not public.check_rate_limit('user:' || p_author_id::text || ':posts', 10, 3600) then
    raise exception 'RATE_LIMIT_EXCEEDED' using errcode = 'P0001';
  end if;

  insert into public.posts (author_id, category, title, excerpt, status, audience)
  values (p_author_id, btrim(p_category), btrim(p_question), btrim(p_excerpt), 'published', p_audience)
  returning id into new_post_id;

  insert into public.polls (post_id, question, ends_at)
  values (
    new_post_id,
    btrim(p_question),
    pg_catalog.now() + pg_catalog.make_interval(secs => p_duration_seconds)
  )
  returning id into new_poll_id;

  insert into public.poll_options (poll_id, text, order_index)
  select new_poll_id, btrim(option_text), option_order::integer
  from unnest(p_options) with ordinality as options(option_text, option_order);

  return new_post_id;
end;
$$;

revoke all on function public.create_social_poll_post(uuid, text, text, text, text[], integer, public.post_audience)
  from public, anon, authenticated;
grant execute on function public.create_social_poll_post(uuid, text, text, text, text[], integer, public.post_audience)
  to service_role;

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
      and not (select public.is_social_user_blocked(post.author_id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = (select auth.uid())
          and mute.muted_id = post.author_id
      )
      and (
        post.author_id = (select auth.uid())
        or case post.audience
          when 'public' then true
          when 'followers' then exists (
            select 1
            from public.social_connections as connection
            where connection.follower_id = (select auth.uid())
              and connection.followee_id = post.author_id
              and connection.status = 'accepted'
          )
          when 'close_friends' then exists (
            select 1
            from public.close_friends as close_friend
            where close_friend.owner_id = post.author_id
              and close_friend.friend_id = (select auth.uid())
          )
          when 'private' then false
        end
      )
      and (
        (
          post.event_id is not null
          and post.page_id is null
          and exists (
            select 1
            from public.events as event
            where event.id = post.event_id
          )
        )
        or (
          post.event_id is null
          and post.page_id is not null
          and (select public.can_view_social_page(post.page_id))
        )
        or (
          post.event_id is null
          and post.page_id is null
          and (
            (
              exists (
                select 1
                from public.group_posts as group_post
                where group_post.post_id = post.id
              )
              and (select public.can_view_social_group_post_author(post.author_id))
            )
            or (select public.can_view_social_profile(post.author_id))
          )
        )
      )
      and not exists (
        select 1
        from public.group_posts as group_post
        join public.groups as group_row on group_row.id = group_post.group_id
        where group_post.post_id = post.id
          and not (select public.can_view_social_group(group_row.id))
      )
      and not exists (
        select 1
        from public.group_posts as group_post
        join public.group_bans as ban
          on ban.group_id = group_post.group_id
         and ban.user_id = post.author_id
        where group_post.post_id = post.id
      )
  );
$$;

revoke all on function public.can_view_social_post(uuid) from public, anon, authenticated;
grant execute on function public.can_view_social_post(uuid) to authenticated;

drop policy if exists posts_audience_authenticated_read on public.posts;
create policy posts_audience_authenticated_read
  on public.posts
  as restrictive
  for select
  to authenticated
  using (
    (
      status in ('draft', 'scheduled')
      and author_id = (select auth.uid())
    )
    or (
      status = 'hidden'
      and (select public.is_admin())
    )
    or (
      status = 'published'
      and (select public.can_view_social_post(posts.id))
    )
  );

drop policy if exists posts_audience_anon_read on public.posts;
create policy posts_audience_anon_read
  on public.posts
  as restrictive
  for select
  to anon
  using (
    status = 'published'
    and audience = 'public'
  );

notify pgrst, 'reload schema';
commit;

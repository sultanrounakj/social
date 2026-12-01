begin;

do $$
begin
  create type public.social_group_privacy as enum ('public', 'private');
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create type public.social_group_member_role as enum ('member', 'moderator', 'admin');
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create type public.social_group_join_status as enum ('pending', 'approved', 'rejected');
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 2 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description text not null default '' check (length(description) <= 1000),
  privacy public.social_group_privacy not null default 'public',
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.social_group_member_role not null default 'member',
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.group_posts (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (group_id, post_id)
);

create table if not exists public.group_join_requests (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  status public.social_group_join_status not null default 'pending',
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.group_bans (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create index if not exists group_members_user_group_idx
  on public.group_members (user_id, group_id);
create index if not exists group_posts_group_created_idx
  on public.group_posts (group_id, created_at desc);
create index if not exists group_posts_post_id_idx
  on public.group_posts (post_id);
create index if not exists group_join_requests_group_status_idx
  on public.group_join_requests (group_id, status, created_at);

alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_posts enable row level security;
alter table public.group_join_requests enable row level security;
alter table public.group_bans enable row level security;

create or replace function public.can_view_social_group(target_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.groups as group_row
    where group_row.id = target_group_id
      and (
        (select auth.uid()) is null
        or not exists (
          select 1
          from public.group_bans as ban
          where ban.group_id = group_row.id
            and ban.user_id = (select auth.uid())
        )
      )
      and (
        group_row.privacy = 'public'
        or exists (
          select 1
          from public.group_members as group_member
          where group_member.group_id = group_row.id
            and group_member.user_id = (select auth.uid())
        )
        or exists (
          select 1
          from public.group_join_requests as join_request
          where join_request.group_id = group_row.id
            and join_request.user_id = (select auth.uid())
            and join_request.status = 'approved'
        )
      )
  );
$$;

create or replace function public.can_manage_social_group(target_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.group_members as group_member
    where group_member.group_id = target_group_id
      and group_member.user_id = (select auth.uid())
      and group_member.role in ('admin', 'moderator')
      and not exists (
        select 1
        from public.group_bans as ban
        where ban.group_id = target_group_id
          and ban.user_id = (select auth.uid())
      )
  );
$$;

create or replace function public.is_private_social_group(target_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.groups as group_row
    where group_row.id = target_group_id
      and group_row.privacy = 'private'
  );
$$;

create or replace function public.is_social_group_banned(
  target_group_id uuid,
  target_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    target_user_id = (select auth.uid())
    or (select public.can_manage_social_group(target_group_id))
  ) and exists (
    select 1
    from public.group_bans as ban
    where ban.group_id = target_group_id
      and ban.user_id = target_user_id
  );
$$;

create or replace function public.can_view_social_group_member(
  target_group_id uuid,
  target_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select public.can_view_social_group(target_group_id))
    and (
      (select auth.uid()) is null
      or not exists (
        select 1
        from public.user_blocks as block_row
        where (block_row.blocker_id = (select auth.uid()) and block_row.blocked_id = target_user_id)
           or (block_row.blocker_id = target_user_id and block_row.blocked_id = (select auth.uid()))
      )
    )
    and not exists (
      select 1
      from public.group_bans as ban
      where ban.group_id = target_group_id
        and ban.user_id = target_user_id
    );
$$;

create or replace function public.can_view_social_group_post_author(target_user_id uuid)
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
  );
$$;

create or replace function public.can_view_social_group_post(
  target_group_id uuid,
  target_post_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.group_posts as group_post
    join public.groups as group_row on group_row.id = group_post.group_id
    join public.posts as post on post.id = group_post.post_id
    where group_post.group_id = target_group_id
      and group_post.post_id = target_post_id
      and post.status = 'published'
      and post.deleted_at is null
      and (select public.can_view_social_group(group_row.id))
      and (select public.can_view_social_group_post_author(post.author_id))
      and not exists (
        select 1
        from public.group_bans as ban
        where ban.group_id = group_row.id
          and ban.user_id = post.author_id
      )
  );
$$;

create or replace function public.list_social_group_members(target_group_id uuid)
returns table (
  user_id uuid,
  display_name text,
  handle text,
  role public.social_group_member_role,
  joined_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select group_member.user_id,
         case
           when (select public.can_view_social_profile(group_member.user_id))
             then coalesce(nullif(btrim(profile.full_name), ''), 'Community member')
           else 'Private member'
         end,
         case
           when (select public.can_view_social_profile(group_member.user_id))
             then profile.username
           else null
         end,
         group_member.role,
         group_member.joined_at
  from public.group_members as group_member
  join public.profiles as profile on profile.id = group_member.user_id
  where group_member.group_id = target_group_id
    and (select public.can_view_social_group_member(group_member.group_id, group_member.user_id))
    and not exists (
      select 1
      from public.group_bans as ban
      where ban.group_id = group_member.group_id
        and ban.user_id = group_member.user_id
    )
  order by case group_member.role
             when 'admin' then 0
             when 'moderator' then 1
             else 2
           end,
           group_member.joined_at;
$$;

create or replace function public.get_social_group_access(target_slug text)
returns table (
  group_id uuid,
  privacy public.social_group_privacy,
  member_role public.social_group_member_role,
  request_status public.social_group_join_status,
  is_banned boolean,
  can_moderate boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select group_row.id,
         group_row.privacy,
         group_member.role,
         join_request.status,
         exists (
           select 1
           from public.group_bans as ban
           where ban.group_id = group_row.id
             and ban.user_id = (select auth.uid())
         ),
         (select public.can_manage_social_group(group_row.id))
  from public.groups as group_row
  left join public.group_members as group_member
    on group_member.group_id = group_row.id
   and group_member.user_id = (select auth.uid())
  left join public.group_join_requests as join_request
    on join_request.group_id = group_row.id
   and join_request.user_id = (select auth.uid())
  where (select auth.uid()) is not null
    and group_row.slug = target_slug;
$$;

revoke all on function public.can_view_social_group(uuid) from public, anon, authenticated;
revoke all on function public.can_manage_social_group(uuid) from public, anon, authenticated;
revoke all on function public.is_private_social_group(uuid) from public, anon, authenticated;
revoke all on function public.is_social_group_banned(uuid, uuid) from public, anon, authenticated;
revoke all on function public.can_view_social_group_member(uuid, uuid) from public, anon, authenticated;
revoke all on function public.can_view_social_group_post_author(uuid) from public, anon, authenticated;
revoke all on function public.can_view_social_group_post(uuid, uuid) from public, anon, authenticated;
revoke all on function public.list_social_group_members(uuid) from public, anon, authenticated;
revoke all on function public.get_social_group_access(text) from public, anon, authenticated;
grant execute on function public.can_view_social_group(uuid) to anon, authenticated;
grant execute on function public.can_manage_social_group(uuid) to authenticated;
grant execute on function public.is_private_social_group(uuid) to authenticated;
grant execute on function public.is_social_group_banned(uuid, uuid) to authenticated;
grant execute on function public.can_view_social_group_member(uuid, uuid) to anon, authenticated;
grant execute on function public.can_view_social_group_post(uuid, uuid) to anon, authenticated;
grant execute on function public.list_social_group_members(uuid) to anon, authenticated;
grant execute on function public.get_social_group_access(text) to authenticated;

drop policy if exists groups_visible_read on public.groups;
create policy groups_visible_read
  on public.groups
  for select
  to anon, authenticated
  using ((select public.can_view_social_group(id)));

drop policy if exists groups_verified_insert on public.groups;
create policy groups_verified_insert
  on public.groups
  for insert
  to authenticated
  with check (
    created_by = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
  );

drop policy if exists group_members_visible_read on public.group_members;
create policy group_members_visible_read
  on public.group_members
  for select
  to anon, authenticated
  using ((select public.can_view_social_group_member(group_id, user_id)));

drop policy if exists group_members_verified_insert on public.group_members;
create policy group_members_verified_insert
  on public.group_members
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and (select public.can_view_social_group(group_id))
    and not (select public.is_social_group_banned(group_id, (select auth.uid())))
  );

drop policy if exists group_posts_visible_read on public.group_posts;
create policy group_posts_visible_read
  on public.group_posts
  for select
  to anon, authenticated
  using ((select public.can_view_social_group_post(group_id, post_id)));

drop policy if exists group_posts_verified_insert on public.group_posts;
create policy group_posts_verified_insert
  on public.group_posts
  for insert
  to authenticated
  with check (
    (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.posts as post
      join public.group_members as group_member
        on group_member.group_id = group_posts.group_id
       and group_member.user_id = (select auth.uid())
      where post.id = group_posts.post_id
        and post.author_id = (select auth.uid())
    )
    and not (select public.is_social_group_banned(group_posts.group_id, (select auth.uid())))
  );

drop policy if exists group_join_requests_visible_read on public.group_join_requests;
create policy group_join_requests_visible_read
  on public.group_join_requests
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or (select public.can_manage_social_group(group_id))
  );

drop policy if exists group_join_requests_verified_insert on public.group_join_requests;
create policy group_join_requests_verified_insert
  on public.group_join_requests
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and (select public.is_private_social_group(group_id))
  );

drop policy if exists group_bans_admin_read on public.group_bans;
create policy group_bans_admin_read
  on public.group_bans
  for select
  to authenticated
  using ((select public.can_manage_social_group(group_id)));

revoke all on public.groups, public.group_members, public.group_posts,
  public.group_join_requests, public.group_bans from public, anon, authenticated;
grant select on public.groups, public.group_members, public.group_posts to anon, authenticated;
grant select on public.group_join_requests to authenticated;
grant select on public.group_bans to authenticated;
grant all on public.groups, public.group_members, public.group_posts,
  public.group_join_requests, public.group_bans to service_role;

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

drop policy if exists posts_public_group_read on public.posts;
create policy posts_public_group_read
  on public.posts
  for select
  to anon
  using (
    status = 'published'
    and deleted_at is null
    and exists (
      select 1
      from public.group_posts as group_post
      where group_post.post_id = posts.id
        and (select public.can_view_social_group_post(group_post.group_id, group_post.post_id))
    )
  );
revoke all on public.posts from anon;
grant select (id, author_id, category, title, excerpt, created_at, status)
  on public.posts to anon;

notify pgrst, 'reload schema';
commit;

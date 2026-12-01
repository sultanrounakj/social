begin;

do $$
begin
  create type public.social_page_admin_role as enum ('owner', 'editor', 'viewer');
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.pages (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 2 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  category text not null check (length(btrim(category)) between 1 and 40),
  description text not null default '' check (length(description) <= 1500),
  avatar_url text check (avatar_url is null or length(avatar_url) <= 2048),
  cover_url text check (cover_url is null or length(cover_url) <= 2048),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  is_verified boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.page_followers (
  page_id uuid not null references public.pages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  followed_at timestamptz not null default now(),
  primary key (page_id, user_id)
);

create table if not exists public.page_admins (
  page_id uuid not null references public.pages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.social_page_admin_role not null default 'viewer',
  created_at timestamptz not null default now(),
  primary key (page_id, user_id)
);

alter table public.posts
  add column if not exists page_id uuid references public.pages (id) on delete set null;

create index if not exists pages_created_at_idx
  on public.pages (created_at desc);
create index if not exists page_followers_user_page_idx
  on public.page_followers (user_id, page_id);
create index if not exists page_admins_user_page_idx
  on public.page_admins (user_id, page_id);
create index if not exists posts_page_created_idx
  on public.posts (page_id, created_at desc)
  where page_id is not null and status = 'published';

alter table public.pages enable row level security;
alter table public.page_followers enable row level security;
alter table public.page_admins enable row level security;

create or replace function public.can_view_social_page(target_page_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.pages as page
    where page.id = target_page_id
  );
$$;

create or replace function public.can_manage_social_page(target_page_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.page_admins as page_admin
    where page_admin.page_id = target_page_id
      and page_admin.user_id = (select auth.uid())
      and page_admin.role in ('owner', 'editor')
  );
$$;

create or replace function public.can_manage_social_page_settings(target_page_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.page_admins as page_admin
    where page_admin.page_id = target_page_id
      and page_admin.user_id = (select auth.uid())
      and page_admin.role = 'owner'
  );
$$;

create or replace function public.is_social_page_owner(target_page_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.pages as page
    where page.id = target_page_id
      and page.owner_id = (select auth.uid())
  );
$$;

create or replace function public.can_view_social_page_admin(
  target_page_id uuid,
  target_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select public.can_view_social_page(target_page_id))
    and not (select public.is_social_user_blocked(target_user_id));
$$;

create or replace function public.count_social_page_followers(target_page_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)
  from public.page_followers as follower
  where follower.page_id = target_page_id
    and (select public.can_view_social_page(follower.page_id))
    and not (select public.is_social_user_blocked(follower.user_id));
$$;

create or replace function public.list_social_page_admins(target_page_id uuid)
returns table (
  user_id uuid,
  display_name text,
  username text,
  role public.social_page_admin_role,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select case
           when (select public.can_manage_social_page(target_page_id)) then page_admin.user_id
           else null
         end,
         case
           when (select public.can_view_social_profile(page_admin.user_id))
             then coalesce(nullif(btrim(profile.full_name), ''), 'Community member')
           else 'Private admin'
         end,
         case
           when (select public.can_view_social_profile(page_admin.user_id))
             then profile.username
           else null
         end,
         page_admin.role,
         page_admin.created_at
  from public.page_admins as page_admin
  join public.profiles as profile on profile.id = page_admin.user_id
  where page_admin.page_id = target_page_id
    and (select public.can_view_social_page_admin(page_admin.page_id, page_admin.user_id))
  order by case page_admin.role
             when 'owner' then 0
             when 'editor' then 1
             else 2
           end,
           page_admin.created_at;
$$;

create or replace function public.list_social_managed_pages()
returns table (
  id uuid,
  name text,
  slug text,
  avatar_url text
)
language sql
stable
security definer
set search_path = ''
as $$
  select page.id, page.name, page.slug, page.avatar_url
  from public.page_admins as page_admin
  join public.pages as page on page.id = page_admin.page_id
  where page_admin.user_id = (select auth.uid())
    and page_admin.role in ('owner', 'editor')
  order by page.name;
$$;

create or replace function public.get_social_page_access(target_page_id uuid)
returns table (
  admin_role public.social_page_admin_role,
  is_following boolean,
  can_manage boolean,
  can_manage_settings boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select page_admin.role,
         exists (
           select 1
           from public.page_followers as follower
           where follower.page_id = page.id
             and follower.user_id = (select auth.uid())
         ),
         (select public.can_manage_social_page(page.id)),
         (select public.can_manage_social_page_settings(page.id))
  from public.pages as page
  left join public.page_admins as page_admin
    on page_admin.page_id = page.id
   and page_admin.user_id = (select auth.uid())
  where page.id = target_page_id
    and (select auth.uid()) is not null;
$$;

revoke all on function public.can_view_social_page(uuid) from public, anon, authenticated;
revoke all on function public.can_manage_social_page(uuid) from public, anon, authenticated;
revoke all on function public.can_manage_social_page_settings(uuid) from public, anon, authenticated;
revoke all on function public.is_social_page_owner(uuid) from public, anon, authenticated;
revoke all on function public.can_view_social_page_admin(uuid, uuid) from public, anon, authenticated;
revoke all on function public.count_social_page_followers(uuid) from public, anon, authenticated;
revoke all on function public.list_social_page_admins(uuid) from public, anon, authenticated;
revoke all on function public.list_social_managed_pages() from public, anon, authenticated;
revoke all on function public.get_social_page_access(uuid) from public, anon, authenticated;
grant execute on function public.can_view_social_page(uuid) to anon, authenticated;
grant execute on function public.can_manage_social_page(uuid) to authenticated;
grant execute on function public.can_manage_social_page_settings(uuid) to authenticated;
grant execute on function public.is_social_page_owner(uuid) to authenticated;
grant execute on function public.can_view_social_page_admin(uuid, uuid) to anon, authenticated;
grant execute on function public.count_social_page_followers(uuid) to anon, authenticated;
grant execute on function public.list_social_page_admins(uuid) to anon, authenticated;
grant execute on function public.list_social_managed_pages() to authenticated;
grant execute on function public.get_social_page_access(uuid) to authenticated;

drop policy if exists pages_public_read on public.pages;
create policy pages_public_read
  on public.pages
  for select
  to anon, authenticated
  using (id is not null);

drop policy if exists pages_verified_insert on public.pages;
create policy pages_verified_insert
  on public.pages
  for insert
  to authenticated
  with check (
    owner_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
  );

drop policy if exists pages_admin_update on public.pages;
create policy pages_admin_update
  on public.pages
  for update
  to authenticated
  using (
    (select public.can_manage_social_page(id))
    and (select public.is_verified())
  )
  with check (
    (select public.can_manage_social_page(id))
    and (select public.is_verified())
  );

drop policy if exists page_followers_owner_read on public.page_followers;
create policy page_followers_owner_read
  on public.page_followers
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists page_followers_verified_insert on public.page_followers;
create policy page_followers_verified_insert
  on public.page_followers
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and (select public.can_view_social_page(page_id))
  );

drop policy if exists page_followers_owner_delete on public.page_followers;
create policy page_followers_owner_delete
  on public.page_followers
  for delete
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists page_admins_visible_read on public.page_admins;
create policy page_admins_visible_read
  on public.page_admins
  for select
  to anon, authenticated
  using ((select public.can_view_social_page_admin(page_id, user_id)));

drop policy if exists page_admins_verified_insert on public.page_admins;
create policy page_admins_verified_insert
  on public.page_admins
  for insert
  to authenticated
  with check (
    (select public.is_genz_social_member())
    and (select public.is_verified())
    and (
      (
        role = 'owner'
        and (select public.is_social_page_owner(page_admins.page_id))
        and page_admins.user_id = (select auth.uid())
      )
      or (select public.can_manage_social_page_settings(page_id))
    )
  );

drop policy if exists page_admins_owner_delete on public.page_admins;
create policy page_admins_owner_delete
  on public.page_admins
  for delete
  to authenticated
  using ((select public.can_manage_social_page_settings(page_id)));

revoke all on public.pages, public.page_followers, public.page_admins from public, anon, authenticated;
grant select (id, name, slug, category, description, avatar_url, cover_url, is_verified, created_at)
  on public.pages to anon, authenticated;
grant select on public.page_followers to authenticated;
grant all on public.pages, public.page_followers, public.page_admins to service_role;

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
  if new.page_id is not null then
    select page.name, page.avatar_url
    into v_author_name, v_author_avatar_url
    from public.pages as page
    where page.id = new.page_id
      and exists (
        select 1
        from public.page_admins as page_admin
        where page_admin.page_id = page.id
          and page_admin.user_id = new.author_id
          and page_admin.role in ('owner', 'editor')
      )
      and exists (
        select 1
        from auth.users as auth_user
        where auth_user.id = new.author_id
          and auth_user.email_confirmed_at is not null
      );

    if not found then
      raise exception 'A verified page editor is required to post as this page';
    end if;

    new.author_name := v_author_name;
    new.author_avatar_url := v_author_avatar_url;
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

drop trigger if exists posts_set_social_author on public.posts;
create trigger posts_set_social_author
  before insert or update of author_id, page_id on public.posts
  for each row
  execute function public.set_social_post_author();

create or replace function public.sync_social_page_post_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.posts
  set author_name = new.name,
      author_avatar_url = new.avatar_url
  where page_id = new.id;
  return new;
end;
$$;

revoke all on function public.sync_social_page_post_identity() from public, anon, authenticated;

drop trigger if exists pages_sync_post_identity on public.pages;
create trigger pages_sync_post_identity
  after update of name, avatar_url on public.pages
  for each row
  when (old.name is distinct from new.name or old.avatar_url is distinct from new.avatar_url)
  execute function public.sync_social_page_post_identity();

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
          post.page_id is not null
          and (select public.can_view_social_page(post.page_id))
          and not (select public.is_social_user_blocked(post.author_id))
        )
        or (
          post.page_id is null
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

drop policy if exists posts_public_page_read on public.posts;
create policy posts_public_page_read
  on public.posts
  for select
  to anon
  using (
    status = 'published'
    and deleted_at is null
    and page_id is not null
    and exists (
      select 1
      from public.pages as page
      where page.id = posts.page_id
    )
  );
grant select (id, page_id, title, category, excerpt, author_name, author_avatar_url, created_at, status)
  on public.posts to anon;

drop policy if exists posts_page_verified_insert on public.posts;
create policy posts_page_verified_insert
  on public.posts
  for insert
  to authenticated
  with check (
    page_id is not null
    and author_id = (select auth.uid())
    and status = 'published'
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and (select public.can_manage_social_page(page_id))
  );

drop policy if exists posts_page_insert_edge_only on public.posts;
create policy posts_page_insert_edge_only
  on public.posts
  as restrictive
  for insert
  to authenticated
  with check (page_id is null);

drop policy if exists posts_page_update_edge_only on public.posts;
create policy posts_page_update_edge_only
  on public.posts
  as restrictive
  for update
  to authenticated
  using (page_id is null)
  with check (page_id is null);

notify pgrst, 'reload schema';
commit;

begin;

do $$
begin
  create type public.social_event_rsvp_status as enum ('going', 'interested', 'not_going');
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references public.profiles (id) on delete cascade,
  page_id uuid references public.pages (id) on delete set null,
  title text not null check (length(btrim(title)) between 2 and 120),
  description text not null default '' check (length(description) <= 5000),
  cover_url text check (cover_url is null or length(cover_url) <= 2048),
  location text not null default '' check (length(location) <= 240),
  is_online boolean not null default false,
  start_at timestamptz not null,
  end_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint events_end_after_start check (end_at > start_at)
);

create table if not exists public.event_rsvps (
  event_id uuid not null references public.events (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  status public.social_event_rsvp_status not null,
  updated_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

alter table public.posts
  add column if not exists event_id uuid references public.events (id) on delete cascade;

alter table public.posts
  drop constraint if exists posts_page_event_context_check;
alter table public.posts
  add constraint posts_page_event_context_check
  check (page_id is null or event_id is null);

create index if not exists events_start_at_idx on public.events (start_at);
create index if not exists events_host_start_at_idx on public.events (host_id, start_at desc);
create index if not exists events_page_start_at_idx on public.events (page_id, start_at desc)
  where page_id is not null;
create index if not exists event_rsvps_user_event_idx on public.event_rsvps (user_id, event_id);
create index if not exists event_rsvps_status_event_idx on public.event_rsvps (event_id, status);
create index if not exists posts_event_created_idx on public.posts (event_id, created_at desc)
  where event_id is not null and status = 'published';

alter table public.events enable row level security;
alter table public.event_rsvps enable row level security;

create or replace function public.can_manage_social_event(target_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.events as event
    where event.id = target_event_id
      and (
        event.host_id = (select auth.uid())
        or (
          event.page_id is not null
          and (select public.can_manage_social_page(event.page_id))
        )
      )
  );
$$;

create or replace function public.get_social_event_access(target_event_id uuid)
returns table (can_manage boolean, my_status public.social_event_rsvp_status)
language sql
stable
security definer
set search_path = ''
as $$
  select (select public.can_manage_social_event(event.id)),
         (
           select rsvp.status
           from public.event_rsvps as rsvp
           where rsvp.event_id = event.id
             and rsvp.user_id = (select auth.uid())
         )
  from public.events as event
  where event.id = target_event_id
    and (select auth.uid()) is not null;
$$;

create or replace function public.get_social_event_host(target_event_id uuid)
returns table (
  host_name text,
  host_avatar_url text,
  page_name text,
  page_slug text,
  page_avatar_url text
)
language sql
stable
security definer
set search_path = ''
as $$
  select case
           when page.id is not null then page.name
           when (select public.can_view_social_profile(event.host_id))
             then coalesce(nullif(btrim(profile.full_name), ''), 'iConi member')
           else 'iConi member'
         end,
         case
           when page.id is not null then page.avatar_url
           when (select public.can_view_social_profile(event.host_id))
             then profile.avatar_url
           else null
         end,
         page.name,
         page.slug,
         page.avatar_url
  from public.events as event
  join public.profiles as profile on profile.id = event.host_id
  left join public.pages as page on page.id = event.page_id
  where event.id = target_event_id;
$$;

create or replace function public.get_social_event_rsvp_counts(target_event_id uuid)
returns table (
  going_count bigint,
  interested_count bigint,
  not_going_count bigint,
  my_status public.social_event_rsvp_status
)
language sql
stable
security definer
set search_path = ''
as $$
  select count(rsvp.user_id) filter (where rsvp.status = 'going'),
         count(rsvp.user_id) filter (where rsvp.status = 'interested'),
         count(rsvp.user_id) filter (where rsvp.status = 'not_going'),
         (
           select own_rsvp.status
           from public.event_rsvps as own_rsvp
           where own_rsvp.event_id = event.id
             and own_rsvp.user_id = (select auth.uid())
         )
  from public.events as event
  left join public.event_rsvps as rsvp
    on rsvp.event_id = event.id
   and not (select public.is_social_user_blocked(rsvp.user_id))
   and (
     (select auth.uid()) is null
     or not exists (
       select 1
       from public.user_mutes as mute
       where mute.muter_id = (select auth.uid())
         and mute.muted_id = rsvp.user_id
     )
   )
  where event.id = target_event_id
  group by event.id;
$$;

create or replace function public.list_social_event_attendees(target_event_id uuid)
returns table (
  display_name text,
  username text,
  avatar_url text,
  status public.social_event_rsvp_status
)
language sql
stable
security definer
set search_path = ''
as $$
  select case
           when (select public.can_view_social_profile(profile.id))
             then coalesce(nullif(btrim(profile.full_name), ''), 'iConi member')
           else 'Private attendee'
         end,
         case
           when (select public.can_view_social_profile(profile.id)) then profile.username
           else null
         end,
         case
           when (select public.can_view_social_profile(profile.id)) then profile.avatar_url
           else null
         end,
         rsvp.status
  from public.event_rsvps as rsvp
  join public.profiles as profile on profile.id = rsvp.user_id
  where rsvp.event_id = target_event_id
    and rsvp.status in ('going', 'interested')
    and not (select public.is_social_user_blocked(rsvp.user_id))
    and (
      (select auth.uid()) is null
      or not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = (select auth.uid())
          and mute.muted_id = rsvp.user_id
      )
    )
  order by case rsvp.status when 'going' then 0 else 1 end, rsvp.updated_at desc
  limit 100;
$$;

revoke all on function public.can_manage_social_event(uuid) from public, anon, authenticated;
revoke all on function public.get_social_event_access(uuid) from public, anon, authenticated;
revoke all on function public.get_social_event_host(uuid) from public, anon, authenticated;
revoke all on function public.get_social_event_rsvp_counts(uuid) from public, anon, authenticated;
revoke all on function public.list_social_event_attendees(uuid) from public, anon, authenticated;
grant execute on function public.can_manage_social_event(uuid) to authenticated;
grant execute on function public.get_social_event_access(uuid) to authenticated;
grant execute on function public.get_social_event_host(uuid) to anon, authenticated;
grant execute on function public.get_social_event_rsvp_counts(uuid) to anon, authenticated;
grant execute on function public.list_social_event_attendees(uuid) to anon, authenticated;

drop policy if exists events_public_read on public.events;
create policy events_public_read
  on public.events
  for select
  to anon, authenticated
  using (id is not null);

drop policy if exists events_verified_insert on public.events;
create policy events_verified_insert
  on public.events
  for insert
  to authenticated
  with check (
    host_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and (
      page_id is null
      or (select public.can_manage_social_page(page_id))
    )
  );

drop policy if exists events_host_admin_update on public.events;
create policy events_host_admin_update
  on public.events
  for update
  to authenticated
  using (
    (select public.can_manage_social_event(id))
    and (select public.is_verified())
  )
  with check (
    (select public.can_manage_social_event(id))
    and (select public.is_verified())
  );

drop policy if exists events_host_admin_delete on public.events;
create policy events_host_admin_delete
  on public.events
  for delete
  to authenticated
  using ((select public.can_manage_social_event(id)));

drop policy if exists event_rsvps_owner_read on public.event_rsvps;
create policy event_rsvps_owner_read
  on public.event_rsvps
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists event_rsvps_verified_insert on public.event_rsvps;
create policy event_rsvps_verified_insert
  on public.event_rsvps
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (select 1 from public.events as event where event.id = event_id)
  );

drop policy if exists event_rsvps_verified_update on public.event_rsvps;
create policy event_rsvps_verified_update
  on public.event_rsvps
  for update
  to authenticated
  using (user_id = (select auth.uid()) and (select public.is_verified()))
  with check (
    user_id = (select auth.uid())
    and (select public.is_verified())
    and exists (select 1 from public.events as event where event.id = event_id)
  );

revoke all on public.events, public.event_rsvps from public, anon, authenticated;
grant select (id, title, description, cover_url, location, is_online, start_at, end_at, created_at)
  on public.events to anon, authenticated;
grant select on public.event_rsvps to authenticated;
grant all on public.events, public.event_rsvps to service_role;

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
          post.event_id is not null
          and post.page_id is null
          and exists (
            select 1
            from public.events as event
            where event.id = post.event_id
          )
          and not (select public.is_social_user_blocked(post.author_id))
          and not exists (
            select 1
            from public.user_mutes as mute
            where mute.muter_id = (select auth.uid())
              and mute.muted_id = post.author_id
          )
        )
        or (
          post.event_id is null
          and post.page_id is not null
          and (select public.can_view_social_page(post.page_id))
          and not (select public.is_social_user_blocked(post.author_id))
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

drop policy if exists posts_public_event_read on public.posts;
create policy posts_public_event_read
  on public.posts
  for select
  to anon
  using (
    status = 'published'
    and deleted_at is null
    and event_id is not null
    and exists (
      select 1 from public.events as event where event.id = posts.event_id
    )
  );
grant select (id, event_id, author_name, author_avatar_url, category, title, excerpt, created_at, status)
  on public.posts to anon;
grant select (event_id) on public.posts to authenticated;

drop policy if exists posts_event_verified_insert on public.posts;
create policy posts_event_verified_insert
  on public.posts
  for insert
  to authenticated
  with check (
    event_id is not null
    and page_id is null
    and author_id = (select auth.uid())
    and status = 'published'
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (select 1 from public.events as event where event.id = posts.event_id)
  );

notify pgrst, 'reload schema';
commit;

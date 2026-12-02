begin;

alter table public.profiles
  add column if not exists xp_points integer not null default 0
    check (xp_points >= 0),
  add column if not exists level integer not null default 1
    check (level >= 1);

create or replace function public.social_level_for_xp(p_xp integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_xp <= 100 then 1
    when p_xp <= 300 then 2
    when p_xp <= 600 then 3
    else 4 + ((p_xp - 601) / 400)
  end;
$$;

revoke all on function public.social_level_for_xp(integer) from public, anon, authenticated;

create table if not exists public.badges (
  id text primary key,
  name text not null unique,
  icon_url text,
  description text not null
);

insert into public.badges (id, name, icon_url, description)
values
  ('first-post', 'First Post', null, 'Published your first post.'),
  ('steady-creator', 'Steady Creator', null, 'Published ten posts.'),
  ('first-comment', 'Conversation Starter', null, 'Left your first comment.'),
  ('community-voice', 'Community Voice', null, 'Left ten approved comments.'),
  ('community-favorite', 'Community Favorite', null, 'Received ten likes.')
on conflict (id) do nothing;

create table if not exists public.user_badges (
  user_id uuid not null references public.profiles (id) on delete cascade,
  badge_id text not null references public.badges (id) on delete cascade,
  earned_at timestamptz not null default now(),
  primary key (user_id, badge_id)
);

create table if not exists public.xp_awards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  action text not null check (action in ('post', 'comment', 'like_received')),
  source_id uuid not null,
  points integer not null check (points > 0),
  total_xp integer,
  level integer,
  created_at timestamptz not null default now(),
  unique (user_id, action, source_id)
);

create index if not exists xp_awards_user_created_idx
  on public.xp_awards (user_id, created_at desc);
create index if not exists post_comments_user_xp_idx
  on public.post_comments (user_id)
  where approved and not moderator_removed;
create index if not exists reactions_post_like_xp_idx
  on public.reactions (post_id)
  where type = 'like';

alter table public.badges enable row level security;
alter table public.user_badges enable row level security;
alter table public.xp_awards enable row level security;

drop policy if exists badges_read_catalog on public.badges;
create policy badges_read_catalog
  on public.badges
  for select
  to authenticated
  using (true);

drop policy if exists user_badges_read_own on public.user_badges;
create policy user_badges_read_own
  on public.user_badges
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists xp_awards_read_own on public.xp_awards;
create policy xp_awards_read_own
  on public.xp_awards
  for select
  to authenticated
  using (user_id = (select auth.uid()));

revoke all on public.badges, public.user_badges, public.xp_awards from anon, authenticated;
grant select on public.badges, public.user_badges, public.xp_awards to authenticated;

create or replace function public.award_profile_xp(
  p_user_id uuid,
  p_action text,
  p_source_id uuid,
  p_points integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_award_id uuid;
  v_total_xp integer;
  v_level integer;
  v_badge_id text;
  v_action_count bigint;
begin
  if p_user_id is null
    or p_source_id is null
    or not (
      (p_action = 'post' and p_points = 10)
      or (p_action = 'comment' and p_points = 5)
      or (p_action = 'like_received' and p_points = 2)
    )
  then
    raise exception 'Invalid social XP award';
  end if;

  insert into public.xp_awards (user_id, action, source_id, points)
  values (p_user_id, p_action, p_source_id, p_points)
  on conflict (user_id, action, source_id) do nothing
  returning id into v_award_id;

  if v_award_id is null then
    return;
  end if;

  update public.profiles
  set xp_points = xp_points + p_points,
      level = public.social_level_for_xp(xp_points + p_points)
  where id = p_user_id
  returning xp_points, level into v_total_xp, v_level;

  if not found then
    raise exception 'Could not award XP to a missing profile';
  end if;

  update public.xp_awards
  set total_xp = v_total_xp,
      level = v_level
  where id = v_award_id;

  if p_action = 'post' then
    select count(*) into v_action_count
    from public.posts
    where author_id = p_user_id and status = 'published';

    if v_action_count >= 1 then
      insert into public.user_badges (user_id, badge_id)
      values (p_user_id, 'first-post')
      on conflict do nothing;
    end if;
    if v_action_count >= 10 then
      insert into public.user_badges (user_id, badge_id)
      values (p_user_id, 'steady-creator')
      on conflict do nothing;
    end if;
  elsif p_action = 'comment' then
    select count(*) into v_action_count
    from public.post_comments
    where user_id = p_user_id
      and approved
      and not moderator_removed;

    if v_action_count >= 1 then
      insert into public.user_badges (user_id, badge_id)
      values (p_user_id, 'first-comment')
      on conflict do nothing;
    end if;
    if v_action_count >= 10 then
      insert into public.user_badges (user_id, badge_id)
      values (p_user_id, 'community-voice')
      on conflict do nothing;
    end if;
  elsif p_action = 'like_received' then
    select count(*) into v_action_count
    from public.reactions as reaction
    join public.posts as post on post.id = reaction.post_id
    where post.author_id = p_user_id
      and reaction.type = 'like';

    if v_action_count >= 10 then
      insert into public.user_badges (user_id, badge_id)
      values (p_user_id, 'community-favorite')
      on conflict do nothing;
    end if;
  end if;
end;
$$;

revoke all on function public.award_profile_xp(uuid, text, uuid, integer)
  from public, anon, authenticated;

create or replace function public.award_published_post_xp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'published' then
    if tg_op = 'INSERT' then
      perform public.award_profile_xp(new.author_id, 'post', new.id, 10);
    elsif old.status is distinct from 'published' then
      perform public.award_profile_xp(new.author_id, 'post', new.id, 10);
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.award_published_post_xp() from public, anon, authenticated;

drop trigger if exists posts_award_published_xp on public.posts;
create trigger posts_award_published_xp
  after insert or update of status on public.posts
  for each row
  execute function public.award_published_post_xp();

create or replace function public.award_approved_comment_xp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.approved and not new.moderator_removed then
    if tg_op = 'INSERT' then
      perform public.award_profile_xp(new.user_id, 'comment', new.id, 5);
    elsif not old.approved or old.moderator_removed then
      perform public.award_profile_xp(new.user_id, 'comment', new.id, 5);
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.award_approved_comment_xp() from public, anon, authenticated;

drop trigger if exists post_comments_award_xp on public.post_comments;
create trigger post_comments_award_xp
  after insert or update of approved, moderator_removed on public.post_comments
  for each row
  execute function public.award_approved_comment_xp();

create or replace function public.award_received_like_xp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_post_author_id uuid;
begin
  if new.type = 'like' then
    select author_id into v_post_author_id
    from public.posts
    where id = new.post_id and status = 'published';

    if v_post_author_id is not null and v_post_author_id <> new.user_id then
      perform public.award_profile_xp(v_post_author_id, 'like_received', new.id, 2);
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.award_received_like_xp() from public, anon, authenticated;

drop trigger if exists reactions_award_received_like_xp on public.reactions;
create trigger reactions_award_received_like_xp
  after insert or update of type on public.reactions
  for each row
  execute function public.award_received_like_xp();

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
      and tablename = 'xp_awards'
  ) then
    execute 'alter publication supabase_realtime add table public.xp_awards';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;

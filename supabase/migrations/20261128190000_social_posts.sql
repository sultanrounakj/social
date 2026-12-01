begin;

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
  );
$$;

revoke all on function public.is_genz_social_member() from public, anon, authenticated;
grant execute on function public.is_genz_social_member() to authenticated;

create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id) on delete cascade,
  author_name text not null default 'Community member',
  author_avatar_url text,
  category text not null default 'Building' check (length(btrim(category)) between 1 and 40),
  title text not null check (length(btrim(title)) between 1 and 140),
  excerpt text not null default '' check (length(excerpt) <= 420),
  status text not null default 'published' check (status in ('published', 'hidden')),
  created_at timestamptz not null default now()
);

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
  before insert or update of author_id on public.posts
  for each row
  execute function public.set_social_post_author();

create index if not exists posts_feed_created_at_idx
  on public.posts (created_at desc)
  where status = 'published';
create index if not exists posts_author_id_created_at_idx
  on public.posts (author_id, created_at desc);

alter table public.posts enable row level security;

drop policy if exists posts_social_read on public.posts;
create policy posts_social_read
  on public.posts
  for select
  to authenticated
  using (
    (status = 'published' and (select public.is_genz_social_member()))
    or (select public.is_admin())
  );

drop policy if exists posts_author_insert on public.posts;
create policy posts_author_insert
  on public.posts
  for insert
  to authenticated
  with check (
    author_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and status = 'published'
  );

drop policy if exists posts_author_update on public.posts;
create policy posts_author_update
  on public.posts
  for update
  to authenticated
  using (author_id = (select auth.uid()) or (select public.is_admin()))
  with check (author_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists posts_author_delete on public.posts;
create policy posts_author_delete
  on public.posts
  for delete
  to authenticated
  using (author_id = (select auth.uid()) or (select public.is_admin()));

revoke all on public.posts from anon, authenticated;
grant select, delete on public.posts to authenticated;
grant insert (author_id, category, title, excerpt, status) on public.posts to authenticated;
grant update (category, title, excerpt, status) on public.posts to authenticated;

notify pgrst, 'reload schema';
commit;

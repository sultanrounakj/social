begin;

do $$
begin
  create type public.social_article_status as enum ('draft', 'published');
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.articles (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (length(btrim(title)) between 2 and 180),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  cover_url text check (cover_url is null or length(cover_url) <= 2048),
  body_md text not null default '' check (length(body_md) <= 50000),
  status public.social_article_status not null default 'draft',
  published_at timestamptz,
  created_at timestamptz not null default now(),
  constraint articles_published_at_consistent check (
    (status = 'draft' and published_at is null)
    or (status = 'published' and published_at is not null)
  )
);

create table if not exists public.article_likes (
  article_id uuid not null references public.articles(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (article_id, user_id)
);

create table if not exists public.article_comments (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 3000),
  created_at timestamptz not null default now()
);

create index if not exists articles_author_published_idx
  on public.articles(author_id, published_at desc)
  where status = 'published';
create index if not exists article_likes_user_article_idx
  on public.article_likes(user_id, article_id);
create index if not exists article_comments_article_created_idx
  on public.article_comments(article_id, created_at);

alter table public.articles enable row level security;
alter table public.article_likes enable row level security;
alter table public.article_comments enable row level security;

create or replace function public.can_view_social_article(target_article_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.articles as article
    where article.id = target_article_id
      and (
        article.author_id = (select auth.uid())
        or (
          article.status = 'published'
          and not (select public.is_social_user_blocked(article.author_id))
          and not exists (
            select 1
            from public.user_mutes as mute
            where (
              (mute.muter_id = (select auth.uid()) and mute.muted_id = article.author_id)
              or (mute.muter_id = article.author_id and mute.muted_id = (select auth.uid()))
            )
          )
        )
      )
  );
$$;

create or replace function public.can_view_social_article_actor(target_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not (select public.is_social_user_blocked(target_user_id))
    and not exists (
      select 1
      from public.user_mutes as mute
      where (
        (mute.muter_id = (select auth.uid()) and mute.muted_id = target_user_id)
        or (mute.muter_id = target_user_id and mute.muted_id = (select auth.uid()))
      )
    );
$$;

create or replace function public.can_view_social_article_cover(target_object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.articles as article
    where article.cover_url = target_object_name
      and (select public.can_view_social_article(article.id))
  );
$$;

revoke all on function public.can_view_social_article(uuid) from public, anon, authenticated;
revoke all on function public.can_view_social_article_actor(uuid) from public, anon, authenticated;
revoke all on function public.can_view_social_article_cover(text) from public, anon, authenticated;
grant execute on function public.can_view_social_article(uuid) to anon, authenticated;
grant execute on function public.can_view_social_article_actor(uuid) to anon, authenticated;
grant execute on function public.can_view_social_article_cover(text) to anon, authenticated;

drop policy if exists articles_author_or_published_read on public.articles;
create policy articles_author_or_published_read
  on public.articles
  for select
  to anon, authenticated
  using ((select public.can_view_social_article(id)));

drop policy if exists articles_verified_author_insert on public.articles;
create policy articles_verified_author_insert
  on public.articles
  for insert
  to authenticated
  with check (
    author_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
  );

drop policy if exists articles_verified_author_update on public.articles;
create policy articles_verified_author_update
  on public.articles
  for update
  to authenticated
  using (
    author_id = (select auth.uid())
    and (select public.is_verified())
  )
  with check (
    author_id = (select auth.uid())
    and (select public.is_verified())
  );

drop policy if exists articles_verified_author_delete on public.articles;
create policy articles_verified_author_delete
  on public.articles
  for delete
  to authenticated
  using (
    author_id = (select auth.uid())
    and (select public.is_verified())
  );

drop policy if exists article_likes_visible_read on public.article_likes;
create policy article_likes_visible_read
  on public.article_likes
  for select
  to anon, authenticated
  using (
    (select public.can_view_social_article(article_id))
    and (select public.can_view_social_article_actor(user_id))
  );

drop policy if exists article_likes_verified_insert on public.article_likes;
create policy article_likes_verified_insert
  on public.article_likes
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_verified())
    and (select public.can_view_social_article(article_id))
    and exists (
      select 1 from public.articles as article
      where article.id = article_id and article.status = 'published'
    )
  );

drop policy if exists article_likes_owner_delete on public.article_likes;
create policy article_likes_owner_delete
  on public.article_likes
  for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select public.can_view_social_article(article_id))
  );

drop policy if exists article_comments_visible_read on public.article_comments;
create policy article_comments_visible_read
  on public.article_comments
  for select
  to anon, authenticated
  using (
    (select public.can_view_social_article(article_id))
    and (select public.can_view_social_article_actor(author_id))
  );

drop policy if exists article_comments_verified_insert on public.article_comments;
create policy article_comments_verified_insert
  on public.article_comments
  for insert
  to authenticated
  with check (
    author_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and (select public.can_view_social_article(article_id))
    and exists (
      select 1 from public.articles as article
      where article.id = article_id and article.status = 'published'
    )
  );

revoke all on public.articles, public.article_likes, public.article_comments
  from public, anon, authenticated;
grant select on public.articles, public.article_likes, public.article_comments to anon, authenticated;
grant all on public.articles, public.article_likes, public.article_comments to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'article-covers',
  'article-covers',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists article_covers_read_visible on storage.objects;
create policy article_covers_read_visible
  on storage.objects
  for select
  to anon, authenticated
  using (
    bucket_id = 'article-covers'
    and (select public.can_view_social_article_cover(storage.objects.name))
  );

drop policy if exists article_covers_guard_anon_select on storage.objects;
create policy article_covers_guard_anon_select
  on storage.objects
  as restrictive
  for select
  to anon
  using (
    bucket_id <> 'article-covers'
    or (select public.can_view_social_article_cover(storage.objects.name))
  );

drop policy if exists article_covers_guard_authenticated_select on storage.objects;
create policy article_covers_guard_authenticated_select
  on storage.objects
  as restrictive
  for select
  to authenticated
  using (
    bucket_id <> 'article-covers'
    or (select public.can_view_social_article_cover(storage.objects.name))
  );

drop policy if exists article_covers_guard_anon_write on storage.objects;
create policy article_covers_guard_anon_write
  on storage.objects
  as restrictive
  for insert
  to anon
  with check (bucket_id <> 'article-covers');

drop policy if exists article_covers_guard_authenticated_insert on storage.objects;
create policy article_covers_guard_authenticated_insert
  on storage.objects
  as restrictive
  for insert
  to authenticated
  with check (bucket_id <> 'article-covers');

drop policy if exists article_covers_guard_anon_update on storage.objects;
create policy article_covers_guard_anon_update
  on storage.objects
  as restrictive
  for update
  to anon
  using (bucket_id <> 'article-covers')
  with check (bucket_id <> 'article-covers');

drop policy if exists article_covers_guard_authenticated_update on storage.objects;
create policy article_covers_guard_authenticated_update
  on storage.objects
  as restrictive
  for update
  to authenticated
  using (bucket_id <> 'article-covers')
  with check (bucket_id <> 'article-covers');

drop policy if exists article_covers_guard_anon_delete on storage.objects;
create policy article_covers_guard_anon_delete
  on storage.objects
  as restrictive
  for delete
  to anon
  using (bucket_id <> 'article-covers');

drop policy if exists article_covers_guard_authenticated_delete on storage.objects;
create policy article_covers_guard_authenticated_delete
  on storage.objects
  as restrictive
  for delete
  to authenticated
  using (bucket_id <> 'article-covers');

notify pgrst, 'reload schema';
commit;

begin;

alter table public.profiles
  add column if not exists search_vector tsvector;
alter table public.posts
  add column if not exists search_vector tsvector;
alter table public.hashtags
  add column if not exists search_vector tsvector;

create or replace function public.set_profile_search_vector()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.search_vector := to_tsvector(
    'simple',
    concat_ws(' ', new.full_name, new.username, new.bio)
  );
  return new;
end;
$$;

create or replace function public.set_post_search_vector()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'published' then
    new.search_vector := to_tsvector(
      'simple',
      concat_ws(' ', new.title, new.excerpt)
    );
  else
    new.search_vector := null;
  end if;
  return new;
end;
$$;

create or replace function public.set_hashtag_search_vector()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.search_vector := to_tsvector('simple', new.tag);
  return new;
end;
$$;

revoke all on function public.set_profile_search_vector() from public, anon, authenticated;
revoke all on function public.set_post_search_vector() from public, anon, authenticated;
revoke all on function public.set_hashtag_search_vector() from public, anon, authenticated;

drop trigger if exists profiles_set_search_vector on public.profiles;
create trigger profiles_set_search_vector
  before insert or update of full_name, username, bio
  on public.profiles
  for each row
  execute function public.set_profile_search_vector();

drop trigger if exists posts_set_search_vector on public.posts;
create trigger posts_set_search_vector
  before insert or update of title, excerpt, status
  on public.posts
  for each row
  execute function public.set_post_search_vector();

drop trigger if exists hashtags_set_search_vector on public.hashtags;
create trigger hashtags_set_search_vector
  before insert or update of tag
  on public.hashtags
  for each row
  execute function public.set_hashtag_search_vector();

update public.profiles
set search_vector = to_tsvector('simple', concat_ws(' ', full_name, username, bio))
where search_vector is distinct from to_tsvector('simple', concat_ws(' ', full_name, username, bio));

update public.posts
set search_vector = case
  when status = 'published'
    then to_tsvector('simple', concat_ws(' ', title, excerpt))
  else null
end
where search_vector is distinct from case
  when status = 'published'
    then to_tsvector('simple', concat_ws(' ', title, excerpt))
  else null
end;

update public.hashtags
set search_vector = to_tsvector('simple', tag)
where search_vector is distinct from to_tsvector('simple', tag);

create index if not exists profiles_search_vector_gin_idx
  on public.profiles using gin (search_vector);
create index if not exists posts_search_vector_published_gin_idx
  on public.posts using gin (search_vector)
  where status = 'published' and search_vector is not null;
create index if not exists hashtags_search_vector_gin_idx
  on public.hashtags using gin (search_vector);

drop policy if exists hashtags_public_read on public.hashtags;
drop policy if exists hashtags_visible_read on public.hashtags;
create policy hashtags_visible_read
  on public.hashtags
  for select
  to authenticated
  using (
    ((select public.is_genz_social_member()) or (select public.is_admin()))
    and exists (
      select 1
      from public.post_hashtags as post_hashtag
      join public.posts as post on post.id = post_hashtag.post_id
      where post_hashtag.hashtag_id = hashtags.id
        and post.status = 'published'
        and (select public.can_view_social_post(post.id))
        and not (select public.is_social_user_blocked(post.author_id))
        and not exists (
          select 1
          from public.user_mutes as mute
          where mute.muter_id = (select auth.uid())
            and mute.muted_id = post.author_id
        )
    )
  );

revoke all on public.hashtags from anon, authenticated;
grant select on public.hashtags to authenticated;

drop policy if exists post_hashtags_public_read on public.post_hashtags;
drop policy if exists post_hashtags_visible_read on public.post_hashtags;
create policy post_hashtags_visible_read
  on public.post_hashtags
  for select
  to authenticated
  using (
    ((select public.is_genz_social_member()) or (select public.is_admin()))
    and exists (
      select 1
      from public.posts as post
      where post.id = post_hashtags.post_id
        and post.status = 'published'
        and (select public.can_view_social_post(post.id))
        and not (select public.is_social_user_blocked(post.author_id))
        and not exists (
          select 1
          from public.user_mutes as mute
          where mute.muter_id = (select auth.uid())
            and mute.muted_id = post.author_id
        )
    )
  );
revoke all on public.post_hashtags from anon, authenticated;
grant select on public.post_hashtags to authenticated;

create or replace function public.search_all(query text, viewer_id uuid)
returns table (
  kind text,
  result_id uuid,
  title text,
  subtitle text,
  description text,
  created_at timestamptz,
  rank real
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_viewer_id uuid := viewer_id;
  v_query tsquery;
begin
  if v_viewer_id is null or v_viewer_id is distinct from (select auth.uid()) then
    raise exception 'Search viewer must match the authenticated user'
      using errcode = '42501';
  end if;
  if not (select public.is_genz_social_member())
    and not (select public.is_admin())
  then
    raise exception 'A community account is required to search'
      using errcode = '42501';
  end if;

  if length(btrim(coalesce(query, ''))) not between 2 and 100 then
    return;
  end if;

  v_query := websearch_to_tsquery('simple', btrim(query));
  if numnode(v_query) = 0 then
    return;
  end if;

  return query
  with visible_posts as (
    select post.id,
      post.author_id,
      post.title,
      post.category,
      post.excerpt,
      post.created_at,
      ts_rank_cd(post.search_vector, v_query)::real as rank
    from public.posts as post
    where post.status = 'published'
      and post.search_vector @@ v_query
      and (select public.can_view_social_post(post.id))
      and not (select public.is_social_user_blocked(post.author_id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = v_viewer_id
          and mute.muted_id = post.author_id
      )
  ),
  visible_profiles as (
    select profile.id,
      coalesce(nullif(btrim(profile.full_name), ''), 'Community member') as display_name,
      profile.username,
      coalesce(profile.bio, '') as bio,
      profile.created_at,
      ts_rank_cd(profile.search_vector, v_query)::real as rank
    from public.profiles as profile
    where profile.role = 'genz'
      and profile.deleted_at is null
      and profile.search_vector @@ v_query
      and (select public.can_view_social_profile(profile.id))
      and not (select public.is_social_user_blocked(profile.id))
      and not exists (
        select 1
        from public.user_mutes as mute
        where mute.muter_id = v_viewer_id
          and mute.muted_id = profile.id
      )
  ),
  visible_hashtags as (
    select hashtag.id,
      hashtag.tag,
      hashtag.created_at,
      count(visible_post.id)::bigint as visible_post_count,
      ts_rank_cd(hashtag.search_vector, v_query)::real as rank
    from public.hashtags as hashtag
    join public.post_hashtags as post_hashtag on post_hashtag.hashtag_id = hashtag.id
    join visible_posts as visible_post on visible_post.id = post_hashtag.post_id
    where hashtag.search_vector @@ v_query
    group by hashtag.id, hashtag.tag, hashtag.created_at, hashtag.search_vector
  ),
  results as (
    select 'person'::text as kind,
      profile.id as result_id,
      profile.display_name as title,
      case
        when profile.username is not null then '@' || profile.username
        else 'Community profile'
      end as subtitle,
      profile.bio as description,
      profile.created_at,
      profile.rank
    from visible_profiles as profile
    union all
    select 'post'::text,
      post.id,
      post.title,
      post.category,
      post.excerpt,
      post.created_at,
      post.rank
    from visible_posts as post
    union all
    select 'hashtag'::text,
      hashtag.id,
      '#' || hashtag.tag,
      'Hashtag',
      hashtag.visible_post_count::text || case
        when hashtag.visible_post_count = 1 then ' visible post'
        else ' visible posts'
      end,
      hashtag.created_at,
      hashtag.rank
    from visible_hashtags as hashtag
  ),
  ranked_results as (
    select result.*,
      row_number() over (
        partition by result.kind
        order by result.rank desc, result.created_at desc nulls last
      ) as kind_position
    from results as result
  )
  select result.kind,
    result.result_id,
    result.title,
    result.subtitle,
    result.description,
    result.created_at,
    result.rank
  from ranked_results as result
  where result.kind_position <= 15
  order by result.rank desc, result.created_at desc nulls last
  limit 45;
end;
$$;

revoke all on function public.search_all(text, uuid) from public, anon, authenticated;
grant execute on function public.search_all(text, uuid) to authenticated;
revoke all on function public.set_profile_search_vector() from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;

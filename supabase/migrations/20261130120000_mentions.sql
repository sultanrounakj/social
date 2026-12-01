begin;

alter table public.notifications
  drop constraint if exists notifications_type_check;
alter table public.notifications
  add constraint notifications_type_check
  check (type in ('follow_request', 'follow', 'follow_accepted', 'like', 'comment', 'message', 'mention'));

create table if not exists public.mentions (
  id uuid primary key default gen_random_uuid(),
  post_id uuid references public.posts (id) on delete cascade,
  comment_id uuid references public.post_comments (id) on delete cascade,
  mentioned_user_id uuid not null references public.profiles (id) on delete cascade,
  mentioner_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  constraint mentions_exactly_one_source check ((post_id is null) <> (comment_id is null))
);

create unique index if not exists mentions_post_recipient_unique
  on public.mentions (post_id, mentioned_user_id)
  where post_id is not null;
create unique index if not exists mentions_comment_recipient_unique
  on public.mentions (comment_id, mentioned_user_id)
  where comment_id is not null;
create index if not exists mentions_recipient_created_idx
  on public.mentions (mentioned_user_id, created_at desc);

alter table public.mentions enable row level security;
revoke all on public.mentions from public, anon, authenticated;

create or replace function public.sync_social_mentions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source_id uuid := (to_jsonb(new) ->> 'id')::uuid;
  v_mentioner_id uuid;
  v_post_id uuid;
  v_comment_id uuid;
  v_text text;
  v_parts text[];
  v_username text;
  v_mentioned_user_id uuid;
  v_mention_id uuid;
begin
  if tg_table_name = 'posts' then
    v_mentioner_id := nullif(to_jsonb(new) ->> 'author_id', '')::uuid;
    v_post_id := v_source_id;
    v_text := concat_ws(
      ' ',
      to_jsonb(new) ->> 'title',
      to_jsonb(new) ->> 'excerpt'
    );
  else
    v_mentioner_id := nullif(to_jsonb(new) ->> 'user_id', '')::uuid;
    v_comment_id := v_source_id;
    v_post_id := nullif(to_jsonb(new) ->> 'post_id', '')::uuid;
    v_text := to_jsonb(new) ->> 'body';
  end if;

  if v_mentioner_id is null
    or (select auth.uid()) is distinct from v_mentioner_id
    or not (select public.is_verified())
    or not exists (
      select 1
      from auth.users as auth_user
      where auth_user.id = v_mentioner_id
        and auth_user.email_confirmed_at is not null
    )
  then
    return new;
  end if;

  for v_parts in
    select regexp_matches(v_text, '(^|[^a-zA-Z0-9_])@([a-zA-Z0-9_]{3,20})($|[^a-zA-Z0-9_])', 'g')
  loop
    v_username := lower(v_parts[2]);
    select profile.id
    into v_mentioned_user_id
    from public.profiles as profile
    where profile.username = v_username
      and profile.role = 'genz'
      and profile.deleted_at is null
      and profile.id <> v_mentioner_id
      and not (select public.is_social_user_blocked(profile.id));

    if not found then
      continue;
    end if;

    v_mention_id := null;
    if v_comment_id is null then
      insert into public.mentions (post_id, mentioned_user_id, mentioner_id)
      values (v_post_id, v_mentioned_user_id, v_mentioner_id)
      on conflict (post_id, mentioned_user_id) where post_id is not null do nothing
      returning id into v_mention_id;
    else
      insert into public.mentions (comment_id, mentioned_user_id, mentioner_id)
      values (v_comment_id, v_mentioned_user_id, v_mentioner_id)
      on conflict (comment_id, mentioned_user_id) where comment_id is not null do nothing
      returning id into v_mention_id;
    end if;

    if v_mention_id is not null
      and not (select public.is_social_user_blocked(v_mentioned_user_id))
    then
      insert into public.notifications (recipient_id, actor_id, type, post_id)
      values (v_mentioned_user_id, v_mentioner_id, 'mention', v_post_id);
    end if;
  end loop;

  if v_comment_id is null then
    delete from public.mentions as mention
    where mention.post_id = v_post_id
      and not exists (
        select 1
        from regexp_matches(v_text, '(^|[^a-zA-Z0-9_])@([a-zA-Z0-9_]{3,20})($|[^a-zA-Z0-9_])', 'g') as matches(captures)
        join public.profiles as profile
          on profile.username = lower(matches.captures[2])
         and profile.id = mention.mentioned_user_id
        where not (select public.is_social_user_blocked(profile.id))
      );
  else
    delete from public.mentions as mention
    where mention.comment_id = v_comment_id
      and not exists (
        select 1
        from regexp_matches(v_text, '(^|[^a-zA-Z0-9_])@([a-zA-Z0-9_]{3,20})($|[^a-zA-Z0-9_])', 'g') as matches(captures)
        join public.profiles as profile
          on profile.username = lower(matches.captures[2])
         and profile.id = mention.mentioned_user_id
        where not (select public.is_social_user_blocked(profile.id))
      );
  end if;

  return new;
end;
$$;

revoke all on function public.sync_social_mentions() from public, anon, authenticated;

drop trigger if exists posts_create_mentions on public.posts;
create trigger posts_create_mentions
  after insert or update of title, excerpt, author_id
  on public.posts
  for each row
  execute function public.sync_social_mentions();

drop trigger if exists post_comments_create_mentions on public.post_comments;
create trigger post_comments_create_mentions
  after insert or update of body, user_id, post_id
  on public.post_comments
  for each row
  execute function public.sync_social_mentions();

create or replace function public.get_visible_mention_usernames(p_usernames text[])
returns table (username text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct profile.username
  from unnest(coalesce(p_usernames, '{}'::text[])) as requested(username)
  join public.profiles as profile
    on profile.username = lower(requested.username)
  where profile.role = 'genz'
    and profile.deleted_at is null
    and not (select public.is_social_user_blocked(profile.id))
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    );
$$;

revoke all on function public.get_visible_mention_usernames(text[]) from public, anon, authenticated;
grant execute on function public.get_visible_mention_usernames(text[]) to authenticated;

notify pgrst, 'reload schema';
commit;

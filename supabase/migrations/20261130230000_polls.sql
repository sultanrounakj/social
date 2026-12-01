begin;

create table if not exists public.polls (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null unique references public.posts (id) on delete cascade,
  question text not null check (length(btrim(question)) between 1 and 140),
  ends_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint polls_end_after_create check (ends_at > created_at)
);

create table if not exists public.poll_options (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references public.polls (id) on delete cascade,
  text text not null check (length(btrim(text)) between 1 and 120),
  order_index integer not null check (order_index between 1 and 4),
  unique (poll_id, id),
  unique (poll_id, order_index)
);

create table if not exists public.poll_votes (
  poll_id uuid not null references public.polls (id) on delete cascade,
  option_id uuid not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (poll_id, user_id),
  constraint poll_votes_option_belongs_to_poll
    foreign key (poll_id, option_id)
    references public.poll_options (poll_id, id)
    on delete cascade
);

create index if not exists polls_ends_at_idx on public.polls (ends_at);
create index if not exists poll_votes_option_idx on public.poll_votes (poll_id, option_id);

alter table public.polls enable row level security;
alter table public.poll_options enable row level security;
alter table public.poll_votes enable row level security;

drop policy if exists polls_read_visible_post on public.polls;
create policy polls_read_visible_post
  on public.polls
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.posts as post
      where post.id = polls.post_id
        and (select public.can_view_social_post(post.id))
    )
  );

drop policy if exists polls_insert_verified_post_author on public.polls;
create policy polls_insert_verified_post_author
  on public.polls
  for insert
  to authenticated
  with check (
    (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.posts as post
      where post.id = polls.post_id
        and post.author_id = (select auth.uid())
        and post.status = 'published'
        and post.deleted_at is null
    )
  );

drop policy if exists poll_options_read_visible_post on public.poll_options;
create policy poll_options_read_visible_post
  on public.poll_options
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.polls as poll
      join public.posts as post on post.id = poll.post_id
      where poll.id = poll_options.poll_id
        and (select public.can_view_social_post(post.id))
    )
  );

drop policy if exists poll_options_insert_verified_post_author on public.poll_options;
create policy poll_options_insert_verified_post_author
  on public.poll_options
  for insert
  to authenticated
  with check (
    (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.polls as poll
      join public.posts as post on post.id = poll.post_id
      where poll.id = poll_options.poll_id
        and post.author_id = (select auth.uid())
        and post.status = 'published'
        and post.deleted_at is null
    )
  );

drop policy if exists poll_votes_read_own_visible_post on public.poll_votes;
create policy poll_votes_read_own_visible_post
  on public.poll_votes
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    and not (select public.is_social_user_blocked(user_id))
    and exists (
      select 1
      from public.polls as poll
      join public.posts as post on post.id = poll.post_id
      where poll.id = poll_votes.poll_id
        and (select public.can_view_social_post(post.id))
    )
  );

drop policy if exists poll_votes_insert_verified_visible_post on public.poll_votes;
create policy poll_votes_insert_verified_visible_post
  on public.poll_votes
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.polls as poll
      join public.posts as post on post.id = poll.post_id
      where poll.id = poll_votes.poll_id
        and poll.ends_at > pg_catalog.now()
        and (select public.can_view_social_post(post.id))
    )
  );

revoke all on public.polls, public.poll_options, public.poll_votes
  from public, anon, authenticated;
grant select on public.polls, public.poll_options, public.poll_votes to authenticated;
grant all on public.polls, public.poll_options, public.poll_votes to service_role;

create or replace function public.create_social_poll_post(
  p_author_id uuid,
  p_question text,
  p_category text,
  p_excerpt text,
  p_options text[],
  p_duration_seconds integer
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

  insert into public.posts (author_id, category, title, excerpt, status)
  values (p_author_id, btrim(p_category), btrim(p_question), btrim(p_excerpt), 'published')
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

create or replace function public.cast_social_poll_vote(
  p_poll_id uuid,
  p_option_id uuid,
  p_user_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  poll_end timestamptz;
begin
  if p_poll_id is null or p_option_id is null or p_user_id is null then
    raise exception 'Invalid poll vote' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from auth.users as auth_user
    join public.profiles as profile on profile.id = auth_user.id
    where auth_user.id = p_user_id
      and auth_user.email_confirmed_at is not null
      and profile.role = 'genz'
  ) then
    raise exception 'Verified community access is required' using errcode = '42501';
  end if;

  select poll.ends_at into poll_end
  from public.polls as poll
  where poll.id = p_poll_id
  for update;
  if not found then
    raise exception 'Poll not found' using errcode = '22023';
  end if;
  if poll_end <= pg_catalog.clock_timestamp() then
    raise exception 'POLL_EXPIRED' using errcode = 'P0001';
  end if;
  if exists (
    select 1
    from public.poll_votes as vote
    where vote.poll_id = p_poll_id
      and vote.user_id = p_user_id
  ) then
    raise exception 'POLL_ALREADY_VOTED' using errcode = 'P0001';
  end if;
  if not exists (
    select 1
    from public.poll_options as poll_option
    where poll_option.poll_id = p_poll_id
      and poll_option.id = p_option_id
  ) then
    raise exception 'Poll option not found' using errcode = '22023';
  end if;

  if not public.check_rate_limit(
    'user:' || p_user_id::text || ':poll_votes',
    100,
    3600
  ) then
    raise exception 'POLL_RATE_LIMIT_EXCEEDED' using errcode = 'P0001';
  end if;

  insert into public.poll_votes (poll_id, option_id, user_id)
  values (p_poll_id, p_option_id, p_user_id);
  return true;
end;
$$;

create or replace function public.get_social_poll_results(p_post_ids uuid[])
returns table (
  post_id uuid,
  poll_id uuid,
  question text,
  ends_at timestamptz,
  total_votes bigint,
  my_option_id uuid,
  options jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select poll.post_id,
         poll.id,
         poll.question,
         poll.ends_at,
         coalesce(sum(option_results.vote_count), 0)::bigint,
         (
           select vote.option_id
           from public.poll_votes as vote
           where vote.poll_id = poll.id
             and vote.user_id = (select auth.uid())
         ),
         coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', option_results.id,
               'text', option_results.text,
               'votes', option_results.vote_count
             )
             order by option_results.order_index
           ),
           '[]'::jsonb
         )
  from public.polls as poll
  join public.posts as post on post.id = poll.post_id
  cross join lateral (
    select poll_option.id,
           poll_option.text,
           poll_option.order_index,
           count(vote.user_id)::bigint as vote_count
    from public.poll_options as poll_option
    left join public.poll_votes as vote
      on vote.poll_id = poll_option.poll_id
     and vote.option_id = poll_option.id
     and not (select public.is_social_user_blocked(vote.user_id))
     and not exists (
       select 1
       from public.user_mutes as mute
       where mute.muter_id = (select auth.uid())
         and mute.muted_id = vote.user_id
     )
    where poll_option.poll_id = poll.id
    group by poll_option.id
  ) as option_results
  where post.id = any(coalesce(p_post_ids, '{}'::uuid[]))
    and post.status = 'published'
    and post.deleted_at is null
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and (select public.can_view_social_post(post.id))
  group by poll.id;
$$;

revoke all on function public.create_social_poll_post(uuid, text, text, text, text[], integer)
  from public, anon, authenticated;
grant execute on function public.create_social_poll_post(uuid, text, text, text, text[], integer)
  to service_role;

revoke all on function public.cast_social_poll_vote(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.cast_social_poll_vote(uuid, uuid, uuid)
  to service_role;

revoke all on function public.get_social_poll_results(uuid[])
  from public, anon, authenticated;
grant execute on function public.get_social_poll_results(uuid[])
  to authenticated;

notify pgrst, 'reload schema';
commit;

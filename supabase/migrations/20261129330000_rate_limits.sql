begin;

create table if not exists public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  count integer not null check (count > 0),
  primary key (key, window_start)
);

create index if not exists rate_limits_window_start_idx
  on public.rate_limits(window_start);

alter table public.rate_limits enable row level security;
revoke all on public.rate_limits from public, anon, authenticated;
grant select, insert, update, delete on public.rate_limits to service_role;

create or replace function public.check_rate_limit(
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_window_start timestamptz;
  v_count integer;
begin
  if p_key is null
    or length(btrim(p_key)) not between 1 and 200
    or p_limit is null
    or p_limit not between 1 and 1000000
    or p_window_seconds is null
    or p_window_seconds not between 1 and 2678400
  then
    raise exception 'Invalid rate-limit parameters' using errcode = '22023';
  end if;

  v_window_start := pg_catalog.to_timestamp(
    (pg_catalog.floor(extract(epoch from v_now) / p_window_seconds) * p_window_seconds)::double precision
  );

  delete from public.rate_limits
  where key = p_key
    and window_start < v_window_start;

  insert into public.rate_limits as rate_limit (key, window_start, count)
  values (p_key, v_window_start, 1)
  on conflict (key, window_start) do update
  set count = least(rate_limit.count + 1, p_limit + 1)
  returning count into v_count;

  if pg_catalog.mod(pg_catalog.hashtextextended(p_key, 0), 100) = 0 then
    delete from public.rate_limits
    where window_start < v_now - interval '2 days';
  end if;

  return v_count <= p_limit;
end;
$$;

revoke all on function public.check_rate_limit(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, integer, integer)
  to service_role;

create or replace function public.enforce_sensitive_action_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_key text;
  v_limit integer;
begin
  if v_user_id is null then
    return new;
  end if;

  if tg_table_name = 'posts' then
    v_key := 'user:' || v_user_id::text || ':posts';
    v_limit := 10;
  elsif tg_table_name = 'post_comments' then
    v_key := 'user:' || v_user_id::text || ':comments';
    v_limit := 30;
  elsif tg_table_name = 'direct_messages' then
    v_key := 'user:' || v_user_id::text || ':direct_messages';
    v_limit := 60;
  elsif tg_table_name in ('post_reports', 'comment_reports', 'dm_reports') then
    v_key := 'user:' || v_user_id::text || ':reports';
    v_limit := 10;
  else
    raise exception 'Unsupported rate-limited action table';
  end if;

  if not public.check_rate_limit(v_key, v_limit, 3600) then
    raise exception 'RATE_LIMIT_EXCEEDED' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_sensitive_action_rate_limit()
  from public, anon, authenticated;

drop trigger if exists posts_sensitive_action_rate_limit on public.posts;
create trigger posts_sensitive_action_rate_limit
  before insert on public.posts
  for each row execute function public.enforce_sensitive_action_rate_limit();

drop trigger if exists comments_sensitive_action_rate_limit on public.post_comments;
create trigger comments_sensitive_action_rate_limit
  before insert on public.post_comments
  for each row execute function public.enforce_sensitive_action_rate_limit();

drop trigger if exists direct_messages_sensitive_action_rate_limit on public.direct_messages;
create trigger direct_messages_sensitive_action_rate_limit
  before insert on public.direct_messages
  for each row execute function public.enforce_sensitive_action_rate_limit();

drop trigger if exists post_reports_sensitive_action_rate_limit on public.post_reports;
create trigger post_reports_sensitive_action_rate_limit
  before insert on public.post_reports
  for each row execute function public.enforce_sensitive_action_rate_limit();

drop trigger if exists comment_reports_sensitive_action_rate_limit on public.comment_reports;
create trigger comment_reports_sensitive_action_rate_limit
  before insert on public.comment_reports
  for each row execute function public.enforce_sensitive_action_rate_limit();

drop trigger if exists dm_reports_sensitive_action_rate_limit on public.dm_reports;
create trigger dm_reports_sensitive_action_rate_limit
  before insert on public.dm_reports
  for each row execute function public.enforce_sensitive_action_rate_limit();

create or replace function public.consume_ai_mate_rate_limit()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then
    return false;
  end if;

  return public.check_rate_limit(
    'user:' || v_user_id::text || ':ai_mates',
    20,
    86400
  );
end;
$$;

revoke all on function public.consume_ai_mate_rate_limit() from public, anon, authenticated;
grant execute on function public.consume_ai_mate_rate_limit() to authenticated;

notify pgrst, 'reload schema';
commit;

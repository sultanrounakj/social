begin;

create table if not exists public.ai_mate_rate_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0 check (request_count >= 0)
);

alter table public.ai_mate_rate_limits enable row level security;
revoke all on table public.ai_mate_rate_limits from public, anon, authenticated;

create or replace function public.consume_ai_mate_rate_limit()
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  request_user_id uuid := auth.uid();
  current_request_count integer;
begin
  if request_user_id is null then
    return false;
  end if;

  insert into public.ai_mate_rate_limits (user_id, window_started_at, request_count)
  values (request_user_id, now(), 1)
  on conflict (user_id) do update
  set
    window_started_at = case
      when public.ai_mate_rate_limits.window_started_at <= now() - interval '5 minutes' then now()
      else public.ai_mate_rate_limits.window_started_at
    end,
    request_count = case
      when public.ai_mate_rate_limits.window_started_at <= now() - interval '5 minutes' then 1
      else least(public.ai_mate_rate_limits.request_count + 1, 11)
    end
  returning request_count into current_request_count;

  return current_request_count <= 10;
end;
$$;

revoke all on function public.consume_ai_mate_rate_limit() from public, anon;
grant execute on function public.consume_ai_mate_rate_limit() to authenticated;

commit;

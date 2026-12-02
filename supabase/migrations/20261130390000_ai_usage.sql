begin;

create table if not exists public.ai_usage (
  user_id uuid not null references public.profiles(id) on delete cascade,
  usage_date date not null default current_date,
  provider text not null check (provider in ('groq', 'gemini')),
  tokens_in integer not null default 0 check (tokens_in >= 0),
  tokens_out integer not null default 0 check (tokens_out >= 0),
  message_count integer not null default 0 check (message_count >= 0),
  constraint ai_usage_user_date_provider_unique unique (user_id, usage_date, provider)
);

create index if not exists ai_usage_date_provider_idx
  on public.ai_usage (usage_date desc, provider);
create index if not exists ai_usage_user_date_idx
  on public.ai_usage (user_id, usage_date desc);

alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from public, anon, authenticated;
grant all on public.ai_usage to service_role;

create or replace function public.get_ai_usage_today(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  usage_total integer;
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'Service authorization is required.'
      using errcode = '42501';
  end if;

  select coalesce(sum(usage.message_count), 0)::integer
  into usage_total
  from public.ai_usage as usage
  where usage.user_id = p_user_id
    and usage.usage_date = current_date;

  return usage_total;
end;
$$;

revoke all on function public.get_ai_usage_today(uuid) from public, anon, authenticated;
grant execute on function public.get_ai_usage_today(uuid) to service_role;

create or replace function public.record_ai_usage(
  p_user_id uuid,
  p_provider text,
  p_tokens_in integer,
  p_tokens_out integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'Service authorization is required.'
      using errcode = '42501';
  end if;
  if p_user_id is null
    or p_provider is null
    or p_provider not in ('groq', 'gemini')
    or p_tokens_in is null or p_tokens_in not between 0 and 1000000
    or p_tokens_out is null or p_tokens_out not between 0 and 1000000
  then
    raise exception 'Invalid AI usage values.'
      using errcode = '22023';
  end if;

  insert into public.ai_usage as usage (
    user_id,
    usage_date,
    provider,
    tokens_in,
    tokens_out,
    message_count
  )
  values (p_user_id, current_date, p_provider, p_tokens_in, p_tokens_out, 1)
  on conflict (user_id, usage_date, provider) do update
  set tokens_in = usage.tokens_in + excluded.tokens_in,
      tokens_out = usage.tokens_out + excluded.tokens_out,
      message_count = usage.message_count + 1;
end;
$$;

revoke all on function public.record_ai_usage(uuid, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.record_ai_usage(uuid, text, integer, integer)
  to service_role;

create or replace function public.admin_ai_usage_daily(p_days integer default 7)
returns table (
  usage_date date,
  provider text,
  tokens_in bigint,
  tokens_out bigint,
  message_count bigint,
  estimated_cost_usd numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access is required.'
      using errcode = '42501';
  end if;
  if p_days is null or p_days not between 1 and 90 then
    raise exception 'The reporting period must be between 1 and 90 days.'
      using errcode = '22023';
  end if;

  return query
  select
    usage.usage_date,
    usage.provider,
    sum(usage.tokens_in)::bigint,
    sum(usage.tokens_out)::bigint,
    sum(usage.message_count)::bigint,
    round((
      sum(usage.tokens_in)::numeric
        * case usage.provider when 'groq' then 0.59 when 'gemini' then 0.10 end
      + sum(usage.tokens_out)::numeric
        * case usage.provider when 'groq' then 0.79 when 'gemini' then 0.40 end
    ) / 1000000, 6)
  from public.ai_usage as usage
  where usage.usage_date >= current_date - (p_days - 1)
    and usage.usage_date <= current_date
  group by usage.usage_date, usage.provider
  order by usage.usage_date desc, usage.provider;
end;
$$;

create or replace function public.admin_ai_usage_top_users(p_days integer default 7)
returns table (
  user_id uuid,
  display_name text,
  username text,
  message_count bigint,
  tokens_in bigint,
  tokens_out bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select public.is_admin()) then
    raise exception 'Administrator access is required.'
      using errcode = '42501';
  end if;
  if p_days is null or p_days not between 1 and 90 then
    raise exception 'The reporting period must be between 1 and 90 days.'
      using errcode = '22023';
  end if;

  return query
  select
    profile.id,
    coalesce(profile.full_name, profile.username, 'Community member'),
    profile.username,
    sum(usage.message_count)::bigint,
    sum(usage.tokens_in)::bigint,
    sum(usage.tokens_out)::bigint
  from public.ai_usage as usage
  join public.profiles as profile on profile.id = usage.user_id
  where usage.usage_date >= current_date - (p_days - 1)
    and usage.usage_date <= current_date
  group by profile.id, profile.full_name, profile.username
  order by sum(usage.message_count) desc,
    sum(usage.tokens_in::bigint + usage.tokens_out::bigint) desc
  limit 20;
end;
$$;

revoke all on function public.admin_ai_usage_daily(integer) from public, anon, authenticated;
revoke all on function public.admin_ai_usage_top_users(integer) from public, anon, authenticated;
grant execute on function public.admin_ai_usage_daily(integer) to authenticated;
grant execute on function public.admin_ai_usage_top_users(integer) to authenticated;

create or replace function public.consume_ai_mate_rate_limit()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null or not (select public.is_verified()) then
    return false;
  end if;

  return public.check_rate_limit(
    'user:' || v_user_id::text || ':ai_mates',
    50,
    86400
  );
end;
$$;

revoke all on function public.consume_ai_mate_rate_limit() from public, anon, authenticated;
grant execute on function public.consume_ai_mate_rate_limit() to authenticated;

notify pgrst, 'reload schema';
commit;

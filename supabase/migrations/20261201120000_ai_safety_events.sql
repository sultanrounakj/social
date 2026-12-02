begin;

create table if not exists public.ai_safety_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  message_text text not null check (length(message_text) between 1 and 2000),
  reason text not null check (length(btrim(reason)) between 1 and 80),
  created_at timestamptz not null default now()
);

create index if not exists ai_safety_events_created_at_idx
  on public.ai_safety_events (created_at desc);
create index if not exists ai_safety_events_user_created_idx
  on public.ai_safety_events (user_id, created_at desc);

alter table public.ai_safety_events enable row level security;
revoke all on public.ai_safety_events from public, anon, authenticated;
grant select on public.ai_safety_events to authenticated;
grant insert, select on public.ai_safety_events to service_role;

drop policy if exists ai_safety_events_admin_read on public.ai_safety_events;
create policy ai_safety_events_admin_read
  on public.ai_safety_events
  for select
  to authenticated
  using ((select public.is_admin()));

notify pgrst, 'reload schema';
commit;

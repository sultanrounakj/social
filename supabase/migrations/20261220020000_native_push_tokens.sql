begin;

create table if not exists public.native_push_tokens (
  token text primary key check (length(token) between 20 and 4096),
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists native_push_tokens_user_id_idx
  on public.native_push_tokens (user_id);

alter table public.native_push_tokens enable row level security;

revoke all on public.native_push_tokens from public, anon, authenticated;
grant all on public.native_push_tokens to service_role;

commit;

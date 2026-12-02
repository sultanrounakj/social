begin;

alter table public.profiles
  add column if not exists vault_pin_hash text;

revoke select (vault_pin_hash), insert (vault_pin_hash), update (vault_pin_hash)
  on public.profiles
  from public, anon, authenticated;
grant select (vault_pin_hash), update (vault_pin_hash)
  on public.profiles
  to service_role;

alter table public.direct_messages
  add column if not exists is_vanish_mode boolean not null default false,
  add column if not exists media_path text,
  add column if not exists media_type text,
  add column if not exists vanish_viewed_at timestamptz;

alter table public.direct_messages
  drop constraint if exists direct_messages_media_pair_check;

alter table public.direct_messages
  add constraint direct_messages_media_pair_check
  check ((media_path is null) = (media_type is null));

revoke all on public.direct_messages from public, anon, authenticated;
grant select on public.direct_messages to authenticated;
grant update (read_at) on public.direct_messages to authenticated;
grant all on public.direct_messages to service_role;

create table if not exists public.vault_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles (id) on delete cascade,
  receiver_id uuid not null references public.profiles (id) on delete cascade,
  media_url text not null,
  media_type text not null,
  created_at timestamptz not null default now(),
  constraint vault_messages_distinct_users check (sender_id <> receiver_id),
  constraint vault_messages_media_type_check check (
    media_type in ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')
  )
);

create index if not exists vault_messages_receiver_created_idx
  on public.vault_messages (receiver_id, created_at desc);

alter table public.vault_messages enable row level security;
revoke all on public.vault_messages from public, anon, authenticated;
grant all on public.vault_messages to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'vault-media',
  'vault-media',
  false,
  20971520,
  array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

alter table public.notifications
  add column if not exists direct_message_id uuid
    references public.direct_messages (id) on delete cascade;

alter table public.notifications
  drop constraint if exists notifications_type_check;
alter table public.notifications
  add constraint notifications_type_check
  check (type in (
    'follow_request', 'follow', 'follow_accepted', 'like', 'comment',
    'message', 'mention', 'screenshot_alert'
  ));
alter table public.notifications
  drop constraint if exists notifications_screenshot_unique;
drop index if exists public.notifications_screenshot_unique;
alter table public.notifications
  add constraint notifications_screenshot_unique
  unique (recipient_id, direct_message_id, type);

notify pgrst, 'reload schema';
commit;

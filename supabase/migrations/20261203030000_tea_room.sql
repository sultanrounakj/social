begin;

create table if not exists public.confessions (
  id uuid primary key default gen_random_uuid(),
  college_or_city_tag text not null
    check (college_or_city_tag ~ '^#[A-Za-z][A-Za-z0-9]{1,39}$'),
  content text not null
    check (length(btrim(content)) between 10 and 1200),
  created_at timestamptz not null default now(),
  upvotes integer not null default 0
    check (upvotes >= 0)
);

create index if not exists confessions_created_at_idx
  on public.confessions (created_at desc);

alter table public.confessions enable row level security;

drop policy if exists confessions_read_verified_members on public.confessions;
create policy confessions_read_verified_members
  on public.confessions
  for select
  to authenticated
  using (
    (select public.is_genz_social_member())
    and (select public.is_verified())
  );

revoke all on public.confessions from public, anon, authenticated;
grant select on public.confessions to authenticated;
grant select, insert, update on public.confessions to service_role;

create or replace function public.upvote_confession(p_confession_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_upvotes integer;
begin
  if p_confession_id is null then
    raise exception 'A confession is required' using errcode = '22023';
  end if;

  update public.confessions
  set upvotes = upvotes + 1
  where id = p_confession_id
    and upvotes < 2147483647
  returning upvotes into v_upvotes;

  if not found then
    raise exception 'Confession not found' using errcode = 'P0002';
  end if;

  return v_upvotes;
end;
$$;

revoke all on function public.upvote_confession(uuid) from public, anon, authenticated;
grant execute on function public.upvote_confession(uuid) to service_role;

notify pgrst, 'reload schema';
commit;

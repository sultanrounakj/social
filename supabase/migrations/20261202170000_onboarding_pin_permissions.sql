begin;

alter table public.profiles
  add column if not exists panic_pin text,
  add column if not exists vault_pin_hash text;

revoke select (panic_pin, vault_pin_hash),
  insert (panic_pin, vault_pin_hash),
  update (panic_pin, vault_pin_hash)
  on public.profiles
  from public, anon, authenticated;

grant select (panic_pin, vault_pin_hash),
  update (panic_pin, vault_pin_hash)
  on public.profiles
  to service_role;

notify pgrst, 'reload schema';
commit;

begin;

alter table public.profiles
  add column if not exists has_completed_onboarding boolean not null default false;

revoke select (has_completed_onboarding),
  insert (has_completed_onboarding),
  update (has_completed_onboarding)
  on public.profiles
  from public, anon, authenticated;

grant select (has_completed_onboarding),
  update (has_completed_onboarding)
  on public.profiles
  to service_role;

notify pgrst, 'reload schema';
commit;

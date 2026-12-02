begin;

grant insert on table public.reposts to service_role;
grant select, delete on table public.reposts to authenticated;

drop policy if exists reposts_delete_own on public.reposts;
create policy reposts_delete_own
  on public.reposts
  for delete
  to authenticated
  using (user_id = (select auth.uid()));

notify pgrst, 'reload schema';
commit;

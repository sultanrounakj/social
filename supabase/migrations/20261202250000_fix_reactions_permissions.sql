begin;

grant select, insert, update, delete on table public.reactions to service_role;

notify pgrst, 'reload schema';
commit;

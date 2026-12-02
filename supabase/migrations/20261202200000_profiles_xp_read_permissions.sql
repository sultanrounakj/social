begin;

grant select (xp_points, level) on public.profiles to authenticated;

notify pgrst, 'reload schema';
commit;

begin;

drop policy if exists saved_posts_insert_visible_post on public.saved_posts;
drop policy if exists saved_posts_delete_own on public.saved_posts;

revoke insert, update, delete on public.saved_posts from public, anon, authenticated;
grant select, insert, delete on public.saved_posts to service_role;

notify pgrst, 'reload schema';
commit;

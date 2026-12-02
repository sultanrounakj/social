begin;

alter table public.posts
  drop constraint if exists posts_title_check;

alter table public.posts
  add constraint posts_title_check
  check (title = '' or length(btrim(title)) between 1 and 140);

alter table public.posts
  alter column title set default '';

notify pgrst, 'reload schema';
commit;

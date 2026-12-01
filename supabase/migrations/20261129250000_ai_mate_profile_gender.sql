begin;

alter table public.profiles
  add column if not exists ai_mate_gender text not null default 'unspecified'
  check (ai_mate_gender in ('male', 'female', 'other', 'unspecified'));

grant update (ai_mate_gender) on public.profiles to authenticated;

notify pgrst, 'reload schema';
commit;

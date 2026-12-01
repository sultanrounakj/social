begin;

create table if not exists public.resumes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  url text not null unique,
  filename text not null check (length(btrim(filename)) between 1 and 255),
  is_primary boolean not null default false,
  uploaded_at timestamptz not null default now(),
  constraint resumes_user_path_check check (
    url ~* (
      '^' || user_id::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](pdf|doc|docx)$'
    )
  )
);

create index if not exists resumes_user_uploaded_idx
  on public.resumes(user_id, uploaded_at desc);
create unique index if not exists resumes_one_primary_per_user_idx
  on public.resumes(user_id)
  where is_primary;

alter table public.resumes enable row level security;
revoke all on public.resumes from public, anon, authenticated;
grant select on public.resumes to authenticated;
grant all on public.resumes to service_role;

drop policy if exists resumes_owner_or_job_poster_read on public.resumes;
create policy resumes_owner_or_job_poster_read
  on public.resumes
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1
      from public.job_applications as application
      where application.applicant_id = resumes.user_id
        and application.resume_url = resumes.url
        and (select public.can_manage_social_job(application.job_id))
    )
  );

drop policy if exists resumes_verified_owner_insert on public.resumes;
create policy resumes_verified_owner_insert
  on public.resumes
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
  );

drop policy if exists resumes_verified_owner_update on public.resumes;
create policy resumes_verified_owner_update
  on public.resumes
  for update
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select public.is_verified())
  )
  with check (
    user_id = (select auth.uid())
    and (select public.is_verified())
  );

drop policy if exists resumes_verified_owner_delete on public.resumes;
create policy resumes_verified_owner_delete
  on public.resumes
  for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select public.is_verified())
  );

create or replace function public.set_primary_resume(
  target_user_id uuid,
  target_resume_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.resumes
  set is_primary = false
  where user_id = target_user_id
    and is_primary;

  update public.resumes
  set is_primary = true
  where id = target_resume_id
    and user_id = target_user_id;

  if not found then
    raise exception 'Resume not found for this user' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.set_primary_resume(uuid, uuid) from public, anon, authenticated;
grant execute on function public.set_primary_resume(uuid, uuid) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'resumes',
  'resumes',
  false,
  5242880,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists resumes_owner_insert on storage.objects;
drop policy if exists resumes_owner_update on storage.objects;
drop policy if exists resumes_owner_delete on storage.objects;

drop policy if exists resumes_authenticated_insert_guard on storage.objects;
create policy resumes_authenticated_insert_guard
  on storage.objects
  as restrictive
  for insert
  to authenticated
  with check (bucket_id <> 'resumes');

drop policy if exists resumes_authenticated_update_guard on storage.objects;
create policy resumes_authenticated_update_guard
  on storage.objects
  as restrictive
  for update
  to authenticated
  using (bucket_id <> 'resumes')
  with check (bucket_id <> 'resumes');

drop policy if exists resumes_authenticated_delete_guard on storage.objects;
create policy resumes_authenticated_delete_guard
  on storage.objects
  as restrictive
  for delete
  to authenticated
  using (bucket_id <> 'resumes');

notify pgrst, 'reload schema';
commit;

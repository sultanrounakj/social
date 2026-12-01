begin;

do $$
begin
  create type public.social_job_employment_type as enum (
    'full-time',
    'part-time',
    'contract',
    'internship'
  );
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create type public.social_job_status as enum ('open', 'closed');
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  create type public.social_job_application_status as enum (
    'submitted',
    'reviewed',
    'rejected',
    'hired'
  );
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  page_id uuid references public.pages(id) on delete set null,
  posted_by uuid not null references public.profiles(id) on delete cascade,
  title text not null check (length(btrim(title)) between 2 and 120),
  description text not null check (length(btrim(description)) between 1 and 10000),
  location text not null default '' check (length(location) <= 180),
  is_remote boolean not null default false,
  employment_type public.social_job_employment_type not null,
  salary_range text not null default '' check (length(salary_range) <= 120),
  status public.social_job_status not null default 'open',
  created_at timestamptz not null default now()
);

create table if not exists public.job_applications (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  applicant_id uuid not null references public.profiles(id) on delete cascade,
  resume_url text not null check (length(resume_url) between 1 and 2048),
  cover_note text not null default '' check (length(cover_note) <= 3000),
  status public.social_job_application_status not null default 'submitted',
  created_at timestamptz not null default now(),
  constraint job_applications_job_applicant_unique unique(job_id, applicant_id)
);

create index if not exists jobs_status_created_idx
  on public.jobs(status, created_at desc);
create index if not exists jobs_page_created_idx
  on public.jobs(page_id, created_at desc)
  where page_id is not null;
create index if not exists jobs_posted_by_created_idx
  on public.jobs(posted_by, created_at desc);
create index if not exists job_applications_applicant_created_idx
  on public.job_applications(applicant_id, created_at desc);
create index if not exists job_applications_job_created_idx
  on public.job_applications(job_id, created_at desc);

alter table public.jobs enable row level security;
alter table public.job_applications enable row level security;

create or replace function public.can_manage_social_job(target_job_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.jobs as job
    where job.id = target_job_id
      and (
        job.posted_by = (select auth.uid())
        or (
          job.page_id is not null
          and (select public.can_manage_social_page(job.page_id))
        )
      )
  );
$$;

create or replace function public.can_view_social_job_application(
  target_job_id uuid,
  target_applicant_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select target_applicant_id = (select auth.uid())
    or (select public.can_manage_social_job(target_job_id));
$$;

create or replace function public.can_view_social_job(target_job_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.jobs as job
    where job.id = target_job_id
      and (
        job.status = 'open'
        or job.posted_by = (select auth.uid())
        or (select public.can_manage_social_job(job.id))
        or exists (
          select 1
          from public.job_applications as application
          where application.job_id = job.id
            and application.applicant_id = (select auth.uid())
        )
      )
  );
$$;

revoke all on function public.can_manage_social_job(uuid) from public, anon, authenticated;
revoke all on function public.can_view_social_job_application(uuid, uuid) from public, anon, authenticated;
revoke all on function public.can_view_social_job(uuid) from public, anon, authenticated;
grant execute on function public.can_manage_social_job(uuid) to authenticated;
grant execute on function public.can_view_social_job_application(uuid, uuid) to authenticated;
grant execute on function public.can_view_social_job(uuid) to anon, authenticated;

drop policy if exists jobs_visible_open_or_owned on public.jobs;
create policy jobs_visible_open_or_owned
  on public.jobs
  for select
  to anon, authenticated
  using ((select public.can_view_social_job(id)));

drop policy if exists jobs_verified_creator_insert on public.jobs;
create policy jobs_verified_creator_insert
  on public.jobs
  for insert
  to authenticated
  with check (
    posted_by = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and (
      page_id is null
      or (select public.can_manage_social_page(page_id))
    )
  );

drop policy if exists jobs_verified_admin_update on public.jobs;
create policy jobs_verified_admin_update
  on public.jobs
  for update
  to authenticated
  using (
    (select public.can_manage_social_job(id))
    and (select public.is_verified())
  )
  with check (
    (select public.can_manage_social_job(id))
    and (select public.is_verified())
  );

drop policy if exists jobs_admin_delete on public.jobs;
create policy jobs_admin_delete
  on public.jobs
  for delete
  to authenticated
  using (
    (select public.can_manage_social_job(id))
    and (select public.is_verified())
  );

drop policy if exists job_applications_applicant_or_poster_read on public.job_applications;
create policy job_applications_applicant_or_poster_read
  on public.job_applications
  for select
  to authenticated
  using (
    (select public.can_view_social_job_application(job_id, applicant_id))
  );

drop policy if exists job_applications_verified_applicant_insert on public.job_applications;
create policy job_applications_verified_applicant_insert
  on public.job_applications
  for insert
  to authenticated
  with check (
    applicant_id = (select auth.uid())
    and (select public.is_genz_social_member())
    and (select public.is_verified())
    and exists (
      select 1
      from public.jobs as job
      where job.id = job_id
        and job.status = 'open'
    )
  );

drop policy if exists job_applications_verified_poster_update on public.job_applications;
create policy job_applications_verified_poster_update
  on public.job_applications
  for update
  to authenticated
  using (
    (select public.can_manage_social_job(job_id))
    and (select public.is_verified())
  )
  with check (
    (select public.can_manage_social_job(job_id))
    and (select public.is_verified())
  );

revoke all on public.jobs, public.job_applications from public, anon, authenticated;
grant select on public.jobs to anon, authenticated;
grant select on public.job_applications to authenticated;
grant all on public.jobs, public.job_applications to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'resumes',
  'resumes',
  false,
  10485760,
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

drop policy if exists resumes_owner_select on storage.objects;
create policy resumes_owner_select
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'resumes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists resumes_owner_insert on storage.objects;
create policy resumes_owner_insert
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'resumes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.is_verified())
  );

drop policy if exists resumes_owner_update on storage.objects;
create policy resumes_owner_update
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'resumes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'resumes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists resumes_owner_delete on storage.objects;
create policy resumes_owner_delete
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'resumes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists resumes_guard_anon_access on storage.objects;
create policy resumes_guard_anon_access
  on storage.objects
  as restrictive
  for all
  to anon
  using (bucket_id <> 'resumes')
  with check (bucket_id <> 'resumes');

drop policy if exists resumes_guard_authenticated_access on storage.objects;
create policy resumes_guard_authenticated_access
  on storage.objects
  as restrictive
  for all
  to authenticated
  using (
    bucket_id <> 'resumes'
    or (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id <> 'resumes'
    or (
      (storage.foldername(name))[1] = (select auth.uid())::text
      and (select public.is_verified())
    )
  );

notify pgrst, 'reload schema';
commit;

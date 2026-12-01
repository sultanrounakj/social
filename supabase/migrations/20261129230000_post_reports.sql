begin;

create table if not exists public.post_reports (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  reason text not null check (reason in ('spam', 'harassment', 'inappropriate', 'false_information', 'other')),
  details text not null default '' check (length(details) <= 400),
  status text not null default 'open' check (status in ('open', 'dismissed', 'hidden')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles (id) on delete set null,
  constraint post_reports_one_per_user unique (post_id, reporter_id)
);

create index if not exists post_reports_status_created_idx
  on public.post_reports (status, created_at desc);

alter table public.post_reports enable row level security;

drop policy if exists post_reports_read_own_or_admin on public.post_reports;
create policy post_reports_read_own_or_admin
  on public.post_reports
  for select
  to authenticated
  using (reporter_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists post_reports_insert_visible_post on public.post_reports;
create policy post_reports_insert_visible_post
  on public.post_reports
  for insert
  to authenticated
  with check (
    reporter_id = (select auth.uid())
    and ((select public.is_genz_social_member()) or (select public.is_admin()))
    and status = 'open'
    and exists (
      select 1
      from public.posts as post
      where post.id = post_id
        and post.author_id <> (select auth.uid())
        and post.status = 'published'
        and (select public.can_view_social_profile(post.author_id))
    )
  );

drop policy if exists posts_author_update on public.posts;
create policy posts_author_update
  on public.posts
  for update
  to authenticated
  using (author_id = (select auth.uid()) or (select public.is_admin()))
  with check (
    (author_id = (select auth.uid()) and status = 'published')
    or (select public.is_admin())
  );

revoke all on public.post_reports from anon, authenticated;
grant select, insert on public.post_reports to authenticated;

create or replace function public.list_post_reports()
returns table (
  report_id uuid,
  post_id uuid,
  post_title text,
  post_author_id uuid,
  post_author_name text,
  reporter_id uuid,
  reporter_name text,
  reason text,
  details text,
  status text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;

  return query
  select
    report.id,
    report.post_id,
    post.title,
    post.author_id,
    post.author_name,
    report.reporter_id,
    coalesce(
      nullif(btrim(reporter.full_name), ''),
      nullif(btrim(reporter_user.raw_user_meta_data ->> 'display_name'), ''),
      'Community member'
    ),
    report.reason,
    report.details,
    report.status,
    report.created_at
  from public.post_reports as report
  join public.posts as post on post.id = report.post_id
  join public.profiles as reporter on reporter.id = report.reporter_id
  join auth.users as reporter_user on reporter_user.id = reporter.id
  order by (report.status = 'open') desc, report.created_at desc
  limit 100;
end;
$$;

create or replace function public.resolve_post_report(p_report_id uuid, p_decision text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_post_id uuid;
  v_status text;
begin
  if (select auth.uid()) is null or not (select public.is_admin()) then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;

  if p_decision is null or p_decision not in ('dismiss', 'hide_post') then
    raise exception 'Choose a valid moderation action';
  end if;

  select report.post_id, report.status
  into v_post_id, v_status
  from public.post_reports as report
  where report.id = p_report_id
  for update;

  if not found then
    raise exception 'The post report was not found';
  end if;

  if v_status <> 'open' then
    return false;
  end if;

  if p_decision = 'hide_post' then
    update public.posts
    set status = 'hidden'
    where id = v_post_id
      and status = 'published';
  end if;

  update public.post_reports
  set status = case when p_decision = 'hide_post' then 'hidden' else 'dismissed' end,
      reviewed_at = now(),
      reviewed_by = (select auth.uid())
  where id = p_report_id;

  return true;
end;
$$;

revoke all on function public.list_post_reports() from public, anon, authenticated;
revoke all on function public.resolve_post_report(uuid, text) from public, anon, authenticated;
grant execute on function public.list_post_reports() to authenticated;
grant execute on function public.resolve_post_report(uuid, text) to authenticated;

notify pgrst, 'reload schema';
commit;

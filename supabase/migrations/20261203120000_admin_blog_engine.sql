begin;

do $$
begin
  create type public.blog_status as enum ('draft', 'published');
exception
  when duplicate_object then null;
end;
$$;

create table if not exists public.blogs (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 12 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  meta_description text not null check (length(btrim(meta_description)) between 50 and 200),
  content_md text not null check (length(btrim(content_md)) between 1000 and 50000),
  cover_image_url text,
  keywords text[] not null default '{}',
  faq jsonb not null default '[]'::jsonb check (jsonb_typeof(faq) = 'array'),
  generation_key text unique,
  status public.blog_status not null default 'draft',
  published_at timestamptz,
  created_at timestamptz not null default now(),
  constraint blogs_published_at_required check (status <> 'published' or published_at is not null),
  constraint blogs_keywords_limit check (cardinality(keywords) <= 15)
);

create index if not exists blogs_published_at_idx
  on public.blogs (published_at desc)
  where status = 'published';
create index if not exists blogs_created_at_idx on public.blogs (created_at desc);

alter table public.blogs enable row level security;
revoke all on public.blogs from public, anon, authenticated;
grant select on public.blogs to anon, authenticated;
grant insert, update, delete on public.blogs to authenticated;
grant all on public.blogs to service_role;

drop policy if exists "Anyone can read published blogs" on public.blogs;
create policy "Anyone can read published blogs"
  on public.blogs for select
  to anon, authenticated
  using (status = 'published');

drop policy if exists "Admins can manage all blogs" on public.blogs;
create policy "Admins can manage all blogs"
  on public.blogs for all
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid from cron.job where jobname = 'generate-blog-ten-times-daily'
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;

  perform cron.schedule(
    'generate-blog-ten-times-daily',
    '0 0,2,4,7,9,12,14,16,19,21 * * *',
    $job$
      select net.http_post(
        url := (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'supabase_url'
        ) || '/functions/v1/generate-blog',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            select decrypted_secret
            from vault.decrypted_secrets
            where name = 'service_role_key'
          )
        ),
        body := jsonb_build_object('source', 'pg_cron')
      );
    $job$
  );
end;
$$;

commit;

begin;

alter table public.pages
  add column if not exists industry text,
  add column if not exists company_size_range text,
  add column if not exists website_url text,
  add column if not exists headquarters text,
  add column if not exists founded_year integer,
  add column if not exists tagline text;

alter table public.pages
  drop constraint if exists pages_company_size_range_check,
  add constraint pages_company_size_range_check
    check (company_size_range is null or company_size_range in ('1-10', '11-50', '51-200', '201-500', '500+')),
  drop constraint if exists pages_founded_year_check,
  add constraint pages_founded_year_check
    check (founded_year is null or founded_year between 1800 and 2200);

notify pgrst, 'reload schema';
commit;

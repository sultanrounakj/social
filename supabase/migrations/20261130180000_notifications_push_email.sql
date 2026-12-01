begin;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null check (length(endpoint) between 1 and 2048),
  keys jsonb not null check (jsonb_typeof(keys) = 'object'),
  created_at timestamptz not null default now(),
  constraint push_subscriptions_user_endpoint_unique unique (user_id, endpoint)
);

create table if not exists public.notification_preferences (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  follow_email boolean not null default false,
  follow_push boolean not null default false,
  dm_email boolean not null default false,
  dm_push boolean not null default false,
  mention_email boolean not null default false,
  mention_push boolean not null default false,
  comments_email boolean not null default false,
  comments_push boolean not null default false,
  marketing_email boolean not null default false,
  digest_frequency text not null default 'daily'
    check (digest_frequency in ('daily', 'weekly'))
);

alter table public.push_subscriptions enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.notifications
  add column if not exists email_digest_sent_at timestamptz;

drop policy if exists push_subscriptions_read_own on public.push_subscriptions;
create policy push_subscriptions_read_own
  on public.push_subscriptions
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists push_subscriptions_insert_verified_own on public.push_subscriptions;
create policy push_subscriptions_insert_verified_own
  on public.push_subscriptions
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_verified())
  );

drop policy if exists push_subscriptions_update_own on public.push_subscriptions;
create policy push_subscriptions_update_own
  on public.push_subscriptions
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists push_subscriptions_delete_own on public.push_subscriptions;
create policy push_subscriptions_delete_own
  on public.push_subscriptions
  for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists notification_preferences_owner on public.notification_preferences;
create policy notification_preferences_owner
  on public.notification_preferences
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.push_subscriptions, public.notification_preferences from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant select, insert, update, delete on public.notification_preferences to authenticated;

create or replace function public.can_create_social_notification(
  p_recipient_id uuid,
  p_actor_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_recipient_id is not null
    and (
      p_actor_id is null
      or (
        not exists (
          select 1
          from public.user_blocks as block_row
          where (block_row.blocker_id = p_recipient_id and block_row.blocked_id = p_actor_id)
             or (block_row.blocker_id = p_actor_id and block_row.blocked_id = p_recipient_id)
        )
        and not exists (
          select 1
          from public.user_mutes as mute_row
          where mute_row.muter_id = p_recipient_id
            and mute_row.muted_id = p_actor_id
        )
      )
    );
$$;

revoke all on function public.can_create_social_notification(uuid, uuid) from public, anon, authenticated;

create or replace function public.filter_blocked_social_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select public.can_create_social_notification(new.recipient_id, new.actor_id)) then
    return null;
  end if;
  return new;
end;
$$;

revoke all on function public.filter_blocked_social_notification() from public, anon, authenticated;

drop trigger if exists notifications_filter_blocked_actor on public.notifications;
create trigger notifications_filter_blocked_actor
  before insert on public.notifications
  for each row
  execute function public.filter_blocked_social_notification();

create or replace function public.dispatch_social_notification_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_supabase_url text;
  v_service_role_key text;
begin
  select decrypted_secret into v_supabase_url
  from vault.decrypted_secrets
  where name = 'supabase_url';

  select decrypted_secret into v_service_role_key
  from vault.decrypted_secrets
  where name = 'service_role_key';

  if nullif(v_supabase_url, '') is null or nullif(v_service_role_key, '') is null then
    raise warning 'Push dispatch skipped: Supabase URL or service-role key is missing from Vault';
    return new;
  end if;

  begin
    perform net.http_post(
      url := v_supabase_url || '/functions/v1/send-push',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || v_service_role_key
      ),
      body := jsonb_build_object('notification_id', new.id)
    );
  exception when others then
    raise warning 'Could not queue push notification %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

revoke all on function public.dispatch_social_notification_push() from public, anon, authenticated;

drop trigger if exists notifications_dispatch_push on public.notifications;
create trigger notifications_dispatch_push
  after insert on public.notifications
  for each row
  execute function public.dispatch_social_notification_push();

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid from cron.job where jobname = 'email-digest-daily'
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;

  perform cron.schedule(
    'email-digest-daily',
    '0 9 * * *',
    $job$
      select net.http_post(
        url := (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'supabase_url'
        ) || '/functions/v1/email-digest',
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

notify pgrst, 'reload schema';
commit;

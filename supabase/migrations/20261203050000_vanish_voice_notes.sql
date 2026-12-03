begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'voice-notes',
  'voice-notes',
  false,
  10485760,
  array['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

alter table public.storage_cleanup_queue
  drop constraint if exists storage_cleanup_queue_bucket_id_check;
alter table public.storage_cleanup_queue
  add constraint storage_cleanup_queue_bucket_id_check
  check (bucket_id in ('post-images', 'post-videos', 'post-video-thumbnails', 'voice-notes'));
grant insert, update on public.storage_cleanup_queue to service_role;

create or replace function public.queue_voice_note_cleanup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_path text;
  v_delete_after timestamptz;
  v_is_voice_note boolean;
begin
  if tg_op = 'DELETE' then
    v_path := old.media_path;
    v_is_voice_note := (old.media_type like 'audio/%') is true;
    v_delete_after := now();
  elsif tg_op = 'INSERT' then
    v_path := new.media_path;
    v_is_voice_note := new.is_vanish_mode is true and (new.media_type like 'audio/%') is true;
    v_delete_after := new.created_at + interval '30 days';
  else
    if old.vanish_viewed_at is not null or new.vanish_viewed_at is null then
      return new;
    end if;
    v_path := new.media_path;
    v_is_voice_note := new.is_vanish_mode is true and (new.media_type like 'audio/%') is true;
    v_delete_after := new.vanish_viewed_at + interval '10 seconds';
  end if;

  if v_is_voice_note is not true or v_path is null then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  if v_path !~* '^[0-9a-f-]{36}/dm/[0-9a-f-]{36}/[0-9a-f-]{36}[.](webm|m4a|ogg|mp3|wav)$' then
    raise exception 'A voice note has an invalid storage path.';
  end if;

  insert into public.storage_cleanup_queue as queued (
    bucket_id,
    object_path,
    source_post_id,
    delete_after
  )
  values ('voice-notes', v_path, null, v_delete_after)
  on conflict (bucket_id, object_path) do update
  set delete_after = least(queued.delete_after, excluded.delete_after);

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.queue_voice_note_cleanup() from public, anon, authenticated;

drop trigger if exists direct_messages_queue_voice_note_insert on public.direct_messages;
create trigger direct_messages_queue_voice_note_insert
  after insert on public.direct_messages
  for each row
  execute function public.queue_voice_note_cleanup();

drop trigger if exists direct_messages_queue_voice_note_open on public.direct_messages;
create trigger direct_messages_queue_voice_note_open
  after update of vanish_viewed_at on public.direct_messages
  for each row
  execute function public.queue_voice_note_cleanup();

drop trigger if exists direct_messages_queue_voice_note_delete on public.direct_messages;
create trigger direct_messages_queue_voice_note_delete
  before delete on public.direct_messages
  for each row
  execute function public.queue_voice_note_cleanup();

notify pgrst, 'reload schema';
commit;

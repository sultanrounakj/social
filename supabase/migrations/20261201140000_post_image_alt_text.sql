begin;

alter table public.post_images
  add column if not exists alt_text text not null default ''
  check (char_length(alt_text) <= 500);

grant select (post_id, image_path, order_index, moderation_status, alt_text)
  on public.post_images to authenticated;

notify pgrst, 'reload schema';
commit;

begin;

create table if not exists public.highlights (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  title text not null,
  cover_url text,
  created_at timestamptz not null default now(),
  constraint highlights_title_length check (
    length(btrim(title)) between 1 and 50
  )
);

create table if not exists public.highlight_items (
  highlight_id uuid not null references public.highlights (id) on delete cascade,
  story_id uuid not null references public.stories (id) on delete cascade,
  order_index integer not null default 0,
  primary key (highlight_id, story_id),
  constraint highlight_items_order_nonnegative check (order_index >= 0)
);

create index if not exists highlights_user_created_idx
  on public.highlights (user_id, created_at desc);
create index if not exists highlight_items_story_idx
  on public.highlight_items (story_id);
create index if not exists highlight_items_order_idx
  on public.highlight_items (highlight_id, order_index);

alter table public.highlights enable row level security;
alter table public.highlight_items enable row level security;

revoke all on public.highlights, public.highlight_items from public, anon, authenticated;
grant select on public.highlights, public.highlight_items to authenticated;
grant all on public.highlights, public.highlight_items to service_role;

create or replace function public.can_view_social_highlight(target_highlight_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
    and exists (
      select 1
      from public.highlights as highlight
      where highlight.id = target_highlight_id
        and (select public.can_view_social_profile(highlight.user_id))
        and not (select public.is_social_user_blocked(highlight.user_id))
        and not exists (
          select 1
          from public.user_mutes as mute
          where mute.muter_id = (select auth.uid())
            and mute.muted_id = highlight.user_id
        )
    );
$$;

create or replace function public.get_social_highlights(target_user_id uuid)
returns table (
  id uuid,
  user_id uuid,
  title text,
  cover_url text,
  created_at timestamptz,
  item_count bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  select highlight.id,
    highlight.user_id,
    highlight.title,
    highlight.cover_url,
    highlight.created_at,
    count(item.story_id)
  from public.highlights as highlight
  left join public.highlight_items as item on item.highlight_id = highlight.id
  where highlight.user_id = target_user_id
    and (select public.can_view_social_highlight(highlight.id))
  group by highlight.id
  order by highlight.created_at desc;
$$;

create or replace function public.get_social_highlight_stories(target_highlight_id uuid)
returns table (
  story_id uuid,
  media_url text,
  media_type public.story_media_type,
  caption text,
  created_at timestamptz,
  expires_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
    or (
      not (select public.is_genz_social_member())
      and not (select public.is_admin())
    ) then
    raise exception 'A community account is required to view Story Highlights.'
      using errcode = '42501';
  end if;

  return query
  select story.id,
    story.media_url,
    story.media_type,
    story.caption,
    story.created_at,
    story.expires_at
  from public.highlight_items as item
  join public.stories as story on story.id = item.story_id
  where item.highlight_id = target_highlight_id
    and (select public.can_view_social_highlight(target_highlight_id))
  order by item.order_index, story.created_at;
end;
$$;

create or replace function public.can_view_social_story_media(target_media_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.stories as story
    where story.media_url = target_media_path
      and (
        (
          story.expires_at > now()
          and (select public.can_view_social_story(story.id))
        )
        or exists (
          select 1
          from public.highlight_items as item
          join public.highlights as highlight on highlight.id = item.highlight_id
          where item.story_id = story.id
            and (select public.can_view_social_highlight(highlight.id))
        )
      )
  );
$$;

drop policy if exists highlights_select_visible on public.highlights;
create policy highlights_select_visible
  on public.highlights
  for select
  to authenticated
  using ((select public.can_view_social_highlight(highlights.id)));

drop policy if exists highlights_insert_owner_verified on public.highlights;
create policy highlights_insert_owner_verified
  on public.highlights
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_verified())
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
  );

drop policy if exists highlights_update_owner_verified on public.highlights;
create policy highlights_update_owner_verified
  on public.highlights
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

drop policy if exists highlights_delete_owner on public.highlights;
create policy highlights_delete_owner
  on public.highlights
  for delete
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists highlight_items_select_visible on public.highlight_items;
create policy highlight_items_select_visible
  on public.highlight_items
  for select
  to authenticated
  using ((select public.can_view_social_highlight(highlight_items.highlight_id)));

drop policy if exists highlight_items_insert_owner_verified on public.highlight_items;
create policy highlight_items_insert_owner_verified
  on public.highlight_items
  for insert
  to authenticated
  with check (
    (select public.is_verified())
    and (
      (select public.is_genz_social_member())
      or (select public.is_admin())
    )
    and exists (
      select 1
      from public.highlights as highlight
      join public.stories as story on story.id = highlight_items.story_id
      where highlight.id = highlight_items.highlight_id
        and highlight.user_id = (select auth.uid())
        and story.user_id = (select auth.uid())
        and story.expires_at > now()
    )
  );

drop policy if exists highlight_items_delete_owner on public.highlight_items;
create policy highlight_items_delete_owner
  on public.highlight_items
  for delete
  to authenticated
  using (
    exists (
      select 1
      from public.highlights as highlight
      where highlight.id = highlight_items.highlight_id
        and highlight.user_id = (select auth.uid())
    )
  );

create or replace function public.list_expired_unhighlighted_stories_for_cleanup(p_limit integer default 100)
returns table (
  id uuid,
  user_id uuid,
  media_url text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce((select auth.role()), '') <> 'service_role' then
    raise exception 'Service authorization is required.'
      using errcode = '42501';
  end if;

  return query
  select story.id, story.user_id, story.media_url
  from public.stories as story
  where story.expires_at <= now()
    and not exists (
      select 1
      from public.highlight_items as item
      where item.story_id = story.id
    )
  order by story.expires_at
  limit greatest(1, least(coalesce(p_limit, 100), 500));
end;
$$;

revoke all on function public.can_view_social_highlight(uuid) from public, anon, authenticated;
revoke all on function public.get_social_highlights(uuid) from public, anon, authenticated;
revoke all on function public.get_social_highlight_stories(uuid) from public, anon, authenticated;
revoke all on function public.can_view_social_story_media(text) from public, anon, authenticated;
revoke all on function public.list_expired_unhighlighted_stories_for_cleanup(integer) from public, anon, authenticated;

grant execute on function public.can_view_social_highlight(uuid) to authenticated;
grant execute on function public.get_social_highlights(uuid) to authenticated;
grant execute on function public.get_social_highlight_stories(uuid) to authenticated;
grant execute on function public.can_view_social_story_media(text) to authenticated;
grant execute on function public.list_expired_unhighlighted_stories_for_cleanup(integer) to service_role;

notify pgrst, 'reload schema';
commit;

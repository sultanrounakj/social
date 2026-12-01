begin;

create index if not exists social_connections_accepted_follower_idx
  on public.social_connections (follower_id, followee_id)
  where status = 'accepted';
create index if not exists social_connections_accepted_followee_idx
  on public.social_connections (followee_id, follower_id)
  where status = 'accepted';

create or replace function public.get_connection_degree(viewer_id uuid, target_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target_is_private boolean;
  target_degree integer;
begin
  if viewer_id is null
    or target_id is null
    or viewer_id = target_id
    or viewer_id is distinct from (select auth.uid())
    or not (select public.is_genz_social_member())
  then
    return null;
  end if;

  if (select public.is_social_user_blocked(target_id)) then
    return null;
  end if;

  if exists (
    select 1
    from public.user_mutes as mute
    where (mute.muter_id = viewer_id and mute.muted_id = target_id)
       or (mute.muter_id = target_id and mute.muted_id = viewer_id)
  ) then
    return null;
  end if;

  select profile.is_private
  into target_is_private
  from public.profiles as profile
  where profile.id = target_id
    and profile.role = 'genz'
    and profile.deleted_at is null;

  if not found then
    return null;
  end if;

  with recursive connection_path(user_id, depth) as (
    select viewer_id, 0
    union
    select edge.neighbor_id, path.depth + 1
    from connection_path as path
    cross join lateral (
      select connection.followee_id as neighbor_id
      from public.social_connections as connection
      where connection.follower_id = path.user_id
        and connection.status = 'accepted'
      union
      select connection.follower_id as neighbor_id
      from public.social_connections as connection
      where connection.followee_id = path.user_id
        and connection.status = 'accepted'
    ) as edge
    where path.depth < 3
      and edge.neighbor_id <> viewer_id
  )
  select min(path.depth)
  into target_degree
  from connection_path as path
  where path.user_id = target_id
    and path.depth between 1 and 3;

  if target_degree is null or (target_is_private and target_degree <> 1) then
    return null;
  end if;

  return target_degree;
end;
$$;

create or replace function public.get_connection_degrees(target_ids uuid[])
returns table (target_id uuid, connection_degree integer)
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in to view connection degrees' using errcode = '42501';
  end if;
  if cardinality(coalesce(target_ids, '{}'::uuid[])) > 100 then
    raise exception 'A maximum of 100 connection degrees can be requested';
  end if;

  return query
  select requested.target_id,
    public.get_connection_degree((select auth.uid()), requested.target_id)
  from unnest(coalesce(target_ids, '{}'::uuid[])) as requested(target_id);
end;
$$;

revoke all on function public.get_connection_degree(uuid, uuid) from public, anon, authenticated;
revoke all on function public.get_connection_degrees(uuid[]) from public, anon, authenticated;
grant execute on function public.get_connection_degree(uuid, uuid) to authenticated;
grant execute on function public.get_connection_degrees(uuid[]) to authenticated;

notify pgrst, 'reload schema';
commit;

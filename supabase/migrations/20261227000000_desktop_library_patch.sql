-- Applies an edit to a desktop library without the client uploading all of it.
-- Additive: no table or data changes, and clients fall back to a full write without it.
begin;
create function public.patch_desktop_library(expected uuid, next uuid, fields jsonb, upsert jsonb, remove jsonb)
returns uuid
language sql
security invoker
set search_path = ''
as $$
  update public.desktop_library d set
    revision = next,
    snapshot = d.snapshot || fields || case
      when upsert = '[]'::jsonb and remove = '[]'::jsonb then '{}'::jsonb
      -- New records first, then the stored ones in place (web/src/cloud/patch.ts relies on this).
      else jsonb_build_object('refs', (
        -- Records are matched through objects keyed by id: joining the two arrays directly is
        -- planned as a nested loop, which takes minutes when thousands of records change.
        with changed as (
          select coalesce(jsonb_object_agg(item ->> 'id', item), '{}'::jsonb) as by_id
          from jsonb_array_elements(upsert) as u(item)
        ), held as (
          select item, n from jsonb_array_elements(d.snapshot -> 'refs') with ordinality as h(item, n)
        ), held_ids as (
          select coalesce(jsonb_object_agg(item ->> 'id', true), '{}'::jsonb) as by_id from held
        )
        select coalesce(jsonb_agg(merged.item order by merged.stored, merged.n), '[]'::jsonb)
        from (
          select coalesce(changed.by_id -> (held.item ->> 'id'), held.item) as item, true as stored, held.n
          from held, changed
          where not remove ? (held.item ->> 'id')
          union all
          select added.item, false, added.n
          from jsonb_array_elements(upsert) with ordinality as added(item, n), held_ids
          where not held_ids.by_id ? (added.item ->> 'id')
        ) as merged
      ))
    end
  where d.user_id = auth.uid() and d.revision = expected
  returning d.revision;
$$;
revoke all on function public.patch_desktop_library(uuid, uuid, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.patch_desktop_library(uuid, uuid, jsonb, jsonb, jsonb) to authenticated;
commit;

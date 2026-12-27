-- Applies an edit to a desktop library without the client uploading all of it.
-- Additive: no table or data changes, and clients fall back to a full write without it.
--
-- `ids_hash` is the SHA-256 of the record ids the client expects afterwards, in order,
-- joined by newlines. A merge that would give anything else raises and writes nothing.
-- Returns `next`, or null when the stored revision is not `expected`.
begin;
create function public.patch_desktop_library(expected uuid, next uuid, fields jsonb, upsert jsonb, remove jsonb, ids_hash text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  stored jsonb;
  refs jsonb;
begin
  -- Locks the row: a concurrent write waits here, then no longer matches `expected`.
  select d.snapshot into stored from public.desktop_library d
    where d.user_id = auth.uid() and d.revision = expected for update;
  if not found then return null; end if;

  refs := stored -> 'refs';
  if upsert <> '[]'::jsonb or remove <> '[]'::jsonb then
    -- Records are matched through objects keyed by id: joining the two arrays directly is
    -- planned as a nested loop, which takes minutes when thousands of records change.
    -- New records go first, then the stored ones in place (web/src/cloud/patch.ts relies on this).
    with changed as (
      select coalesce(jsonb_object_agg(item ->> 'id', item), '{}'::jsonb) as by_id
      from jsonb_array_elements(upsert) as u(item)
    ), held as (
      select item, n from jsonb_array_elements(refs) with ordinality as h(item, n)
    ), held_ids as (
      select coalesce(jsonb_object_agg(item ->> 'id', true), '{}'::jsonb) as by_id from held
    )
    select coalesce(jsonb_agg(merged.item order by merged.stored, merged.n), '[]'::jsonb) into refs
    from (
      select coalesce(changed.by_id -> (held.item ->> 'id'), held.item) as item, true as stored, held.n
      from held, changed
      where not remove ? (held.item ->> 'id')
      union all
      select added.item, false, added.n
      from jsonb_array_elements(upsert) with ordinality as added(item, n), held_ids
      where not held_ids.by_id ? (added.item ->> 'id')
    ) as merged;
  end if;

  if ids_hash is distinct from (
    select encode(sha256(convert_to(coalesce(string_agg(item ->> 'id', E'\n' order by n), ''), 'UTF8')), 'hex')
    from jsonb_array_elements(refs) with ordinality as r(item, n)
  ) then
    raise exception 'patched library does not match the client';
  end if;

  update public.desktop_library d
    set revision = next, snapshot = stored || fields || jsonb_build_object('refs', refs)
    where d.user_id = auth.uid();
  return (next); -- bare "return next" means something else in PL/pgSQL
end
$$;
revoke all on function public.patch_desktop_library(uuid, uuid, jsonb, jsonb, jsonb, text) from public, anon;
grant execute on function public.patch_desktop_library(uuid, uuid, jsonb, jsonb, jsonb, text) to authenticated;
commit;

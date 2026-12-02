create extension if not exists vector with schema extensions;

-- v1 uses the default 1024-dimensional voyage-multimodal-3.5 embedding space.
alter table public.save add column visual_embedding_v1 extensions.vector(1024);

create function public.clear_deleted_visual_embedding()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.visual_embedding_v1 := null;
  return new;
end;
$$;

create trigger clear_deleted_visual_embedding
before update of deleted_at on public.save
for each row when (new.deleted_at is not null)
execute function public.clear_deleted_visual_embedding();

create function public.search_visual_saves(
  uid uuid, query_embedding extensions.vector(1024), kinds text[]
)
returns table (save_id text, title text, tags text[], similarity double precision)
language sql stable set search_path = '' as $$
  select s.id, s.title, s.tags, 1 - distance.value
  from public.save s
  cross join lateral (select s.visual_embedding_v1 operator(extensions.<=>) query_embedding as value) distance
  where s.user_id = uid
    and s.deleted_at is null
    and s.status = 'ready'
    and (kinds is null or s.kind = any(kinds))
    and s.visual_embedding_v1 is not null
    -- shortcut: provisional cosine floor, calibrate with labelled library searches.
    and distance.value <= 0.70
  order by distance.value, s.id
  limit 50;
$$;

revoke all on function public.search_visual_saves(uuid, extensions.vector, text[]) from public, anon, authenticated;
grant execute on function public.search_visual_saves(uuid, extensions.vector, text[]) to service_role;

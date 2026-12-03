-- Second visual retrieval channel: a vision model writes a caption plus style/mood phrases for each
-- image, and that text is embedded with the same Voyage model as the search queries (text to text).
alter table public.save add column if not exists caption_text text;
alter table public.save add column if not exists caption_embedding_v1 extensions.vector(1024);

create or replace function public.clear_deleted_visual_embedding()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.visual_embedding_v1 := null;
  new.caption_embedding_v1 := null;
  new.caption_text := null;
  return new;
end;
$$;

create or replace function public.search_caption_saves(
  uid uuid, query_embedding extensions.vector(1024), kinds text[]
)
returns table (save_id text, title text, tags text[], similarity double precision)
language sql stable set search_path = '' as $$
  select s.id, s.title, s.tags, 1 - distance.value
  from public.save s
  cross join lateral (select s.caption_embedding_v1 operator(extensions.<=>) query_embedding as value) distance
  where s.user_id = uid
    and s.deleted_at is null
    and s.status = 'ready'
    and (kinds is null or s.kind = any(kinds))
    and s.caption_embedding_v1 is not null
    and distance.value <= 0.92
  order by distance.value, s.id
  limit 120;
$$;

revoke all on function public.search_caption_saves(uuid, extensions.vector, text[]) from public, anon, authenticated;
grant execute on function public.search_caption_saves(uuid, extensions.vector, text[]) to service_role;

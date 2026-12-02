create or replace function public.search_visual_saves(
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
    -- Voyage text-to-image cosine scores around 0.18–0.26 include relevant saved references.
    and distance.value <= 0.82
  order by distance.value, s.id
  limit 50;
$$;

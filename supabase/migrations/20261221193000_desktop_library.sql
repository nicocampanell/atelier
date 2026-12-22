begin;
create table public.desktop_library (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision uuid not null,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and snapshot ? 'refs' and snapshot ? 'boards')
);
alter table public.desktop_library enable row level security;
revoke all on public.desktop_library from anon, authenticated;
grant select, insert, update on public.desktop_library to authenticated;
create policy desktop_owner on public.desktop_library for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
commit;

-- Curling Live: Favoriten pro Benutzer und Cache für die FISG-Daten

-- ------------------------------------------------------------------ Favoriten
create table if not exists public.favorites (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text        not null check (kind in ('team', 'arena', 'player')),
  key        text        not null check (char_length(key) between 1 and 200),
  label      text        not null default '' check (char_length(label) <= 300),
  created_at timestamptz not null default now(),
  primary key (user_id, kind, key)
);

comment on table public.favorites is 'Favorisierte Teams, Arenen und Spieler:innen je Benutzer (auch anonyme Benutzer).';

alter table public.favorites enable row level security;

create policy "favorites_select_own" on public.favorites
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "favorites_insert_own" on public.favorites
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "favorites_update_own" on public.favorites
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "favorites_delete_own" on public.favorites
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.favorites from anon;
grant select, insert, update, delete on public.favorites to authenticated;

-- Änderungen live an andere Geräte desselben Benutzers schicken
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.favorites;
  end if;
end $$;

-- ------------------------------------------------------------------ Cache (nur Edge Function)
create table if not exists public.fisg_cache (
  key        text        primary key,          -- 'ev:<von>:<bis>' oder 'm:<spiel-id>'
  data       jsonb       not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

comment on table public.fisg_cache is 'Zwischenspeicher der Edge Function "fisg". Kein Zugriff für anon/authenticated.';

alter table public.fisg_cache enable row level security; -- keine Policies: nur service_role
revoke all on public.fisg_cache from anon, authenticated;

create index if not exists fisg_cache_expires_idx on public.fisg_cache (expires_at);

-- Alte Einträge aufräumen (optional, falls pg_cron aktiviert ist)
create or replace function public.fisg_cache_cleanup() returns void
language sql security definer set search_path = '' as $$
  delete from public.fisg_cache where expires_at < now() - interval '30 days';
$$;
revoke execute on function public.fisg_cache_cleanup() from public, anon, authenticated;

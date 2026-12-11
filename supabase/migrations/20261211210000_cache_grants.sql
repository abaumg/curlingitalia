-- Neuere Supabase-Projekte vergeben auf neue Tabellen keine Rechte mehr automatisch.
-- Die Edge Function schreibt den Cache mit der Rolle service_role.
grant select, insert, update, delete on public.fisg_cache to service_role;
grant select, insert, update, delete on public.favorites to service_role;

-- Einzelne Spiele lassen sich ebenfalls favorisieren
alter table public.favorites drop constraint if exists favorites_kind_check;
alter table public.favorites add constraint favorites_kind_check check (kind in ('team', 'arena', 'player', 'match'));

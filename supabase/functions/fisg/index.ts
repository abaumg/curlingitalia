// Supabase Edge Function "fisg": liefert die FISG-Curlingdaten als JSON.
//
//   GET /functions/v1/fisg/events?from=YYYY-MM-DD&to=YYYY-MM-DD
//   GET /functions/v1/fisg/matches?ids=1,2,3[&fresh=1]
//
// Ergebnisse werden in der Tabelle public.fisg_cache zwischengespeichert, damit nicht jeder
// Besucher fisg.it abfragt. Ohne SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY (lokaler Test mit
// `deno run`) wird nur im Speicher gecacht.
// deno-lint-ignore-file no-explicit-any
import { createClient } from 'npm:@supabase/supabase-js@2';
import { matchTtl, nowLocalIso, parseBox, parseMatch, status } from '../_shared/fisg.ts';

const BASE = 'https://www.fisg.it';
const AJAX = BASE + '/wp-includes/sportform/ajax/';
const DISCIPLINE_ID = 2; // Curling (inkl. Wheelchair Curling)
const UA = 'Mozilla/5.0 (compatible; curling-live-viewer/1.0)';
const MAX_IDS = 20; // Spielseiten pro Anfrage (CPU-/Zeitlimit der Edge Function)
const PARALLEL = 3; // gleichzeitige Abrufe bei fisg.it

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

// ------------------------------------------------------------------ Cache (Postgres + Speicher)

type Entry = { data: any; expires: number };
const mem = new Map<string, Entry>(); // lebt, solange die Instanz warm ist

const SB_URL = Deno.env.get('SUPABASE_URL');
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const db = SB_URL && SB_KEY ? createClient(SB_URL, SB_KEY, { auth: { persistSession: false } }) : null;

async function cacheGet(keys: string[]): Promise<Map<string, Entry>> {
  const out = new Map<string, Entry>();
  const missing: string[] = [];
  for (const k of keys) { const e = mem.get(k); e ? out.set(k, e) : missing.push(k); }
  if (db && missing.length) {
    for (let i = 0; i < missing.length; i += 200) {
      const { data, error } = await db.from('fisg_cache').select('key,data,expires_at').in('key', missing.slice(i, i + 200));
      if (error) { console.error('cache read', error.message); break; }
      for (const r of data ?? []) {
        const e = { data: r.data, expires: Date.parse(r.expires_at) };
        out.set(r.key, e); mem.set(r.key, e);
      }
    }
  }
  return out;
}

async function cacheSet(rows: { key: string; data: any; ttl: number }[]) {
  if (!rows.length) return;
  for (const r of rows) mem.set(r.key, { data: r.data, expires: Date.now() + r.ttl });
  if (db) {
    const { error } = await db.from('fisg_cache').upsert(rows.map((r) => ({
      key: r.key, data: r.data, expires_at: new Date(Date.now() + r.ttl).toISOString(), updated_at: new Date().toISOString(),
    })));
    if (error) console.error('cache write', error.message);
  }
}

// ------------------------------------------------------------------ fisg.it

async function post(file: string, params: Record<string, string | number>) {
  const res = await fetch(AJAX + file, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
      'User-Agent': UA, Referer: BASE + '/calendario-curling/',
    },
    body: new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString(),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`FISG ${file}: HTTP ${res.status}`);
  const j = await res.json();
  if (j.status !== 0) throw new Error(`FISG ${file}: ${j.errMessage || 'Fehler'}`);
  return j.data as string[];
}

async function fetchEvents(from: string, to: string) {
  const all: any[] = [];
  for (let off = 0; off < 5000; off += 500) {
    const data = await post('getContentCalendarEvents.php', {
      cmd: 'calendarEvents', wp_site_id: 1, discipline_id: DISCIPLINE_ID, date_from: from, date_to: to,
      place: '', mid: '', limit_from: off, limit_to: 500, level_id: 0, format_id: 0, name: '',
      season_id: 0, league_level_id: 0, group_id: 0, calendar_id: 0,
      [`disciplineWP[${DISCIPLINE_ID}][discipline_color]`]: '#f08300',
    });
    all.push(...data.map(parseBox).filter(Boolean));
    if (data.length < 500) break;
  }
  return all;
}

async function fetchMatch(id: number) {
  const res = await fetch(`${BASE}/match/?id=${id}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`FISG match ${id}: HTTP ${res.status}`);
  return parseMatch(await res.text(), id);
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      try { out[k] = { status: 'fulfilled', value: await fn(items[k]) }; } catch (e) { out[k] = { status: 'rejected', reason: e }; }
    }
  }));
  return out;
}

// ------------------------------------------------------------------ Routen

const isDate = (s: string | null) => /^\d{4}-\d\d-\d\d$/.test(s || '');

async function events(url: URL) {
  const from = url.searchParams.get('from'); const to = url.searchParams.get('to');
  if (!isDate(from) || !isDate(to)) return json({ error: 'from/to (YYYY-MM-DD) fehlen' }, 400);
  if (Date.parse(to!) - Date.parse(from!) > 400 * 864e5 || from! > to!) return json({ error: 'Zeitraum ungültig (max. 400 Tage)' }, 400);
  const key = `ev:${from}:${to}`;
  const hit = (await cacheGet([key])).get(key);
  let list: any[];
  if (hit && hit.expires > Date.now()) list = hit.data;
  else {
    try {
      list = await fetchEvents(from!, to!);
      await cacheSet([{ key, data: list, ttl: 20000 }]);
    } catch (e) {
      if (!hit) throw e;
      list = hit.data; // fisg.it nicht erreichbar: alten Stand liefern
    }
  }
  // Status mit den bekannten Spieldetails verfeinern
  const det = await cacheGet(list.map((m) => `m:${m.id}`));
  return json({ now: nowLocalIso(), events: list.map((m) => ({ ...m, status: status(m, det.get(`m:${m.id}`)?.data) })) });
}

async function matches(url: URL) {
  const ids = [...new Set((url.searchParams.get('ids') || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, MAX_IDS);
  const fresh = url.searchParams.get('fresh') === '1';
  const cached = await cacheGet(ids.map((id) => `m:${id}`));
  const result: Record<number, any> = {};
  const todo: number[] = [];
  for (const id of ids) {
    const e = cached.get(`m:${id}`);
    const isFinal = e && status(e.data, e.data) === 'final';
    // "fresh": laufende Spiele höchstens alle 15 s neu holen
    const valid = e && (fresh && !isFinal ? Date.now() - Date.parse(e.data.fetchedAt) < 15000 : e.expires > Date.now());
    if (valid) result[id] = e!.data; else todo.push(id);
  }
  const fetched = await pool(todo, PARALLEL, fetchMatch);
  const rows: { key: string; data: any; ttl: number }[] = [];
  fetched.forEach((r, i) => {
    const id = todo[i];
    if (r.status === 'fulfilled') { result[id] = r.value; rows.push({ key: `m:${id}`, data: r.value, ttl: matchTtl(r.value) }); }
    else {
      const old = cached.get(`m:${id}`);
      result[id] = old ? old.data : { id, error: String((r.reason as Error)?.message || r.reason) };
    }
  });
  await cacheSet(rows);
  const out: Record<number, any> = {};
  for (const id of ids) { const d = result[id]; out[id] = d.error ? d : { ...d, status: status({ date: d.date, score: d.score }, d) }; }
  return json({ now: nowLocalIso(), matches: out });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'GET') return json({ error: 'Nur GET' }, 405);
  const url = new URL(req.url);
  const route = url.pathname.split('/').filter(Boolean).pop();
  try {
    if (route === 'events') return await events(url);
    if (route === 'matches') return await matches(url);
    return json({ error: 'Unbekannter Pfad. Verwende /events oder /matches.' }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message || String(e) }, 502);
  }
});

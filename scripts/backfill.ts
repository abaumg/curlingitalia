// Backfill: holt alle bisherigen Spiele eines Zeitraums bei fisg.it und schreibt die
// Cache-Einträge (wie die Edge Function "fisg" sie anlegt) als NDJSON nach stdout.
//
//   deno run -A scripts/backfill.ts 2026-08-01 2026-12-31 [schon-geholt.ndjson] >> backfill.ndjson
//
// fisg.it antwortet nach rund 30 schnellen Abrufen mit HTTP 429. Das Skript holt deshalb ein
// Spiel nach dem anderen mit Pause und wartet bei 429. Spiele aus der optionalen Datei im
// dritten Argument werden übersprungen (zum Fortsetzen).
//
// Jede Zeile: {"key":"m:<id>","data":{...},"expires_at":"<ISO>"}
// Einspielen mit scripts/backfill_load.py.

import { matchTtl, nowLocalIso, parseBox, parseMatch } from '../supabase/functions/_shared/fisg.ts';

const BASE = 'https://www.fisg.it';
const AJAX = BASE + '/wp-includes/sportform/ajax/';
const UA = 'Mozilla/5.0 (compatible; curling-live-viewer/1.0)';
const PAUSE = 1500; // ms zwischen zwei Abrufen

const [from, to, skipFile] = Deno.args;
if (!/^\d{4}-\d\d-\d\d$/.test(from || '') || !/^\d{4}-\d\d-\d\d$/.test(to || '')) {
  console.error('Aufruf: backfill.ts <von YYYY-MM-DD> <bis YYYY-MM-DD>');
  Deno.exit(1);
}

async function events(): Promise<any[]> {
  const all: any[] = [];
  for (let off = 0; off < 5000; off += 500) {
    const res = await fetch(AJAX + 'getContentCalendarEvents.php', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': UA, Referer: BASE + '/calendario-curling/',
      },
      body: new URLSearchParams({
        cmd: 'calendarEvents', wp_site_id: '1', discipline_id: '2', date_from: from, date_to: to,
        place: '', mid: '', limit_from: String(off), limit_to: '500', level_id: '0', format_id: '0', name: '',
        season_id: '0', league_level_id: '0', group_id: '0', calendar_id: '0',
        'disciplineWP[2][discipline_color]': '#f08300',
      }).toString(),
    });
    const j = await res.json();
    if (j.status !== 0) throw new Error('FISG: ' + (j.errMessage || 'Fehler'));
    all.push(...j.data.map(parseBox).filter(Boolean));
    if (j.data.length < 500) break;
  }
  return all;
}

const now = nowLocalIso();
const skip = new Set<string>();
if (skipFile) {
  for (const line of (await Deno.readTextFile(skipFile)).split('\n')) if (line.trim()) skip.add(JSON.parse(line).key);
}
const list = (await events()).filter((m) => m.date && m.date <= now && !skip.has(`m:${m.id}`));
console.error(`${list.length} Spiele zu holen (${skip.size} übersprungen)`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ok = 0, fail = 0;
for (const m of list) {
  let tries = 0;
  while (true) {
    try {
      const res = await fetch(`${BASE}/match/?id=${m.id}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
      if (res.status === 429 && tries++ < 5) {
        await res.body?.cancel();
        const wait = (Number(res.headers.get('retry-after')) || 30) * 1000;
        console.error(`429, warte ${wait / 1000} s`);
        await sleep(wait);
        continue;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const d = parseMatch(await res.text(), m.id);
      const expires = new Date(Date.now() + matchTtl(d)).toISOString();
      console.log(JSON.stringify({ key: `m:${m.id}`, data: d, expires_at: expires }));
      ok++;
    } catch (e) {
      fail++;
      console.error(`Spiel ${m.id}: ${(e as Error).message}`);
    }
    break;
  }
  if ((ok + fail) % 25 === 0) console.error(`${ok + fail}/${list.length}`);
  await sleep(PAUSE);
}
console.error(`fertig: ${ok} ok, ${fail} Fehler`);

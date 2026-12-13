// Parser und Statuslogik für die FISG-Curlingseiten (fisg.it).
// Wird von der Edge Function genutzt; reines TypeScript ohne Abhängigkeiten.
// deno-lint-ignore-file no-explicit-any

// ---------------------------------------------------------------- Hilfen

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
  deg: '°', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', euro: '€',
  agrave: 'à', aacute: 'á', egrave: 'è', eacute: 'é', igrave: 'ì', iacute: 'í', ograve: 'ò',
  oacute: 'ó', ugrave: 'ù', uacute: 'ú', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö',
  Uuml: 'Ü', szlig: 'ß', Agrave: 'À', Egrave: 'È', Eacute: 'É', ccedil: 'ç', ntilde: 'ñ' };

export function decode(s: any): string {
  return String(s || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m: string, e: string) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENT[e] ?? m;
  });
}
const text = (html: any): string => decode(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
  .replace(/[ \t\r\f\v]+/g, ' ').replace(/ *\n */g, '\n').trim();
const one = (s: any): string => text(s).replace(/\s+/g, ' ').trim();

function dmyToIso(dmy: string, hm?: string): string | null {
  const m = /(\d\d)\/(\d\d)\/(\d{4})/.exec(dmy || '');
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}T${hm || '00:00'}`;
}

// ---------------------------------------------------------------- Parser

export function parseBox(box: string): any {
  const id = Number((/match\/\?id=(\d+)/.exec(box) || [])[1]);
  if (!id) return null;
  const teamsHtml = (/match\/\?id=\d+" class="link-no-decoration">([\s\S]*?)<\/a>/.exec(box) || [])[1] || '';
  const [home, away] = decode(teamsHtml.replace(/\s+/g, ' ')).split(/\s*vs\s*<br\s*\/?>\s*/i).map((t) => one(t));
  const dt = /(\d\d\/\d\d\/\d{4})\s+(\d\d:\d\d)/.exec(box);
  const site = /href='[^']*\/site\/[^']*\?id=(\d+)'\s*>([\s\S]*?)<\/a>/.exec(box);
  const [arena, city] = site ? text(site[2]).split('\n').map((s) => s.trim()) : ['', ''];
  const score = /disc-box__score">\s*(\d+)\s*:\s*(\d+)/.exec(box);
  const desc = /disc-box__description">([\s\S]*?)<\/div>/.exec(box);
  return {
    id,
    league: one((/<small>([\s\S]*?)<\/small>/.exec(box) || [])[1]),
    home: home || '', away: away || '',
    date: dt ? dmyToIso(dt[1], dt[2]) : null,
    siteId: site ? Number(site[1]) : null,
    arena: arena || '', city: city || '',
    description: desc ? one(desc[1]) : '',
    score: score ? [Number(score[1]), Number(score[2])] : null,
  };
}

function cells(rowHtml: string) {
  return [...rowHtml.matchAll(/<t([dh])([^>]*)>([\s\S]*?)<\/t\1>/g)].map((m) => ({ attrs: m[2], html: m[3], text: one(m[3]) }));
}

export function parseMatch(html: string, id: number): any {
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  const h1 = one((/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(main) || [])[1]);
  const h2 = text((/<h2 class="mb-2">([\s\S]*?)<\/h2>/.exec(main) || [])[1]).split('\n');
  const h4raw = (/<h4 class="mb-4">([\s\S]*?)<\/h4>/.exec(main) || [])[1] || '';
  const siteM = /href="\/site\/\?id=(\d+)">([\s\S]*?)<\/a>/.exec(h4raw);
  const h4parts = h4raw.split(/<a[\s\S]*?<\/a>/);
  const info: Record<string, string> = {};
  for (const m of main.matchAll(/alt="([^"]*)" class="me-3" width="30">\s*<div class="">([\s\S]*?)<\/div>/g)) {
    const t = one(m[2]);
    if (m[1] === '' && /Ora d'inizio/i.test(t)) info.start = t.split(':').slice(1).join(':').trim();
    else if (m[1] === '' && /Ora di fine/i.test(t)) info.end = t.split(':').slice(1).join(':').trim();
    else info[m[1]] = t;
  }
  const teamIds = [...(/alt="teams"[\s\S]*?<\/div>\s*<\/div>/.exec(main) || [''])[0].matchAll(/team\/[^"]*\?id=(\d+)/g)].map((m) => Number(m[1]));

  // Endstand-Tabelle
  const tb = (/<div id="tb_content"[\s\S]*?<\/table>/.exec(main) || [''])[0];
  const head = cells((/<thead[\s\S]*?<\/thead>/.exec(tb) || [''])[0]).map((c) => c.text);
  const body = (/<tbody>([\s\S]*?)<\/tbody>/.exec(tb) || [])[1] || '';
  const rows = [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => cells(m[1]));
  const iFinal = head.indexOf('Finale');
  const iEE = head.indexOf('EE');
  const endCols = head.map((h, i) => (/^\d+$/.test(h) ? i : -1)).filter((i) => i >= 0);
  const teams: any[] = rows.map((r, idx) => {
    const tid = (/\?id=(\d+)/.exec(r[1] ? r[1].html : '') || [])[1];
    return {
      id: tid ? Number(tid) : teamIds[idx] || null,
      name: r[1] ? r[1].text : '',
      stone: /table-danger/.test(r[0] ? r[0].attrs : '') ? 'red' : /table-warning/.test(r[0] ? r[0].attrs : '') ? 'yellow' : null,
      hammer: r[0] ? r[0].text === 'H' : false,
      ends: endCols.map((i) => (r[i] ? r[i].text : '')),
      extra: iEE >= 0 && r[iEE] ? r[iEE].text : '',
      total: iFinal >= 0 && r[iFinal] && r[iFinal].text !== '' ? Number(r[iFinal].text) : null,
      stones: r[head.indexOf('Stones')] ? r[head.indexOf('Stones')].text : '',
      lsd: r[head.indexOf('LSD')] ? r[head.indexOf('LSD')].text : '',
      lineup: [],
    };
  });

  // Schiedsrichter
  const judgesHtml = (/id="collapseJudges"[\s\S]*?<\/table>/.exec(main) || [''])[0];
  const officials = [...judgesHtml.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => cells(m[1])).filter((c) => c.length >= 2)
    .map((c) => ({ role: c[0].text, name: c[1].text }));

  // Aufstellungen
  const partHtml = (/id="collapseParticipants"[\s\S]*?<\/table>/.exec(main) || [''])[0];
  const pBody = (/<tbody>([\s\S]*?)<\/tbody>/.exec(partHtml) || [])[1] || '';
  let section = '';
  const staff: any[][] = [[], []];
  for (const m of pBody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const c = cells(m[1]);
    if (c.length === 1) { section = c[0].text; continue; }
    for (let t = 0; t < 2; t++) {
      const role = c[t * 2] ? c[t * 2].text : '';
      const raw = c[t * 2 + 1] ? c[t * 2 + 1].text : '';
      if (!raw) continue;
      const flag = (/\((V?SK)\)\s*$/.exec(raw) || [])[1] || '';
      const p = { role, name: raw.replace(/\s*\((V?SK)\)\s*$/, '').trim(), skip: flag === 'SK', vice: flag === 'VSK' };
      if (/atlet/i.test(section) || !section) { if (teams[t]) teams[t].lineup.push(p); }
      else staff[t].push({ ...p, section });
    }
  }
  teams.forEach((t, i) => { t.staff = staff[i]; });

  const date = info.data ? dmyToIso(info.data, info.ora) : null;
  const start = info.start && info.start !== '00:00' ? info.start : null;
  const end = info.end && info.end !== '00:00' ? info.end : null;
  const playedEnds = teams.length ? teams[0].ends.reduce((n: number, e: string, i: number) => ((e !== '' || (teams[1] && teams[1].ends[i] !== '')) ? i + 1 : n), 0) : 0;
  const scoreM = /(\d+)\s*-\s*(\d+)/.exec(info.risultato || '');
  const score = teams.length === 2 && teams[0].total !== null && teams[1].total !== null ? [teams[0].total, teams[1].total]
    : scoreM ? [Number(scoreM[1]), Number(scoreM[2])] : null;

  return {
    id,
    title: h1,
    competition: (h2[0] || '').trim(),
    season: (h2[1] || '').replace(/Anno sportivo/i, '').trim(),
    round: one(h4parts[0]).replace(/\s*-\s*$/, ''),
    siteId: siteM ? Number(siteM[1]) : null,
    site: siteM ? one(siteM[2]) : '',
    description: one(h4parts[1] || '').replace(/^\s*-\s*/, ''),
    date,
    sheet: info.pista || '',
    start, end,
    score,
    endCount: endCols.length,
    playedEnds,
    teams,
    officials,
    fetchedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------- Status

export function nowLocalIso(): string { // Ortszeit Italien als "YYYY-MM-DDTHH:MM"
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export const minutesBetween = (a: string, b: string): number => (Date.parse(b + ':00Z') - Date.parse(a + ':00Z')) / 60000;

// Spiel laut Spielbericht vorbei, auch wenn FISG (noch) keine Endzeit eingetragen hat:
// aufgegeben (X in einem End), oder alle Ends gespielt und kein Gleichstand.
export function isOver(d: any): boolean {
  const [a, b] = d?.teams || [];
  if (!a || !b) return false;
  if ([...a.ends, ...b.ends].some((e: string) => /^x$/i.test(String(e).trim()))) return true;
  if (!d.endCount || d.playedEnds < d.endCount || a.total == null || b.total == null) return false;
  // Bei Gleichstand nach dem letzten End folgt ein Zusatzend; dessen Punkte zählen in "Finale" mit.
  return a.total !== b.total;
}

export function status(m: any, d?: any): string {
  const now = nowLocalIso();
  const since = m.date ? minutesBetween(m.date, now) : -1e9; // Minuten seit geplantem Beginn
  if (d) {
    if (d.end || isOver(d)) return 'final';
    if (d.start && since < 8 * 60) return 'live';
    if (d.start || d.playedEnds > 0) return since < 8 * 60 ? 'live' : 'final';
  }
  if (m.score) return since > 4 * 60 ? 'final' : since > -15 ? 'live' : 'final';
  if (since > 6 * 60) return 'final';
  if (since >= -10) return 'due'; // sollte laufen, aber noch keine Daten
  return 'scheduled';
}

// ---------------------------------------------------------------- Cache-Dauer

export function matchTtl(d: any): number {
  const st = status({ date: d.date, score: d.score }, d);
  if (st === 'live' || st === 'due') return 15000;
  if (st === 'final') {
    // Beendete Spiele ändern sich praktisch nicht mehr. In der ersten Woche alle 3 Tage
    // neu holen (falls FISG nachträglich korrigiert), danach 90 Tage behalten.
    const ago = d.date ? minutesBetween(d.date, nowLocalIso()) : 0;
    return ago > 7 * 24 * 60 ? 90 * 24 * 3600e3 : 3 * 24 * 3600e3;
  }
  const until = d.date ? -minutesBetween(d.date, nowLocalIso()) : 1e9;
  return until < 90 ? 30000 : until < 24 * 60 ? 5 * 60e3 : 30 * 60e3;
}


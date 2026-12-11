# Curling Live (Supabase-Version)

Alternative Oberfläche für die Curlingergebnisse der FISG (https://www.fisg.it/calendario-curling/).
Die Daten holt eine Supabase Edge Function. Favoriten werden pro Konto in Supabase gespeichert.

```
supabase/
  config.toml                         Function ohne JWT, anonyme Anmeldung (lokal)
  migrations/…_curling_live.sql       Tabellen favorites (RLS) und fisg_cache
  functions/fisg/index.ts             Edge Function: /events und /matches
  functions/_shared/fisg.ts           Parser und Statuslogik für die fisg.it-Seiten
web/
  index.html                          Oberfläche (eine Datei, kein Build)
  config.js                           Supabase-URL und Publishable Key
```

## Aufbau

- **Edge Function `fisg`**: Sie ruft fisg.it ab und liefert JSON.
  - `GET /functions/v1/fisg/events?from=YYYY-MM-DD&to=YYYY-MM-DD` liefert die Spielliste.
  - `GET /functions/v1/fisg/matches?ids=1,2,3[&fresh=1]` liefert Spieldetails, höchstens 20 pro Anfrage.
  - Ergebnisse landen in `public.fisg_cache`, das teilen sich alle Besucher:innen. Spielliste 20 s, laufende Spiele 15 s, beendete 6 h, geplante 5 bis 30 min. Höchstens 3 gleichzeitige Abrufe bei fisg.it. Ist fisg.it nicht erreichbar, liefert die Function den letzten Stand.
- **Favoriten**: Tabelle `public.favorites` mit Row Level Security, jede:r sieht nur die eigenen Einträge.
  - Beim ersten Besuch entsteht automatisch ein **anonymes Konto**, die Favoriten gelten dann für dieses Gerät.
  - Im Favoriten-Fenster lässt sich eine **E-Mail-Adresse** verknüpfen. Damit gelten die Favoriten auf allen Geräten, die Anmeldung läuft per Link ohne Passwort.
  - Gibt es zur Adresse schon ein Konto, kommt ein Anmeldelink, und die Favoriten des Geräts werden übernommen.
  - Änderungen kommen über Realtime sofort auf den anderen Geräten an.
  - Favoriten der alten Version (localStorage) werden beim ersten Start übernommen.

## Permalinks

Alles, was sich merken lässt, hat eine eigene Adresse (Hash-Routing, funktioniert auf jedem statischen Hosting ohne Rewrites):

| Seite | Adresse |
|---|---|
| Spiel | `#/spiel/<FISG-Spiel-ID>`, z. B. `#/spiel/31837` |
| Team | `#/team/<name>`, z. B. `#/team/fireblock-pinerolo-m` |
| Arena | `#/arena/<FISG-Arena-ID>` |
| Spieler:in | `#/spieler/<name>`, z. B. `#/spieler/jashari-ernes` |

Jede dieser Seiten hat „Merken“ und „Link teilen“.

## Einrichten

1. Ein Supabase-Projekt anlegen (https://supabase.com/dashboard).
2. Datenbank und Function deployen:
   ```bash
   npx supabase login
   npx supabase link --project-ref <PROJECT-REF>
   npx supabase db push            # spielt alle Migrationen ein, auch spätere Updates
   npx supabase functions deploy fisg --no-verify-jwt
   ```
3. Im Dashboard unter **Authentication**:
   - unter *Sign In / Providers* „Allow anonymous sign-ins“ einschalten
   - unter *URL Configuration* die Adresse der Seite als Site URL und als Redirect URL eintragen (z. B. `https://dein-name.github.io/curling-live/`)
4. In `web/config.js` die Projekt-URL und den Publishable Key (oder den anon key) eintragen. Beide stehen unter *Project Settings → API Keys* und dürfen öffentlich sein.
5. Den Ordner `web/` statisch hosten, z. B. mit GitHub Pages, Netlify oder Cloudflare Pages. Supabase selbst liefert HTML aus Edge Functions und Storage nicht als Webseite aus. Lokal geht es mit `cd web && python3 -m http.server 5173`.

### Empfehlungen für den Betrieb

- Supabase verschickt mit dem eingebauten Mailserver nur wenige E-Mails pro Stunde. Für mehr Nutzer:innen unter *Authentication → Emails* einen eigenen SMTP-Server eintragen.
- Gegen massenhaft angelegte anonyme Konten kann man unter *Authentication → Attack Protection* ein CAPTCHA aktivieren.
- Den Cache aufräumen, falls die Erweiterung pg_cron aktiviert ist:
  ```sql
  select cron.schedule('fisg-cache-cleanup', '0 4 * * *', 'select public.fisg_cache_cleanup()');
  ```

## Backfill (Cache vorab füllen)

Damit Team- und Spielerseiten sofort laden, lassen sich alle bisherigen Spiele eines Zeitraums vorab in den Cache holen:

```bash
deno run -A scripts/backfill.ts 2026-08-01 2027-07-31 > backfill.ndjson
SUPABASE_ACCESS_TOKEN=sbp_... python3 scripts/backfill_load.py <PROJECT-REF> backfill.ndjson
```

fisg.it antwortet nach rund 30 schnellen Abrufen mit HTTP 429, das Skript holt deshalb ein Spiel nach dem anderen mit Pause (etwa 5 Minuten pro Saison). Bricht es ab, mit der bisherigen Datei als drittem Argument fortsetzen: `backfill.ts <von> <bis> backfill.ndjson >> backfill2.ndjson`.

Beendete Spiele, die älter als eine Woche sind, bleiben 90 Tage im Cache, jüngere 3 Tage (falls FISG nachträglich korrigiert).

## Lokal entwickeln

```bash
npx supabase start                 # braucht Docker
npx supabase functions serve fisg --no-verify-jwt
# in web/config.js: functionsUrl: 'http://localhost:54321/functions/v1' und die lokale URL/den lokalen Key
```

Die Function läuft auch ohne Supabase und cacht dann nur im Speicher:
`deno run --allow-net --allow-env supabase/functions/fisg/index.ts` startet sie auf Port 8000.

Ändert die FISG ihr HTML, müssen `parseBox` und `parseMatch` in `supabase/functions/_shared/fisg.ts` angepasst werden.

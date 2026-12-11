#!/usr/bin/env python3
"""Spielt die NDJSON-Ausgabe von backfill.ts in die Tabelle public.fisg_cache ein.

  SUPABASE_ACCESS_TOKEN=sbp_... python3 scripts/backfill_load.py <project-ref> backfill.ndjson

Nutzt die Supabase Management API (SQL-Endpunkt). Vorhandene Einträge werden überschrieben.
"""
import json
import os
import sys
import urllib.error
import urllib.request

CHUNK = 20


def lit(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def run(ref: str, token: str, query: str):
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{ref}/database/query",
        data=json.dumps({"query": query}).encode(),
        method="POST",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        sys.exit(f"Fehler {e.code}: {e.read().decode()[:500]}")


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    ref, path = sys.argv[1], sys.argv[2]
    token = os.environ.get("SUPABASE_ACCESS_TOKEN", "")
    rows = [json.loads(line) for line in open(path, encoding="utf-8") if line.strip()]
    rows = list({r["key"]: r for r in rows}.values())  # doppelte Schlüssel: letzter gewinnt
    for i in range(0, len(rows), CHUNK):
        values = ",\n".join(
            f"({lit(r['key'])}, {lit(json.dumps(r['data'], ensure_ascii=False))}::jsonb, {lit(r['expires_at'])}::timestamptz, now())"
            for r in rows[i:i + CHUNK]
        )
        run(ref, token, f"""insert into public.fisg_cache (key, data, expires_at, updated_at) values
{values}
on conflict (key) do update set data = excluded.data, expires_at = excluded.expires_at, updated_at = excluded.updated_at;""")
        print(f"{min(i + CHUNK, len(rows))}/{len(rows)}")
    print(run(ref, token, "select count(*) as eintraege from public.fisg_cache"))


if __name__ == "__main__":
    main()

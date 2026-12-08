"""Copy tenders from scrape_hub (read-only) into op.tenders in the workspace database.

  python etl/sync.py --full [--project P]   build: every portal (or one), in primary-key ranges of records
  python etl/sync.py                        incremental: records written since the last sync, plus state portals
  python etl/sync.py --loop 900             incremental every 900 s (run it in tmux)

Range batching (batches, _split) is taken from s1d-labs/mcp linkage/30_tenders.py (Sarthak, S1D Labs): it never scans
`records`, only primary-key ranges. Big builds belong in 01:00-06:00 IST (team rule for the shared database).
Env: HUB_DSN (default dbname=scrape_hub), DATABASE_URL (default dbname=ws_trideep)."""
import argparse
import os
import pathlib
import sys
import time

import psycopg
from psycopg import sql

import bidders   # etl/bidders.py: bidder and buyer tables

HUB = os.environ.get("HUB_DSN", "host=127.0.0.1 dbname=scrape_hub")
GEM = os.environ.get("GEM_DSN", "host=127.0.0.1 dbname=gem")
WS = os.environ.get("DATABASE_URL", "host=127.0.0.1 dbname=ws_trideep")
SCHEMA = pathlib.Path(__file__).resolve().parent.parent / "sql" / "schema.sql"
sys.path.insert(0, str(SCHEMA.parent.parent))   # for etl.alerts, which uses app/

# hub project -> (label, state). "Central" = Union ministries and central PSUs.
PORTALS = {
    "eprocure-tenders": ("CPPP eProcure", "Central"),
    "gepnic-etenders": ("CPPP eTenders", "Central"),
    "gepnic-defproc": ("Defence eProcurement", "Central"),
    "gepnic-coalindiatenders": ("Coal India", "Central"),
    "gepnic-iocletenders": ("Indian Oil", "Central"),
    "gepnic-eprocurentpc": ("NTPC", "Central"),
    "gepnic-eprocurebhel": ("BHEL", "Central"),
    "gepnic-eprocurebel": ("BEL", "Central"),
    "gepnic-cpcletenders": ("CPCL", "Central"),
    "gepnic-eprocuremidhani": ("MIDHANI", "Central"),
    "gepnic-eprocuremdl": ("Mazagon Dock", "Central"),
    "gepnic-eprocurehsl": ("Hindustan Shipyard", "Central"),
    "gepnic-eprocuregrse": ("GRSE", "Central"),
    "gepnic-eprocuregsl": ("Goa Shipyard", "Central"),
    "gepnic-eprocure-epublish": ("CPPP ePublish", "Central"),
    "gepnic-wbtenders": ("West Bengal", "West Bengal"),
    "gepnic-mahatenders": ("Maharashtra", "Maharashtra"),
    "gepnic-etender-up": ("Uttar Pradesh", "Uttar Pradesh"),
    "gepnic-etenders-kerala": ("Kerala", "Kerala"),
    "gepnic-jktenders": ("Jammu and Kashmir", "Jammu and Kashmir"),
    "gepnic-eproc-rajasthan": ("Rajasthan", "Rajasthan"),
    "gepnic-tntenders": ("Tamil Nadu", "Tamil Nadu"),
    "gepnic-mptenders": ("Madhya Pradesh", "Madhya Pradesh"),
    "gepnic-etenders-hry": ("Haryana", "Haryana"),
    "gepnic-tendersodisha": ("Odisha", "Odisha"),
    "gepnic-govtprocurement-delhi": ("Delhi", "Delhi"),
    "gepnic-eproc-punjab": ("Punjab", "Punjab"),
    "gepnic-hptenders": ("Himachal Pradesh", "Himachal Pradesh"),
    "gepnic-hptenders-open": ("Himachal Pradesh (open)", "Himachal Pradesh"),
    "gepnic-jharkhandtenders": ("Jharkhand", "Jharkhand"),
    "gepnic-etenders-chd": ("Chandigarh", "Chandigarh"),
    "gepnic-uktenders": ("Uttarakhand", "Uttarakhand"),
    "gepnic-uktenders-open": ("Uttarakhand (open)", "Uttarakhand"),
    "gepnic-assamtenders": ("Assam", "Assam"),
    "gepnic-tripuratenders": ("Tripura", "Tripura"),
    "gepnic-tenders-ladakh": ("Ladakh", "Ladakh"),
    "gepnic-eprocure-goa": ("Goa", "Goa"),
    "gepnic-eprocure-andamannicobar": ("Andaman and Nicobar", "Andaman and Nicobar Islands"),
    "gepnic-pudutenders": ("Puducherry", "Puducherry"),
    "gepnic-dnhtenders": ("Dadra and Nagar Haveli", "Dadra and Nagar Haveli and Daman and Diu"),
    "gepnic-ddtenders": ("Daman and Diu", "Dadra and Nagar Haveli and Daman and Diu"),
    "gepnic-tendersutl": ("Lakshadweep", "Lakshadweep"),
    "gepnic-arunachaltenders": ("Arunachal Pradesh", "Arunachal Pradesh"),
    "gepnic-meghalayatenders": ("Meghalaya", "Meghalaya"),
    "gepnic-sikkimtender": ("Sikkim", "Sikkim"),
    "gepnic-nagalandtenders": ("Nagaland", "Nagaland"),
    "gepnic-mizoramtenders": ("Mizoram", "Mizoram"),
}
STATE_PORTALS = {  # from scrape_hub mcp.state_tender (not GePNIC)
    "state-tenders-ap": ("Andhra Pradesh", "Andhra Pradesh"),
    "state-tenders-ts": ("Telangana", "Telangana"),
    "state-tenders-bihar": ("Bihar", "Bihar"),
    "state-tenders-gujarat": ("Gujarat", "Gujarat"),
    "state-tenders-cg": ("Chhattisgarh", "Chhattisgarh"),
}
OTHER = {"gem": ("GeM", "All India (GeM)")}   # Government e-Marketplace, from the gem database (silver.tenders)
COLS = ["source", "tender_id", "title", "org_chain", "ref_no", "location", "pincode", "category", "product",
        "tender_type", "stage", "published", "closing", "opening", "estimate", "emd", "award_value", "awarded_on",
        "bids", "winner", "url", "scraped_at"]

# Runs in scrape_hub. Raw text only: parsing happens in the workspace, so the shared database does the JSON reads only.
# The "-open" pilot projects keep their values in `list` under other keys; coalesce covers both shapes.
RECORDS_SELECT = """
SELECT r.project, r.record_id,
  left(coalesce(l->>'title', f->>'tender_title'), 500),
  coalesce(l->>'organisation_chain', l->>'org_chain', f->>'org_chain', f->>'org_name'),
  left(coalesce(l->>'reference_no', f->>'tender_ref_no'), 200),
  left(f->>'location', 200), f->>'pincode', f->>'tender_category', f->>'product_category', f->>'tender_type',
  coalesce(l->>'stage', f->>'stage'),
  coalesce(f->>'published_date', l->>'published'),
  coalesce(f->>'bid_submission_end_date', l->>'closing'),
  coalesce(f->>'bid_opening_date', l->>'opening'),
  f->>'tender_value', f->>'emd_amount',
  coalesce(aoc->>'Total Contract Value', f->>'awarded_value'),
  coalesce(aoc->>'Contract Date', f->>'award_date'),
  f->>'bids_count',
  coalesce(nullif(f->>'winner_bidder_name', ''), f->'winners'->>0),
  coalesce(f->>'view_link', l->>'view_link'),
  r.scraped_at
FROM records r, LATERAL (SELECT r.data->'list' AS l, r.data->'details'->'fields' AS f,
                                r.data->'details'->'outcomes'->'aoc' AS aoc) x
WHERE {where}"""

STATE_SELECT = """
SELECT project, record_id, title, dept, tender_id, NULL, NULL, category, NULL, NULL,
  CASE WHEN vendor IS NOT NULL THEN 'AOC' END, published::text, closing::text, NULL, value_rs::text, NULL,
  po_value_rs::text, po_date::text, NULL, vendor, NULL, NULL
FROM mcp.state_tender WHERE project = ANY({projects})"""

# GeM gives the L1 (lowest) offer, not the contract: it goes to award_value/winner only for awarded bids, and the UI
# labels it "L1 offer" for this source. tender_id is GeM's row id (bid numbers repeat); ref_no is the bid number.
GEM_SELECT = """
SELECT 'gem', id::text, left(title, 500), coalesce(organisation_name, '') || '||' || coalesce(ministry_name, ''),
  tender_ref_number, left(coalesce(location, state), 200), pincode, category, sub_category, tender_type,
  initcap(status), published_date::text, closing_date::text, opening_date::text, estimated_value::text, emd_amount::text,
  CASE WHEN status = 'awarded' THEN l1_bid_price::text END, NULL, bids_received_count::text,
  CASE WHEN status = 'awarded' THEN l1_bidder_name END, detail_url, updated_at::text
FROM silver.tenders WHERE duplicate_of_id IS NULL"""

UPSERT = """
INSERT INTO op.tenders AS t (source, tender_id, title, org, dept, ref_no, location, pincode, category, product,
  tender_type, stage, published, closing, opening, estimate, emd, award_value, awarded_on, bids, winner, url, scraped_at)
SELECT stage.source, tender_id, nullif(btrim(title), ''),
  nullif(split_part(org_chain, '||', 1), ''),
  nullif(replace(substr(org_chain, length(split_part(org_chain, '||', 1)) + 3), '||', ' / '), ''),
  nullif(btrim(ref_no), ''), nullif(nullif(btrim(location), ''), 'NA'), nullif(pincode, ''), nullif(category, ''),
  nullif(nullif(product, ''), 'NA'), nullif(tender_type, ''), nullif(stage, ''),
  p.published, c.closing, o0, op.rupees(estimate), op.rupees(emd), op.rupees(award_value),
  op.ts(awarded_on)::date, CASE WHEN bids ~ '^\\d{1,6}$' THEN bids::int END, nullif(btrim(winner), ''), url,
  scraped_at::timestamptz
FROM stage,
-- Portal dates with a wrong year are common ("published 11-Dec-2026" for a 2012 tender; a 2017 tender that "closes"
-- 07-Dec-2026 with bids opened in 2017). NULL instead: they would top "newest" and fill "open now".
-- A GePNIC tender ID starts with the year it was made (2012_PWD_137_3): a date far from that year is wrong too.
LATERAL (SELECT op.ts(published) AS p0, op.ts(closing) AS c0, op.ts(opening) AS o0,
                CASE WHEN tender_id ~ '^20[0-9][0-9]_' THEN left(tender_id, 4)::int END AS y) d,
LATERAL (SELECT CASE WHEN c0 > o0 + interval '1 day' OR c0 > p0 + interval '2 years'
                       OR extract(year FROM c0) > y + 2 THEN NULL ELSE c0 END AS closing) c,
LATERAL (SELECT CASE WHEN p0 > c.closing OR p0 > scraped_at::timestamptz
                       OR extract(year FROM p0) NOT BETWEEN y - 1 AND y + 1 THEN NULL ELSE p0 END AS published) p
ON CONFLICT (source, tender_id) DO UPDATE SET
  title = EXCLUDED.title, org = EXCLUDED.org, dept = EXCLUDED.dept, ref_no = EXCLUDED.ref_no,
  location = EXCLUDED.location, pincode = EXCLUDED.pincode, category = EXCLUDED.category, product = EXCLUDED.product,
  tender_type = EXCLUDED.tender_type, stage = EXCLUDED.stage, published = EXCLUDED.published,
  closing = EXCLUDED.closing, opening = EXCLUDED.opening, estimate = EXCLUDED.estimate, emd = EXCLUDED.emd,
  award_value = EXCLUDED.award_value, awarded_on = EXCLUDED.awarded_on, bids = EXCLUDED.bids,
  winner = EXCLUDED.winner, url = EXCLUDED.url, scraped_at = EXCLUDED.scraped_at
WHERE (t.title, t.stage, t.closing, t.estimate, t.award_value, t.winner, t.scraped_at)
  IS DISTINCT FROM (EXCLUDED.title, EXCLUDED.stage, EXCLUDED.closing, EXCLUDED.estimate, EXCLUDED.award_value,
                    EXCLUDED.winner, EXCLUDED.scraped_at)"""

SPLIT_ABOVE = 60_000


def copy(hub, ws, query):
    """Stream one SELECT from scrape_hub into the session's stage table, then upsert it. Returns rows changed."""
    ws.execute("TRUNCATE stage")
    with hub.cursor().copy(sql.SQL("COPY ({}) TO STDOUT").format(query)) as out, \
            ws.cursor().copy("COPY stage FROM STDIN") as inp:
        for block in out:
            inp.write(block)
    return ws.execute(UPSERT).rowcount


def batches(hub, project, lo, hi, n):
    """Primary-key ranges covering [lo, hi) once (from s1d-labs/mcp linkage/30_tenders.py)."""
    out, start = [], lo
    for _, b in _split(hub, project, lo, hi, n, 0):
        out.append((start, b))
        start = b
    if not out:
        return [(lo, hi)]
    out[-1] = (out[-1][0], hi)
    return out


def _split(hub, project, lo, hi, n, depth):
    if n <= SPLIT_ABOVE or depth >= 8:
        return [(lo, hi)]
    cuts = [lo] + [lo + ch for ch in "0123456789abcdefghijklmnopqrstuvwxyz"] + [hi]
    out = []
    for a, b in zip(cuts, cuts[1:]):
        m = hub.execute("SELECT count(*) FROM records WHERE project = %s AND record_id >= %s AND record_id < %s",
                        (project, a, b)).fetchone()[0]
        if m:
            out += [(a, b)] if a == lo else _split(hub, project, a, b, m, depth + 1)
    return out


def build_project(hub, ws, project, pause):
    t0, total = time.monotonic(), 0
    # Record ids start with the year ("2024_HD_37040_1"); the -open pilots may not: one range covers the rest.
    years = dict(hub.execute("SELECT left(record_id, 4), count(*) FROM records WHERE project = %s AND record_id >= '2000'"
                             " AND record_id < '2100' GROUP BY 1", (project,)).fetchall())
    ranges = [r for y, n in sorted(years.items()) for r in batches(hub, project, y, str(int(y) + 1), n)]
    ranges = [("", "2000")] + ranges + [("2100", "￿")]
    for lo, hi in ranges:
        where = sql.SQL("r.project = {} AND r.record_id >= {} AND r.record_id < {}").format(
            sql.Literal(project), sql.Literal(lo), sql.Literal(hi))
        total += copy(hub, ws, sql.SQL(RECORDS_SELECT).format(where=where))
        time.sleep(pause)
    log(ws, project, "full", total, t0)
    return total


def incremental(hub, ws):
    t0 = time.monotonic()
    since = ws.execute("SELECT max(scraped_at) - interval '1 hour' FROM op.tenders WHERE source = ANY(%s)",
                       (list(PORTALS),)).fetchone()[0]
    n = 0
    if since:
        where = sql.SQL("r.project = ANY({}) AND r.scraped_at > {}").format(
            sql.Literal(list(PORTALS)), sql.Literal(since))
        n = copy(hub, ws, sql.SQL(RECORDS_SELECT).format(where=where))
    log(ws, "records", f"since {since}", n, t0)
    return n


def sync_state(hub, ws):
    t0 = time.monotonic()
    n = copy(hub, ws, sql.SQL(STATE_SELECT).format(projects=sql.Literal(list(STATE_PORTALS))))
    log(ws, "state-tenders", "full", n, t0)
    return n


def sync_gem(ws):
    t0 = time.monotonic()
    with psycopg.connect(GEM, autocommit=True, application_name="openprocure-sync") as gem:
        gem.execute("SET statement_timeout = '30min'")
        n = copy(gem, ws, sql.SQL(GEM_SELECT))
    log(ws, "gem", "full", n, t0)
    return n


def log(ws, source, mode, rows, t0):
    secs = round(time.monotonic() - t0, 1)
    ws.execute("INSERT INTO op.sync_log (source, mode, rows, seconds) VALUES (%s, %s, %s, %s)", (source, mode, rows, secs))
    print(f"{source} {mode}: {rows} rows changed in {secs} s", flush=True)


def refresh_sources(ws, full):
    """Portal list for the UI. full: count every row (a read of the whole table: once a day). Otherwise only
    open_now (from the closing index) and synced_at."""
    if full:
        ws.execute("""
          INSERT INTO op.sources (source, label, state, tenders, latest)
          SELECT s.source, s.label, s.state, count(t.*), max(t.published)
          FROM unnest(%s::text[], %s::text[], %s::text[]) s(source, label, state)
          LEFT JOIN op.tenders t ON t.source = s.source GROUP BY 1, 2, 3
          ON CONFLICT (source) DO UPDATE SET label = EXCLUDED.label, state = EXCLUDED.state,
            tenders = EXCLUDED.tenders, latest = EXCLUDED.latest""",
                   [list(x) for x in zip(*[(k, *v) for k, v in {**PORTALS, **STATE_PORTALS, **OTHER}.items()])])
    ws.execute("""UPDATE op.sources s SET synced_at = now(),
                    open_now = (SELECT count(*) FROM op.tenders t WHERE t.closing >= now() AND t.source = s.source)""")


def refresh_words(ws):
    """Words of the search index with their document counts, for the API's spelling fixes. Reads every tsvector:
    once a day. Words with digits are references, not words; words in fewer than 3 tenders are mostly typos."""
    with ws.transaction():
        ws.execute("DELETE FROM op.words")
        ws.execute("""INSERT INTO op.words SELECT word, ndoc FROM ts_stat('SELECT tsv FROM op.tenders')
                      WHERE ndoc >= 3 AND length(word) BETWEEN 3 AND 30 AND word !~ '[0-9_]'""")


def send_alerts(ws):
    """Search alerts after each sync (etl/alerts.py; dry-run unless alerts.env says otherwise). An alert error never
    stops the sync."""
    try:
        from etl import alerts
        print(f"alerts: {alerts.run(ws)} checked", flush=True)
    except Exception as e:
        print(f"alerts failed: {type(e).__name__}: {e}", flush=True)


def prepare(ws, with_indexes):
    ddl = SCHEMA.read_text()
    ws.execute(ddl if with_indexes else ddl.split("-- indexes")[0])
    ws.execute(f"CREATE TEMP TABLE IF NOT EXISTS stage ({', '.join(c + ' text' for c in COLS)})")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true")
    ap.add_argument("--project", action="append", help="with --full: only these projects (repeatable)")
    ap.add_argument("--pause", type=float, default=0.5, help="seconds between batches")
    ap.add_argument("--gem", action="store_true", help="only load GeM (whole table)")
    ap.add_argument("--loop", type=int, help="incremental sync every N seconds")
    a = ap.parse_args()
    with psycopg.connect(HUB, autocommit=True, application_name="openprocure-sync") as hub, \
            psycopg.connect(WS, autocommit=True, application_name="openprocure-sync") as ws:
        hub.execute("SET statement_timeout = '10min'")
        if a.gem:
            prepare(ws, with_indexes=True)
            sync_gem(ws)
            refresh_sources(ws, full=True)
            return
        if a.full:
            prepare(ws, with_indexes=False)   # indexes after the bulk load: much faster than keeping them up to date
            for p in a.project or list(PORTALS):
                build_project(hub, ws, p, a.pause)
            if not a.project:
                sync_state(hub, ws)
                sync_gem(ws)
            prepare(ws, with_indexes=True)
            ws.execute("ANALYZE op.tenders")
            refresh_sources(ws, full=True)
            refresh_words(ws)
            bidders.build(hub, ws)
            bidders.build_cobids(hub, ws)
            return
        prepare(ws, with_indexes=True)
        state_day = None
        while True:
            incremental(hub, ws)
            daily = state_day != time.strftime("%F")
            if daily:                      # state portals and GeM have no change feed: whole table, once a day
                sync_state(hub, ws)
                sync_gem(ws)
                state_day = time.strftime("%F")
            refresh_sources(ws, full=daily)
            if daily:
                refresh_words(ws)
                bidders.build(hub, ws)
                bidders.build_cobids(hub, ws)   # only when bid_index changed
            send_alerts(ws)
            if not a.loop:
                return
            time.sleep(a.loop)


if __name__ == "__main__":
    main()

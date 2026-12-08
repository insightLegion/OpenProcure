"""Bidder and buyer tables for profiles and warning signs, built from op.tenders and scrape_hub eprocure.bid_index.

  python etl/bidders.py            build the tables now (etl/sync.py also runs build() after --full and once a day)

Records are matched by name (name_key): one firm can have several names, and two firms can share one.
Env: HUB_DSN, DATABASE_URL (as etl/sync.py)."""
import os
import re
import time

import psycopg

# Warning-sign rules, shared with app/bidders.py. An award / estimate ratio outside 1/TYPO..TYPO is most likely a unit
# error on the portal (lakh for rupees), so it gives no sign.
LOW, HIGH, TYPO = 0.7, 1.25, 10      # Department of Expenditure order of 9 Nov 2026: check bids >30% below the estimate
COBID_MIN = 10                       # pairs of bidders kept: at least this many tenders together on one portal
COBID_MAX_BIDS = 20                  # tenders with more bids give no pairs (a 3,000-bid tender gives 4.5 M pairs)

# shortcut: name matching only (no PAN or GSTIN in the bid records); upgrade when the portals publish an ID.
_MS = re.compile(r"^\s*(m\s*/\s*s|messrs)\b[\s.,:-]*")
_FORM = {"pvt", "private", "ltd", "limited", "llp", "p"}
_PUNCT = re.compile(r"[\s!-/:-@\[-`{-~\u00a0-\u00bf\u2000-\u206f]+")   # ASCII and general punctuation; marks of other scripts stay
_JUNK = {"na", "nil", "none", "null", "test", "notapplicable"}


def name_key(name):
    """'M/s. S.S. Construction Pvt. Ltd.' -> 'ssconstruction'. Case, spaces, punctuation, a leading M/s or Messrs and
    trailing company forms (Pvt, Private, Ltd, Limited, LLP, (P)) do not count. None for empty or junk names."""
    s = _MS.sub("", (name or "").lower()).replace("&", " and ")
    words = _PUNCT.sub(" ", s).split()
    while len(words) > 1 and words[-1] in _FORM:
        words.pop()
    key = "".join(words)
    return None if len(key) < 3 or key.isdigit() or key in _JUNK else key


def _keys(ws, table, rows):
    """(id, name) rows (a list: one connection cannot read and COPY at once) -> the temp table (id, name, key)."""
    with ws.cursor().copy(f"COPY {table} FROM STDIN") as cp:
        for ident, name in rows:
            if k := name_key(name):
                cp.write_row((ident, name, k))


def build(hub, ws):
    """Refill op.winner_keys, op.buyer_winner, op.bidders, op.buyers and op.bid_names (a few minutes, once a day)."""
    t0 = time.monotonic()
    ws.execute("SET statement_timeout = '40min'")
    ws.execute("SET work_mem = '512MB'")   # the database server has little temp disk: keep the sorts in memory
    ws.execute("CREATE TEMP TABLE IF NOT EXISTS wk (id text, name text, key text)")
    ws.execute("CREATE TEMP TABLE IF NOT EXISTS bk (id int, name text, key text)")
    ws.execute("TRUNCATE wk, bk")
    # length <= 200: a longer "winner" is junk (several names pasted into one field) and cannot fit the btree PK.
    _keys(ws, "wk", [(n, n) for (n,) in ws.execute(
        "SELECT DISTINCT winner FROM op.tenders WHERE winner IS NOT NULL AND length(winner) <= 200")])
    _keys(ws, "bk", hub.execute("SELECT bidder_id, name FROM eprocure.bidders").fetchall())
    with ws.transaction():   # DELETE, not TRUNCATE: the API keeps reading the old rows until the commit
        ws.execute("DELETE FROM op.winner_keys")
        ws.execute("INSERT INTO op.winner_keys SELECT id, key FROM wk")
        ws.execute("DELETE FROM op.bid_names")
        ws.execute("INSERT INTO op.bid_names SELECT id, name, key FROM bk")
        ws.execute("DELETE FROM op.buyer_winner")
        ws.execute("""
          INSERT INTO op.buyer_winner
          SELECT t.source, left(coalesce(t.org, ''), 200), left(split_part(coalesce(t.dept, ''), ' / ', 1), 200), k.key, count(*),  -- cap: the (org, unit) btree index cannot hold an over-long buyer string
            sum(t.award_value), count(*) FILTER (WHERE t.bids = 1),
            count(*) FILTER (WHERE r >= %(lo_typo)s AND r < %(low)s), count(*) FILTER (WHERE r > %(high)s AND r <= %(typo)s),
            min(coalesce(t.awarded_on, t.published::date)), max(coalesce(t.awarded_on, t.published::date)),
            mode() WITHIN GROUP (ORDER BY t.winner)
          FROM op.tenders t JOIN op.winner_keys k ON k.name = t.winner,
          LATERAL (SELECT CASE WHEN t.estimate > 0 AND t.award_value > 0 THEN t.award_value::float8 / t.estimate END AS r) x
          WHERE t.winner IS NOT NULL GROUP BY 1, 2, 3, 4""",
                   {"low": LOW, "high": HIGH, "typo": TYPO, "lo_typo": 1 / TYPO})
        # GeM rows count as L1 offers (gem_l1), never as awards.
        ws.execute("DELETE FROM op.bidders")
        ws.execute("""
          INSERT INTO op.bidders
          SELECT key, (array_agg(name ORDER BY awards DESC))[1],
            coalesce(sum(awards) FILTER (WHERE source <> 'gem'), 0), sum(value) FILTER (WHERE source <> 'gem'),
            coalesce(sum(single_bid) FILTER (WHERE source <> 'gem'), 0), coalesce(sum(low_bid) FILTER (WHERE source <> 'gem'), 0),
            coalesce(sum(high_bid) FILTER (WHERE source <> 'gem'), 0),
            min(first_on), max(last_on), count(*) FILTER (WHERE source <> 'gem'),
            array_agg(DISTINCT s.state) FILTER (WHERE source <> 'gem' AND s.state IS NOT NULL),
            coalesce(sum(awards) FILTER (WHERE source = 'gem'), 0), sum(value) FILTER (WHERE source = 'gem')
          FROM op.buyer_winner LEFT JOIN op.sources s USING (source) GROUP BY key""")
        ws.execute("DELETE FROM op.buyers")
        ws.execute("""
          INSERT INTO op.buyers
          SELECT source, org, unit, sum(awards), sum(value), sum(single_bid), sum(low_bid), sum(high_bid), count(*)
          FROM op.buyer_winner WHERE source <> 'gem' GROUP BY 1, 2, 3""")
    ws.execute("ANALYZE op.winner_keys, op.bid_names, op.buyer_winner, op.bidders, op.buyers")
    print(f"bidders: built in {time.monotonic() - t0:.0f} s", flush=True)


def build_cobids(hub, ws):
    """op.cobids: pairs of bidders (bid_index ids) that bid on the same tender at least COBID_MIN times on one portal.
    Only when bid_index changed (its watermark), because it reads all 48 M bids (about 5 minutes)."""
    mark = hub.execute("SELECT v FROM eprocure.bid_index_meta WHERE k = 'watermark'").fetchone()[0]
    if ws.execute("SELECT 1 FROM op.sync_log WHERE source = 'cobids' AND mode = %s", (mark,)).fetchone():
        return
    t0, n = time.monotonic(), 0
    hub.execute("SET work_mem = '256MB'")
    ws.execute("CREATE TEMP TABLE IF NOT EXISTS cb (a int, b int, n int, a_won int, b_won int)")
    ws.execute("TRUNCATE cb")
    for (pid,) in hub.execute("SELECT pid FROM eprocure.bid_projects ORDER BY pid").fetchall():
        # one portal at a time: a pair query over all 48 M bids at once would pass the 10-minute limit
        q = f"""
          WITH t AS (SELECT pid, tender_id FROM eprocure.bid_index WHERE pid = {int(pid)} GROUP BY 1, 2
                     HAVING count(*) BETWEEN 2 AND {COBID_MAX_BIDS}),
          b AS (SELECT DISTINCT i.pid, i.tender_id, i.bidder_id, i.status_id = 3 AS won  -- 3 = Accepted-AOC
                FROM eprocure.bid_index i JOIN t USING (pid, tender_id))
          SELECT x.bidder_id, y.bidder_id, count(*), count(*) FILTER (WHERE x.won), count(*) FILTER (WHERE y.won)
          FROM b x JOIN b y ON x.pid = y.pid AND x.tender_id = y.tender_id AND x.bidder_id < y.bidder_id
          GROUP BY 1, 2 HAVING count(*) >= {COBID_MIN}"""
        with hub.cursor().copy(f"COPY ({q}) TO STDOUT") as out, ws.cursor().copy("COPY cb FROM STDIN") as inp:
            for block in out:
                inp.write(block)
    with ws.transaction():
        ws.execute("DELETE FROM op.cobids")
        n = ws.execute("""INSERT INTO op.cobids SELECT a, b, sum(n), sum(a_won), sum(b_won) FROM cb GROUP BY 1, 2""").rowcount
        ws.execute("INSERT INTO op.sync_log (source, mode, rows, seconds) VALUES ('cobids', %s, %s, %s)",
                   (mark, n, round(time.monotonic() - t0, 1)))
    ws.execute("ANALYZE op.cobids")
    print(f"cobids: {n} pairs in {time.monotonic() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    with psycopg.connect(os.environ.get("HUB_DSN", "host=127.0.0.1 dbname=scrape_hub"), autocommit=True,
                         application_name="openprocure-bidders") as hub, \
            psycopg.connect(os.environ.get("DATABASE_URL", "host=127.0.0.1 dbname=ws_trideep"), autocommit=True,
                            application_name="openprocure-bidders") as ws:
        hub.execute("SET statement_timeout = '10min'")
        build(hub, ws)
        build_cobids(hub, ws)

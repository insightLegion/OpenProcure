"""Search alerts: for each alert that is due, find the tenders that its search matches and that came in since its last
digest, and hand a message to the alert's channel (app/senders.py; dry-run by default: nothing leaves the box).

etl/sync.py calls run(ws) after each sync. Alone: python etl/alerts.py   (one pass)
Due: instant = at each pass; daily and weekly = 1 or 7 days after the last message (10 minutes early, so the time of
day does not drift by one sync each day). A pass with no new tenders sends nothing."""
import pathlib
import sys
from datetime import timedelta
from urllib.parse import quote

from psycopg import sql
from psycopg.rows import dict_row

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from app import alerts as web, main as api, senders  # noqa: E402

TOP, COUNT_CAP = 10, 1000
PERIOD = {"instant": timedelta(0), "daily": timedelta(days=1, minutes=-10), "weekly": timedelta(days=7, minutes=-10)}


def build(c, alert: dict, since, upto, base: str) -> dict:
    """The message of one alert: tenders its search matches with since < scraped_at <= upto (upto None: no end).
    -> {name, count, subject, text, url, unsubscribe}. c: a connection or cursor with dict rows.
    shortcut: the window is by scraped_at (when the scraper read the portal), so a record that reaches op.tenders
    after a newer one was sent is missed; add a synced_at column, set by the sync's upsert, when that matters."""
    p = web.parse_query(alert["query"])
    where, params = api.where_clause(p.get("q"), p.get("source", []), p.get("state", []), p.get("category", []),
                                     p.get("status", "all"), p.get("min_value"), p.get("max_value"),
                                     p.get("published_from"), p.get("published_to"), p.get("winner"), p.get("org"),
                                     since, p.get("sort", "newest"))
    if upto:
        where = sql.SQL("{} AND scraped_at <= %s").format(where)
        params = params + [upto]
    n = c.execute(sql.SQL("SELECT count(*) AS n FROM (SELECT 1 FROM op.tenders WHERE {} LIMIT %s) x").format(where),
                  params + [COUNT_CAP + 1]).fetchone()["n"]
    rows = c.execute(sql.SQL("SELECT {} FROM op.tenders WHERE {} ORDER BY scraped_at DESC LIMIT %s").format(
        api.COLS, where), params + [TOP]).fetchall() if n else []
    url, unsub = web.page_link(p, base, since), f"{base}account.html?unsubscribe={web.sign('u', alert['id'])}"
    count = f"{COUNT_CAP:,}+" if n > COUNT_CAP else f"{n:,}"
    subject = f"OpenProcure: {count} new or updated tender{'' if n == 1 else 's'} for \"{alert['name']}\""
    lines = [subject, ""]
    for t in rows:
        value = t["award_value"] or t["estimate"]
        facts = [t["org"], t["location"], value and f"Rs {value:,}", t["closing"] and f"bids close {t['closing']:%d %b %Y}"]
        lines += [f"- {t['title'] or t['tender_id']}", f"  {'; '.join(str(f) for f in facts if f)}",
                  f"  {base}?q={quote(t['ref_no'] if t['source'] == 'gem' else t['tender_id'])}"]
    if n > len(rows):
        lines.append(f"\nThis message shows {len(rows)} of {count}.")
    lines += ["", f"See all of them: {url}", "", "Check each tender on its portal before you act on it.",
              f"Stop this alert: {unsub}"]
    return {"name": alert["name"], "count": n, "subject": subject, "text": "\n".join(lines), "url": url,
            "unsubscribe": unsub}


def run(ws, base: str | None = None) -> int:
    """One pass over the due alerts. ws: a read-write connection (the sync's). -> number of alerts checked."""
    base = base or (senders.env("ALERTS_BASE_URL") or "http://localhost:8000").rstrip("/") + "/"
    c = ws.cursor(row_factory=dict_row)
    c.execute("DELETE FROM op.auth_tokens WHERE expires_at < now()")
    c.execute("DELETE FROM op.users WHERE verified_at IS NULL AND created < now() - interval '1 day'")
    upto = c.execute("SELECT max(scraped_at) AS t FROM op.tenders").fetchone()["t"]
    due = c.execute("""
        SELECT a.*, u.email, ct.address FROM op.alerts a
        JOIN op.users u ON u.id = a.user_id AND u.verified_at IS NOT NULL
        LEFT JOIN op.alert_contacts ct ON ct.user_id = a.user_id AND ct.channel = a.channel
        WHERE a.active AND a.last_seen_scraped_at < %s
          AND (a.last_sent_at IS NULL OR a.last_sent_at <= now() - CASE a.frequency WHEN 'daily' THEN %s
                                                                   WHEN 'weekly' THEN %s ELSE %s END)
        ORDER BY a.id""", (upto, PERIOD["daily"], PERIOD["weekly"], PERIOD["instant"])).fetchall() if upto else []
    for a in due:
        try:
            with ws.transaction():
                c.execute("SET LOCAL statement_timeout = '30s'")
                msg = build(c, a, a["last_seen_scraped_at"], upto, base)
                to = a["email"] if a["channel"] == "email" else a["address"]
                status, pid = (senders.send(a["channel"], to, msg) if to else ("no-contact", None)) \
                    if msg["count"] else (None, None)
                if status:
                    c.execute("""INSERT INTO op.alert_deliveries (alert_id, channel, count, status, provider_id)
                                 VALUES (%s, %s, %s, %s, %s)""", (a["id"], a["channel"], msg["count"], status, pid))
                if status != "error":   # after an error the next pass tries the same tenders again
                    c.execute("""UPDATE op.alerts SET last_seen_scraped_at = %s,
                                 last_sent_at = CASE WHEN %s THEN now() ELSE last_sent_at END WHERE id = %s""",
                              (upto, status in ("sent", "dry-run"), a["id"]))
        except Exception as e:   # one bad alert must not stop the others or the sync
            print(f"alert {a['id']}: {type(e).__name__}: {e}", flush=True)
    return len(due)


if __name__ == "__main__":
    import os
    import psycopg
    with psycopg.connect(os.environ.get("DATABASE_URL", "host=127.0.0.1 dbname=ws_trideep"), autocommit=True,
                         application_name="openprocure-alerts") as conn:
        print(f"{run(conn)} alerts checked")

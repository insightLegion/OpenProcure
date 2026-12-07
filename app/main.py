"""OpenProcure API: search tenders of every portal in op.tenders; detail with the bid list from scrape_hub.

Run: uvicorn app.main:app --port 8000  (env DATABASE_URL, HUB_DSN; defaults: the box's local Postgres)"""
import json
import os
import pathlib
import re
import threading
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from typing import Literal
from urllib.parse import quote, urlencode
from xml.sax.saxutils import escape

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from psycopg import sql
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from app import ai

# Read-only sessions with a time limit: the API can never write, and one slow query cannot hold a connection.
# work_mem: a search sorts up to 10,000 matches in memory (see search); the default 4 MB spills that to disk.
OPTS = "-c default_transaction_read_only=on -c statement_timeout=15000 -c work_mem=32MB"
ws = ConnectionPool(os.environ.get("DATABASE_URL", "host=127.0.0.1 dbname=ws_trideep"), min_size=1, max_size=3,   # the role may hold 10 connections in all: 3+2+2 here, 2 for the sync, 1 spare
                    kwargs={"options": OPTS, "row_factory": dict_row, "autocommit": True}, open=False)
hub = ConnectionPool(os.environ.get("HUB_DSN", "host=127.0.0.1 dbname=scrape_hub"), min_size=0, max_size=2,
                     kwargs={"options": OPTS, "row_factory": dict_row, "autocommit": True}, open=False)

@asynccontextmanager
async def lifespan(_):
    for pool in (ws, hub, gem):
        pool.open()
    yield
    for pool in (ws, hub, gem):
        pool.close()


gem = ConnectionPool(os.environ.get("GEM_DSN", "host=127.0.0.1 dbname=gem"), min_size=0, max_size=2,
                     kwargs={"options": OPTS, "row_factory": dict_row, "autocommit": True}, open=False)

app = FastAPI(title="OpenProcure", docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=1000)   # a page of 25 rows is ~20 KB of JSON, ~4 KB gzipped


class TTL:
    """In-memory cache: at most n answers, each kept for ttl seconds; the least recently used goes first.
    shortcut: one cache per process, so it is per uvicorn worker; use a shared cache (Redis) when there are several."""
    def __init__(self, ttl: float, n: int):
        self.ttl, self.n, self.d, self.lock = ttl, n, OrderedDict(), threading.Lock()

    def get(self, k):
        with self.lock:
            hit = self.d.get(k)
            if hit and hit[0] > time.monotonic():
                self.d.move_to_end(k)
                return hit[1]
            return None

    def put(self, k, v):
        with self.lock:
            self.d[k] = (time.monotonic() + self.ttl, v)
            self.d.move_to_end(k)
            while len(self.d) > self.n:
                self.d.popitem(last=False)
        return v


# The sync writes every 15 minutes, so a minute-old answer is still current. ~25 KB a search page: 1000 = ~25 MB.
SEARCHES, TENDERS, META = TTL(60, 1000), TTL(300, 2000), TTL(30, 1)
ANSWERS = TTL(3600, 500)   # AI answers: they cost money and take seconds


COLS = sql.SQL("""source, tender_id, title, org, dept, ref_no, location, category, product, tender_type, stage,
  published, closing, opening, estimate, emd, award_value, awarded_on, bids, winner, url, scraped_at""")
COUNT_CAP = 10_000
TENDER_ID = re.compile(r"\d{4}_[A-Za-z0-9]+_\d+_\d+")
GEM_BID = re.compile(r"GEM/\d{4}/[A-Z]/\d+", re.I)


# Words in nearly every title: as prefixes ("of:*") they make a search slow and narrow nothing. core.js has the same list.
STOP = {"a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"}


def tsquery(q: str) -> str | None:
    """'Road  construction!' -> 'road:* & construction:*' (every word, as a prefix; small common words left out
    unless nothing else is left). None when no word is left."""
    words = re.findall(r"\w+", q.lower())
    words = [w for w in words if w not in STOP] or words
    return " & ".join(f"{w}:*" for w in words[:12]) or None


def osa(a: str, b: str) -> int:
    """Edit distance in which two neighbouring letters swapped count as one edit ("raod" -> "road" is 1)."""
    d = [[i + j if i * j == 0 else 0 for j in range(len(b) + 1)] for i in range(len(a) + 1)]
    for i in range(1, len(a) + 1):
        for j in range(1, len(b) + 1):
            d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] != b[j - 1]))
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                d[i][j] = min(d[i][j], d[i - 2][j - 2] + 1)
    return d[-1][-1]


def spell(q: str, lookup) -> str | None:
    """q with each misspelt word replaced by the nearest common word (1 edit for words of up to 4 letters, else 2;
    on a tie the commoner word). A word the portals also misspell ("raod") is replaced too, when the near word is in
    at least 20 times as many tenders. None when no word changes. core.js does the same over the static sample.
    lookup(word) -> None when the word starts a commoner longer word (still being typed), else
    (tenders with the word, [(candidate, tenders), ...])."""
    out, changed = [], False
    for w in re.findall(r"\w+", q.lower()):
        found = lookup(w) if len(w) >= 3 and w.isalpha() else None
        if found:
            own, cands = found
            best = min(((osa(w, c), -n, c) for c, n in cands if c != w and n >= 20 * own), default=None)
            if best and best[0] <= (1 if len(w) <= 4 else 2):
                w, changed = best[2], True
        out.append(w)
    return " ".join(out) if changed else None


def lookup_words(c, w):
    """spell()'s lookup over op.words. w has letters only, so it is safe in LIKE."""
    own = c.execute("SELECT coalesce(max(n), 0) AS n FROM op.words WHERE word = %s", (w,)).fetchone()["n"]
    if c.execute("SELECT 1 FROM op.words WHERE word LIKE %s AND n >= %s LIMIT 1", (w + "_%", 20 * own)).fetchone():
        return None
    return own, [(r["word"], r["n"]) for r in c.execute(
        """SELECT word, n FROM op.words WHERE n >= %s AND length(word) BETWEEN %s AND %s
           AND levenshtein_less_equal(word, %s, 2) <= 2""", (max(20 * own, 1), len(w) - 2, len(w) + 2, w)).fetchall()]


def like(s: str) -> str:
    """Text for LIKE '%...%' with the LIKE wildcards of the input taken literally."""
    return "%" + s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def where_clause(q, source, state, category, status, min_value, max_value, published_from, published_to, winner, org,
                 since, sort="newest"):
    w, p = [], []
    if q:
        if TENDER_ID.fullmatch(q.strip()):
            w.append("tender_id = %s"); p.append(q.strip())
        elif GEM_BID.fullmatch(q.strip()):
            w.append("source = 'gem' AND ref_no = %s"); p.append(q.strip().upper())
        elif tq := tsquery(q):
            w.append("tsv @@ to_tsquery('simple', %s)"); p.append(tq)
    if source:
        w.append("source = ANY(%s)"); p.append(source)
    if state:
        w.append("source IN (SELECT source FROM op.sources WHERE state = ANY(%s))"); p.append(state)
    if category:
        w.append("category = ANY(%s)"); p.append(category)
    if status == "open" or sort == "closing":   # "closing soonest" means open tenders; past deadlines are not news
        w.append("closing >= now()")
    elif status == "closed":
        w.append("closing < now() AND winner IS NULL AND award_value IS NULL AND stage IS DISTINCT FROM 'Cancelled'")
    elif status == "awarded":
        w.append("(winner IS NOT NULL OR award_value IS NOT NULL)")
    elif status == "cancelled":
        w.append("stage = 'Cancelled'")
    if min_value is not None:
        w.append("estimate >= %s"); p.append(min_value)
    if max_value is not None:
        w.append("estimate <= %s"); p.append(max_value)
    if published_from:
        w.append("published >= %s"); p.append(published_from)
    if published_to:
        w.append("published < %s::date + 1"); p.append(published_to)
    if winner:
        w.append("lower(winner) LIKE %s"); p.append(like(winner.lower()))
    if org:
        w.append("org ILIKE %s"); p.append(like(org))
    if since:
        w.append("scraped_at > %s"); p.append(since)
    return sql.SQL(" AND ".join(w) or "true"), p


ORDER = {
    "newest": "published DESC NULLS LAST, tender_id DESC",
    "closing": "closing ASC NULLS LAST, tender_id",
    "value": "estimate DESC NULLS LAST, tender_id",
    "awarded": "award_value DESC NULLS LAST, tender_id",
    "updated": "scraped_at DESC NULLS LAST, tender_id",
}


@app.get("/api/search")
def search(response: Response,
           q: str | None = Query(None, max_length=200),
           source: list[str] = Query([]), state: list[str] = Query([]), category: list[str] = Query([]),
           status: Literal["all", "open", "closed", "awarded", "cancelled"] = "all",
           min_value: int | None = Query(None, ge=0), max_value: int | None = Query(None, ge=0),
           published_from: date | None = None, published_to: date | None = None,
           winner: str | None = Query(None, min_length=3, max_length=100),
           org: str | None = Query(None, min_length=3, max_length=100),
           since: datetime | None = None,
           sort: Literal["newest", "closing", "value", "awarded", "updated"] = "newest",
           page: int = Query(1, ge=1, le=200), size: int = Query(25, ge=1, le=100),
           exact: bool = Query(False, description="no spelling fix when nothing matches"),
           format: Literal["json", "atom"] = "json", request: Request = None):
    ck = request.url.query if format == "json" else None
    if ck is not None and (hit := SEARCHES.get(ck)) is not None:
        response.headers["Cache-Control"] = "public, max-age=60"
        return hit

    def run(c, q):
        where, params = where_clause(q, source, state, category, status, min_value, max_value, published_from,
                                     published_to, winner, org, since, sort)
        # Exact counts of millions of rows are slow; the count stops at COUNT_CAP and the UI shows "10,000+".
        total = c.execute(sql.SQL("SELECT count(*) AS n FROM (SELECT 1 FROM op.tenders WHERE {} LIMIT %s) x").format(
            where), params + [COUNT_CAP + 1]).fetchone()["n"]
        if not total:
            return [], 0
        # Few matches: take them all, then sort. Without MATERIALIZED the planner may walk the sort index through
        # all 24 M rows looking for them (a rare word took 15 s). Many matches: the sort index finds a page fast.
        query = ("WITH m AS MATERIALIZED (SELECT {} FROM op.tenders WHERE {}) SELECT * FROM m ORDER BY {} LIMIT %s OFFSET %s"
                 if total <= COUNT_CAP else "SELECT {} FROM op.tenders WHERE {} ORDER BY {} LIMIT %s OFFSET %s")
        rows = c.execute(sql.SQL(query).format(COLS, where, sql.SQL(ORDER[sort])),
                         params + [size, (page - 1) * size]).fetchall()
        return rows, total

    fixed = None
    with ws.connection() as c:
        rows, total = run(c, q)
        if (q and not exact and format == "json" and not TENDER_ID.fullmatch(q.strip())
                and not GEM_BID.fullmatch(q.strip()) and (to := spell(q, lambda w: lookup_words(c, w)))):
            rows2, total2 = run(c, to)
            if total2:
                rows, total, fixed = rows2, total2, {"from": q, "to": to}
    if format == "atom":
        return atom(rows, str(request.url), str(request.base_url))
    response.headers["Cache-Control"] = "public, max-age=60"
    return SEARCHES.put(ck, {"total": min(total, COUNT_CAP), "capped": total > COUNT_CAP, "page": page, "size": size,
                             "rows": rows, "fixed": fixed})


def atom(rows, self_url, base):
    """Atom feed of one search: a feed reader shows new tenders of that search as the sync brings them in."""
    def entry(t):
        value = t["award_value"] or t["estimate"]
        summary = "; ".join(x for x in [t["org"], t["location"], value and f"Rs {value:,}",
                                         t["closing"] and f"bids close {t['closing']:%d %b %Y %H:%M}"] if x)
        return (f"<entry><id>urn:openprocure:{escape(t['source'])}:{escape(t['tender_id'])}</id>"
                f"<title>{escape(t['title'] or t['tender_id'])}</title>"
                f"<updated>{(t['scraped_at'] or datetime.now(timezone.utc)).isoformat()}</updated>"
                f"<link href=\"{escape(base)}?q={quote(t['tender_id'])}\"/>"
                f"<summary>{escape(summary)}</summary></entry>")
    updated = max((t["scraped_at"] for t in rows if t["scraped_at"]), default=datetime.now(timezone.utc))
    xml = (f'<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom">'
           f"<id>{escape(self_url)}</id><title>OpenProcure search</title><updated>{updated.isoformat()}</updated>"
           f'<link rel="self" href="{escape(self_url)}"/>{"".join(entry(t) for t in rows)}</feed>')
    return Response(xml, media_type="application/atom+xml", headers={"Cache-Control": "public, max-age=300"})


DETAIL_FIELDS = ["tender_fee", "emd_fee_type", "period_of_work_days", "bid_validity_days", "pre_bid_meeting_date",
                 "pre_bid_meeting_place", "bid_opening_place", "tia_address", "no_of_covers",
                 "payment_mode", "form_of_contract", "contract_type", "sub_category", "pincode"]


@app.get("/api/tender/{source}/{tender_id}")
def tender(response: Response, source: str, tender_id: str):
    response.headers["Cache-Control"] = "public, max-age=300"
    if (hit := TENDERS.get((source, tender_id))) is not None:
        return hit
    with ws.connection() as c:
        row = c.execute(sql.SQL("SELECT {} FROM op.tenders WHERE source = %s AND tender_id = %s").format(COLS),
                        (source, tender_id)).fetchone()
    if not row:
        raise HTTPException(404, "tender not found")
    row["bids_list"], row["details"] = [], {}
    if source.startswith(("gepnic-", "eprocure-")):
        with hub.connection() as c:
            rec = c.execute("SELECT data->'details' AS d FROM records WHERE project = %s AND record_id = %s",
                            (source, tender_id)).fetchone()
            stats = {r["bid_number"]: r for r in c.execute(
                """SELECT b.bid_number, s.tenders, s.wins, s.l1s, s.first_year, s.last_year
                   FROM eprocure.bid_index b JOIN eprocure.bid_projects p USING (pid)
                   LEFT JOIN eprocure.bidder_stats s USING (bidder_id)
                   WHERE p.project = %s AND b.tender_id = %s""", (source, tender_id)).fetchall()}
        d = (rec or {}).get("d") or {}
        f = d.get("fields") or {}
        row["details"] = {k: f[k] for k in DETAIL_FIELDS if f.get(k) not in (None, "", "NA", "Nil")}
        row["bids_list"] = [{"bidder": b.get("bidder_name"), "status": b.get("status"), "remarks": b.get("remarks"),
                             "submitted": b.get("submitted_date"), "stats": stats.get(b.get("bid_number"))}
                            for b in d.get("bids") or []]
    if source == "gem":
        with gem.connection() as c:
            row["bids_list"] = [{"bidder": r["seller_name"], "status": r["status"], "submitted": r["participated_on"],
                                 "remarks": " ".join(x for x in (r["bid_rank"], r["total_price"] and
                                                                 f"Rs {r['total_price']:,.2f}") if x), "stats": None}
                                for r in c.execute(
                """SELECT seller_name, status, participated_on, bid_rank, total_price FROM silver.bid_evaluations
                   WHERE tender_id = %s AND eval_kind = 'financial'
                   ORDER BY nullif(regexp_replace(bid_rank, '\\D', '', 'g'), '')::int NULLS LAST, s_no""",
                (int(tender_id),)).fetchall()]
    return TENDERS.put((source, tender_id), row)


@app.get("/api/meta")
def meta(response: Response):
    response.headers["Cache-Control"] = "public, max-age=30"
    if (hit := META.get("meta")) is not None:
        return hit
    with ws.connection() as c:
        sources = c.execute("SELECT * FROM op.sources ORDER BY tenders DESC").fetchall()
        last = c.execute("SELECT max(at) AS at FROM op.sync_log").fetchone()["at"]
    return META.put("meta", {"sources": sources, "synced_at": last, "categories": ["Goods", "Services", "Works"],
                             "tenders": sum(s["tenders"] or 0 for s in sources),
                             "open_now": sum(s["open_now"] or 0 for s in sources), "ai": bool(ai.key())})


# AI: the page sends what it shows; only these fields, trimmed, go to the model. Never the winner (a private person).
AI_FIELDS = ("source", "title", "org", "location", "category", "stage", "published", "closing", "estimate",
             "award_value", "bids")


class AnalyzeBody(BaseModel):
    query: str = Field("", max_length=300, description="the search in words, as the page shows it")
    total: int = Field(0, ge=0)
    capped: bool = False
    rows: list[dict] = Field([], max_length=100)


@app.post("/api/analyze")
def analyze(body: AnalyzeBody):
    """A short analysis of a search result by a language model (see app/ai.py)."""
    if not ai.key():
        raise HTTPException(503, "AI analysis is not set up on this server")
    rows = [{k: (v[:200] if isinstance(v, str) else v) for k in AI_FIELDS
             if isinstance(v := r.get(k), (str, int, float)) and v != ""} for r in body.rows]
    ck = json.dumps(["analyze", body.query, body.total, body.capped, rows], sort_keys=True)
    if (hit := ANSWERS.get(ck)) is None:
        try:
            hit = ANSWERS.put(ck, {"text": ai.analyze(body.query, body.total, body.capped, rows), "model": ai.MODEL})
        except Exception as e:   # the model service: down, slow, out of free quota
            raise HTTPException(502, f"the AI service did not answer ({type(e).__name__})")
    return hit


def ask_filters(raw: dict, states: list[str], categories: list[str]) -> dict:
    """The model's JSON -> search params, keeping only known keys and valid values (the model can be wrong)."""
    p = {}
    if isinstance(raw.get("q"), str) and raw["q"].strip():
        p["q"] = raw["q"].strip()[:200]
    if raw.get("status") in ("open", "awarded", "closed", "cancelled"):
        p["status"] = raw["status"]
    if raw.get("sort") in ORDER:
        p["sort"] = raw["sort"]
    for k, allowed in (("state", states), ("category", categories)):
        v = raw.get(k)
        v = [v] if isinstance(v, str) else v if isinstance(v, list) else []
        if picked := [x for x in v if x in allowed]:
            p[k] = picked
    for k in ("min_value", "max_value"):
        if isinstance(raw.get(k), (int, float)) and not isinstance(raw[k], bool) and raw[k] >= 0:
            p[k] = int(raw[k])
    for k in ("published_from", "published_to"):
        try:
            p[k] = date.fromisoformat(str(raw[k])).isoformat()
        except (KeyError, ValueError):
            pass
    return p


@app.get("/api/ask")
def ask(text: str = Query(..., min_length=3, max_length=300)):
    """A question in words -> search params (a query string for /api/search) and one sentence that explains them."""
    if not ai.key():
        raise HTTPException(503, "AI search is not set up on this server")
    if (hit := ANSWERS.get(("ask", text.strip().lower()))) is not None:
        return hit
    with ws.connection() as c:
        states = [r["state"] for r in c.execute("SELECT DISTINCT state FROM op.sources WHERE state IS NOT NULL")]
    try:
        raw = ai.ask(text, states, ["Goods", "Services", "Works"], date.today().isoformat())
    except Exception as e:
        raise HTTPException(502, f"the AI service did not answer ({type(e).__name__})")
    p = ask_filters(raw, states, ["Goods", "Services", "Works"])
    return ANSWERS.put(("ask", text.strip().lower()),
                       {"params": urlencode(p, doseq=True), "explain": str(raw.get("explain", ""))[:300]})


@app.get("/api/health")
def health():
    with ws.connection() as c:
        c.execute("SELECT 1")
    return {"ok": True}


app.mount("/", StaticFiles(directory=pathlib.Path(__file__).parent / "static", html=True), name="static")

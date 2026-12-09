"""Bidder and buyer profiles, and warning signs per tender, bidder and buyer.

A warning sign is an indicator: a pattern that auditors and journalists check. It is never a finding of wrongdoing.
Reads the tables of etl/bidders.py (refilled once a day) and op.tenders through the tenders_winner index.
Records are matched by name: one firm can have several names, and two firms can share one."""
from fastapi import APIRouter, HTTPException, Query, Response

from app.db import TTL, hub, ws
from etl.bidders import COBID_MIN, HIGH, LOW, TYPO, name_key

router = APIRouter()
CACHE = TTL(300, 2000)   # the tables change once a day; the tenders of a bidder every 15 minutes
REPEAT_SHARE, REPEAT_MIN = 0.4, 10    # one firm won 40% or more of a buyer's awards, of at least 10 awards
SINGLE_SHARE, SINGLE_MIN = 0.25, 10   # a quarter or more of the awards had one bid, of at least 10 awards
COUNT_MIN = 3                         # low and high awards: at least this many before a bidder or buyer shows the sign
PAGE = 20


def pct(x):
    return f"{round(100 * x)}%"


def sign(kind, title, text, **numbers):
    return {"kind": kind, "title": title, "text": text, **numbers}


# ---- the sign rules (pure functions: tests/test_bidders.py) --------------------------------------------------------
def tender_signs(t, share=None, pairs=()):
    """Signs of one tender. t: a row of op.tenders. share: (the winner's awards, all awards) at this buyer.
    pairs: [{a, b, n, a_won, b_won}] bidders of this tender that often bid together."""
    gem, out = t.get("source") == "gem", []
    word = "L1 offer" if gem else "award"
    if not (t.get("winner") or t.get("award_value")):
        return out
    if t.get("bids") == 1:
        out.append(sign("single_bid", "One bid", "This tender got one offer only. GeM chose its L1 seller without price competition."
                        if gem else "This award had one bid only. With one bid there is no price competition.", bids=1))
    est, val = t.get("estimate"), t.get("award_value")
    if est and val and est > 0 and val > 0:
        r = val / est
        if 1 / TYPO <= r < LOW:
            out.append(sign("low_bid", f"{word.capitalize()} far below the estimate",
                            f"The {word} is {pct(1 - r)} below the estimate. The Department of Expenditure (order of "
                            "9 Nov 2026) asks officials to check bids more than 30% below the estimate.", ratio=round(r, 3)))
        elif HIGH < r <= TYPO:
            out.append(sign("high_bid", f"{word.capitalize()} above the estimate",
                            f"The {word} is {pct(r - 1)} above the estimate.", ratio=round(r, 3)))
    if not gem and share and share[1] >= REPEAT_MIN and share[0] / share[1] >= REPEAT_SHARE:
        out.append(sign("repeat_winner", "Repeat winner at this buyer",
                        f"The winner got {share[0]:,} of the {share[1]:,} awards of this buyer ({pct(share[0] / share[1])}).",
                        wins=share[0], awards=share[1]))
    for p in pairs:
        out.append(sign("co_bidders", "Frequent co-bidders",
                        f"{p['a']} and {p['b']} bid together on {p['n']:,} tenders. {p['a']} won {p['a_won']:,} of them, "
                        f"{p['b']} won {p['b_won']:,}.", **p))
    return out


def bidder_signs(b, repeats=(), pairs=(), base=None):
    """Signs of one firm. b: a row of op.bidders. repeats: [{org, unit, source, awards, total}] buyers where it won
    REPEAT_SHARE or more. pairs: [{name, n, won, other_won}] frequent co-bidders. base: the single-bid share of all awards."""
    out, wins = [], b["wins"] or 0
    if wins >= SINGLE_MIN and b["single_bid"] / wins >= SINGLE_SHARE:
        out.append(sign("single_bid", "Many one-bid awards",
                        f"{b['single_bid']:,} of its {wins:,} awards ({pct(b['single_bid'] / wins)}) had one bid only."
                        + (f" On all portals, {pct(base)} of awards had one bid." if base else ""),
                        count=b["single_bid"], of=wins))
    if b["low_bid"] >= COUNT_MIN:
        out.append(sign("low_bid", "Awards far below the estimate",
                        f"{b['low_bid']:,} of its awards were more than 30% below the estimate.", count=b["low_bid"]))
    if b["high_bid"] >= COUNT_MIN:
        out.append(sign("high_bid", "Awards above the estimate",
                        f"{b['high_bid']:,} of its awards were more than {pct(HIGH - 1)} above the estimate.",
                        count=b["high_bid"]))
    for r in repeats:
        out.append(sign("repeat_winner", "Repeat winner at a buyer",
                        f"It won {r['awards']:,} of the {r['total']:,} awards of {r['org']}"
                        f"{', ' + r['unit'] if r['unit'] else ''} ({pct(r['awards'] / r['total'])}).", **r))
    for p in pairs:
        out.append(sign("co_bidders", "Frequent co-bidder",
                        f"It bid together with {p['name']} on {p['n']:,} tenders. It won {p['won']:,} of them, "
                        f"{p['name']} won {p['other_won']:,}.", **p))
    return out


def buyer_signs(b, top=()):
    """Signs of one buyer. b: totals {awards, single_bid, low_bid, high_bid}. top: [{name, awards}] its top winners."""
    out, n = [], b["awards"] or 0
    if n >= SINGLE_MIN and b["single_bid"] / n >= SINGLE_SHARE:
        out.append(sign("single_bid", "Many one-bid awards",
                        f"{b['single_bid']:,} of its {n:,} awards ({pct(b['single_bid'] / n)}) had one bid only.",
                        count=b["single_bid"], of=n))
    for w in top:
        if n >= REPEAT_MIN and w["awards"] / n >= REPEAT_SHARE:
            out.append(sign("repeat_winner", "One firm wins most awards",
                            f"{w['name']} won {w['awards']:,} of its {n:,} awards ({pct(w['awards'] / n)}).",
                            name=w["name"], awards=w["awards"], of=n))
    if b["low_bid"] >= COUNT_MIN:
        out.append(sign("low_bid", "Awards far below the estimate",
                        f"{b['low_bid']:,} of its awards were more than 30% below the estimate.", count=b["low_bid"]))
    if b["high_bid"] >= COUNT_MIN:
        out.append(sign("high_bid", "Awards above the estimate",
                        f"{b['high_bid']:,} of its awards were more than {pct(HIGH - 1)} above the estimate.",
                        count=b["high_bid"]))
    return out


# ---- lookups -------------------------------------------------------------------------------------------------------
def signs_for(t):
    """tender_signs with the buyer share and the co-bidders from the database (for /api/tender)."""
    if not (t.get("winner") or t.get("award_value")):
        return []
    share, pairs = None, []
    with ws.connection() as c:
        if (k := name_key(t.get("winner"))) and t["source"] != "gem":
            r = c.execute("""SELECT w.awards, b.awards AS total FROM op.buyer_winner w JOIN op.buyers b USING (source, org, unit)
                             WHERE w.org = %s AND w.source = %s AND w.unit = %s AND w.key = %s""",
                          (t.get("org") or "", t["source"], (t.get("dept") or "").split(" / ")[0], k)).fetchone()
            share = r and (r["awards"], r["total"])
        if t["source"].startswith(("gepnic-", "eprocure-")):
            with hub.connection() as h:
                ids = [r["bidder_id"] for r in h.execute(
                    """SELECT DISTINCT bidder_id FROM eprocure.bid_index JOIN eprocure.bid_projects USING (pid)
                       WHERE project = %s AND tender_id = %s""", (t["source"], t["tender_id"]))]
            if len(ids) >= 2:
                pairs = c.execute("""
                  SELECT na.name AS a, nb.name AS b, x.n, x.a_won, x.b_won FROM op.cobids x
                  JOIN op.bid_names na ON na.bidder_id = x.a JOIN op.bid_names nb ON nb.bidder_id = x.b
                  WHERE x.a = ANY(%s) AND x.b = ANY(%s) ORDER BY x.n DESC LIMIT 5""", (ids, ids)).fetchall()
    return tender_signs(t, share, pairs)


def single_base(c):
    """The share of all awards (not GeM) that had one bid: the base line for a bidder's single-bid share."""
    if (hit := CACHE.get("base")) is None:
        r = c.execute("SELECT sum(single_bid)::float8 / nullif(sum(awards), 0) AS s FROM op.buyers").fetchone()
        hit = CACHE.put("base", r["s"] or 0)
    return hit


@router.get("/api/bidders")
def bidders(response: Response, q: str = Query(..., min_length=3, max_length=100)):
    """Firms whose name key contains the key of q, most awards first."""
    response.headers["Cache-Control"] = "public, max-age=300"
    k = name_key(q)
    if not k:
        return {"rows": []}
    if (hit := CACHE.get(("find", k))) is not None:
        return hit
    with ws.connection() as c:
        rows = c.execute("""SELECT key, name, wins, value, gem_l1, last_on FROM op.bidders WHERE key LIKE %s
                            ORDER BY key = %s DESC, wins + gem_l1 DESC LIMIT 20""",
                         ("%" + k.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%", k)).fetchall()
    return CACHE.put(("find", k), {"rows": rows})


@router.get("/api/bidder")
def bidder(response: Response, name: str = Query(..., min_length=3, max_length=200), page: int = Query(1, ge=1, le=500)):
    """One firm: totals, awards by year, top buyers, states, signs, its bid record and its awards (newest first, paged)."""
    response.headers["Cache-Control"] = "public, max-age=300"
    k = name_key(name)
    if not k:
        raise HTTPException(404, "no firm with this name")
    if (hit := CACHE.get(("bidder", k, page))) is not None:
        return hit
    with ws.connection() as c:
        b = c.execute("SELECT * FROM op.bidders WHERE key = %s", (k,)).fetchone()
        if not b:
            raise HTTPException(404, "no firm with this name")
        names = [r["name"] for r in c.execute("SELECT name FROM op.winner_keys WHERE key = %s", (k,))]
        # awards by year: from op.tenders, so they are as fresh as the sync
        years = c.execute("""
          SELECT extract(year FROM coalesce(awarded_on, published))::int AS year,
            count(*) FILTER (WHERE source <> 'gem') AS wins, sum(award_value) FILTER (WHERE source <> 'gem') AS value,
            count(*) FILTER (WHERE source = 'gem') AS gem_l1
          FROM op.tenders WHERE winner = ANY(%s) GROUP BY 1 ORDER BY 1""", (names,)).fetchall()
        awards = c.execute("""
          SELECT source, tender_id, title, org, dept, location, published, awarded_on, estimate, award_value, bids, ref_no
          FROM op.tenders WHERE winner = ANY(%s)
          ORDER BY coalesce(awarded_on, published::date) DESC NULLS LAST, tender_id DESC LIMIT %s OFFSET %s""",
                           (names, PAGE, (page - 1) * PAGE)).fetchall()
        buyers = c.execute("""
          SELECT w.source, w.org, w.unit, w.awards, w.value, b.awards AS total FROM op.buyer_winner w
          JOIN op.buyers b USING (source, org, unit) WHERE w.key = %s ORDER BY w.awards DESC, w.value DESC NULLS LAST""",
                           (k,)).fetchall()
        ids = [r["bidder_id"] for r in c.execute("SELECT bidder_id FROM op.bid_names WHERE key = %s", (k,))]
        pairs = c.execute("""
          SELECT n.name, x.n, CASE WHEN x.a = ANY(%(ids)s) THEN x.a_won ELSE x.b_won END AS won,
                 CASE WHEN x.a = ANY(%(ids)s) THEN x.b_won ELSE x.a_won END AS other_won, n.key
          FROM op.cobids x JOIN op.bid_names n ON n.bidder_id = CASE WHEN x.a = ANY(%(ids)s) THEN x.b ELSE x.a END
          WHERE (x.a = ANY(%(ids)s) OR x.b = ANY(%(ids)s)) AND n.key IS DISTINCT FROM %(k)s
          ORDER BY x.n DESC LIMIT 10""", {"ids": ids, "k": k}).fetchall() if ids else []
        base = single_base(c)
    record = None
    if ids:
        with hub.connection() as h:
            record = h.execute("""SELECT sum(tenders) AS tenders, sum(wins) AS wins, min(first_year) AS first_year,
                                    max(last_year) AS last_year FROM eprocure.bidder_stats WHERE bidder_id = ANY(%s)""",
                               (ids,)).fetchone()
    repeats = [{"source": r["source"], "org": r["org"], "unit": r["unit"], "awards": r["awards"], "total": r["total"]}
               for r in buyers if r["total"] >= REPEAT_MIN and r["awards"] / r["total"] >= REPEAT_SHARE][:10]
    return CACHE.put(("bidder", k, page), {
        "key": k, "bidder": b, "names": sorted(names)[:50], "years": years, "buyers": buyers[:15],
        "signs": bidder_signs(b, repeats, pairs, base), "co_bidders": pairs, "bid_record": record,
        "awards": awards, "page": page, "size": PAGE, "total": b["wins"] + b["gem_l1"]})


@router.get("/api/buyer")
def buyer(response: Response, org: str = Query(..., min_length=2, max_length=300), source: str | None = None,
          unit: str | None = Query(None, max_length=300)):
    """One buyer (organisation; optional portal and office): totals, top winners with their share, offices, signs.
    Not GeM: GeM gives L1 offers, not awards."""
    response.headers["Cache-Control"] = "public, max-age=300"
    ck = ("buyer", org, source, unit)
    if (hit := CACHE.get(ck)) is not None:
        return hit
    where, p = "org = left(%s, 200)", [org]   # stored org and unit are capped at 200 (etl/bidders.py btree limit)
    if source:
        where += " AND source = %s"; p.append(source)
    if unit is not None:
        where += " AND unit = left(%s, 200)"; p.append(unit)
    with ws.connection() as c:
        tot = c.execute(f"""SELECT coalesce(sum(awards), 0) AS awards, sum(value) AS value, coalesce(sum(single_bid), 0) AS single_bid,
                              coalesce(sum(low_bid), 0) AS low_bid, coalesce(sum(high_bid), 0) AS high_bid, count(*) AS units
                            FROM op.buyers WHERE {where}""", p).fetchone()
        if not tot["awards"]:
            raise HTTPException(404, "no awards of this buyer")
        top = c.execute(f"""SELECT key, (array_agg(name ORDER BY awards DESC))[1] AS name, sum(awards)::int AS awards,
                              sum(value) AS value, sum(single_bid)::int AS single_bid
                            FROM op.buyer_winner WHERE source <> 'gem' AND {where}
                            GROUP BY key ORDER BY 3 DESC, 4 DESC NULLS LAST LIMIT 20""", p).fetchall()
        units = c.execute(f"""SELECT source, unit, awards, value FROM op.buyers WHERE {where}
                              ORDER BY awards DESC LIMIT 30""", p).fetchall()
    return CACHE.put(ck, {"org": org, "source": source, "unit": unit, "totals": tot, "winners": top, "units": units,
                          "signs": buyer_signs(tot, top[:3])})

"""Portal status: is each source portal up, from the scrape hub's probes (scrape_hub.probes, about one check every
4 minutes per portal), next to what OpenProcure holds from that portal. When a portal is down, its tenders stay
searchable here."""
from urllib.parse import urlsplit

from fastapi import APIRouter

from app.db import TTL, hub, ws

router = APIRouter()
STATUS = TTL(240, 1)   # the hub probes every ~4 minutes


def target(source: str, url: str | None) -> str | None:
    """The hub's probe name for a source: gepnic:<host> (gepnic:eprocure.gov.in/epublish for ePublish), gem:<host>."""
    if not url:
        return None
    u = urlsplit(url)
    if source == "gem":
        return f"gem:{u.hostname}"
    return f"gepnic:{u.hostname}" + ("/epublish" if u.path.startswith("/epublish") else "")


def state(ok: bool | None, detail: str) -> str:
    """What the last probe means, in words a user can act on."""
    if ok is None:
        return "not checked"
    if ok:
        return "up"
    if detail.startswith("HTTP 403"):
        return "refuses our checker"     # often up for users in India: the portal blocks our checker's address
    if detail.startswith("answered"):
        return "not the normal page"     # a maintenance or block page
    return "not answering"               # time-outs, connection and TLS errors, HTTP 5xx


PROBES = """
SELECT t.target, l.ok, l.at, l.ms, l.detail,
  (SELECT at FROM probes p WHERE p.target = t.target AND p.ok ORDER BY at DESC LIMIT 1) AS last_ok,
  (SELECT array_agg(h.share ORDER BY h.hour) FROM (
     SELECT date_trunc('hour', at) AS hour, avg(ok::int) AS share FROM probes p
     WHERE p.target = t.target AND at > now() - interval '24 hours' GROUP BY 1) h) AS hours
FROM unnest(%s::text[]) AS t(target)
LEFT JOIN LATERAL (SELECT ok, at, ms, detail FROM probes p WHERE p.target = t.target ORDER BY at DESC LIMIT 1) l ON true"""


@router.get("/api/status")
def status():
    if hit := STATUS.get("all"):
        return hit
    with ws.connection() as c:
        sources = c.execute("SELECT source, label, state, tenders, open_now, latest FROM op.sources ORDER BY tenders DESC").fetchall()
        for s in sources:   # one portal address per source; the state portals (no url) have no hub probe
            r = c.execute("SELECT url FROM op.tenders WHERE source = %s AND url IS NOT NULL LIMIT 1",
                          (s["source"],)).fetchone() if not s["source"].startswith("state-") else None
            s["target"] = target(s["source"], r and r["url"])
            s["portal"] = r and f"{urlsplit(r['url']).scheme}://{urlsplit(r['url']).netloc}"
    with hub.connection() as c:
        probes = {p["target"]: p for p in c.execute(PROBES, ([s["target"] for s in sources if s["target"]],))}
    out = []
    for s in sources:
        p = probes.get(s.pop("target")) or {}
        out.append({**s, "state": state(p.get("ok"), p.get("detail") or ""), "checked_at": p.get("at"),
                    "detail": p.get("detail") or "", "ms": p.get("ms"), "last_ok": p.get("last_ok"),
                    "hours": [round(float(h), 2) for h in (p.get("hours") or [])[-24:]]})
    up = sum(s["state"] == "up" for s in out)
    return STATUS.put("all", {"portals": out, "up": up, "checked": sum(s["state"] != "not checked" for s in out)})

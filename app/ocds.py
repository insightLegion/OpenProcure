"""OCDS 1.1 output: one op.tenders row -> one release (https://standard.open-contracting.org/1.1/).

Routes: /api/ocds/release/{source}/{tender_id} and /api/ocds/search (the /api/search parameters).
etl/ocds_export.py uses release() for the bulk files."""
from datetime import date, datetime, timezone, timedelta
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, HTTPException, Request, Response

# shortcut: a placeholder prefix; the owner must register a real one with OCP (https://standard.open-contracting.org/1.1/en/schema/identifiers/#contracting-process-identifier-ocid) before wide publication.
OCID_PREFIX = "ocds-openprocure-"
PUBLISHER = {"name": "OpenProcure (S1D Labs)", "uri": "https://github.com/insightLegion/OpenProcure"}
LICENCE_NOTE = ("Data as published by the portals. OpenProcure copies it from public portal pages and changes only "
                "the format. Amounts are as the portals publish them: an award is a contract value, not money spent.")
IST = timezone(timedelta(hours=5, minutes=30))
CATEGORY = {"Goods": "goods", "Works": "works", "Services": "services"}
METHOD = {"open tender": "open", "national competitive bid": "open", "global tenders": "open",
          "limited": "limited", "limited.": "limited", "open limited": "limited", "single": "direct"}

router = APIRouter()


def iso(v):
    """Portal times have no zone and are IST; timestamptz values keep their own zone."""
    if isinstance(v, datetime):
        return (v if v.tzinfo else v.replace(tzinfo=IST)).isoformat()
    if isinstance(v, date):
        return datetime(v.year, v.month, v.day, tzinfo=IST).isoformat()
    return None


def drop_empty(d: dict) -> dict:
    return {k: v for k, v in d.items() if v not in (None, "", [], {})}


def money(v):
    # The portals put 0 where they do not publish an amount: 0 means "not known" here, not "free".
    return {"amount": v, "currency": "INR"} if v else None


def release(t: dict, tenderers: list[str] | None = None) -> dict:
    """t: a row of op.tenders (the COLS of app.main). tenderers: bidder names, when the caller has them."""
    ocid = f"{OCID_PREFIX}{t['source']}-{t['tender_id']}"
    now = datetime.now(timezone.utc)
    parties = {}

    def party(name, role):
        if not name:
            return None
        p = parties.setdefault(name, {"id": name, "name": name, "roles": []})
        if role not in p["roles"]:
            p["roles"].append(role)
        return {"id": name, "name": name}

    buyer = party(t["org"], "buyer")
    procuring = party(" / ".join(x for x in (t["org"], t["dept"]) if x) if t.get("dept") else None, "procuringEntity")
    tenderers = [party(n, "tenderer") for n in dict.fromkeys(n for n in tenderers or [] if n)]
    awarded = bool(t["winner"] or t["award_value"]) or t["stage"] in ("AOC", "Awarded")
    if t["stage"] == "Cancelled":
        status, tag = "cancelled", ["tenderCancellation"]
    else:
        status = ("complete" if awarded else
                  "active" if t["closing"] and t["closing"].replace(tzinfo=IST) >= now else None)
        tag = ["tender", "award"] if awarded else ["tender"]
    gem = t["source"] == "gem"
    awards = [drop_empty({
        "id": f"{t['tender_id']}-1",
        "status": None if gem else "active",
        "description": "L1 (lowest) offer on GeM. The contract value can be different." if gem else None,
        "date": iso(t["awarded_on"]),
        "value": money(t["award_value"]),
        "suppliers": [party(t["winner"], "supplier")] if t["winner"] else None,
    })] if awarded else []
    tender = drop_empty({
        "id": t["tender_id"],
        "title": t["title"],
        "description": f"Reference number: {t['ref_no']}" if t["ref_no"] else None,
        "status": status,
        "procuringEntity": procuring,
        "items": [drop_empty({"id": "1", "description": t["product"] or t["title"],
                              # deliveryAddress: from the OCDS location extension (an additional field in core)
                              "deliveryAddress": drop_empty({"streetAddress": t["location"],
                                                             "postalCode": t.get("pincode")})})],
        "value": money(t["estimate"]),
        "procurementMethod": METHOD.get((t["tender_type"] or "").strip().lower()),
        "procurementMethodDetails": t["tender_type"],
        "mainProcurementCategory": CATEGORY.get(t["category"]),
        "tenderPeriod": drop_empty({"startDate": iso(t["published"]), "endDate": iso(t["closing"])}),
        "numberOfTenderers": t["bids"] or len(tenderers) or None,   # 0 bids: the portal does not show them yet
        "tenderers": tenderers,
        "documents": [{"id": "portal", "documentType": "tenderNotice", "title": "The tender on the portal",
                       "url": t["url"], "format": "text/html", "language": "en"}] if t["url"] else None,
    })
    return drop_empty({
        "ocid": ocid,
        "id": f"{ocid}-{(t['scraped_at'] or now):%Y%m%dT%H%M%S}",
        "date": iso(t["scraped_at"] or now),
        "tag": tag,
        "initiationType": "tender",
        "language": "en",
        "parties": list(parties.values()),
        "buyer": buyer,
        "tender": tender,
        "awards": awards,
    })


def package(releases: list[dict], uri: str) -> dict:
    return {"uri": uri, "version": "1.1", "publishedDate": datetime.now(timezone.utc).isoformat(),
            "publisher": PUBLISHER, "releases": releases}


@router.get("/api/ocds/release/{source}/{tender_id}")
def ocds_release(request: Request, response: Response, source: str, tender_id: str):
    """One tender as an OCDS 1.1 release package with one release; tenderers from the bid list."""
    from app.main import tender   # here, not at the top: app.main imports this module
    t = tender(response, source, tender_id)
    return package([release(t, [b["bidder"] for b in t["bids_list"]])], str(request.url))


async def local_get(path: str, query: str = "") -> dict:
    """GET a route of this app in-process (no network), so other routes and the MCP tools reuse its validation and cache."""
    from app.main import app   # here, not at the top: app.main imports this module
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://op.local") as c:
        r = await c.get(path + ("?" + query if query else ""))
    if r.status_code != 200:
        json_body = r.headers.get("content-type", "").startswith("application/json")
        raise HTTPException(r.status_code, r.json().get("detail") if json_body else r.text[:200])
    return r.json()


@router.get("/api/ocds/search")
async def ocds_search(request: Request):
    """A page of /api/search as an OCDS 1.1 release package: the same parameters (format=json only)."""
    query = urlencode([(k, v) for k, v in request.query_params.multi_items() if k != "format"])
    page = await local_get("/api/search", query)
    # The JSON of /api/search has dates as text; release() needs date objects.
    for t in page["rows"]:
        for k in ("published", "closing", "scraped_at"):
            t[k] = t[k] and datetime.fromisoformat(t[k])
        t["awarded_on"] = t["awarded_on"] and date.fromisoformat(t["awarded_on"])
    return package([release(t) for t in page["rows"]], str(request.url))

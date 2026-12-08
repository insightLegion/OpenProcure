"""OCDS mapping (no database) and the OCDS / MCP routes (workspace database)."""
import asyncio
import json
import pathlib
from datetime import date, datetime, timezone

import jsonschema
import pytest

from app.ocds import OCID_PREFIX, release
from tests.test_openprocure import needs_db

SCHEMA = json.loads((pathlib.Path(__file__).parent / "data" / "ocds-1.1-release-schema.json").read_text())
VALIDATOR = jsonschema.Draft4Validator(SCHEMA, format_checker=jsonschema.Draft4Validator.FORMAT_CHECKER)


def valid(r):
    errors = [f"{list(e.path)}: {e.message}" for e in VALIDATOR.iter_errors(r)]
    assert not errors, errors


def row(**kw):
    t = dict(source="gepnic-assamtenders", tender_id="2024_HD_37040_1", title="Supply of dry ration", org="Assam Police",
             dept="DGP Office", ref_no="CG/15", location="Guwahati", category="Goods", product="Food Products",
             tender_type="Open Tender", stage="AOC", published=datetime(2024, 3, 8, 10), closing=datetime(2024, 3, 27, 15),
             opening=datetime(2024, 3, 27, 16), estimate=None, emd=2500000, award_value=69138868,
             awarded_on=date(2025, 2, 1), bids=4, winner="M/s PUBERUN", url="https://assamtenders.gov.in/x",
             scraped_at=datetime(2026, 10, 20, 0, 42, tzinfo=timezone.utc))
    t.update(kw)
    return t


def test_awarded_tender():
    r = release(row(), ["M/s PUBERUN", "NACOF INDIA LTD", "NACOF INDIA LTD", None])
    valid(r)
    assert r["ocid"] == OCID_PREFIX + "gepnic-assamtenders-2024_HD_37040_1"
    assert r["tag"] == ["tender", "award"] and r["tender"]["status"] == "complete"
    assert r["tender"]["tenderPeriod"] == {"startDate": "2024-03-08T10:00:00+05:30", "endDate": "2024-03-27T15:00:00+05:30"}
    assert "value" not in r["tender"]                         # no estimate: no value
    a = r["awards"][0]
    assert a["value"] == {"amount": 69138868, "currency": "INR"} and a["date"] == "2025-02-01T00:00:00+05:30"
    assert a["suppliers"] == [{"id": "M/s PUBERUN", "name": "M/s PUBERUN"}]
    roles = {p["name"]: p["roles"] for p in r["parties"]}
    assert roles["M/s PUBERUN"] == ["tenderer", "supplier"] and roles["Assam Police"] == ["buyer"]
    assert roles["Assam Police / DGP Office"] == ["procuringEntity"]
    assert len(r["tender"]["tenderers"]) == 2                 # the same name once; no empty name
    assert r["tender"]["procurementMethod"] == "open" and r["tender"]["mainProcurementCategory"] == "goods"


def test_open_cancelled_and_gem():
    r = release(row(stage="To_be_Opened", winner=None, award_value=None, awarded_on=None, estimate=955614,
                    closing=datetime(2099, 1, 1), tender_type="Direct Bid", dept=None, bids=0))
    valid(r)
    assert r["tag"] == ["tender"] and r["tender"]["status"] == "active" and "awards" not in r
    assert "numberOfTenderers" not in r["tender"]              # 0 bids before the opening: not known yet
    assert r["tender"]["value"] == {"amount": 955614, "currency": "INR"}
    assert "procurementMethod" not in r["tender"] and r["tender"]["procurementMethodDetails"] == "Direct Bid"
    assert [p["roles"] for p in r["parties"]] == [["buyer"]]
    r = release(row(stage="Cancelled", winner=None, award_value=0))
    valid(r)
    assert r["tag"] == ["tenderCancellation"] and r["tender"]["status"] == "cancelled"
    r = release(row(source="gem", tender_id="7012345", stage="Awarded", url=None, org=None, category=None))
    valid(r)
    assert "status" not in r["awards"][0] and "L1" in r["awards"][0]["description"]
    assert "documents" not in r["tender"] and "buyer" not in r


@needs_db
def test_ocds_routes_are_valid(client):
    d = client.get("/api/ocds/release/gepnic-assamtenders/2024_HD_37040_1").json()
    assert d["version"] == "1.1" and len(d["releases"]) == 1
    valid(d["releases"][0])
    assert len(d["releases"][0]["tender"]["tenderers"]) == 4
    d = client.get("/api/ocds/search", params={"q": "road", "size": 20}).json()
    assert len(d["releases"]) == 20
    for r in d["releases"]:
        valid(r)
    assert client.get("/api/ocds/search", params={"status": "bogus"}).status_code == 422
    assert client.get("/api/ocds/release/gem/0").status_code == 404


@needs_db
def test_mcp_server(client):
    # Over HTTP, as Claude Code calls it: JSON-RPC to /mcp.
    h = {"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18"}
    r = client.post("/mcp", headers=h, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert r.status_code == 200, r.text
    assert {t["name"] for t in r.json()["result"]["tools"]} == {
        "search_tenders", "get_tender", "get_bidder", "ocds_release", "list_sources"}

    from mcp import Client
    from app.mcp_server import server

    async def calls():
        async with Client(server) as c:
            s = await c.call_tool("search_tenders", {"q": "bridge", "size": 3})
            t = await c.call_tool("get_tender", {"source": "gepnic-assamtenders", "tender_id": "2024_HD_37040_1"})
            bad = await c.call_tool("search_tenders", {"status": "open", "min_value": -1})
            return s, t, bad
    s, t, bad = asyncio.run(calls())
    s, t = (json.loads(x.content[0].text) for x in (s, t))
    assert s["total"] > 0 and len(s["rows"]) == 3 and "url" not in s["rows"][0]
    assert t["award_value"] == 69138868 and len(t["bids_list"]) == 4
    assert bad.is_error and "422" in bad.content[0].text

"""Run: pytest -q  (needs the workspace database with op.* from sql/schema.sql and a few synced rows)."""
import os

import psycopg
import pytest
from fastapi.testclient import TestClient

from app.main import TTL, app, ask_filters, like, osa, spell, tsquery

WS = os.environ.get("DATABASE_URL", "host=127.0.0.1 dbname=ws_trideep")


def _db_ok():
    try:
        psycopg.connect(WS, connect_timeout=3).close()
        return True
    except psycopg.OperationalError:
        return False


needs_db = pytest.mark.skipif(not _db_ok(), reason="no workspace database (CI)")


def test_tsquery():
    assert tsquery("Road  construction!") == "road:* & construction:*"
    assert tsquery("'; drop table --") == "drop:* & table:*"
    assert tsquery("!!!") is None
    assert tsquery("repair of the road") == "repair:* & road:*"   # small common words left out
    assert tsquery("of the") == "of:* & the:*"                     # unless nothing else is left


def test_osa_counts_a_swap_as_one_edit():
    assert osa("raod", "road") == 1
    assert osa("hospitl", "hospital") == 1
    assert osa("road", "road") == 0
    assert osa("abc", "") == 3


def test_spell():
    vocab = {"road": 9000, "raod": 6, "raods": 1, "raid": 3, "hospital": 500, "construction": 800, "building": 400}
    def lookup(w):   # the same rules as lookup_words over op.words
        own = vocab.get(w, 0)
        if any(v.startswith(w) and v != w and n >= 20 * own for v, n in vocab.items()):
            return None
        return own, list(vocab.items())
    assert spell("raod", lookup) == "road"                       # the portals misspell it too, but road is 1500x commoner
    assert spell("rood", lookup) == "road"                       # a tie on distance (road, raod): the commoner word
    assert spell("hosptial constrction", lookup) == "hospital construction"
    assert spell("hosp road", lookup) is None                    # still being typed, and known
    assert spell("raid", lookup) is None                         # two edits from road: too far for 4 letters
    assert spell("xyzzyq", lookup) is None                       # nothing near enough
    assert spell("ab 2024", lookup) is None                      # short words and numbers stay


def test_like_escapes_wildcards():
    assert like("50%_off") == "%50\\%\\_off%"


@needs_db
@pytest.mark.parametrize("raw, want", [
    ("09-Feb-2024 02:30 PM", "2024-02-09 14:30:00"),
    ("01-Feb-2025", "2025-02-01 00:00:00"),
    ("2026-12-18", "2026-12-18 00:00:00"),
    ("31-Feb-2022 10:00 AM", None),     # impossible portal date: NULL, not an error
    ("NA", None),
])
def test_op_ts(raw, want):
    with psycopg.connect(WS) as c:
        got = c.execute("SELECT op.ts(%s)::text", (raw,)).fetchone()[0]
    assert got == want


@needs_db
@pytest.mark.parametrize("raw, want", [
    ("INR 69,138,868", 69138868), ("31,88,963", 3188963), ("88652.38", 88652), ("NA", None), (None, None),
])
def test_op_rupees(raw, want):
    with psycopg.connect(WS) as c:
        assert c.execute("SELECT op.rupees(%s)", (raw,)).fetchone()[0] == want


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


@needs_db
def test_search_and_detail(client):
    r = client.get("/api/search", params={"q": "construction", "size": 5})
    assert r.status_code == 200
    body = r.json()
    assert body["rows"] and body["total"] >= len(body["rows"])
    t = body["rows"][0]
    d = client.get(f"/api/tender/{t['source']}/{t['tender_id']}")
    assert d.status_code == 200 and d.json()["tender_id"] == t["tender_id"]


@needs_db
def test_known_award(client):
    # Assam 2024_HD_37040_1: 4 bids, awarded INR 69,138,868 (checked against the portal record and the s1d MCP).
    d = client.get("/api/tender/gepnic-assamtenders/2024_HD_37040_1").json()
    assert d["award_value"] == 69138868 and d["bids"] == 4 and len(d["bids_list"]) == 4


@needs_db
def test_filters_validate(client):
    assert client.get("/api/search", params={"status": "bogus"}).status_code == 422
    assert client.get("/api/search", params={"size": 1000}).status_code == 422
    r = client.get("/api/search", params={"status": "open", "sort": "closing", "size": 3}).json()
    assert all(row["closing"] for row in r["rows"])


@needs_db
def test_api_is_read_only():
    from app.main import ws
    ws.open()
    with ws.connection() as c, pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
        c.execute("DELETE FROM op.sync_log WHERE false")


@needs_db
def test_atom_feed(client):
    r = client.get("/api/search", params={"q": "road", "sort": "updated", "size": 3, "format": "atom"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/atom+xml")
    import xml.etree.ElementTree as ET
    feed = ET.fromstring(r.text)
    assert len(feed.findall("{http://www.w3.org/2005/Atom}entry")) == 3


def test_ask_filters_keeps_only_valid_values():
    raw = {"q": " road ", "status": "open", "sort": "drop table", "state": ["Assam", "Atlantis"], "category": "Works",
           "min_value": 10000000, "max_value": True, "published_from": "2026-12-01", "published_to": "soon",
           "explain": "x", "winner": "someone"}
    assert ask_filters(raw, ["Assam", "Kerala"], ["Goods", "Services", "Works"]) == {
        "q": "road", "status": "open", "state": ["Assam"], "category": ["Works"], "min_value": 10000000,
        "published_from": "2026-12-01"}
    assert ask_filters({}, ["Assam"], ["Works"]) == {}


def test_ttl_cache():
    c = TTL(60, 2)
    c.put("a", 1); c.put("b", 2); c.get("a"); c.put("c", 3)   # "b" is the least recently used
    assert (c.get("a"), c.get("b"), c.get("c")) == (1, None, 3)
    assert TTL(-1, 5).put("x", 1) == 1 and TTL(-1, 5).get("x") is None


def test_ai_routes_without_key(monkeypatch):
    monkeypatch.setattr("app.ai.key", lambda: None)
    with TestClient(app) as c:
        assert c.post("/api/analyze", json={"query": "road", "rows": []}).status_code == 503
        assert c.get("/api/ask", params={"text": "road works in Assam"}).status_code == 503
        assert c.post("/api/analyze", json={"rows": [{}] * 101}).status_code == 422   # too many rows

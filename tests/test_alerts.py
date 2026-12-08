"""Search alerts: tokens, the saved search, sign-in and alert routes, unsubscribe, the digest. Nothing is sent: the
tests run in dry-run, and the digest test replaces the sender."""
import hashlib
import json
import re
import secrets
from datetime import datetime, timedelta, timezone

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.rows import dict_row

from app import alerts, senders
from app.main import app, ws
from etl import alerts as digests
from tests.test_openprocure import WS, needs_db

H = {"X-Requested-With": "OpenProcure"}


@pytest.fixture(autouse=True)
def dry(monkeypatch, tmp_path):
    for k in ("BREVO_API_KEY", "RESEND_API_KEY", "WHATSAPP_TOKEN", "TELEGRAM_BOT_TOKEN", "ALERTS_BASE_URL"):
        monkeypatch.setenv(k, "")
    monkeypatch.setenv("ALERTS_DRY_RUN", "1")
    monkeypatch.setenv("ALERTS_DEV", "1")
    monkeypatch.setenv("ALERTS_SECRET", "test-secret")
    monkeypatch.setattr(senders, "OUTBOX", tmp_path / "outbox.log")
    monkeypatch.setattr(senders, "post", lambda *a: pytest.fail("a provider was called"))


def test_tokens_are_stored_as_hashes():
    t = secrets.token_urlsafe(32)
    assert alerts.digest(t) == hashlib.sha256(t.encode()).digest() and alerts.digest(t) != t.encode()


def test_signed_links():
    s = alerts.sign("u", 12)
    assert re.fullmatch(r"[A-Za-z0-9_-]{1,64}", s) and alerts.unsign(s) == ["u", "12"]
    assert alerts.unsign(s.replace("u-12", "u-13")) is None          # another alert id: the signature fails
    assert alerts.unsign(s[:-1] + ("0" if s[-1] != "0" else "1")) is None
    assert alerts.unsign("nonsense") is None and alerts.unsign("") is None
    assert alerts.unsign("ü-12-" + s.split("-")[2]) is None          # not ASCII: no error, only "not valid"


def test_parse_query_and_page_link():
    p = alerts.parse_query("q=road&state=Assam&category=Works&min_value=1000000&published_from=2026-01-01"
                           "&sort=updated&size=50&format=atom&since=2026-12-01")
    assert p["q"] == "road" and p["state"] == ["Assam"] and p["min_value"] == 1000000 and "size" not in p
    assert alerts.page_link(p) == ("./?q=road&published_from=2026-01-01&sort=updated&category=Works"
                                   "&state=state%3AAssam&min_lakh=10")
    for bad in ("status=bogus", "sort=x", "min_value=-1", "published_to=soon", "winner=ab", "drop=1"):
        with pytest.raises(ValueError):
            alerts.parse_query(bad)


def test_rate_limit():
    key = f"test:{secrets.token_hex(4)}"
    assert [alerts.limited(key, 3, 60) for _ in range(5)] == [False, False, False, True, True]


def test_dry_run_only_logs():
    assert senders.send("telegram", "123", {"text": "hello"}) == ("dry-run", None)
    entry = json.loads(senders.OUTBOX.read_text())
    assert entry["mode"] == "dry-run" and entry["to"] == "123"


class FakeDB:
    """Answers build()'s two queries: the count, then the rows."""
    def __init__(self, n, rows):
        self.answers = [[{"n": n}], rows]

    def execute(self, *_):
        rows = self.answers.pop(0)
        return type("Cur", (), {"fetchone": lambda s: rows[0], "fetchall": lambda s: rows})()


def test_digest_message():
    t = {"source": "gepnic-x", "tender_id": "2026_PWD_1_1", "ref_no": "R1", "title": "Road repair", "org": "PWD",
         "location": "Guwahati", "estimate": 2500000, "award_value": None, "closing": datetime(2026, 12, 20)}
    since = datetime(2026, 12, 1, tzinfo=timezone.utc)
    msg = digests.build(FakeDB(25, [t] * 10), {"id": 7, "name": "roads", "query": "q=road"}, since, None, "https://x/")
    assert msg["count"] == 25 and msg["subject"] == 'OpenProcure: 25 new or updated tenders for "roads"'
    assert msg["text"].count("- Road repair") == 10 and "https://x/?q=2026_PWD_1_1" in msg["text"]
    assert "This message shows 10 of 25." in msg["text"] and "since=2026-12-01" in msg["url"]
    assert alerts.unsign(msg["unsubscribe"].split("unsubscribe=")[1]) == ["u", "7"]


# ---- with the workspace database --------------------------------------------------------------------------------
@pytest.fixture()
def client():
    ws.open()   # no lifespan here: a pool that the lifespan closed cannot open again
    return TestClient(app, base_url="https://testserver")   # https: the session cookie is Secure


def sign_in(client, email):
    r = client.post("/api/auth/request", json={"email": email}, headers=H)
    assert r.status_code == 200
    token = r.json()["dev_link"].split("#token=")[1]
    assert client.get("/api/auth/verify", params={"token": token}).status_code == 403   # a plain link: refused, not used up
    assert client.get("/api/auth/verify", params={"token": token}, headers=H).status_code == 200
    return token


@needs_db
def test_sign_in_alerts_and_unsubscribe(client):
    email = f"test-{secrets.token_hex(4)}@example.invalid"
    assert client.post("/api/auth/request", json={"email": email}).status_code == 403          # no CSRF header
    assert client.post("/api/auth/request", json={"email": "not-an-email"}, headers=H).status_code == 422
    assert client.get("/api/me").status_code == 401
    token = sign_in(client, email)
    assert client.get("/api/auth/verify", params={"token": token}, headers=H).status_code == 400   # one time only
    assert "#token=" in senders.OUTBOX.read_text()                                              # dry-run: the link is logged
    try:
        assert client.get("/api/me").json()["email"] == email
        r = client.post("/api/alerts", json={"name": "roads", "query": "q=road&status=open"}, headers=H)
        assert r.status_code == 201, r.text
        a = r.json()
        assert a["frequency"] == "daily" and a["link"] == "./?q=road&status=open"
        assert client.post("/api/alerts", json={"name": "x", "query": "status=bogus"}, headers=H).status_code == 422
        assert client.patch(f"/api/alerts/{a['id']}", json={"frequency": "instant"}).status_code == 403
        r = client.patch(f"/api/alerts/{a['id']}", json={"frequency": "instant", "name": "road works"}, headers=H)
        assert r.json()["frequency"] == "instant" and r.json()["name"] == "road works"
        r = client.post(f"/api/alerts/{a['id']}/test", headers=H)
        assert r.status_code == 200 and "road works" in r.json()["subject"]
        assert client.post("/api/me/contacts", json={"channel": "whatsapp", "address": "+91 98765 43210",
                                                     "opt_in": False}, headers=H).status_code == 422
        assert client.post("/api/me/contacts", json={"channel": "whatsapp", "address": "+91 98765 43210",
                                                     "opt_in": True}, headers=H).status_code == 200
        assert client.get("/api/me").json()["contacts"][0]["address"] == "919876543210"
        # unsubscribe: no session, no header, only the signed link
        anon = TestClient(app, base_url="https://testserver")
        assert anon.post("/api/unsubscribe", params={"t": alerts.sign("u", a["id"] + 10**9)}).status_code == 404
        assert anon.post("/api/unsubscribe", params={"t": alerts.sign("u", a["id"])}).json()["name"] == "road works"
        assert client.get("/api/alerts").json()[0]["active"] is False
        # another user cannot touch this alert
        other = TestClient(app, base_url="https://testserver")
        sign_in(other, f"test-{secrets.token_hex(4)}@example.invalid")
        assert other.delete(f"/api/alerts/{a['id']}", headers=H).status_code == 404
        assert other.delete("/api/me", headers=H).status_code == 200
        assert client.delete(f"/api/alerts/{a['id']}", headers=H).status_code == 200
        assert client.get("/api/alerts").json() == []
        assert client.post("/api/auth/logout", headers=H).status_code == 200
        assert client.get("/api/me").status_code == 401
        sign_in(client, email)
    finally:
        client.delete("/api/me", headers=H)


@needs_db
def test_expired_sign_in_link(client):
    with psycopg.connect(WS, autocommit=True) as c:
        uid = c.execute("INSERT INTO op.users (email) VALUES (%s) RETURNING id",
                        (f"test-{secrets.token_hex(4)}@example.invalid",)).fetchone()[0]
        try:
            token = alerts.new_token(c, uid, "signin", timedelta(minutes=-1))
            assert client.get("/api/auth/verify", params={"token": token}, headers=H).status_code == 400
        finally:
            c.execute("DELETE FROM op.users WHERE id = %s", (uid,))


@needs_db
def test_digest_run_with_a_fake_sender(monkeypatch):
    sent = []
    monkeypatch.setattr(senders, "send", lambda ch, to, msg: sent.append((ch, to, msg)) or ("dry-run", None))
    with psycopg.connect(WS, row_factory=dict_row) as c:   # one transaction, rolled back at the end
        upto = c.execute("SELECT max(scraped_at) AS t FROM op.tenders").fetchone()["t"]
        uid = c.execute("INSERT INTO op.users (email, verified_at) VALUES (%s, now()) RETURNING id",
                        (f"test-{secrets.token_hex(4)}@example.invalid",)).fetchone()["id"]
        new = lambda freq, last: c.execute(   # noqa: E731
            """INSERT INTO op.alerts (user_id, name, query, channel, frequency, last_seen_scraped_at, last_sent_at)
               VALUES (%s, 'all', '', 'email', %s, %s, %s) RETURNING id""",
            (uid, freq, upto - timedelta(hours=6), last)).fetchone()["id"]
        due, waiting = new("instant", None), new("daily", datetime.now(timezone.utc) - timedelta(hours=1))
        digests.run(c, "https://x/")
        mine = [m for *_, m in sent if m["unsubscribe"].endswith(alerts.sign("u", due))]
        assert len(mine) == 1 and mine[0]["count"] > 0
        assert not [m for *_, m in sent if alerts.sign("u", waiting) in m["unsubscribe"]]
        a = c.execute("SELECT * FROM op.alerts WHERE id = %s", (due,)).fetchone()
        assert a["last_seen_scraped_at"] == upto and a["last_sent_at"] is not None
        assert c.execute("SELECT status FROM op.alert_deliveries WHERE alert_id = %s", (due,)).fetchone()["status"] == "dry-run"
        c.rollback()

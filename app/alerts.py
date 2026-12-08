"""Search alerts: sign-in by an emailed link, alerts on a saved search, channel contacts, unsubscribe.

The digest itself is built by etl/alerts.py (after each sync); app/senders.py sends it, in dry-run by default.
Security:
  - Tokens (sign-in links, sessions) are random 256-bit strings; the database keeps only their SHA-256 hash.
  - The session cookie is HttpOnly, Secure, SameSite=Lax. Every POST, PATCH and DELETE of a signed-in user must carry
    the header X-Requested-With: OpenProcure. A cross-site form cannot set it (CSRF).
  - Unsubscribe links and Telegram connect links are signed with ALERTS_SECRET (HMAC-SHA256); they need no sign-in.
  - This module has its own small WRITE pool (1 connection); the rest of the API stays read-only."""
import hashlib
import hmac
import os
import re
import secrets
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Literal
from urllib.parse import parse_qs, urlencode

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Request, Response
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, Field

from app import senders
from app.db import cap

router = APIRouter()
wdb = ConnectionPool(os.environ.get("DATABASE_URL", "host=127.0.0.1 dbname=ws_trideep"), min_size=0, max_size=cap(1),
                     kwargs={"options": "-c statement_timeout=5000", "row_factory": dict_row, "autocommit": True},
                     open=False)


def conn():
    wdb.open()   # opens once; later calls do nothing
    return wdb.connection()


SIGNIN_TTL, SESSION_TTL = timedelta(minutes=15), timedelta(days=30)
COOKIE = "op_session"
EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")
MAX_ALERTS = 50


def digest(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def new_token(c, user_id: int, kind: str, ttl: timedelta) -> str:
    t = secrets.token_urlsafe(32)
    c.execute("INSERT INTO op.auth_tokens (hash, user_id, kind, expires_at) VALUES (%s, %s, %s, now() + %s)",
              (digest(t), user_id, kind, ttl))
    return t


def sign(*parts) -> str:
    """("u", 12) -> "u-12-<32 hex>". Only A-Z a-z 0-9 _ -, so it fits a Telegram start link (64 characters)."""
    msg = "-".join(map(str, parts))
    return f"{msg}-{hmac.new(senders.secret().encode(), msg.encode(), 'sha256').hexdigest()[:32]}"


def unsign(token: str) -> list[str] | None:
    msg, _, _ = token.rpartition("-")   # bytes: compare_digest refuses str with non-ASCII letters
    return msg.split("-") if msg and hmac.compare_digest(sign(msg).encode(), token.encode()) else None


# shortcut: counters live in this process only, and behind a proxy every request has the proxy's address; use the
# X-Forwarded-For of a trusted proxy and a shared store (Postgres or Redis) when the site runs on a public host.
HITS, HITS_LOCK = {}, threading.Lock()


def limited(key: str, n: int, per: float) -> bool:
    """True when key was seen n times in the last `per` seconds (and counts this request otherwise)."""
    now = time.monotonic()
    with HITS_LOCK:
        if len(HITS) > 10_000:
            HITS.clear()
        seen = [t for t in HITS.get(key, []) if t > now - per]
        HITS[key] = seen + ([] if len(seen) >= n else [now])
        return len(seen) >= n


def csrf(x_requested_with: str | None = Header(None)):
    if x_requested_with != "OpenProcure":
        raise HTTPException(403, "missing the X-Requested-With: OpenProcure header")


W = [Depends(csrf)]


def user(op_session: str | None = Cookie(None)) -> dict:
    if op_session:
        with conn() as c:
            u = c.execute("""SELECT u.id, u.email FROM op.auth_tokens t JOIN op.users u ON u.id = t.user_id
                             WHERE t.hash = %s AND t.kind = 'session' AND t.expires_at > now()""",
                          (digest(op_session),)).fetchone()
        if u:
            return u
    raise HTTPException(401, "sign in first")


def base_url(request: Request) -> str:
    """Links in messages. The Host header comes from the client, so a real send needs ALERTS_BASE_URL (else a
    forged Host header could put an attacker's address into a sign-in link)."""
    if b := senders.env("ALERTS_BASE_URL"):
        return b.rstrip("/") + "/"
    if not senders.dry_run():
        raise HTTPException(503, "ALERTS_BASE_URL is not set on this server")
    return str(request.base_url)


# ---- the saved search -------------------------------------------------------------------------------------------
LISTS, ONE = ("source", "state", "category"), ("q", "status", "min_value", "max_value", "published_from",
                                                "published_to", "winner", "org", "sort")
IGNORED = ("since", "page", "size", "format", "exact")   # the digest sets these itself


def parse_query(qs: str) -> dict:
    """A query string of /api/search -> its filters, checked as /api/search checks them. ValueError when it is bad."""
    raw = parse_qs(qs, max_num_fields=50)
    if bad := sorted(set(raw) - set(LISTS) - set(ONE) - set(IGNORED)):
        raise ValueError(f"unknown search parameter: {bad[0]}")
    p = {k: [v[:100] for v in raw[k][:20]] for k in LISTS if k in raw}
    p |= {k: raw[k][-1] for k in ONE if k in raw}
    if p.get("status", "all") not in ("all", "open", "closed", "awarded", "cancelled"):
        raise ValueError("bad status")
    if p.get("sort", "newest") not in ("newest", "closing", "value", "awarded", "updated"):
        raise ValueError("bad sort")
    for k in ("min_value", "max_value"):
        if k in p and (not p[k].isdigit() or len(p[k]) > 15):
            raise ValueError(f"{k} must be a whole number of rupees")
        if k in p:
            p[k] = int(p[k])
    for k in ("published_from", "published_to"):
        if k in p:
            p[k] = date.fromisoformat(p[k])
    if len(p.get("q", "")) > 200 or any(k in p and not 3 <= len(p[k]) <= 100 for k in ("winner", "org")):
        raise ValueError("a search word is too long or too short")
    return p


def page_link(p: dict, base: str = "./", since=None) -> str:
    """The search on design A's page (A has one state or portal, and values in lakh)."""
    u = [(k, p[k]) for k in ("q", "status", "published_from", "published_to", "org", "winner", "sort") if p.get(k)]
    u += [("category", c) for c in p.get("category", [])]
    u += [("state", f"{k}:{v}") for k in ("state", "source") for v in p.get(k, [])[:1]]
    u += [(lk, f"{p[k] / 1e5:g}") for k, lk in (("min_value", "min_lakh"), ("max_value", "max_lakh")) if k in p]
    if since:
        u.append(("since", since.isoformat()))
    return base + "?" + urlencode(u)


# ---- sign-in ----------------------------------------------------------------------------------------------------
class SignIn(BaseModel):
    email: str = Field(max_length=254)


@router.post("/api/auth/request", dependencies=W)
def auth_request(body: SignIn, request: Request):
    email = body.email.strip().lower()
    if not EMAIL.fullmatch(email):
        raise HTTPException(422, "write a valid email address")
    if limited(f"ip:{request.client.host}", 20, 3600) or limited(f"email:{email}", 5, 3600):
        raise HTTPException(429, "too many sign-in requests: wait one hour")
    link_base = base_url(request)
    with conn() as c:
        uid = c.execute("""INSERT INTO op.users (email) VALUES (%s)
                           ON CONFLICT (email) DO UPDATE SET email = excluded.email RETURNING id""", (email,)).fetchone()["id"]
        token = new_token(c, uid, "signin", SIGNIN_TTL)
    # The token is in the #fragment: browsers do not send it to the server, so it is not in access logs, and mail
    # link scanners that do not run JavaScript cannot use it up. account.html sends it to /api/auth/verify.
    link = f"{link_base}account.html#token={token}"
    status, _ = senders.send("email", email, {"subject": "Your OpenProcure sign-in link",
                                              "text": f"Open this link to sign in to OpenProcure:\n\n{link}\n\n"
                                                      "The link works one time, for 15 minutes. "
                                                      "If you did not ask for it, do nothing: no account is opened."})
    if status == "error":
        raise HTTPException(502, "the email service did not take the message: try again later")
    return {"ok": True, **({"dev_link": link} if senders.env("ALERTS_DEV") == "1" else {})}


@router.get("/api/auth/verify", dependencies=W)   # the header: a plain link or image on another site cannot sign you in
def auth_verify(token: str, response: Response):
    with conn() as c:
        row = c.execute("""DELETE FROM op.auth_tokens WHERE hash = %s AND kind = 'signin'
                           RETURNING user_id, expires_at > now() AS live""", (digest(token),)).fetchone()
        if not row or not row["live"]:
            raise HTTPException(400, "this sign-in link is not valid or has expired: ask for a new one")
        c.execute("UPDATE op.users SET verified_at = coalesce(verified_at, now()) WHERE id = %s", (row["user_id"],))
        session = new_token(c, row["user_id"], "session", SESSION_TTL)
    response.set_cookie(COOKIE, session, max_age=int(SESSION_TTL.total_seconds()), httponly=True, secure=True,
                        samesite="lax", path="/")
    return {"ok": True}


@router.post("/api/auth/logout", dependencies=W)
def auth_logout(response: Response, op_session: str | None = Cookie(None)):
    if op_session:
        with conn() as c:
            c.execute("DELETE FROM op.auth_tokens WHERE hash = %s", (digest(op_session),))
    response.delete_cookie(COOKIE, path="/", secure=True, httponly=True, samesite="lax")
    return {"ok": True}


# ---- the account ------------------------------------------------------------------------------------------------
@router.get("/api/me")
def me(u: dict = Depends(user)):
    with conn() as c:
        contacts = c.execute("SELECT channel, address, opted_in_at FROM op.alert_contacts WHERE user_id = %s",
                             (u["id"],)).fetchall()
    bot = senders.env("TELEGRAM_BOT_USERNAME")
    hour = int(time.time() // 3600)
    return {"email": u["email"], "contacts": contacts, "dry_run": senders.dry_run(),
            "telegram_link": bot and f"https://t.me/{bot}?start={sign('t', u['id'], hour)}"}


@router.delete("/api/me", dependencies=W)
def delete_me(response: Response, u: dict = Depends(user)):
    """Deletes the user, their alerts, contacts, tokens and delivery log (ON DELETE CASCADE)."""
    with conn() as c:
        c.execute("DELETE FROM op.users WHERE id = %s", (u["id"],))
    response.delete_cookie(COOKIE, path="/", secure=True, httponly=True, samesite="lax")
    return {"ok": True}


class Contact(BaseModel):
    channel: Literal["whatsapp"]   # Telegram is connected through the bot (see telegram_webhook)
    address: str = Field(max_length=30)
    opt_in: bool


@router.post("/api/me/contacts", dependencies=W)
def add_contact(body: Contact, u: dict = Depends(user)):
    number = re.sub(r"[\s()+-]", "", body.address)
    if not re.fullmatch(r"[1-9]\d{9,14}", number):
        raise HTTPException(422, "write the number with its country code, for example +91 98765 43210")
    if not body.opt_in:
        raise HTTPException(422, "WhatsApp needs your agreement to get alerts")
    with conn() as c:
        c.execute("""INSERT INTO op.alert_contacts (user_id, channel, address) VALUES (%s, %s, %s)
                     ON CONFLICT (user_id, channel) DO UPDATE SET address = excluded.address, opted_in_at = now()""",
                  (u["id"], body.channel, number))
    return {"ok": True}


@router.delete("/api/me/contacts/{channel}", dependencies=W)
def delete_contact(channel: Literal["whatsapp", "telegram"], u: dict = Depends(user)):
    with conn() as c:
        c.execute("DELETE FROM op.alert_contacts WHERE user_id = %s AND channel = %s", (u["id"], channel))
    return {"ok": True}


@router.post("/api/telegram/webhook")
def telegram_webhook(update: dict, x_telegram_bot_api_secret_token: str | None = Header(None)):
    """Telegram calls this when someone writes to the bot. "/start <signed link>" from account.html connects the chat."""
    want = senders.env("TELEGRAM_WEBHOOK_SECRET")
    if not want or not hmac.compare_digest(want.encode(), (x_telegram_bot_api_secret_token or "").encode()):
        raise HTTPException(403, "bad secret")
    m = update.get("message") or {}
    words = str(m.get("text", "")).split()
    parts = unsign(words[1]) if len(words) == 2 and words[0] == "/start" else None
    if parts and parts[0] == "t" and int(time.time() // 3600) - int(parts[2]) <= 24 and m.get("chat", {}).get("id"):
        with conn() as c:
            c.execute("""INSERT INTO op.alert_contacts (user_id, channel, address) VALUES (%s, 'telegram', %s)
                         ON CONFLICT (user_id, channel) DO UPDATE SET address = excluded.address, opted_in_at = now()""",
                      (int(parts[1]), str(m["chat"]["id"])))
        senders.send("telegram", str(m["chat"]["id"]), {"text": "OpenProcure alerts will come to this chat. "
                                                                "Remove the chat on your account page to stop them."})
    return {}   # always 200: Telegram sends an update again until it gets one


# ---- alerts -----------------------------------------------------------------------------------------------------
ALERT_COLS = "id, name, query, channel, frequency, created, last_sent_at, last_seen_scraped_at, active"


class AlertIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    query: str = Field(max_length=2000)
    channel: Literal["email", "whatsapp", "telegram"] = "email"
    frequency: Literal["instant", "daily", "weekly"] = "daily"


class AlertPatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=100)
    query: str | None = Field(None, max_length=2000)
    channel: Literal["email", "whatsapp", "telegram"] | None = None
    frequency: Literal["instant", "daily", "weekly"] | None = None
    active: bool | None = None


def checked_query(qs: str) -> str:
    try:
        return urlencode(parse_query(qs), doseq=True)
    except ValueError as e:
        raise HTTPException(422, f"the search is not valid: {e}")


def with_link(a: dict) -> dict:
    return {**a, "link": page_link(parse_query(a["query"]))}


@router.get("/api/alerts")
def list_alerts(u: dict = Depends(user)):
    with conn() as c:
        return [with_link(a) for a in c.execute(
            f"SELECT {ALERT_COLS} FROM op.alerts WHERE user_id = %s ORDER BY id", (u["id"],)).fetchall()]


@router.post("/api/alerts", dependencies=W, status_code=201)
def create_alert(body: AlertIn, u: dict = Depends(user)):
    query = checked_query(body.query)
    with conn() as c:
        if c.execute("SELECT count(*) AS n FROM op.alerts WHERE user_id = %s", (u["id"],)).fetchone()["n"] >= MAX_ALERTS:
            raise HTTPException(422, f"you can keep at most {MAX_ALERTS} alerts")
        return with_link(c.execute(f"""INSERT INTO op.alerts (user_id, name, query, channel, frequency)
                                      VALUES (%s, %s, %s, %s, %s) RETURNING {ALERT_COLS}""",
                                   (u["id"], body.name.strip(), query, body.channel, body.frequency)).fetchone())


@router.patch("/api/alerts/{alert_id}", dependencies=W)
def edit_alert(alert_id: int, body: AlertPatch, u: dict = Depends(user)):
    ch = body.model_dump(exclude_none=True)
    if "query" in ch:
        ch["query"] = checked_query(ch["query"])
    if not ch:
        raise HTTPException(422, "nothing to change")
    with conn() as c:   # the column names come from AlertPatch, not from the client
        a = c.execute(f"UPDATE op.alerts SET {', '.join(f'{k} = %s' for k in ch)} WHERE id = %s AND user_id = %s "
                      f"RETURNING {ALERT_COLS}", (*ch.values(), alert_id, u["id"])).fetchone()
    if not a:
        raise HTTPException(404, "no such alert")
    return with_link(a)


@router.delete("/api/alerts/{alert_id}", dependencies=W)
def delete_alert(alert_id: int, u: dict = Depends(user)):
    with conn() as c:
        if not c.execute("DELETE FROM op.alerts WHERE id = %s AND user_id = %s RETURNING id",
                         (alert_id, u["id"])).fetchone():
            raise HTTPException(404, "no such alert")
    return {"ok": True}


@router.post("/api/alerts/{alert_id}/test", dependencies=W)
def test_alert(alert_id: int, request: Request, u: dict = Depends(user)):
    """The digest of this alert over the last 7 days, built now. Nothing is sent: it is only logged and returned."""
    from app.db import ws
    from etl import alerts as digests   # here, not at the top: etl/alerts.py imports app.main, which imports this
    with conn() as c:
        a = c.execute(f"SELECT {ALERT_COLS} FROM op.alerts WHERE id = %s AND user_id = %s", (alert_id, u["id"])).fetchone()
    if not a:
        raise HTTPException(404, "no such alert")
    with ws.connection() as c:
        msg = digests.build(c, a, datetime.now(timezone.utc) - timedelta(days=7), None, base_url(request))
    senders.log({"mode": "test", "channel": a["channel"], **msg})
    return msg


@router.post("/api/unsubscribe")
def unsubscribe(t: str):
    """One click, no sign-in: the link in each message (and the List-Unsubscribe-Post header of email) is signed."""
    parts = unsign(t)
    if not parts or parts[0] != "u":
        raise HTTPException(404, "this link is not valid")
    with conn() as c:
        a = c.execute("UPDATE op.alerts SET active = false WHERE id = %s RETURNING name", (int(parts[1]),)).fetchone()
    if not a:
        raise HTTPException(404, "this alert does not exist any more")
    return {"ok": True, "name": a["name"]}

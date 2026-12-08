"""Channel adapters for search alerts: email (Brevo or Resend), WhatsApp (Meta Cloud API template), Telegram (Bot API).

Keys come from ~/.config/openprocure/alerts.env (or the environment), read at each call. ALERTS_DRY_RUN=1 is the
default: an adapter then only appends what it would send to the outbox log. A channel with no key also only logs.
Only with ALERTS_DRY_RUN=0 and a key does an adapter call its provider. README.md "Alerts: setup" lists the keys."""
import json
import os
import pathlib
import secrets
import time
import urllib.request

ENV_FILE = pathlib.Path.home() / ".config/openprocure/alerts.env"
OUTBOX = pathlib.Path(os.environ.get("ALERTS_LOG", pathlib.Path.home() / ".local/state/openprocure/alerts-outbox.log"))
GRAPH = "https://graph.facebook.com/v27.0"   # Graph API version of 4 Nov 2026; Meta keeps a version for about 2 years


def env(name: str) -> str | None:
    """A setting from the environment, else from alerts.env (read at each call: a new key needs no restart)."""
    if os.environ.get(name):
        return os.environ[name]
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text().splitlines():
            k, _, v = line.partition("=")
            if k.strip() == name and v.strip():
                return v.strip().strip("\"'")
    return None


def dry_run() -> bool:
    return env("ALERTS_DRY_RUN") != "0"


def secret() -> str:
    """The key that signs unsubscribe and Telegram links. Made once and kept in alerts.env, so the web server and
    the digest loop share it."""
    if s := env("ALERTS_SECRET"):
        return s
    s = secrets.token_urlsafe(32)
    ENV_FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with os.fdopen(os.open(ENV_FILE, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "a") as f:
        f.write(f"\nALERTS_SECRET={s}\n")
    return s


def log(entry: dict):
    """One JSON line in the outbox log (mode 600: in dry-run it holds addresses and sign-in links)."""
    OUTBOX.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with os.fdopen(os.open(OUTBOX, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "a") as f:
        f.write(json.dumps({"at": time.strftime("%FT%T%z"), **entry}, ensure_ascii=False, default=str) + "\n")


def post(url: str, body: dict, headers: dict) -> dict:
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json",
                                                                  "User-Agent": "openprocure", **headers})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)


# Each adapter: (to, msg) -> provider message id. msg: subject, text, short (one line), url, unsubscribe.
def email(to: str, msg: dict) -> str:
    sender = env("ALERTS_FROM") or "alerts@example.invalid"
    headers = {"List-Unsubscribe": f"<{msg['unsubscribe']}>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"} \
        if msg.get("unsubscribe") else {}
    if key := env("BREVO_API_KEY"):
        return post("https://api.brevo.com/v3/smtp/email",
                    {"sender": {"email": sender, "name": "OpenProcure"}, "to": [{"email": to}],
                     "subject": msg["subject"], "textContent": msg["text"], "headers": headers},
                    {"api-key": key})["messageId"]
    return post("https://api.resend.com/emails",
                {"from": f"OpenProcure <{sender}>", "to": [to], "subject": msg["subject"], "text": msg["text"],
                 "headers": headers}, {"Authorization": f"Bearer {env('RESEND_API_KEY')}"})["id"]


def whatsapp(to: str, msg: dict) -> str:
    # A template message: Meta allows free text only inside 24 h of a message from the user. The approved template
    # has three body variables: {{1}} alert name, {{2}} number of new tenders, {{3}} link. No new lines in variables.
    params = [msg["name"][:60], str(msg["count"]), msg["url"]]
    return post(f"{GRAPH}/{env('WHATSAPP_PHONE_NUMBER_ID')}/messages",
                {"messaging_product": "whatsapp", "to": to, "type": "template",
                 "template": {"name": env("WHATSAPP_TEMPLATE") or "tender_alert", "language": {"code": "en"},
                              "components": [{"type": "body",
                                              "parameters": [{"type": "text", "text": p} for p in params]}]}},
                {"Authorization": f"Bearer {env('WHATSAPP_TOKEN')}"})["messages"][0]["id"]


def telegram(to: str, msg: dict) -> str:
    r = post(f"https://api.telegram.org/bot{env('TELEGRAM_BOT_TOKEN')}/sendMessage",
             {"chat_id": to, "text": msg["text"][:4096], "link_preview_options": {"is_disabled": True}}, {})
    return str(r["result"]["message_id"])


ADAPTERS = {"email": email, "whatsapp": whatsapp, "telegram": telegram}
KEYS = {"email": ("BREVO_API_KEY", "RESEND_API_KEY"), "whatsapp": ("WHATSAPP_TOKEN",), "telegram": ("TELEGRAM_BOT_TOKEN",)}


def send(channel: str, to: str, msg: dict) -> tuple[str, str | None]:
    """-> (status, provider id or error). status: dry-run, sent or error. A provider error never stops the caller."""
    if dry_run() or not any(env(k) for k in KEYS[channel]):
        log({"mode": "dry-run", "channel": channel, "to": to, **msg})
        return "dry-run", None
    try:
        pid = ADAPTERS[channel](to, msg)
    except Exception as e:   # the provider: down, key refused, quota used up
        log({"mode": "error", "channel": channel, "error": type(e).__name__})
        return "error", f"{type(e).__name__}: {e}"[:300]
    log({"mode": "sent", "channel": channel, "provider_id": pid})   # production: no address, no text, no tokens
    return "sent", pid

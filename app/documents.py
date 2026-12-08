"""Tender documents: the files the GePNIC scrapers stored (in B2, inside one .tar per tender), their text, and a short
AI summary of them ("read the documents").

The store: the hub record's details.documents gives each file's tar `key` and byte `range`, so one HTTP Range GET reads
one file. The key for the bucket is read at each call from the environment or ~/.config/openprocure/docs.env:
  OP_DOCS_KEY_ID=...  OP_DOCS_KEY=...  OP_DOCS_BUCKET=gepnic-scrape   (a read-only B2 application key)
No key: the list of documents still works; text, download and read answer 503."""
import base64
import hashlib
import io
import json
import logging
import os
import pathlib
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

import psycopg
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from app import ai
from app.db import TTL, hub, ws

router = APIRouter()
logging.getLogger("pypdf").setLevel(logging.ERROR)   # odd PDFs give many warnings; a failure is no_text

ENV_FILE = pathlib.Path.home() / ".config/openprocure/docs.env"
READ_MAX = 15_000_000       # bytes: a larger file is not read for text (p90 of stored PDFs is ~1.3 MB, the largest ~36 MB)
DOWNLOAD_MAX = 50_000_000   # bytes: streamed, never held in memory
BUDGET = 40_000             # characters of document text to the model (~10k tokens)
MAX_PAGES = 60              # pages read for text from one PDF
AUTH, READS = TTL(12 * 3600, 1), TTL(24 * 3600, 500)   # a B2 token lasts 24 h; a summary of fixed documents stays valid
TYPES = {"pdf": "application/pdf", "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}


def conf() -> dict:
    c = {}
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text().splitlines():
            k, _, v = line.partition("=")
            c[k.strip()] = v.strip().strip("\"'")
    c.update({k: v for k, v in os.environ.items() if k.startswith("OP_DOCS_")})
    return c if c.get("OP_DOCS_KEY_ID") and c.get("OP_DOCS_KEY") else {}


def b2_auth(c: dict) -> tuple[str, str]:
    """(token, download URL) from B2's native API: plain HTTP, no SDK."""
    if (hit := AUTH.get(c["OP_DOCS_KEY_ID"])) is None:
        basic = base64.b64encode(f"{c['OP_DOCS_KEY_ID']}:{c['OP_DOCS_KEY']}".encode()).decode()
        req = urllib.request.Request("https://api.backblazeb2.com/b2api/v3/b2_authorize_account",
                                     headers={"Authorization": "Basic " + basic})
        with urllib.request.urlopen(req, timeout=20) as r:
            d = json.load(r)
        hit = AUTH.put(c["OP_DOCS_KEY_ID"], (d["authorizationToken"], d["apiInfo"]["storageApi"]["downloadUrl"]))
    return hit


def open_doc(doc: dict):
    """An open HTTP response with the bytes of one stored document (its byte range of the tar, or the whole object)."""
    c = conf()
    token, url = b2_auth(c)
    h = {"Authorization": token}
    if doc.get("range"):
        off, n = doc["range"]
        h["Range"] = f"bytes={off}-{off + n - 1}"
    # shortcut: one bucket for all projects; eprocure-tenders files (no range) may sit in another store, add one when needed
    bucket = c.get("OP_DOCS_BUCKET", "gepnic-scrape")
    return urllib.request.urlopen(urllib.request.Request(f"{url}/file/{bucket}/{quote(doc['key'], safe='/')}", headers=h),
                                  timeout=60)


def size(doc: dict) -> int:
    return (doc.get("range") or [0, doc.get("bytes") or 0])[1]


def pdf_text(data: bytes) -> dict:
    """{pages, text, no_text}. no_text: the PDF gives (almost) no text: a scan (OCR is out of scope) or a broken file."""
    from pypdf import PdfReader
    try:
        r = PdfReader(io.BytesIO(data))
        pages = len(r.pages)
        text = "\n".join((p.extract_text() or "") for p in r.pages[:MAX_PAGES])
    except Exception:   # a broken or encrypted PDF: no text, like a scan
        pages, text = 0, ""
    text = re.sub(r"[ \t]+", " ", text.replace("\x00", "")).strip()
    return {"pages": pages, "text": text, "no_text": len(re.sub(r"\s", "", text)) < 40 * max(1, min(pages, MAX_PAGES))}


def record(source: str, tender_id: str) -> dict:
    if not source.startswith(("gepnic-", "eprocure-")):
        raise HTTPException(404, "this portal has no stored documents")
    with hub.connection() as c:
        rec = c.execute("SELECT data->'details' AS d FROM records WHERE project = %s AND record_id = %s",
                        (source, tender_id)).fetchone()
    if not rec:
        raise HTTPException(404, "tender not found")
    d = rec["d"] or {}
    return {"docs": d.get("documents") if isinstance(d.get("documents"), list) else [],
            "bids": [b.get("bidder_name") for b in d.get("bids") or [] if b.get("bidder_name")],
            "title": (d.get("fields") or {}).get("tender_title")}


def stored(doc: dict) -> bool:
    return doc.get("status") == "stored" and bool(doc.get("key"))


def pick(docs: list, n: int) -> dict:
    if not 0 <= n < len(docs) or not stored(docs[n]):
        raise HTTPException(404, "no stored document with this number")
    return docs[n]


def need_store():
    if not conf():
        raise HTTPException(503, "the document store is not set up on this server")


def read(doc: dict) -> dict:
    """The text of one stored PDF, read from the store once (op.doc_reads, keyed by sha256)."""
    try:   # the cache is optional: without op.doc_reads (or with a full disk) the file is read from the store each time
        with ws.connection() as c:
            hit = c.execute("SELECT pages, no_text, text FROM op.doc_reads WHERE sha256 = %s", (doc["sha256"],)).fetchone()
    except psycopg.Error:
        hit = None
    if hit:
        return hit
    if doc.get("content_type") != "pdf":
        raise HTTPException(415, "only PDF documents give text")
    if size(doc) > READ_MAX:
        raise HTTPException(413, "the document is too large to read")
    try:
        with open_doc(doc) as r:
            data = r.read(READ_MAX + 1)
    except Exception as e:
        raise HTTPException(502, f"the document store did not answer ({type(e).__name__})")
    if hashlib.sha256(data).hexdigest() != doc["sha256"]:
        raise HTTPException(502, "the stored file does not match its checksum")
    out = pdf_text(data)
    try:
        with ws.connection() as c, c.transaction():
            c.execute("SET TRANSACTION READ WRITE")   # the pool is read-only by default; this is its one write
            c.execute("""INSERT INTO op.doc_reads (sha256, pages, no_text, text) VALUES (%s, %s, %s, %s)
                         ON CONFLICT (sha256) DO NOTHING""", (doc["sha256"], out["pages"], out["no_text"], out["text"]))
    except psycopg.Error:
        pass
    return out


@router.get("/api/tender/{source}/{tender_id}/documents")
def documents(source: str, tender_id: str):
    """The documents of a tender: number, name, kind, size, stored or not (and why not)."""
    docs = record(source, tender_id)["docs"]
    return {"store": bool(conf()), "ai": bool(ai.key()),
            "documents": [{"n": i, "name": d.get("name"), "kind": d.get("kind"), "type": d.get("content_type"),
                           "bytes": size(d) or None, "stored": stored(d), "reason": d.get("reason")}
                          for i, d in enumerate(docs)]}


@router.get("/api/tender/{source}/{tender_id}/documents/{n}/text")
def document_text(source: str, tender_id: str, n: int):
    """A text preview of one stored PDF (the first 20,000 characters)."""
    need_store()
    doc = pick(record(source, tender_id)["docs"], n)
    t = read(doc)
    return {"name": doc.get("name"), "pages": t["pages"], "no_text": t["no_text"], "chars": len(t["text"]),
            "text": t["text"][:20_000]}


@router.get("/api/tender/{source}/{tender_id}/documents/{n}")
def document_file(source: str, tender_id: str, n: int):
    """One stored document, streamed from the store, so the browser can open the PDF."""
    need_store()
    doc = pick(record(source, tender_id)["docs"], n)
    if size(doc) > DOWNLOAD_MAX:
        raise HTTPException(413, "the document is too large: open it on the portal")
    try:
        r = open_doc(doc)
    except Exception as e:
        raise HTTPException(502, f"the document store did not answer ({type(e).__name__})")
    name = re.sub(r"[^\w.-]", "_", pathlib.PurePosixPath(doc.get("member") or doc.get("name") or "document").name)

    def chunks():
        with r:
            while b := r.read(65536):
                yield b
    t = doc.get("content_type")
    return StreamingResponse(chunks(), media_type=TYPES.get(t, "application/octet-stream"),
                             headers={"Content-Disposition": f'{"inline" if t == "pdf" else "attachment"}; filename="{name}"',
                                      "Cache-Control": "private, max-age=86400"})


# The notice and the tender document tell a bidder the most; results (evaluation summaries, award letters) come last.
FIRST = re.compile(r"nit|notice|tender.?doc|rfp|bid.?doc|boq|corri|addend", re.I)
LATER = {"evaluation_summary": 2, "boq_comparative_chart": 3}


def rank(doc: dict) -> tuple:
    return (0 if FIRST.search(f"{doc.get('kind')} {doc.get('name')}") else 1 + LATER.get(doc.get("kind"), 0), size(doc))


def redact(text: str, names: list[str]) -> str:
    """The bidders' names out of the text: the model never gets them.
    shortcut: matches the portal's spelling of each bidder (any case, any spacing); a different spelling stays in."""
    for n in names:
        words = re.findall(r"\w+", re.sub(r"^\s*m\s*/\s*s\b\.?", "", n, flags=re.I))
        if sum(map(len, words)) >= 4:
            text = re.sub(r"\W+".join(map(re.escape, words)), "[bidder]", text, flags=re.I)
    return text


READ = """You read the documents of one Indian government tender and write a short summary for a contractor.
Use only the text you are given. When the text does not give a fact, write null or an empty list. Do not guess.
Write in simple English: short sentences, active voice. Quote amounts and dates as the text gives them.
Some documents are results (evaluation summaries, award letters, corrigenda): say what they show. Name no firm or person.
Write risks as points to check, never as findings of wrongdoing.
Answer with one JSON object only, no prose outside it, with these keys:
"work_and_scope": what the work is, where, and how long it takes (1 to 3 sentences),
"eligibility": {"turnover": ..., "experience": ..., "registration_class": ..., "other": ...} (each one sentence or null),
"emd_and_fees": the EMD, the tender fee and how to pay them (1 or 2 sentences, or null),
"key_dates": a list of strings "event: date",
"documents_to_submit": a list of short strings,
"special_conditions": a list of short strings,
"check_these": 2 to 4 points that a bidder must check in the documents."""
ELIG = ("turnover", "experience", "registration_class", "other")
LISTS = ("key_dates", "documents_to_submit", "special_conditions", "check_these")


def clean(raw) -> dict:
    """The model's JSON -> the summary, with only the known keys and short strings (the model can be wrong)."""
    if not isinstance(raw, dict):
        raise ValueError("not a JSON object")
    def s(v, n=600):
        return v.strip()[:n] if isinstance(v, str) and v.strip() and v.strip().lower() != "null" else None
    def items(v):
        v = [": ".join(map(str, x.values())) if isinstance(x, dict) else x for x in v] if isinstance(v, list) else []
        return [x.strip()[:300] for x in v if isinstance(x, str) and x.strip()][:12]
    e = raw.get("eligibility") if isinstance(raw.get("eligibility"), dict) else {}
    return {"work_and_scope": s(raw.get("work_and_scope")), "eligibility": {k: s(e.get(k), 300) for k in ELIG},
            "emd_and_fees": s(raw.get("emd_and_fees")), **{k: items(raw.get(k)) for k in LISTS}}


def gather(source: str, tender_id: str) -> dict:
    """Everything up to the model call: the useful PDFs, their text without bidder names, trimmed to BUDGET."""
    rec = record(source, tender_id)
    docs = sorted((d for d in rec["docs"] if stored(d) and d.get("content_type") == "pdf" and size(d) <= READ_MAX
                   and d.get("sha256")), key=rank)
    with ThreadPoolExecutor(4) as ex:   # one file takes ~3 s from B2, mostly waiting
        texts = list(ex.map(read, docs[:6]))
    parts = [(d, redact(t["text"], rec["bids"])) for d, t in zip(docs, texts) if not t["no_text"]][:4]
    used = [d.get("name") for d, _ in parts]
    no_text = [d.get("name") for d, t in zip(docs, texts) if t["no_text"]]
    share = BUDGET // max(1, len(parts))
    text = "\n\n".join(f"=== {d.get('name')} ({d.get('kind')}) ===\n{t[:share]}" for d, t in parts)
    return {"title": rec["title"], "used": used, "no_text": no_text, "text": text,
            "trimmed": any(len(t) > share for _, t in parts)}


@router.post("/api/tender/{source}/{tender_id}/read")
def read_documents(source: str, tender_id: str):
    """A short structured summary of a tender's stored documents by a language model (see app/ai.py)."""
    if not ai.key():
        raise HTTPException(503, "AI reading is not set up on this server")
    need_store()
    if (hit := READS.get((source, tender_id))) is not None:
        return hit
    g = gather(source, tender_id)
    if not g["text"]:
        raise HTTPException(422, "no stored document of this tender gives text" + (" (scans only)" if g["no_text"] else ""))
    try:
        out = ai.chat(READ, f"Tender: {g['title'] or tender_id}\n\n{g['text']}", max_tokens=1200)
        m = re.search(r"\{.*\}", out, re.S)
        summary = clean(json.loads(m.group(0) if m else out))
    except ValueError:   # also json.JSONDecodeError
        raise HTTPException(502, "the AI answer was not valid JSON")
    except Exception as e:   # the model service: down, slow, out of free quota
        raise HTTPException(502, f"the AI service did not answer ({type(e).__name__})")
    return READS.put((source, tender_id), {"summary": summary, "model": ai.MODEL, "documents": g["used"],
                                           "no_text": g["no_text"], "trimmed": g["trimmed"]})

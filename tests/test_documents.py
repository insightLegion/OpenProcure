"""Tender documents: text from PDFs, the model's JSON, bidder names out, the routes without keys. No PDF in the repo:
the test writes a tiny one."""
import pytest
from app import ai, documents
from tests.test_openprocure import needs_db


def tiny_pdf(lines: list[str]) -> bytes:
    """A one-page PDF with these lines of text (an empty list: a page with no text, like a scan)."""
    text = " ".join(f"({s}) Tj 0 -16 Td" for s in lines)
    stream = f"BT /F1 12 Tf 72 720 Td {text} ET".encode() if lines else b""
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R"
            b" /Resources << /Font << /F1 5 0 R >> >> >>",
            b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream),
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (i, o)
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % x for x in offsets)
    return out + b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)


def test_pdf_text_and_scans():
    t = documents.pdf_text(tiny_pdf(["Notice inviting tender for road repair in Bankura district.",
                                     "Earnest money deposit: Rs 50,000. Tender fee: Rs 1,000.",
                                     "Bidders must have a turnover of Rs 1 crore in the last three years."]))
    assert t["pages"] == 1 and not t["no_text"]
    assert "Earnest money deposit" in t["text"] and "Bankura" in t["text"]
    assert documents.pdf_text(tiny_pdf([]))["no_text"]                       # a page with no text: a scan
    assert documents.pdf_text(b"not a pdf") == {"pages": 0, "text": "", "no_text": True}


def test_clean_keeps_known_keys_and_short_strings():
    raw = {"work_and_scope": " Road repair. ", "eligibility": {"turnover": "Rs 1 crore", "experience": None, "x": "y"},
           "emd_and_fees": "null", "key_dates": [{"event": "Bids close", "date": "12-Mar-2024"}, 5, " "],
           "documents_to_submit": "not a list", "check_these": ["a" * 999], "winner": "M/s Someone"}
    s = documents.clean(raw)
    assert set(s) == {"work_and_scope", "eligibility", "emd_and_fees", *documents.LISTS}
    assert s["work_and_scope"] == "Road repair." and s["emd_and_fees"] is None
    assert s["eligibility"] == {"turnover": "Rs 1 crore", "experience": None, "registration_class": None, "other": None}
    assert s["key_dates"] == ["Bids close: 12-Mar-2024"] and s["documents_to_submit"] == []
    assert len(s["check_these"][0]) == 300
    with pytest.raises(ValueError):
        documents.clean(["not", "an", "object"])


def test_redact_bidder_names():
    text = "L1: M/s. Sharma  Construction Co. quoted Rs 10 lakh; SHARMA CONSTRUCTION CO was found eligible."
    out = documents.redact(text, ["M/S Sharma Construction Co", "AB"])
    assert "sharma" not in out.lower() and out.count("[bidder]") == 2


def test_rank_puts_the_notice_first():
    docs = [{"kind": "evaluation_summary", "name": "technical_1.pdf", "bytes": 10},
            {"kind": "document", "name": "AOC.pdf", "bytes": 10},
            {"kind": "document", "name": "NIT_road.pdf", "bytes": 10}]
    assert [d["name"] for d in sorted(docs, key=documents.rank)] == ["NIT_road.pdf", "AOC.pdf", "technical_1.pdf"]


def test_routes_without_keys_answer_503(monkeypatch, client):
    c = client
    monkeypatch.setattr(ai, "key", lambda: None)
    monkeypatch.setattr(documents, "conf", lambda: {})

    assert c.post("/api/tender/gepnic-wbtenders/2018_ATI_186316_1/read").status_code == 503
    assert c.get("/api/tender/gepnic-wbtenders/2018_ATI_186316_1/documents/0").status_code == 503
    assert c.get("/api/tender/gepnic-wbtenders/2018_ATI_186316_1/documents/0/text").status_code == 503
    monkeypatch.setattr(ai, "key", lambda: "k")                         # an AI key, but no document store
    assert c.post("/api/tender/gepnic-wbtenders/2018_ATI_186316_1/read").status_code == 503


@needs_db
def test_document_list_works_without_keys(monkeypatch, client):
    c = client
    monkeypatch.setattr(documents, "conf", lambda: {})

    d = c.get("/api/tender/gepnic-wbtenders/2018_ATI_186316_1/documents").json()
    assert d["store"] is False and len(d["documents"]) == 6
    assert d["documents"][5] == {"n": 5, "name": "AOCTV.pdf", "kind": "document", "type": "pdf", "bytes": 145972,
                                 "stored": True, "reason": None}
    assert c.get("/api/tender/gem/1/documents").status_code == 404


def test_read_sends_no_bidder_names_and_checks_the_answer(monkeypatch, client):
    def doc(kind, name, sha):
        return {"kind": kind, "name": name, "status": "stored", "key": "k", "sha256": sha, "content_type": "pdf",
                "range": [0, 10]}
    docs = [doc("evaluation_summary", "tech.pdf", "a"), doc("document", "NIT.pdf", "b"), doc("document", "scan.pdf", "c")]
    texts = {"a": "Qualified: M/s Sharma Builders.", "b": "Work: road repair. EMD Rs 50,000.", "c": ""}
    sent = []
    monkeypatch.setattr(ai, "key", lambda: "k")
    monkeypatch.setattr(documents, "conf", lambda: {"OP_DOCS_KEY_ID": "x"})
    monkeypatch.setattr(documents, "record", lambda s, t: {"docs": docs, "bids": ["SHARMA BUILDERS"], "title": "Road"})
    monkeypatch.setattr(documents, "read", lambda d: {"pages": 1, "text": texts[d["sha256"]],
                                                      "no_text": not texts[d["sha256"]]})
    monkeypatch.setattr(ai, "chat", lambda system, user, max_tokens: sent.append(user) or
                        'Here: {"work_and_scope": "Road repair.", "emd_and_fees": "Rs 50,000", "winner": "x"}')
    r = client.post("/api/tender/gepnic-test/T_1/read").json()
    assert "Sharma" not in sent[0] and "[bidder]" in sent[0]
    assert sent[0].index("NIT.pdf") < sent[0].index("tech.pdf")                # the notice first
    assert r["documents"] == ["NIT.pdf", "tech.pdf"] and r["no_text"] == ["scan.pdf"]
    assert r["summary"]["work_and_scope"] == "Road repair." and "winner" not in r["summary"]
    monkeypatch.setattr(ai, "chat", lambda *a, **k: "I cannot help.")
    assert client.post("/api/tender/gepnic-test/T_2/read").status_code == 502   # not JSON

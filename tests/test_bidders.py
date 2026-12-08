"""Name keys and warning-sign rules (no database), and the bidder routes (workspace database)."""
import pytest

from app.bidders import bidder_signs, buyer_signs, tender_signs
from etl.bidders import name_key
from tests.test_openprocure import needs_db


@pytest.mark.parametrize("a, b", [
    ("M/s. S.S. Construction Pvt. Ltd.", "S S CONSTRUCTION"),
    ("SS Construction Private Limited", "s.s. construction"),
    ("MESSRS Raj & Sons", "Raj and Sons Ltd"),
    ("ABC Infra (P) Ltd", "abc infra"),
    ("Mondal  Enterprise LLP", "MONDAL ENTERPRISE"),
])
def test_name_key_same_firm(a, b):
    assert name_key(a) == name_key(b)


def test_name_key_details():
    assert name_key("M/S. A S Traders") == "astraders"
    assert name_key("M S Traders") == "mstraders"          # initials M S stay: only "M/s" is a title
    assert name_key("Private Limited") == "private"        # a name that is only a company form keeps one word
    assert name_key("राम कंस्ट्रक्शन") == "रामकंस्ट्रक्शन"        # other scripts stay
    for junk in (None, "", "NA", "-", "12345", "N/A", "Nil"):
        assert name_key(junk) is None


def kinds(signs):
    return [s["kind"] for s in signs]


def test_tender_signs():
    t = {"source": "gepnic-wbtenders", "winner": "X", "bids": 1, "estimate": 1_000_000, "award_value": 600_000}
    s = tender_signs(t)
    assert kinds(s) == ["single_bid", "low_bid"]
    assert "40% below" in s[1]["text"]
    assert kinds(tender_signs({**t, "bids": 3, "award_value": 710_000})) == []          # 29% below: no sign
    assert kinds(tender_signs({**t, "bids": 3, "award_value": 1_300_000})) == ["high_bid"]
    assert kinds(tender_signs({**t, "bids": 3, "award_value": 1_200_000})) == []         # 20% above: no sign
    assert kinds(tender_signs({**t, "bids": 3, "award_value": 50_000})) == []            # 1/20 of it: a unit error
    assert kinds(tender_signs({**t, "bids": 3, "award_value": 600_000_000})) == []       # 600 times: a unit error
    assert kinds(tender_signs({**t, "bids": 3, "estimate": 0})) == []
    assert tender_signs({**t, "winner": None, "award_value": None}) == []                # not awarded: no signs


def test_tender_signs_share_and_pairs():
    t = {"source": "gepnic-mahatenders", "winner": "X", "bids": 4}
    assert kinds(tender_signs(t, share=(5, 10))) == ["repeat_winner"]
    assert kinds(tender_signs(t, share=(3, 10))) == []           # 30%
    assert kinds(tender_signs(t, share=(5, 9))) == []            # too few awards to tell
    pair = {"a": "A", "b": "B", "n": 40, "a_won": 20, "b_won": 18}
    s = tender_signs(t, pairs=[pair])
    assert kinds(s) == ["co_bidders"] and "40 tenders" in s[0]["text"]


def test_gem_words():
    t = {"source": "gem", "winner": "X", "bids": 1, "estimate": 100, "award_value": 50}
    s = tender_signs(t, share=(9, 10))
    assert kinds(s) == ["single_bid", "low_bid"]                 # no repeat-winner sign for GeM
    assert all("award" not in x["text"] for x in s)              # L1 offer, never "award"


def test_bidder_and_buyer_signs():
    b = {"wins": 20, "single_bid": 6, "low_bid": 3, "high_bid": 2}
    s = bidder_signs(b, repeats=[{"org": "PWD", "unit": "", "source": "s", "awards": 8, "total": 10}],
                     pairs=[{"name": "B", "n": 12, "won": 6, "other_won": 5, "key": "b"}], base=0.07)
    assert kinds(s) == ["single_bid", "low_bid", "repeat_winner", "co_bidders"]
    assert "30%" in s[0]["text"] and "7%" in s[0]["text"]
    assert kinds(bidder_signs({"wins": 9, "single_bid": 9, "low_bid": 0, "high_bid": 0})) == []   # too few awards
    tot = {"awards": 100, "single_bid": 30, "low_bid": 0, "high_bid": 5}
    assert kinds(buyer_signs(tot, [{"name": "A", "awards": 45}, {"name": "B", "awards": 10}])) == \
        ["single_bid", "repeat_winner", "high_bid"]


@pytest.fixture(scope="module")
def client():
    from fastapi.testclient import TestClient
    from app.main import app
    with TestClient(app) as c:
        yield c


@needs_db
def test_bidder_routes(client):
    top = client.get("/api/bidders", params={"q": "construction"}).json()["rows"]
    if not top:
        pytest.skip("op.bidders is empty: run etl/bidders.py")
    p = client.get("/api/bidder", params={"name": top[0]["name"]}).json()
    assert p["key"] == top[0]["key"] and p["bidder"]["wins"] == top[0]["wins"]
    assert len(p["awards"]) <= p["size"] and all("kind" in s and "text" in s for s in p["signs"])
    assert client.get("/api/bidder", params={"name": "zzzz qqqq xxxx"}).status_code == 404
    org = p["buyers"][0]["org"]
    by = client.get("/api/buyer", params={"org": org}).json()
    assert by["totals"]["awards"] >= by["winners"][0]["awards"]

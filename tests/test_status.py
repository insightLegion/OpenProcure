from app.status import state, target


def test_target():
    assert target("gem", "https://bidplus.gem.gov.in/bidding/bid/x") == "gem:bidplus.gem.gov.in"
    assert target("gepnic-wbtenders", "https://wbtenders.gov.in/nicgep/app?x=1") == "gepnic:wbtenders.gov.in"
    assert target("gepnic-eprocure-epublish", "https://eprocure.gov.in/epublish/app") == "gepnic:eprocure.gov.in/epublish"
    assert target("state-tenders-ap", None) is None


def test_state():
    assert state(None, "") == "not checked"
    assert state(True, "") == "up"
    assert state(False, "HTTP 403") == "refuses our checker"
    assert state(False, "answered, but without '<form'") == "not the normal page"
    assert state(False, "ReadTimeout: ...") == state(False, "HTTP 503") == "not answering"

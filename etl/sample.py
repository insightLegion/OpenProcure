"""Write the static sample that the GitHub Pages preview searches (no API there): data/sample.json.

Run: python etl/sample.py OUT_DIR   (after a sync; reads op.tenders and op.sources in the workspace database)
The sample holds open tenders, the newest tenders and the biggest awards. Winner names are left out on purpose:
many winners are proprietors, so a winner name can be a private person's name, and the preview is public."""
import json
import os
import pathlib
import sys
from datetime import datetime, timezone

import psycopg
from psycopg.rows import dict_row

WS = os.environ.get("DATABASE_URL", "host=127.0.0.1 dbname=ws_trideep")
COLS = ["source", "tender_id", "title", "org", "dept", "ref_no", "location", "category", "product", "tender_type", "stage",
        "published", "closing", "opening", "estimate", "emd", "award_value", "awarded_on", "bids", "url", "scraped_at"]
PICK = """
  (SELECT source, tender_id FROM op.tenders WHERE closing >= now())
  UNION (SELECT source, tender_id FROM op.tenders WHERE published IS NOT NULL ORDER BY published DESC LIMIT %(newest)s)
  UNION (SELECT source, tender_id FROM op.tenders WHERE award_value IS NOT NULL AND source <> 'gem'
           AND awarded_on >= now() - interval '2 years' ORDER BY award_value DESC LIMIT %(awards)s)"""


def main(out, newest=3000, awards=600):
    with psycopg.connect(WS, row_factory=dict_row, options="-c statement_timeout=600000") as c:
        rows = c.execute(f"SELECT {', '.join(COLS)} FROM op.tenders JOIN ({PICK}) k USING (source, tender_id)",
                         {"newest": newest, "awards": awards}).fetchall()
        sources = c.execute("SELECT source, label, state, tenders, open_now FROM op.sources ORDER BY tenders DESC").fetchall()
    enc = lambda v: v.isoformat() if hasattr(v, "isoformat") else v
    meta = {"sources": sources, "synced_at": datetime.now(timezone.utc).isoformat(), "categories": ["Goods", "Services", "Works"],
            "tenders": sum(s["tenders"] or 0 for s in sources), "open_now": sum(s["open_now"] or 0 for s in sources),
            "sample": len(rows)}
    assert rows and all("winner" not in r for r in rows), "sample must not hold winner names"
    path = pathlib.Path(out) / "data" / "sample.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"meta": meta, "cols": COLS, "rows": [[enc(r[k]) for k in COLS] for r in rows]},
                               separators=(",", ":"), ensure_ascii=False, default=str))
    print(f"{path}: {len(rows)} tenders, {path.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1])

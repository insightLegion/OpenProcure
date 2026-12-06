# OpenProcure

One search for Indian government tenders: the central portals (CPPP eProcure, eTenders, Defence), 30+ state and
union territory GePNIC portals, central PSUs (Coal India, NTPC, BHEL, IOCL and others), the state portals of
Andhra Pradesh, Telangana, Bihar, Gujarat and Chhattisgarh, and GeM (Government e-Marketplace). About 24 million
tenders and bids from 2007 to now.

- Full-text search on title, buyer, office, place and reference, with word prefixes (`bridg` finds "bridge").
- Filters: status (open, awarded, closed, cancelled), category, state or portal, estimated value, publish date,
  buyer, winner.
- A tender page with every bid, the result of each bid, and each bidder's record on all portals (tenders and wins).
- Shareable searches: the address holds every filter.
- Live data: a sync job copies new and changed tenders every 15 minutes; the page tells you when new tenders arrive.

## How it works

```
scrape_hub (Postgres, read-only)          workspace database
  records: GePNIC/eProcure JSON  ──┐
  mcp.state_tender               ──┤
gem (Postgres): silver.tenders   ──┼── etl/sync.py ──> op.tenders (one row per tender, GIN full-text index)
  eprocure.bid_index, bidder_stats ┘                    op.sources (portals, counts)
                                                              │
                                      app/main.py (FastAPI) ──┤── /api/search, /api/tender/{source}/{id}, /api/meta
                                      app/static (HTML, CSS, JS, no build step)
```

The tender data comes from the scrapers of the S1D Labs scrape pool. This repository holds only code: no records.

## Run

```
python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt
psql -d ws_<you> -f sql/schema.sql
python etl/sync.py --full                 # first build, about 3-4 hours; run it at night (01:00-06:00 IST)
python etl/sync.py --loop 900             # keep it fresh (tmux)
uvicorn app.main:app --port 8000          # open http://localhost:8000
pytest -q
```

Settings: `DATABASE_URL` (default `host=127.0.0.1 dbname=ws_trideep`), `HUB_DSN` (default
`host=127.0.0.1 dbname=scrape_hub`) and `GEM_DSN` (default `host=127.0.0.1 dbname=gem`). Passwords come from `~/.pgpass`, never from this repository. The API opens
read-only sessions with a 15-second statement limit.

## Read the data with care

- Amounts are as the portals publish them. An award is the contract value, not money spent.
- Portals publish some impossible dates (a 2017 tender that "closes" in 2026). The sync sets these to empty.
- GeM gives the L1 (lowest) offer of a bid. The contract can differ, so the app says "L1 offer", not "awarded".
- Bidder records are matched by the name on the portal. One firm can have several names, and two firms can share one.

## Credits

- Range batching over the records table: from `linkage/30_tenders.py` in [s1d-labs/mcp](https://github.com/s1d-labs/mcp).
- Data: S1D Labs scrape pool (GePNIC, eProcure and state tender families).
- Typeface: [Mukta](https://fonts.google.com/specimen/Mukta) by Ek Type (SIL Open Font License).

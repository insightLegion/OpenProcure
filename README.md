# OpenProcure

One search for Indian government tenders: the central portals (CPPP eProcure, eTenders, Defence), 30+ state and
union territory GePNIC portals, central PSUs (Coal India, NTPC, BHEL, IOCL and others), the state portals of
Andhra Pradesh, Telangana, Bihar, Gujarat and Chhattisgarh, and GeM (Government e-Marketplace). About 24 million
tenders and bids from 2007 to now.

- Public preview (a sample, 17 test designs): https://insightlegion.github.io/OpenProcure/
- Full index: runs on the S1D Labs box only (see [Hosting](#hosting)).

This file is the only project document. It is for new collaborators and for the next agent or Claude Code session.
Read all of it before you change code. `PRODUCT.md` holds the design brief (users, brand, principles) for the
impeccable design skill.

## Contents

1. [Status](#status)
2. [How it works](#how-it-works)
3. [Run it on the box](#run-it-on-the-box)
4. [Hosting](#hosting)
5. [The API](#the-api)
6. [The front end and the designs](#the-front-end-and-the-designs)
7. [AI help](#ai-help)
8. [Alerts: setup](#alerts-setup)
7. [Bidders and warning signs](#bidders-and-warning-signs)
6. [Open data](#open-data)
7. [The front end and the designs](#the-front-end-and-the-designs)
8. [AI help](#ai-help)
9. [Steps for a new collaborator](#steps-for-a-new-collaborator)
10. [Rules](#rules)
11. [Notes for the next agent](#notes-for-the-next-agent)
12. [Read the data with care](#read-the-data-with-care)
13. [Credits](#credits)

## Status

Status on 8 Dec 2026.

Done:

- Full index: 23.7 million rows in `op.tenders`, with 4.6 million GeM bids. The first full build is complete.
- Sync: `etl/sync.py --loop 900` copies new and changed tenders every 15 minutes.
- Search:
  - full-text search on title, buyer, office, place and reference, with word prefixes (`bridg` finds "bridge");
  - filters for status, state, portal, category, value, published dates, buyer and winner;
  - five sort orders;
  - search by tender ID.
- Speed:
  - The search counts the matches first (to 10,001). It sorts small match sets in memory and walks a sort index for large ones.
  - Most searches take 0.1 to 0.8 s. A repeated search takes about 2 ms (cache).
- Spelling fixes:
  - When a search finds nothing, the server tries the nearest common word (`raod` finds "road").
  - The words come from `op.words`, which the sync refills each day.
  - `exact=1` turns the fix off.
- Caches:
  - The server keeps answers in memory: search 60 s, tender 300 s, meta 30 s, AI 1 h.
  - The browser keeps live answers for 60 s.
  - Answers are gzip-compressed.
- Tender page: every bid, the result of each bid, and each bidder's record on all portals.
- Atom feed: every search has a feed.
- AI help: `/api/analyze` and `/api/ask` (see [AI help](#ai-help)). The code is done and tested without a key. A live answer is not tested yet: the server has no key.
- Search alerts, structure only: sign-in by email link, alerts by email, WhatsApp or Telegram, a digest after each sync. Nothing is sent yet (see [Alerts: setup](#alerts-setup)).
- Portal status (`status.html`, `/api/status`): which tender portals answer now, from the hub's probes, next to the tenders we hold.
- Bidder and buyer records (`bidder.html`, `/api/bidder`, `/api/buyer`): a firm's wins, buyers, the firms it bids alongside, and warning signs (single-bid awards, repeat pairs, price gaps); the signs also show on the tender page. Built: 835,613 firms, 12,899 buyers, 1.48 M co-bidder pairs.
- Read the documents (`/api/tender/{source}/{id}/documents` and `/read`): list, open and read a tender's stored files, with a short AI summary. Needs the store key and the AI key to return file text.
- Open data (see [Open data](#open-data)): OCDS 1.1 routes, bulk OCDS files in the bucket, a free MCP server at `/mcp`, and the page `data.html`.
- Sixteen test designs (A to Q, without C; A is the one in use, the rest archived with a banner) over one shared data layer, on GitHub Pages. The design switcher slides sideways on a phone and has Prev and Next links.
- Tests: 54, with pytest. GitHub Actions CI runs them on each push.

Not done (open work, most important first):

1. **AI key.** Put `OPENCODE_API_KEY` in `~/.config/openprocure/ai.env`. Then test `/api/ask` and `/api/analyze`. The free model can refuse calls from a server ("Free usage limit reached"). If it does, set `OPENPROCURE_AI_MODEL` to a paid model.
2. **Choose the designs.** Compare the designs with users. Then keep one or two, and delete the rest.
3. **Closing-date filter.** The API has no `closing_from` or `closing_to` filter. Designs F, K and P need one. P uses a workaround: it reads the first 100 open tenders.
4. **Public hosting of the full index.** The data owner must decide this. Today only the box serves the full index.
5. **Fresh GePNIC data.** The last new GePNIC data came in on 13 Nov 2026.
   - The main crawl stopped because no new work was queued after 25 Oct (`plan_new.py` runs only by hand).
   - The family owner stopped open-tender collection on 13 Nov (commit d564e07 in s1d-labs/gepnic).
   - Since 28 Nov, most portals fail the hub's checks (see `status.html`).
   - PR https://github.com/s1d-labs/gepnic/pull/1 brings back a daily poll of open road tenders on two pilot portals. It runs only after the owner lifts the pause.
   - Awards (AOC) come only from the main crawl, which solves captchas. OpenProcure's rules do not allow that, so the owner decides.
6. **Design E** sends about 35 count requests for each search. A `group by state` count in the API would make it one request.
7. **Hindi copy in design Q.** A native speaker must check the strings.

## How it works

```
scrape_hub (Postgres, read-only)          workspace database (ws_trideep)
  records: GePNIC/eProcure JSON  ──┐
  mcp.state_tender               ──┤
gem (Postgres): silver.tenders   ──┼── etl/sync.py ──> op.tenders (one row per tender, GIN full-text index)
  eprocure.bid_index, bidder_stats ┘                    op.sources (portals, counts)
                                                        op.words   (search words, for spelling fixes)
                                                        op.sync_log
                                                              │
                                      app/main.py (FastAPI) ──┤── /api/search (also Atom), /api/tender, /api/meta, /api/ask ...
                                      app/static (HTML, CSS, JS, no build step)
```

The tender data comes from the scrapers of the S1D Labs scrape pool. This repository holds only code: no records.

Files:

| Path | What it does |
|---|---|
| `app/main.py` | The API: search, tender, meta, feed, AI routes, caches, spelling fixes |
| `app/ai.py` | Calls the language model (OpenCode Zen, an OpenAI-compatible API) |
| `app/documents.py` | Tender documents: list, download, text (pypdf), and the AI reading |
| `app/ocds.py` | OCDS 1.1 releases: the mapping and the `/api/ocds/*` routes |
| `app/mcp_server.py` | The MCP server at `/mcp` (streamable HTTP) |
| `app/static/data.html` | The open data page (design A look) |
| `etl/ocds_export.py` | Bulk OCDS files to the bucket, and their download links |
| `app/static/core.js` | The data layer shared by all designs: formatting, API calls, the static sample search, the design switcher |
| `app/static/index.html`, `app.js`, `style.css` | Design A |
| `app/static/<letter>/` | Designs B to Q |
| `app/static/brand/` | S1D Labs logos and icons |
| `etl/sync.py` | Full build and the 15-minute sync |
| `app/alerts.py` | Search alerts: sign-in, sessions, alerts, channels, unsubscribe |
| `app/senders.py` | Alert channels: email (Brevo, Resend), WhatsApp, Telegram; dry-run by default |
| `app/static/account.html`, `account.js` | The account page of design A: sign-in, alerts, channels |
| `etl/alerts.py` | The alert digest, run after each sync |
| `etl/sample.py` | Writes `data/sample.json` for GitHub Pages |
| `etl/pages.sh` | Publishes the designs and a fresh sample to the `gh-pages` branch |
| `sql/schema.sql` | Tables, indexes, extensions |
| `tests/test_openprocure.py`, `tests/test_alerts.py` | Tests (some need the workspace database; CI skips those) |
| `app/bidders.py` | Bidder and buyer records, warning signs |
| `etl/bidders.py` | Builds the bidder, buyer and co-bidder tables; the name key |
| `app/static/bidder.html`, `bidder.js` | The bidder and buyer record page (design A look) |
| `tests/test_openprocure.py` | Tests (some need the workspace database; CI skips those) |
| `tests/test_bidders.py` | Name keys and sign rules |
| `PRODUCT.md` | Design brief for the impeccable skill |
| `.impeccable/config.json` | Design-detector settings and the findings we keep on purpose, each with a reason |

## Run it on the box

The box already has Postgres and `~/.pgpass`. Passwords come from `~/.pgpass`, never from this repository.

1. Make the Python environment:
   ```
   python3 -m venv ~/.venvs/openprocure
   ~/.venvs/openprocure/bin/pip install -r requirements.txt
   ```
2. Make the tables (once): `psql -d ws_<you> -f sql/schema.sql`
3. Do the first build (3 to 4 hours; run it at night, 01:00 to 06:00 IST): `python etl/sync.py --full`
   - Stop the web server during the build: see the connection limit in [Rules](#rules).
   - `--project X` builds only one project. `--gem` loads only GeM.
4. Start the services in tmux, so they stay alive when you close the terminal:
   ```
   tmux new -d -s op-sync 'cd ~/OpenProcure && ~/.venvs/openprocure/bin/python etl/sync.py --loop 900'
   tmux new -d -s op-web  'cd ~/OpenProcure && ~/.venvs/openprocure/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000'
   ```
5. Open http://localhost:8000 through VS Code port forwarding (Ports panel) or `ssh -L 8000:127.0.0.1:8000`.
   Use the name `localhost`: the sign-in cookie of alerts is Secure, and browsers accept it on plain HTTP only for `localhost`.
6. Run the tests: `~/.venvs/openprocure/bin/python -m pytest -q`

Settings (environment variables):

| Name | Default | Use |
|---|---|---|
| `DATABASE_URL` | `host=127.0.0.1 dbname=ws_trideep` | The workspace database (read-write for the sync) |
| `HUB_DSN` | `host=127.0.0.1 dbname=scrape_hub` | The scraped records (read-only) |
| `GEM_DSN` | `host=127.0.0.1 dbname=gem` | GeM bids (read-only) |
| `OPENCODE_API_KEY` | none | The AI key; or put it in `~/.config/openprocure/ai.env` |
| `OPENPROCURE_AI_MODEL` | `deepseek-v4.1-flash-free` | The model on OpenCode Zen |
| `OPENPROCURE_AI_URL` | OpenCode Zen chat URL | Any OpenAI-compatible chat endpoint |

The API opens read-only database sessions with a 15-second statement limit and `work_mem=32MB`.

Restart the web server after a change to `app/*.py`:
`tmux send-keys -t op-web C-c Up Enter`. Static files need no restart.

## Hosting

There are two sites.

**1. The box (full index, private).** The box is not reachable from the internet. Team members see it through port forwarding (see step 5 above). Public hosting of the full index needs a decision of the data owner.

**2. GitHub Pages (sample, public).** https://insightlegion.github.io/OpenProcure/

- It has no API. `core.js` sees that `/api/health` does not answer. It then loads `data/sample.json` and searches it in the browser.
- The sample holds about 4,300 tenders: open tenders, the newest tenders and the biggest awards. It holds **no winner names**, because a winner can be a private person.
- AI features do not work there. Each design says so in one line.

To publish (from the repository root, on the box):

```
etl/pages.sh                                                    # builds the site and a fresh sample, force-pushes gh-pages
gh api -X POST repos/insightLegion/OpenProcure/pages/builds     # asks GitHub to build the site now
```

- `gh-pages` holds only the built site. `pages.sh` replaces it each time.
- Check the site 1 to 2 minutes later. Open the designs at 390 px and 1280 px wide.

To preview the static mode on the box:

```
~/.venvs/openprocure/bin/python etl/sample.py app/static     # writes app/static/data/sample.json (git ignores it)
python3 -m http.server 8765 -d app/static                     # open http://localhost:8765/
```

## The API

All routes are GET unless marked.

| Route | Gives |
|---|---|
| `/api/search` | `{total, capped, page, size, rows, fixed?}`. Parameters below. |
| `/api/tender/{source}/{tender_id}` | One tender, with `bids_list` (bidders) and `details` |
| `/api/meta` | Portals with counts, categories, total, open now, last sync, `ai` (true when the server has a key) |
| `/api/ask?text=` | A question in words turned into search parameters: `{params, explain}`. 503 without a key. |
| POST `/api/analyze` | A short summary of a search result: `{text, model}`. 503 without a key. |
| `/api/tender/{source}/{tender_id}/documents` | The tender's documents: `{store, ai, documents: [{n, name, kind, type, bytes, stored, reason}]}`. Works without keys. |
| `/api/tender/{source}/{tender_id}/documents/{n}` | One stored document (streamed from the store, at most 50 MB). 503 without the store key. |
| `/api/tender/{source}/{tender_id}/documents/{n}/text` | Text preview of one stored PDF: `{name, pages, no_text, chars, text}`. 503 without the store key. |
| POST `/api/tender/{source}/{tender_id}/read` | AI summary of the stored PDFs: `{summary, model, documents, no_text, trimmed}`. 503 without both keys. |
| `/api/bidder?name=&page=` | One firm: totals, awards by year, top buyers, co-bidders, bid record, warning signs, its awards (20 a page) |
| `/api/bidders?q=` | Firms whose name contains the words, most awards first (20) |
| `/api/buyer?org=&source=&unit=` | One buyer (`source` and `unit` optional): totals, top winners and their share, offices, warning signs |
| `/api/health` | `ok` |
| POST `/api/auth/request`, `/api/auth/verify?token=`, POST `/api/auth/logout` | Sign-in by email link; the session cookie |
| `/api/me`, DELETE `/api/me`, POST `/api/me/contacts`, DELETE `/api/me/contacts/{channel}` | The account and its channels |
| `/api/alerts`, POST `/api/alerts`, PATCH and DELETE `/api/alerts/{id}`, POST `/api/alerts/{id}/test` | The alerts of the signed-in user |
| POST `/api/unsubscribe?t=`, POST `/api/telegram/webhook` | The signed unsubscribe link; Telegram bot updates |

`/api/tender` also gives `signs`: the warning signs of the tender (see [Bidders and warning signs](#bidders-and-warning-signs)).
| `/api/ocds/release/{source}/{tender_id}` | One tender as an OCDS 1.1 release package, with the tenderers |
| `/api/ocds/search` | A page of `/api/search` as an OCDS 1.1 release package (the same parameters) |
| POST `/mcp` | The MCP server (streamable HTTP, stateless, JSON answers) |

Search parameters: `q` (words or a tender ID), `status` (all, open, awarded, closed, cancelled), `state`, `source`,
`category` (each can repeat), `min_value`, `max_value` (rupees), `published_from`, `published_to` (YYYY-MM-DD),
`org` (buyer contains), `winner`, `since`, `sort` (newest, closing, value, awarded, updated), `page`, `size` (max 100),
`exact=1` (no spelling fix), `format=atom` (the search as an Atom feed). `sort=closing` gives only open tenders.

## Open data

- **OCDS.** `app/ocds.py` maps a row of `op.tenders` to an OCDS 1.1 release: buyer, procuring entity, tender
  (value, period, method, category, items, portal link), tenderers (on the release route only), award and supplier.
  - The ocid prefix `ocds-openprocure-` is a placeholder. The owner must register a real prefix with the Open
    Contracting Partnership (https://standard.open-contracting.org/1.1/en/schema/identifiers/). Then change
    `OCID_PREFIX`.
  - The tests check releases against the OCDS 1.1 release schema (`tests/data/ocds-1.1-release-schema.json`).
- **Bulk files.** `etl/ocds_export.py` writes one gzipped JSON Lines file of releases for each source and year.
  - It uses one read-only connection (2,000 rows a fetch). Stop nothing: it fits in the connection limit.
  - Each source goes to `/tmp`, then to the bucket (`mybucket sync` to `from-box/openprocure/ocds/`), then the local copy is deleted.
  - At the end it puts `index.json` (files, counts, sizes, sha256) in the bucket. It writes the index with download
    links to `app/static/data/ocds-bulk.json` for `data.html`.
  - Run it in tmux: `tmux new -d -s op-ocds '~/.venvs/openprocure/bin/python etl/ocds_export.py --page /tmp/ocds-page.html'`
  - A test on small sources: `--source gepnic-sikkimtender --source state-tenders-cg`.
- **Download links.** The bucket is private (it also holds scraper data), so the links are presigned S3 links.
  They stop working after 7 days, the longest that B2 allows.
  - For new links: `python etl/ocds_export.py --links-only --page /tmp/ocds-page.html`.
  - Then publish the page again: `pub rm openprocure-open-data`, then
    `pub publish /tmp/ocds-page.html --slug openprocure-open-data --title "OpenProcure open data (test)"`.
  - For links that do not stop working, the owner must ask for a separate public bucket (or a CDN in front of one).
    Do not make `s1d-labs-trideep` public.
- **MCP server.** `app/mcp_server.py`, with the `mcp` SDK (version 2: `MCPServer`, the old FastMCP). Tools:
  `search_tenders`, `get_tender`, `get_bidder`, `ocds_release`, `list_sources`. Each tool calls a route of the app
  in-process, so it has the same checks and caches.
  - Add it to Claude Code: `claude mcp add --transport http openprocure http://localhost:8000/mcp`
  - Test it: `npx @modelcontextprotocol/inspector --cli http://localhost:8000/mcp --transport http --method tools/list`
  - `get_bidder` reads only the winner names in `op.tenders`. TODO: use `app/bidders.py` when it exists.

## The front end and the designs

- There is no build step, no npm and no framework: plain HTML, CSS and JavaScript.
- Every design loads `core.js` first, and then its own script.
- `core.js` gives these helpers:
  - `OP.meta()`, `OP.search(params)` and `OP.tender(source, id)`;
  - `OP.ask(text)` and `OP.analyze(words, data)`;
  - `OP.fixNote(data)` (the spelling-fix line);
  - `rupees()`, `fmtDate()`, `daysLeft()` and `esc()`.
- `core.js` works the same way against the live API and against the static sample.
- The search state is in the address (query string). A link shares the search, and the design switcher keeps it.
- Portal times are Indian time without a zone. `core.js` reads them as IST in every browser (`ist()`).

The designs (all over the same data):

| | Name | Idea |
|---|---|---|
| A | Index | The ECI Project look (the lab's reference style): hero, ticker, many filters. Paper and Night themes |
| B | Calm | Navy band, date blocks, few controls |
| C | Table | Dark data table for people who read tenders all day; filters can be typed (`status:open`) |
| D | Notice | Each tender as a printed notice inviting tenders (NIT), Hindi and English |
| E | Map | Tile map of India with counts per state |
| F | Deadlines | A 21-day strip of closing dates |
| G | Guided | Questions one by one: what, where, how big |
| H | Reader | Two panes: list and full tender |
| I | Report | Charts of a search (SVG), then the list |
| J | Phone | Made for one hand on a phone |
| K | Stages | Tenders grouped by stage: open, closed, awarded |
| L | Value bands | Tenders grouped by size of estimate |
| M | Large print | Big type and big targets |
| N | Buyers | The offices that buy, ranked, with a profile page per buyer |
| O | Watchlist | Saved searches with counts of new tenders since your last visit (in the browser only) |
| P | Ask | Ask in words; the question turns into filters (AI on the server, word rules without it) |
| Q | Hindi | Hindi first, as an account ledger; common Hindi work words find English titles |

To add a design:

1. Make `app/static/<letter>/index.html`, `<letter>.css` and `<letter>.js`.
2. Add the letter to `DESIGNS` in `core.js`.
3. Put `<nav class="designs" aria-label="Designs"></nav>` in the footer. `core.js` fills it.
4. Follow the brief in `PRODUCT.md`: brand colours, contrast 4.5:1, keyboard access, works at 390 px and 1280 px.
5. In static mode, show one line that says the preview searches a sample.
6. Run the checks:
   ```
   node --check app/static/<letter>/<letter>.js
   .claude/skills/impeccable/scripts/impeccable detect --json app/static/<letter>/
   ```

The design skill is impeccable (`npx skills add pbakaus/impeccable`; `skills-lock.json` lists the installed skills).

## Bidders and warning signs

- `app/static/bidder.html` shows the record of a firm (`?name=`) or a buyer (`?org=`, with `source` and `unit` for one office), or finds a firm. The tender drawer of design A links the winner and the bidders to it.
- `etl/bidders.py` fills the tables once a day (from `etl/sync.py`, after `refresh_words`); run it by hand with `python etl/bidders.py`:
  - `op.winner_keys`: each winner name of `op.tenders` and its name key;
  - `op.buyer_winner`: awards of one firm at one buyer. A buyer is (portal, organisation, first office of the chain);
  - `op.bidders` and `op.buyers`: totals per firm and per buyer;
  - `op.bid_names`: the bidder ids of `eprocure.bid_index` with their name keys;
  - `op.cobids`: pairs of bidder ids that bid on the same tender at least 10 times on one portal (tenders with 2 to 20 bids). It is rebuilt only when the bid index changes (about 5 minutes).
- **Name matching.** `name_key()` in `etl/bidders.py` drops case, spaces, punctuation, a leading "M/s" and trailing company forms (Pvt, Ltd, Limited, LLP). There is no PAN or GSTIN in the bid records, so one firm can have several keys, and two firms can share one. The pages say so.
- **The signs** (rules in `app/bidders.py`, tests in `tests/test_bidders.py`). Each is an indicator with its numbers, never a finding:
  - one bid: the award had one bid;
  - far below the estimate: the award is more than 30% below the estimate (Department of Expenditure order of 9 Nov 2026);
  - above the estimate: the award is more than 25% above the estimate;
  - repeat winner: one firm won 40% or more of a buyer's awards (at least 10 awards);
  - frequent co-bidders: two bidders of the tender bid together on 10 or more tenders.
  - An award 10 times above or below the estimate gives no sign: it is most likely a unit error on the portal.
  - GeM gives the L1 offer, so GeM rows count as "L1 offers", never as awards, and get no repeat-winner sign.

## AI help

- The model is `deepseek-v4.1-flash-free` on OpenCode Zen (https://opencode.ai/docs/zen), through an OpenAI-compatible chat API.
- **The key:** put one line in `~/.config/openprocure/ai.env` (folder mode 700): `OPENCODE_API_KEY=...`
  - The server reads it at each call, so no restart is necessary.
  - Never put the key in the repository, a commit, an issue or a chat.
- `/api/analyze` gets only these fields: source, title, buyer, place, category, stage, dates, values and bid count. It **never gets winner names**.
- `/api/ask` answers are checked against the known states, statuses, categories and sorts. A bad model answer cannot break a search.
- Without a key, both routes answer 503, `meta.ai` is false, and the designs work without AI.

### Read the documents

- The GePNIC scrapers store each tender's files in one `.tar` in the B2 bucket `gepnic-scrape` (family `gepnic`, owner Sarthak).
  The hub record gives each file's `key`, byte `range` and `sha256`, so one HTTP Range GET reads one file.
- **The store key:** the box key (`mybucket env`) reads only `s1d-labs-trideep`. It cannot read `gepnic-scrape` (B2 answers 401).
  Ask the family owner for a read-only B2 key for `gepnic-scrape`. Put it in `~/.config/openprocure/docs.env`:
  `OP_DOCS_KEY_ID=...`, `OP_DOCS_KEY=...` (and `OP_DOCS_BUCKET=gepnic-scrape`, the default).
- `POST .../read` takes the stored PDFs, the notice and tender documents first and results last. It reads at most 6 files and
  sends text from at most 4 (40,000 characters in all) to the model.
- The text of each file is read once and kept in `op.doc_reads` (key: sha256). A PDF with almost no text is a scan: `no_text`.
  There is no OCR.
- The bidders' names (from the hub record) are taken out of the text before it goes to the model.
- The answer is checked: only known keys, short strings, lists of at most 12 items. It is kept for 24 h in memory.
- Most stored files are results: evaluation summaries, award letters (AOC), corrigenda. Few tenders have the NIT stored.
- eProcure (`eprocure-tenders`) files have no byte range and can be in another store (R2). They are not tested.
- Free models can keep prompts for training. The prompts hold only public tender records.

## Alerts: setup

Status on 8 Dec 2026: the structure for search alerts is complete. **Nothing is sent.** The senders run in dry-run
mode. They write each message to a log on the box. The owner makes the provider accounts later.

### How alerts work

1. A user signs in with a link by email. There is no password. The link works one time, for 15 minutes.
2. In design A, the "Alert me" button (next to the feed link) opens `account.html` with the current search.
3. The user gives the alert a name, a channel (email, WhatsApp or Telegram) and a frequency (each update, daily or weekly).
4. After each sync, `etl/sync.py` calls `run()` in `etl/alerts.py`. For each alert that is due, it runs the search for
   tenders that the scrapers read after the last message.
5. The message has a subject, up to 10 tenders, a link to the full search on design A, and a one-click unsubscribe link.
6. `app/senders.py` gives the message to the channel. In dry-run, it writes the message to
   `~/.local/state/openprocure/alerts-outbox.log` (mode 600). `op.alert_deliveries` records each message.

To run one pass by hand: `~/.venvs/openprocure/bin/python etl/alerts.py`.

Data that we keep (the minimum):

- `op.users`: the email address, the date of the first sign-in. Rows that never sign in are deleted after one day.
- `op.auth_tokens`: SHA-256 hashes of sign-in links and session cookies. The database never holds a token in clear.
- `op.alert_contacts`: a WhatsApp number (with the time of the user's agreement) or a Telegram chat id, only when the user adds that channel.
- `op.alerts`, `op.alert_deliveries`: the saved searches and the record of messages.
- "Delete my account" on `account.html` deletes all of these rows for the user.

Security:

- The session cookie is HttpOnly, Secure and SameSite=Lax. It is valid for 30 days.
- Each POST, PATCH and DELETE from a signed-in user must have the header `X-Requested-With: OpenProcure`. A form on another site cannot send it.
- Sign-in requests are limited to 5 for each email address and 20 for each IP address in one hour.
- The sign-in link has the token after `#`. The browser does not send that part to the server, so the token is not in access logs. Mail scanners that do not run JavaScript cannot use the link.
- Unsubscribe links are signed (HMAC-SHA256 with `ALERTS_SECRET`) and need no sign-in.
- In dry-run, the log holds the full messages, with sign-in links. With real sending, the log holds only the channel and the provider's message id.

### Settings: `~/.config/openprocure/alerts.env`

Put one `NAME=value` on each line. Folder mode 700, file mode 600. The server reads the file at each call, so a
change needs no restart. Never put a key in the repository, a commit, an issue or a chat.

| Name | Use |
|---|---|
| `ALERTS_DRY_RUN` | `1` (the default when it is not set): write messages to the log only. `0`: send. |
| `ALERTS_SECRET` | Signs unsubscribe and Telegram links. The server makes it at first use. Do not change it: old links stop working. |
| `ALERTS_BASE_URL` | The public address of the site, for example `https://openprocure.example.in/`. Necessary for real sending. |
| `ALERTS_FROM` | The sender address of email, for example `alerts@openprocure.example.in` |
| `ALERTS_DEV` | `1`: the sign-in answer also contains the link. Only on a test server, never on a public host. |
| `BREVO_API_KEY` or `RESEND_API_KEY` | Email. When both are set, the server uses Brevo. |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE` | WhatsApp (template name; default `tender_alert`) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` | Telegram |

A channel with no key only writes to the log, also when `ALERTS_DRY_RUN=0`.

### Email: Brevo or Resend

The box cannot send mail through SMTP: ports 25, 465 and 587 are closed. Both providers take mail through an HTTPS API.
Use one of them.

**Brevo** (pages read on 8 Dec 2026):

- Free plan: up to 300 emails per day, after Brevo approves the account. Paid: Starter, from $9 per month for 5,000 emails per month. Source: https://www.brevo.com/pricing/
- The API: `POST https://api.brevo.com/v3/smtp/email` with the header `api-key`. The answer has `messageId`. Source: https://developers.brevo.com/reference/sendtransacemail
- Verification: the sender must be "registered and verified". Authenticate the domain: a Brevo code (TXT), DKIM (TXT or two CNAME records) and DMARC. Source: https://developers.brevo.com/docs/send-a-transactional-email. The help page about the DNS records refused automatic reading: copy the exact records from the Brevo dashboard.
- Steps:
  1. Make an account at brevo.com.
  2. Add the domain in "Senders, Domains and IPs". Put its DNS records at the DNS host of the domain. Wait for "Authenticated".
  3. Make an API key in "SMTP and API".
  4. Put `BREVO_API_KEY=...` and `ALERTS_FROM=alerts@<the domain>` in `alerts.env`.

**Resend** (pages read on 8 Dec 2026):

- Free plan: 3,000 emails per month, at most 100 per day, up to 3 domains. Paid: Pro, $20 per month for 50,000 emails, with no daily limit. Source: https://resend.com/pricing
- The API: `POST https://api.resend.com/emails` with `Authorization: Bearer re_...`. The answer has `id`. Source: https://resend.com/docs/api-reference/emails/send-email
- DNS records: an MX record and an SPF TXT record on the host `send` (for bounces), and a DKIM TXT record on `resend._domainkey`. Copy the exact values from the dashboard. Add DMARC after the domain is verified. Sources: https://resend.com/docs/knowledge-base/cloudflare, https://resend.com/docs/dashboard/domains/introduction
- Steps: make an account, add and verify the domain, make an API key with sending access, and put `RESEND_API_KEY=...` and `ALERTS_FROM=...` in `alerts.env`.

For both: add a DMARC record (`_dmarc` TXT; start with `p=none`). Gmail and Yahoo ask bulk senders for SPF, DKIM and
DMARC. Each alert email has the `List-Unsubscribe` and `List-Unsubscribe-Post` headers (one-click unsubscribe).

### WhatsApp: Meta WhatsApp Cloud API

Pages read on 8 Dec 2026.

- Cost: Meta charges for each delivered template message, by category and country. India list rates from 1 Oct 2026: utility ₹0.115, authentication ₹0.115, marketing ₹0.8631. Source: https://developers.facebook.com/docs/whatsapp/pricing/ (the rate card file is linked from that page).
  - Alerts are utility messages. When Meta reviews a template, it can put it in the marketing category.
  - Two Meta pages do not agree about utility messages inside a 24-hour customer service window (free or charged). Read the pricing page again before launch.
- Limits: an unverified business can send to 250 people in 24 hours. Business verification (or 2,000 delivered template messages in 30 days) raises the limit to 2,000, then 10,000 and 100,000. Source: https://developers.facebook.com/docs/whatsapp/messaging-limits
- Opt-in: the user must agree to get messages from the business. `account.html` asks for this agreement, and `op.alert_contacts.opted_in_at` records the time. Source: https://developers.facebook.com/docs/whatsapp/overview/getting-opt-in
- Steps:
  1. Make a Meta developer account and a Meta Business portfolio. Do the business verification (documents of the organisation).
  2. Make an app of type Business and add the WhatsApp product. Add a phone number that is not on the WhatsApp app. Meta reviews the display name.
  3. Make a system user in Business Settings, and a permanent access token with `whatsapp_business_messaging`. Source: https://developers.facebook.com/docs/whatsapp/cloud-api/get-started
  4. Make a message template: name `tender_alert`, category Utility, language English (`en`), body with three variables:
     `{{1}}: {{2}} new or updated tenders match your alert. See them: {{3}}`.
     Meta reviews it in up to 24 hours. Source: https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates
  5. Put `WHATSAPP_TOKEN=...` and `WHATSAPP_PHONE_NUMBER_ID=...` in `alerts.env`. Add `WHATSAPP_TEMPLATE=...` if the name is not `tender_alert`.
- The code calls `POST https://graph.facebook.com/v27.0/<phone number id>/messages`. v27.0 is the version of 4 Nov 2026. Change `GRAPH` in `app/senders.py` when Meta retires it.
- Not built: a webhook for replies such as "STOP". A user stops alerts on the account page or with the unsubscribe link.

### Telegram: Bot API

Pages read on 8 Dec 2026.

- Cost: free. Limits: about 1 message per second to one chat, and about 30 messages per second in all. A message has at most 4,096 characters. Sources: https://core.telegram.org/bots/faq, https://core.telegram.org/bots/api
- Steps:
  1. In Telegram, open @BotFather and send `/newbot`. Give a name and a user name that ends in `bot`. BotFather gives the token. Source: https://core.telegram.org/bots/features
  2. Put `TELEGRAM_BOT_TOKEN=...`, `TELEGRAM_BOT_USERNAME=<the user name, without @>` and `TELEGRAM_WEBHOOK_SECRET=<random letters, digits, _ and ->` in `alerts.env`.
  3. When the site has a public HTTPS address, give Telegram the webhook address (one time):
     `curl -s "https://api.telegram.org/bot<token>/setWebhook" -d url=<ALERTS_BASE_URL>api/telegram/webhook -d secret_token=<TELEGRAM_WEBHOOK_SECRET>`
- How a user connects: `account.html` shows a link `t.me/<bot>?start=<signed code>`. The user presses Start. Telegram sends `/start <code>` to `/api/telegram/webhook`. The route checks the secret header and the code, and keeps the chat id. The code works for one day.

### Switch off dry-run

1. Do the steps of one channel or more. Set `ALERTS_BASE_URL` and `ALERTS_FROM`.
2. Remove `ALERTS_DEV`, or set it to `0`.
3. Look at one message first: sign in, make an alert, and press "Show a sample" on the account page. This never sends.
4. Set `ALERTS_DRY_RUN=0`. The next sync sends the due alerts. Look in `op.alert_deliveries` for `sent` and `error` rows.
5. To stop all sending at once, set `ALERTS_DRY_RUN=1` again.

### Left for production

- **HTTPS on the public host.** The session cookie is Secure, and Telegram webhooks need HTTPS.
- **A domain for mail**, with SPF, DKIM and DMARC records.
- **A privacy note page**: what we keep, why, for how long, and how to delete it (Digital Personal Data Protection Act, 2023).
- **Rate limits** are in the memory of one process and use the client address. Behind a proxy, read the `X-Forwarded-For` of the proxy, and keep the counts in Postgres or Redis.
- **Bounces and complaints**: the email providers can call a webhook. It is not built. Turn off an alert when its address bounces.
- **The time window** is by `scraped_at`. A record that reaches `op.tenders` after a newer one was sent is missed. A `synced_at` column, set by the sync, fixes this.
- **Connections**: the web pools were cut (2 + 1 + 1) so that parallel work on the box keeps a reserve. The alert routes still open one transient write connection. Web peak is 5, the sync 2, so 3 to 4 of the 10 stay free.

## Steps for a new collaborator

1. Get an S1D Labs box. Sign in to GitHub on it: `github-login`.
2. Clone the repository: `gh repo clone insightLegion/OpenProcure ~/OpenProcure`
3. Read this file and `PRODUCT.md`.
4. To work only on the look:
   1. Run the static preview (see [Hosting](#hosting)).
   2. Change the files in `app/static/`.
   3. Look at the result at 390 px and 1280 px.
5. To work on the API or the data:
   1. Use your own workspace database (`DATABASE_URL=host=127.0.0.1 dbname=ws_<you>`).
   2. Make the tables, then build one project only: `python etl/sync.py --full --project <name>`.
   3. Do not build all projects in your database without a reason, because the full build takes 3 to 4 hours.
6. Make a branch, commit and open a pull request. CI must pass (`.github/workflows/check.yml`).
7. Write in ASD-STE100 Simplified Technical English (the lab's writing standard): short sentences, active voice, one meaning for each word.

## Rules

- **No secrets in the repository.** The repository is public. Passwords come from `~/.pgpass`, and the AI key from `~/.config/openprocure/ai.env`.
- **No records in the repository.** Only code. The Pages sample is the one exception, and it is published with `pages.sh` to `gh-pages` only.
- **No names of private persons in public places.** The Pages sample and the AI prompts have no winner names.
- **No names of private persons in public places.** The Pages sample and the AI prompts have no winner names. The open data (OCDS routes, bulk files, MCP) has winner and bidder names as the portals publish them: the owner allowed this on 8 Dec 2026 (normal open-contracting practice).
- **Ten database connections in all.** The role may hold only 10 Postgres connections. OpenProcure now uses at most 7: the web pools are 2 + 1 + 1, the alert write connection is 1 (opened only for a write), and the sync uses 2. So 3 to 4 stay free. Any other session on this box (for example a scraper family) must hold **at most 2** connections, open them one at a time, and close them at once. Do not run a third heavy session, and stop `op-web` and the sync before a full build or any other big job.
- **Read-only on shared data.** `scrape_hub` and `gem` are read-only. Write only to your workspace database.
- **Scrapers.** Use third-party sites passively: no captcha, login or OTP bypass. Do not start GePNIC scrapers without the data owner.
- **Git.**
  - Never force-push `main`. Only `gh-pages` can be force-replaced.
  - `gh pr edit` and `gh pr merge` can fail with a GraphQL "Projects (classic)" error. Use the REST API in its place, for example `gh api -X PUT repos/insightLegion/OpenProcure/pulls/N/merge`.
- **Writing.** Reports and copy follow ASD-STE100. Write patterns as indicators, never as findings of wrongdoing.

## Notes for the next agent

- **Services (tmux):**
  - `op-web` is uvicorn on 127.0.0.1:8000.
  - `op-sync` runs the 15-minute sync.
  - `op-preview` is the static server on 8765.
  - Look at one with `tmux capture-pane -pt op-web | tail`.
- **Python:** `~/.venvs/openprocure`. The tests and the server use it.
- **Search speed:**
  - Do not remove the count-first step in `search()`. A rare word with a sort index walk timed out at 15 s before it.
  - Keep `STOP` in `app/main.py` and `core.js` the same.
- **Spelling-fix rules** (the same in `spell()` in `app/main.py` and in `core.js`):
  - A word changes only to a word that is at least 20 times more common, within 1 edit (words of 4 letters or fewer) or 2 edits.
  - A word that is the start of a more common word does not change, because the user is still typing it.
- **Time:** portal dates have no zone, and they are IST. The database session time zone is Asia/Kolkata. In JavaScript, always use `ist()`.
- **Bad portal dates:**
  - Portals publish impossible dates. The upsert in `etl/sync.py` sets them to empty.
  - Old rows were cleaned once by hand on 7 Dec 2026.
  - Do not hide the remaining odd values in the UI: show the portal's record.
- **The caches are per process.** If you run more than one uvicorn worker, each worker has its own cache.
- **Tests** share one app start (`tests/conftest.py`): the database pools cannot open again after they close.
- **The browser cache** in `core.js` gives the same object to each caller. A design must not change objects that `OP` returns.
- **Design checks:**
  - Run `impeccable detect` on each design you change.
  - The findings we keep on purpose are in `.impeccable/config.json`, each with a reason.
- **Screenshots:** Playwright with Chromium is in `~/.venvs/browser`. Check for horizontal overflow at 390 px: `document.documentElement.scrollWidth` must equal the window width.
- **Memory:** Claude Code keeps notes for this project in `~/.claude/projects/-home-trideep-OpenProcure/memory/`.

## Read the data with care

- Amounts are as the portals publish them. An award is the contract value, not money spent.
- Portals publish some impossible dates (a 2017 tender that "closes" in 2026). The sync sets these to empty.
- GeM gives the L1 (lowest) offer of a bid. The contract can differ, so the app says "L1 offer", not "awarded".
- Bidder records are matched by the name on the portal. One firm can have several names, and two firms can share one.

## Credits

- Range batching over the records table: from `linkage/30_tenders.py` in [s1d-labs/mcp](https://github.com/s1d-labs/mcp).
- Data: S1D Labs scrape pool (GePNIC, eProcure and state tender families).
- Typefaces: [Mukta](https://fonts.google.com/specimen/Mukta) by Ek Type, and the other Google Fonts that each design names (SIL Open Font License).
- Made by [trideep](https://github.com/insightLegion).

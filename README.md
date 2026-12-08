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
7. [Bidders and warning signs](#bidders-and-warning-signs)
8. [AI help](#ai-help)
9. [Steps for a new collaborator](#steps-for-a-new-collaborator)
10. [Rules](#rules)
11. [Notes for the next agent](#notes-for-the-next-agent)
12. [Read the data with care](#read-the-data-with-care)
13. [Credits](#credits)

## Status

Status on 7 Dec 2026.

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
- Seventeen test designs (A to Q) over one shared data layer, on GitHub Pages. The design switcher slides sideways on a phone and has Prev and Next links.
- Tests: 22, with pytest. GitHub Actions CI runs them on each push.

Not done (open work, most important first):

1. **AI key.** Put `OPENCODE_API_KEY` in `~/.config/openprocure/ai.env`. Then test `/api/ask` and `/api/analyze`. The free model can refuse calls from a server ("Free usage limit reached"). If it does, set `OPENPROCURE_AI_MODEL` to a paid model.
2. **Choose the designs.** Compare the 17 designs with users. Then keep one or two, and delete the rest.
3. **Closing-date filter.** The API has no `closing_from` or `closing_to` filter. Designs F, K and P need one. P uses a workaround: it reads the first 100 open tenders.
4. **Public hosting of the full index.** The data owner must decide this. Today only the box serves the full index.
5. **Fresh GePNIC data.** Collection of open GePNIC tenders is paused (decision of 26 Oct 2026). The newest GePNIC tenders are from about 22 Oct 2026. Do not start those scrapers without the data owner.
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
| `app/static/core.js` | The data layer shared by all designs: formatting, API calls, the static sample search, the design switcher |
| `app/static/index.html`, `app.js`, `style.css` | Design A |
| `app/static/<letter>/` | Designs B to Q |
| `app/static/brand/` | S1D Labs logos and icons |
| `etl/sync.py` | Full build and the 15-minute sync |
| `etl/sample.py` | Writes `data/sample.json` for GitHub Pages |
| `etl/pages.sh` | Publishes the designs and a fresh sample to the `gh-pages` branch |
| `sql/schema.sql` | Tables, indexes, extensions |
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
| `/api/bidder?name=&page=` | One firm: totals, awards by year, top buyers, co-bidders, bid record, warning signs, its awards (20 a page) |
| `/api/bidders?q=` | Firms whose name contains the words, most awards first (20) |
| `/api/buyer?org=&source=&unit=` | One buyer (`source` and `unit` optional): totals, top winners and their share, offices, warning signs |
| `/api/health` | `ok` |

`/api/tender` also gives `signs`: the warning signs of the tender (see [Bidders and warning signs](#bidders-and-warning-signs)).

Search parameters: `q` (words or a tender ID), `status` (all, open, awarded, closed, cancelled), `state`, `source`,
`category` (each can repeat), `min_value`, `max_value` (rupees), `published_from`, `published_to` (YYYY-MM-DD),
`org` (buyer contains), `winner`, `since`, `sort` (newest, closing, value, awarded, updated), `page`, `size` (max 100),
`exact=1` (no spelling fix), `format=atom` (the search as an Atom feed). `sort=closing` gives only open tenders.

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
- Free models can keep prompts for training. The prompts hold only public tender records.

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
- **Ten database connections in all.** The role may hold only 10 Postgres connections. The web server uses 7 (pools 3 + 2 + 2), and the sync uses 2. Stop `op-web` before a full build or any other big job.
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

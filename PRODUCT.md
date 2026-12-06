# Product

<!-- impeccable:product-schema 1 -->

<!-- Written by Claude from the repository and trideep's requests (Dec 2026), without an interview round:
     trideep asked for overnight autonomous work. Items marked (inferred) need trideep's confirmation. -->

## Platform

web

## Users

- Contractors and suppliers who look for government work they can bid on: they search by trade, place and value, and they watch closing dates. (inferred from the brief "tender discovery platform")
- Journalists and researchers of S1D Labs and its partners who check who won which contract, for how much, and from which buyer.
- Many users are in India, on mid-range phones and slow connections; many read English as a second language. (inferred)

## Product Purpose

OpenProcure puts tender notices from more than fifty central and state e-procurement portals of India, and GeM, into one search.
A user finds open work, sees awards and bidders, and follows a search as new tenders come in (Atom feed).
Success: a user finds the right tender in one search, and trusts that the data is the portal's own record.

## Positioning

One index across all GePNIC portals, CPPP and GeM, with awards and bidder lists, kept fresh by the S1D Labs scrape pool every 15 minutes.
Portal sites search one portal at a time and hide awards behind many clicks.

## Operating Context

- The full index runs on the S1D Labs box (FastAPI + Postgres, `app/main.py`, `etl/sync.py`).
- GitHub Pages hosts a public preview (`gh-pages` branch, `etl/pages.sh`) that searches a static sample in the browser (`app/static/core.js`).
- Several designs run side by side as A/B/C… test sites at `app/static/<letter>/`, all over the same data layer `core.js`.

## Capabilities and Constraints

- Search by words or tender ID; filters for status (open, awarded, closed, cancelled), state or portal, category, value, published dates, buyer, winner; sorts newest, closing, value, award, updated.
- Tender detail: dates, values, documents link, bidders and the winner (live API only).
- No build step: plain HTML, CSS and JavaScript.
- The public sample holds no winner names: a winner can be a private person.
- Values and dates are as the portals publish them; portal typos stay visible (for example impossible closing dates or ₹50,000 crore values).

## Brand Commitments

- S1D Labs brand: Saffron #FB8849, Green #437248, Navy #121641, Ink #070707, Night #0B0E15. Brand files in `app/static/brand/` (copied from `/usr/local/share/s1d-brand/`). Do not recolour, stretch or redraw the mark.
- Design A follows The ECI Project (https://labs.s1d.me/the-eci-project): Mukta, Public Sans, Courier Prime, Tiro Devanagari Hindi; Paper and Night themes. trideep confirmed they like this look.
- A very small, subtle "made by trideep" credit on each design.
- Reports and copy follow ASD-STE100 Simplified Technical English (team writing standard).

## Evidence on Hand

- Real data only: `data/sample.json` on Pages, the live API on the box. Never invent tenders, values, users or testimonials.
- A team reviewer said design A shows too much information at once. trideep prefers its look; the other designs test calmer or denser presentations.

## Product Principles

1. The search box is the product: every page starts from it.
2. Show the portal's record, and say where it came from; never imply an award is money spent.
3. Less at first sight, more on demand: details open in place.
4. Fast on a slow phone: no framework, no build, small pages.

## Accessibility & Inclusion

WCAG 2.1 AA: contrast 4.5:1 for text, keyboard access to every control, visible focus, reduced motion respected.

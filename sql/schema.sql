-- OpenProcure: one row per tender from every portal, in the workspace database (ws_<you>).
-- Filled by etl/sync.py from scrape_hub (read-only). Safe to run again.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS fuzzystrmatch;   -- levenshtein_less_equal, for spelling fixes
CREATE SCHEMA IF NOT EXISTS op;

CREATE TABLE IF NOT EXISTS op.tenders (
  source      text NOT NULL,          -- hub project, e.g. gepnic-mahatenders, state-tenders-ap
  tender_id   text NOT NULL,
  title       text,
  org         text,                   -- buying organisation (top of the chain)
  dept        text,                   -- rest of the organisation chain
  ref_no      text,
  location    text,
  pincode     text,
  category    text,                   -- Goods / Works / Services
  product     text,                   -- product category
  tender_type text,                   -- Open Tender, Limited, ...
  stage       text,                   -- portal stage: AOC, Cancelled, Financial Evaluation, ...
  published   timestamp,
  closing     timestamp,              -- bid submission end
  opening     timestamp,              -- bid opening
  estimate    bigint,                 -- rupees
  emd         bigint,                 -- rupees
  award_value bigint,                 -- rupees, awarded (not spent)
  awarded_on  date,
  bids        int,
  winner      text,
  url         text,
  scraped_at  timestamptz,
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(org, '') || ' ' || coalesce(dept, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(location, '') || ' ' || coalesce(ref_no, '') || ' ' || coalesce(product, '')), 'C')
  ) STORED,
  PRIMARY KEY (source, tender_id)
);

-- Portals: label, state, row counts; refreshed at the end of each sync (the UI reads this, not a count of 19 M rows).
CREATE TABLE IF NOT EXISTS op.sources (
  source text PRIMARY KEY, label text, state text, tenders bigint, open_now bigint, latest timestamp, synced_at timestamptz
);
-- Words of the search index and their document counts, for spelling fixes ("raod" -> "road").
-- Refilled once a day by etl/sync.py (refresh_words).
CREATE TABLE IF NOT EXISTS op.words (word text PRIMARY KEY, n bigint);
CREATE INDEX IF NOT EXISTS words_prefix ON op.words (word text_pattern_ops);
CREATE TABLE IF NOT EXISTS op.sync_log (
  at timestamptz DEFAULT now(), source text, mode text, rows bigint, seconds numeric
);

-- Portal text values -> typed values; NULL when the form is unexpected, so one odd record cannot stop a batch.
CREATE OR REPLACE FUNCTION op.ts(t text) RETURNS timestamp LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF t ~ '^\d{2}-[A-Za-z]{3}-\d{4} \d{2}:\d{2} [AP]M' THEN RETURN to_timestamp(left(t, 20), 'DD-Mon-YYYY HH12:MI AM'); END IF;
  IF t ~ '^\d{4}-\d{2}-\d{2}' THEN RETURN left(t, 19)::timestamp; END IF;
  IF t ~ '^\d{2}-[A-Za-z]{3}-\d{4}' THEN RETURN to_date(left(t, 11), 'DD-Mon-YYYY'); END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION op.rupees(t text) RETURNS bigint LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE d text := regexp_replace(coalesce(t, ''), '[^0-9.]', '', 'g');
BEGIN
  IF d !~ '^\d+(\.\d+)?$' OR length(d) > 18 THEN RETURN NULL; END IF;
  RETURN round(d::numeric)::bigint;
END $$;

-- indexes (etl/sync.py --full creates them after the bulk load)
CREATE INDEX IF NOT EXISTS tenders_tsv ON op.tenders USING gin (tsv);
CREATE INDEX IF NOT EXISTS tenders_published ON op.tenders (published DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS tenders_closing ON op.tenders (closing);
CREATE INDEX IF NOT EXISTS tenders_source_pub ON op.tenders (source, published DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS tenders_estimate ON op.tenders (estimate DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS tenders_award ON op.tenders (award_value DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS tenders_scraped ON op.tenders (scraped_at DESC);
CREATE INDEX IF NOT EXISTS tenders_winner_trgm ON op.tenders USING gin (lower(winner) gin_trgm_ops) WHERE winner IS NOT NULL;
CREATE INDEX IF NOT EXISTS tenders_gem_ref ON op.tenders (ref_no) WHERE source = 'gem';

-- Text of stored tender documents, read once (app/documents.py). no_text: a scan or a broken PDF (no OCR).
CREATE TABLE IF NOT EXISTS op.doc_reads (
  sha256 text PRIMARY KEY, pages int, no_text boolean, text text, read_at timestamptz DEFAULT now()
);

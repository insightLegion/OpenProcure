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

-- Bidders and buyers, for profiles and warning signs. Refilled once a day by etl/bidders.py (build, build_cobids).
-- A firm is a name key (etl/bidders.py name_key): records are matched by name, not by PAN or GSTIN.
CREATE TABLE IF NOT EXISTS op.winner_keys (name text PRIMARY KEY, key text NOT NULL);   -- op.tenders.winner -> key
CREATE INDEX IF NOT EXISTS winner_keys_key ON op.winner_keys (key);
-- awards of one firm at one buyer; a buyer is (portal, organisation, first office of the chain). GeM rows: L1 offers.
CREATE TABLE IF NOT EXISTS op.buyer_winner (
  source text, org text, unit text, key text, awards int, value numeric, single_bid int, low_bid int, high_bid int,
  first_on date, last_on date, name text
);
CREATE INDEX IF NOT EXISTS buyer_winner_key ON op.buyer_winner (key);
CREATE INDEX IF NOT EXISTS buyer_winner_buyer ON op.buyer_winner (org, source, unit);
CREATE TABLE IF NOT EXISTS op.bidders (
  key text PRIMARY KEY, name text, wins int, value numeric, single_bid int, low_bid int, high_bid int,
  first_on date, last_on date, buyers int, states text[], gem_l1 int, gem_value numeric
);
CREATE INDEX IF NOT EXISTS bidders_key_trgm ON op.bidders USING gin (key gin_trgm_ops);
CREATE TABLE IF NOT EXISTS op.buyers (
  source text, org text, unit text, awards int, value numeric, single_bid int, low_bid int, high_bid int, winners int
);
CREATE INDEX IF NOT EXISTS buyers_buyer ON op.buyers (org, source, unit);
-- bid_index bidder ids (scrape_hub eprocure.bidders) with their name keys, and pairs of ids that often bid together
CREATE TABLE IF NOT EXISTS op.bid_names (bidder_id int PRIMARY KEY, name text, key text);
CREATE INDEX IF NOT EXISTS bid_names_key ON op.bid_names (key);
CREATE TABLE IF NOT EXISTS op.cobids (a int, b int, n int, a_won int, b_won int);   -- a < b; n tenders together
CREATE INDEX IF NOT EXISTS cobids_a ON op.cobids (a);
CREATE INDEX IF NOT EXISTS cobids_b ON op.cobids (b);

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
-- Search alerts (app/alerts.py, etl/alerts.py). Minimum personal data: the email, and a phone number or Telegram chat
-- id only when the user adds that channel. Tokens are stored as SHA-256 hashes, never in clear.
CREATE TABLE IF NOT EXISTS op.users (
  id          bigserial PRIMARY KEY,
  email       text NOT NULL UNIQUE,         -- lower case
  created     timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz                   -- set at the first sign-in; unverified rows are deleted after a day
);
CREATE TABLE IF NOT EXISTS op.auth_tokens (
  hash       bytea PRIMARY KEY,             -- sha256 of the token
  user_id    bigint NOT NULL REFERENCES op.users ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('signin', 'session')),
  created    timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS op.alerts (
  id                   bigserial PRIMARY KEY,
  user_id              bigint NOT NULL REFERENCES op.users ON DELETE CASCADE,
  name                 text NOT NULL,
  query                text NOT NULL,       -- the query string as /api/search takes it
  channel              text NOT NULL CHECK (channel IN ('email', 'whatsapp', 'telegram')),
  frequency            text NOT NULL CHECK (frequency IN ('instant', 'daily', 'weekly')),
  created              timestamptz NOT NULL DEFAULT now(),
  last_sent_at         timestamptz,
  last_seen_scraped_at timestamptz NOT NULL DEFAULT now(),   -- the digest shows tenders scraped after this
  active               boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS alerts_user ON op.alerts (user_id);
CREATE TABLE IF NOT EXISTS op.alert_contacts (
  user_id     bigint NOT NULL REFERENCES op.users ON DELETE CASCADE,
  channel     text NOT NULL CHECK (channel IN ('whatsapp', 'telegram')),
  address     text NOT NULL,                -- WhatsApp: number with country code, digits only; Telegram: chat id
  opted_in_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel)
);
CREATE TABLE IF NOT EXISTS op.alert_deliveries (
  id          bigserial PRIMARY KEY,
  alert_id    bigint REFERENCES op.alerts ON DELETE CASCADE,
  sent_at     timestamptz NOT NULL DEFAULT now(),
  channel     text NOT NULL,
  count       int NOT NULL,                 -- new tenders in the digest
  status      text NOT NULL,                -- dry-run, sent, error, no-contact
  provider_id text                          -- the provider's message id, or the error
);
CREATE INDEX IF NOT EXISTS alert_deliveries_alert ON op.alert_deliveries (alert_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS tenders_winner ON op.tenders (winner) WHERE winner IS NOT NULL;   -- bidder profiles

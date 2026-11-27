BEGIN;

CREATE TABLE IF NOT EXISTS intelligence_sources (
  source_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  adapter TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  fetch_method TEXT NOT NULL,
  official BOOLEAN NOT NULL DEFAULT TRUE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'idle',
  status_reason TEXT,
  interval_seconds INTEGER NOT NULL CHECK (interval_seconds >= 60),
  retention_days INTEGER NOT NULL DEFAULT 730 CHECK (retention_days >= 1),
  parser_version TEXT NOT NULL,
  allowed_fields TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  policy_note TEXT,
  policy_checked_at DATE,
  etag TEXT,
  last_modified TEXT,
  last_polled_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_failure_at TIMESTAMPTZ,
  next_poll_at TIMESTAMPTZ,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  last_error_message TEXT,
  last_item_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS intelligence_sources_due_idx
  ON intelligence_sources (enabled, next_poll_at);

CREATE TABLE IF NOT EXISTS intelligence_items (
  fingerprint CHAR(64) PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES intelligence_sources(source_id) ON DELETE CASCADE,
  external_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL CHECK (char_length(title) <= 500),
  summary TEXT CHECK (summary IS NULL OR char_length(summary) <= 1200),
  canonical_url TEXT,
  published_at TIMESTAMPTZ,
  observed_at TIMESTAMPTZ NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS intelligence_items_source_external_idx
  ON intelligence_items (source_id, external_id)
  WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS intelligence_items_published_idx
  ON intelligence_items (published_at DESC NULLS LAST, observed_at DESC);
CREATE INDEX IF NOT EXISTS intelligence_items_source_idx
  ON intelligence_items (source_id, last_seen_at DESC);

-- Point-in-time event facts and company-confirmed announcement schedules.
-- Immutable content versions retain first receipt; corrected inputs append.
CREATE TABLE IF NOT EXISTS market_event_evidence (
  id CHAR(64) PRIMARY KEY,
  symbol TEXT NOT NULL,
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('facts','schedule')),
  payload JSONB NOT NULL,
  known_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS market_event_evidence_symbol_idx
  ON market_event_evidence (symbol, known_at DESC);
CREATE TABLE IF NOT EXISTS market_event_coverage (
  symbol TEXT NOT NULL,
  source_id TEXT NOT NULL,
  status TEXT NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (symbol, source_id)
);
CREATE TABLE IF NOT EXISTS market_event_extractions (
  item_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  document_hash TEXT,
  checked_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE market_event_extractions ADD COLUMN IF NOT EXISTS proposals JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE market_event_extractions ADD COLUMN IF NOT EXISTS parser_version TEXT NOT NULL DEFAULT 'dart-facts-v1';

CREATE TABLE IF NOT EXISTS intelligence_events (
  fingerprint CHAR(64) PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES intelligence_sources(source_id) ON DELETE CASCADE,
  external_id TEXT,
  title TEXT NOT NULL CHECK (char_length(title) <= 500),
  category TEXT,
  venue TEXT,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  canonical_url TEXT,
  observed_at TIMESTAMPTZ NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS intelligence_events_source_external_idx
  ON intelligence_events (source_id, external_id)
  WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS intelligence_events_start_idx
  ON intelligence_events (starts_at ASC NULLS LAST, observed_at DESC);

CREATE TABLE IF NOT EXISTS intelligence_metrics (
  source_id TEXT NOT NULL REFERENCES intelligence_sources(source_id) ON DELETE CASCADE,
  metric_key TEXT NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  label TEXT NOT NULL,
  numeric_value NUMERIC,
  text_value TEXT,
  unit TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (source_id, metric_key, observed_at),
  CHECK (numeric_value IS NOT NULL OR text_value IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS intelligence_metrics_latest_idx
  ON intelligence_metrics (metric_key, observed_at DESC);

CREATE TABLE IF NOT EXISTS intelligence_poll_runs (
  run_id BIGSERIAL PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES intelligence_sources(source_id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  outcome TEXT NOT NULL DEFAULT 'running',
  http_status INTEGER,
  fetched_bytes INTEGER,
  item_count INTEGER NOT NULL DEFAULT 0,
  event_count INTEGER NOT NULL DEFAULT 0,
  metric_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS intelligence_poll_runs_source_idx
  ON intelligence_poll_runs (source_id, started_at DESC);

CREATE TABLE IF NOT EXISTS intelligence_actions (
  receipt_id UUID PRIMARY KEY,
  action TEXT NOT NULL,
  entity_id TEXT,
  payload JSONB,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS intelligence_actions_recent_idx
  ON intelligence_actions (accepted_at DESC);

-- Paper trading is independent of collection retention and never sends live orders.
CREATE TABLE IF NOT EXISTS paper_trading_sessions (
  id TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Broker writes must not recompress the research ledgers on every account poll.
-- The embedded book is a market-frame snapshot; broker_payload is authoritative.
ALTER TABLE paper_trading_sessions ADD COLUMN IF NOT EXISTS broker_payload jsonb;
ALTER TABLE paper_trading_sessions ADD COLUMN IF NOT EXISTS broker_context jsonb;
ALTER TABLE paper_trading_sessions ADD COLUMN IF NOT EXISTS broker_revision bigint NOT NULL DEFAULT 0;
ALTER TABLE paper_trading_sessions ADD COLUMN IF NOT EXISTS market_revision bigint NOT NULL DEFAULT 0;
-- Cache the small embedded snapshots separately. Dereferencing OLD.payload
-- repeatedly expands its entire toasted research ledger inside an UPDATE.
ALTER TABLE paper_trading_sessions ADD COLUMN IF NOT EXISTS market_payload_projection jsonb;
CREATE OR REPLACE FUNCTION project_paper_trading_payload(doc jsonb, revision bigint)
RETURNS jsonb AS $$
  SELECT jsonb_build_object('revision',revision)
    || CASE WHEN doc ? 'brokerPaper' THEN jsonb_build_object('brokerPaper',doc->'brokerPaper') ELSE '{}'::jsonb END
    || CASE WHEN doc ? 'hybridExperiment' THEN jsonb_build_object('hybridExperiment',doc->'hybridExperiment') ELSE '{}'::jsonb END;
$$ LANGUAGE sql IMMUTABLE STRICT;
CREATE OR REPLACE FUNCTION sync_paper_trading_payload() RETURNS trigger AS $$
DECLARE
  old_projection jsonb;
  new_projection jsonb;
BEGIN
  NEW.market_revision := CASE WHEN TG_OP='UPDATE' THEN OLD.market_revision+1 ELSE 0 END;
  IF NEW.id='market-v1' THEN
    IF TG_OP='UPDATE' THEN
      -- An older writer/trigger may have advanced the payload without updating
      -- this cache. Fall back once rather than trusting a stale projection.
      IF OLD.market_payload_projection->'revision' IS NOT DISTINCT FROM to_jsonb(OLD.market_revision) THEN
        old_projection := OLD.market_payload_projection;
      ELSE
        old_projection := project_paper_trading_payload(OLD.payload,OLD.market_revision);
      END IF;
    END IF;
    new_projection := project_paper_trading_payload(NEW.payload,NEW.market_revision);
    IF TG_OP='INSERT' THEN
      NEW.broker_payload := new_projection->'brokerPaper';
    ELSIF new_projection->'brokerPaper' IS DISTINCT FROM old_projection->'brokerPaper' THEN
      NEW.broker_payload := new_projection->'brokerPaper';
    ELSE
      NEW.broker_payload := COALESCE(NEW.broker_payload,new_projection->'brokerPaper');
    END IF;
    NEW.broker_context := jsonb_build_object(
      'id',NEW.payload->'id','status',NEW.payload->'status','config',NEW.payload->'config',
      'instruments',NEW.payload->'instruments','benchmarks',NEW.payload->'benchmarks',
      'hybridExperiment',CASE WHEN TG_OP='UPDATE' AND OLD.broker_context IS NOT NULL
        AND new_projection->'hybridExperiment' IS NOT DISTINCT FROM old_projection->'hybridExperiment'
        THEN OLD.broker_context->'hybridExperiment' ELSE new_projection->'hybridExperiment' END);
    NEW.broker_revision := CASE WHEN TG_OP='UPDATE' THEN OLD.broker_revision+1 ELSE 0 END;
    NEW.market_payload_projection := new_projection;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS paper_trading_payload_revision ON paper_trading_sessions;
CREATE TRIGGER paper_trading_payload_revision BEFORE INSERT OR UPDATE OF payload ON paper_trading_sessions
FOR EACH ROW EXECUTE FUNCTION sync_paper_trading_payload();
-- This changes only the cache column: payload, authoritative broker fields,
-- revisions, timestamps and all historical records remain untouched.
UPDATE paper_trading_sessions
SET market_payload_projection=project_paper_trading_payload(payload,market_revision)
WHERE id='market-v1' AND market_payload_projection->'revision' IS DISTINCT FROM to_jsonb(market_revision);
CREATE TABLE IF NOT EXISTS paper_trading_orders (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES paper_trading_sessions(id),
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS paper_trading_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES paper_trading_sessions(id),
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS paper_trading_commands (
  request_id UUID PRIMARY KEY,
  signature TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS paper_market_universe (
  id TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Confirmed daily bars. A backtest may read nothing else: these are the same
-- completed bars the live engine trades on, never a forming session.
CREATE TABLE IF NOT EXISTS market_daily_bars (
  symbol TEXT NOT NULL,
  session_date DATE NOT NULL,
  currency TEXT NOT NULL,
  open DOUBLE PRECISION,
  high DOUBLE PRECISION,
  low DOUBLE PRECISION,
  close DOUBLE PRECISION NOT NULL,
  adjusted_close DOUBLE PRECISION NOT NULL,
  volume DOUBLE PRECISION,
  trading_value DOUBLE PRECISION,
  provider TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (symbol, session_date)
);
-- A backtest walks by date across every symbol, so that axis needs its own index.
CREATE INDEX IF NOT EXISTS market_daily_bars_by_date
  ON market_daily_bars (session_date, currency);

-- Backfill progress, so an interrupted run resumes instead of refetching.
CREATE TABLE IF NOT EXISTS market_history_backfill (
  symbol TEXT PRIMARY KEY,
  currency TEXT NOT NULL,
  market TEXT,
  name TEXT,
  sector TEXT,
  benchmark TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  bar_count INTEGER NOT NULL DEFAULT 0,
  first_date DATE,
  last_date DATE,
  attempts INTEGER NOT NULL DEFAULT 0,
  detail TEXT,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS market_history_backfill_pending
  ON market_history_backfill (state, updated_at);

-- Point-in-time listing status. This is the one input a backfill cannot
-- reconstruct later, so it is recorded forward from today: which symbols were
-- listed and why any of them was excluded on that date.
CREATE TABLE IF NOT EXISTS market_listing_status (
  session_date DATE NOT NULL,
  symbol TEXT NOT NULL,
  currency TEXT NOT NULL,
  market TEXT,
  name TEXT,
  sector TEXT,
  excluded_reason TEXT,
  PRIMARY KEY (session_date, symbol)
);

ALTER TABLE market_history_backfill ADD COLUMN IF NOT EXISTS sector TEXT;
ALTER TABLE market_history_backfill ADD COLUMN IF NOT EXISTS benchmark TEXT;
ALTER TABLE market_listing_status ADD COLUMN IF NOT EXISTS sector TEXT;

COMMIT;

-- Exchange-published daily prices for every stock listed on the day, including
-- the ones that later left the market. The provider behind market_daily_bars
-- deletes a delisted ticker outright, so a replay reading only that table never
-- sees the companies that failed and reads better than the market did.
--
-- Kept in its own table rather than merged into market_daily_bars because the
-- prices are NOT adjusted: the exchange reports what actually traded, so a
-- pre-split close is the pre-split number. Mixing the two silently breaks every
-- moving average that spans a split.
CREATE TABLE IF NOT EXISTS krx_daily_bars (
  symbol TEXT NOT NULL,
  session_date DATE NOT NULL,
  issue_code TEXT NOT NULL,
  market TEXT NOT NULL,
  name TEXT NOT NULL,
  board TEXT,
  kind TEXT NOT NULL,
  open DOUBLE PRECISION,
  high DOUBLE PRECISION,
  low DOUBLE PRECISION,
  close DOUBLE PRECISION NOT NULL,
  -- The exchange's own change against the previous session. On an ex-rights day
  -- it is measured from the adjusted reference price, not the raw prior close,
  -- so the disagreement between this and close/prior_close IS the adjustment
  -- factor - and it lands on the day the price actually moved, which in Korea is
  -- weeks before the new shares are listed.
  prev_change DOUBLE PRECISION,
  change_pct DOUBLE PRECISION,
  volume DOUBLE PRECISION,
  trading_value DOUBLE PRECISION,
  market_cap DOUBLE PRECISION,
  listed_shares DOUBLE PRECISION,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (symbol, session_date)
);
ALTER TABLE krx_daily_bars ADD COLUMN IF NOT EXISTS prev_change DOUBLE PRECISION;
ALTER TABLE krx_daily_bars ADD COLUMN IF NOT EXISTS change_pct DOUBLE PRECISION;
-- Restated in the newest session's share terms, computed once over each symbol's
-- whole history rather than per replay window: a window-local scale would change
-- between windows, and a position held across one would be marked against a
-- different currency than it was opened in.
ALTER TABLE krx_daily_bars ADD COLUMN IF NOT EXISTS adjusted_open DOUBLE PRECISION;
ALTER TABLE krx_daily_bars ADD COLUMN IF NOT EXISTS adjusted_high DOUBLE PRECISION;
ALTER TABLE krx_daily_bars ADD COLUMN IF NOT EXISTS adjusted_low DOUBLE PRECISION;
ALTER TABLE krx_daily_bars ADD COLUMN IF NOT EXISTS adjusted_close DOUBLE PRECISION;
ALTER TABLE krx_daily_bars ADD COLUMN IF NOT EXISTS adjusted_volume DOUBLE PRECISION;
ALTER TABLE krx_daily_bars ADD COLUMN IF NOT EXISTS adjusted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS krx_daily_bars_by_date
  ON krx_daily_bars (session_date, kind);

-- One row per requested session so an interrupted pull resumes, and so an empty
-- response can be told apart from a day that was never asked for. A holiday is
-- a real answer with zero rows, not a gap.
CREATE TABLE IF NOT EXISTS krx_daily_progress (
  session_date DATE NOT NULL,
  market TEXT NOT NULL,
  state TEXT NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 0,
  detail TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_date, market)
);

-- The full OpenDART list for listed companies, pulled by month for research.
-- Kept apart from intelligence_items: the live collector keeps only the newest
-- hundred per poll, and mixing a complete history into it would make the live
-- event-risk feed look better covered than it is.
CREATE TABLE IF NOT EXISTS dart_disclosures (
  rcept_no TEXT PRIMARY KEY,
  rcept_dt DATE NOT NULL,
  corp_code TEXT NOT NULL,
  corp_name TEXT NOT NULL,
  corp_cls TEXT NOT NULL,
  stock_code TEXT,
  report_nm TEXT NOT NULL,
  flr_nm TEXT,
  rm TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS dart_disclosures_by_date
  ON dart_disclosures (rcept_dt, corp_cls);

-- One row per month and market so an interrupted pull resumes at the month it
-- stopped in. A month is done only when every page it announced was stored.
CREATE TABLE IF NOT EXISTS dart_backfill_progress (
  month DATE NOT NULL,
  corp_cls TEXT NOT NULL,
  state TEXT NOT NULL,
  total_count INTEGER,
  pages INTEGER,
  detail TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (month, corp_cls)
);

-- Daily prices for asset-allocation research: ETFs and FX the stock engine
-- never trades. Kept out of market_daily_bars so stock replays, which read that
-- table's symbols as their universe, never pick these up.
CREATE TABLE IF NOT EXISTS research_daily_prices (
  symbol TEXT NOT NULL,
  session_date DATE NOT NULL,
  currency TEXT NOT NULL,
  close DOUBLE PRECISION NOT NULL,
  adjusted_close DOUBLE PRECISION NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (symbol, session_date)
);

-- Public provider observations remain distinct from accepted, comparable facts.
-- Every poll freezes its receipt time, including a provider withdrawing a date.
CREATE TABLE IF NOT EXISTS market_earnings_observations (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('schedule','forecast')),
  payload JSONB NOT NULL,
  known_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS market_earnings_observations_lookup
  ON market_earnings_observations (symbol,source_id,kind,known_at DESC);
CREATE TABLE IF NOT EXISTS market_financial_reports (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  filing_id TEXT NOT NULL,
  period_end DATE NOT NULL,
  payload JSONB NOT NULL,
  known_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS market_financial_reports_lookup ON market_financial_reports(symbol,period_end DESC,known_at DESC);
CREATE TABLE IF NOT EXISTS market_financial_coverage (
  symbol TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  reason TEXT,
  checked_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS broker_position_decisions (
  id TEXT PRIMARY KEY,
  horizon TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  session_date DATE NOT NULL,
  payload JSONB NOT NULL,
  known_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS broker_position_decisions_lookup ON broker_position_decisions(session_date,horizon,policy_version);
CREATE TABLE IF NOT EXISTS broker_position_studies (
  id TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS market_earnings_coverage (
  source_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  checked_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (source_id,symbol,kind)
);
-- Paired intraday research survives JSON/UI retention and process restarts.
CREATE TABLE IF NOT EXISTS intraday_observations (
  id text PRIMARY KEY,
  policy_version text NOT NULL,
  configuration_key text NOT NULL,
  symbol text NOT NULL,
  session_date date NOT NULL,
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS intraday_observations_cohort ON intraday_observations(configuration_key,session_date);
CREATE TABLE IF NOT EXISTS intraday_market_bars (
  symbol text NOT NULL,
  bar_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY(symbol,bar_at)
);
CREATE TABLE IF NOT EXISTS intraday_runtime (
  id text PRIMARY KEY,
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

-- Durable broker evidence and per-session reviews, independent of UI retention.
CREATE TABLE IF NOT EXISTS intraday_broker_trades (
  id text PRIMARY KEY, strategy_id text NOT NULL, policy_version text NOT NULL,
  configuration_key text NOT NULL, session_date date, currency text NOT NULL,
  payload jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS intraday_broker_trades_session ON intraday_broker_trades(session_date,strategy_id);
CREATE TABLE IF NOT EXISTS intraday_broker_decisions (
  id text PRIMARY KEY, strategy_id text NOT NULL, policy_version text NOT NULL,
  configuration_key text NOT NULL, session_date date, currency text NOT NULL,
  payload jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS intraday_broker_decisions_session ON intraday_broker_decisions(session_date,strategy_id);
CREATE TABLE IF NOT EXISTS intraday_strategy_reviews (
  id text PRIMARY KEY, payload jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT NOW()
);

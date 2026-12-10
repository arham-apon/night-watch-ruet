// DDL, run at boot. Idempotent.

export const DDL = `
CREATE TABLE IF NOT EXISTS sessions (
  session_id              TEXT PRIMARY KEY,
  night_start             TEXT NOT NULL,
  night_end               TEXT NOT NULL,
  hold_capacity_per_hour  INTEGER NOT NULL,
  gap_timeout_ms          INTEGER NOT NULL,
  next_expected_seq       INTEGER NOT NULL DEFAULT 1,
  ruleset_version         TEXT,
  active_ruleset_json     TEXT NOT NULL,
  ended                   INTEGER NOT NULL DEFAULT 0,
  created_at              INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  session_id   TEXT NOT NULL REFERENCES sessions(session_id),
  account_id   TEXT NOT NULL,
  customer_id  TEXT NOT NULL,
  balance      INTEGER NOT NULL,
  frozen       INTEGER NOT NULL DEFAULT 0 CHECK (frozen IN (0,1)),
  PRIMARY KEY (session_id, account_id)
);

CREATE TABLE IF NOT EXISTS deliveries (
  session_id         TEXT NOT NULL REFERENCES sessions(session_id),
  seq                INTEGER NOT NULL,
  payload_canonical  TEXT NOT NULL,
  status_code        INTEGER NOT NULL CHECK (status_code IN (200, 422)),
  response_json      TEXT NOT NULL,
  event_type         TEXT NOT NULL,
  event_ts           TEXT NOT NULL,
  processed_at       INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
);

CREATE TABLE IF NOT EXISTS events (
  session_id               TEXT NOT NULL REFERENCES sessions(session_id),
  seq                      INTEGER NOT NULL,
  type                     TEXT NOT NULL,
  ts_epoch                 INTEGER NOT NULL,
  ts_iso                   TEXT NOT NULL,
  customer_id              TEXT,
  account_id               TEXT,
  card_id                  TEXT,
  device_id                TEXT,
  counterparty_account_id  TEXT,
  counterparty_first_seen  TEXT,
  rail                     TEXT,
  agent_id                 TEXT,
  amount                   INTEGER,
  success                  INTEGER,
  memo                     TEXT,
  method                   TEXT,
  new_device_id            TEXT,
  beneficiary_account_id   TEXT,
  decision                 TEXT,
  raw_json                 TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
);
CREATE INDEX IF NOT EXISTS ix_ev_account  ON events(session_id, account_id, ts_epoch);
CREATE INDEX IF NOT EXISTS ix_ev_customer ON events(session_id, customer_id, ts_epoch);
CREATE INDEX IF NOT EXISTS ix_ev_card     ON events(session_id, card_id, ts_epoch);
CREATE INDEX IF NOT EXISTS ix_ev_device   ON events(session_id, device_id, ts_epoch);
CREATE INDEX IF NOT EXISTS ix_ev_payee    ON events(session_id, counterparty_account_id, ts_epoch);

CREATE TABLE IF NOT EXISTS holds (
  session_id               TEXT NOT NULL REFERENCES sessions(session_id),
  seq                      INTEGER NOT NULL,
  account_id               TEXT NOT NULL,
  counterparty_account_id  TEXT,
  rail                     TEXT,
  amount                   INTEGER NOT NULL,
  status                   TEXT NOT NULL CHECK (status IN ('OPEN','RELEASED','CAPTURED')),
  PRIMARY KEY (session_id, seq)
);

CREATE TABLE IF NOT EXISTS hold_capacity_usage (
  session_id         TEXT NOT NULL REFERENCES sessions(session_id),
  dhaka_hour_bucket  TEXT NOT NULL,
  used_count         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, dhaka_hour_bucket)
);

CREATE TABLE IF NOT EXISTS confirmed_fraud_payees (
  session_id               TEXT NOT NULL REFERENCES sessions(session_id),
  counterparty_account_id  TEXT NOT NULL,
  confirmed_by_seq         INTEGER NOT NULL,
  PRIMARY KEY (session_id, counterparty_account_id)
);

CREATE TABLE IF NOT EXISTS skipped_seqs (
  session_id  TEXT NOT NULL REFERENCES sessions(session_id),
  seq         INTEGER NOT NULL,
  gave_up_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
);
`;

export const TABLES = [
  'sessions',
  'accounts',
  'deliveries',
  'events',
  'holds',
  'hold_capacity_usage',
  'confirmed_fraud_payees',
  'skipped_seqs',
] as const;

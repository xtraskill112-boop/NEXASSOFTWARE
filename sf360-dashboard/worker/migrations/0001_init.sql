-- SF360 dashboard schema (Cloudflare D1 / SQLite).
CREATE TABLE IF NOT EXISTS shipments (
  awb TEXT PRIMARY KEY,
  env TEXT NOT NULL,
  kind TEXT NOT NULL,
  client_order_id TEXT,
  status TEXT NOT NULL,
  status_group TEXT NOT NULL,
  is_active INTEGER NOT NULL,
  payment_mode TEXT,
  cod_amount REAL NOT NULL DEFAULT 0,
  product_value REAL NOT NULL DEFAULT 0,
  customer_name TEXT,
  customer_phone TEXT,
  customer_alt_phone TEXT,
  pickup_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_event_at TEXT,
  last_synced_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ship_list ON shipments (env, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ship_group ON shipments (env, kind, status_group, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ship_pickup ON shipments (env, kind, pickup_date);
CREATE INDEX IF NOT EXISTS idx_ship_sync ON shipments (env, is_active, last_synced_at);
CREATE INDEX IF NOT EXISTS idx_ship_coid ON shipments (env, client_order_id);

CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS addresses (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  env TEXT NOT NULL,
  received_at TEXT NOT NULL,
  awb TEXT,
  status_id TEXT,
  matched INTEGER NOT NULL,
  payload TEXT
);
CREATE INDEX IF NOT EXISTS idx_webhook_recent ON webhook_events (env, received_at DESC);

CREATE TABLE IF NOT EXISTS serviceability_cache (
  key TEXT PRIMARY KEY,
  tiers TEXT NOT NULL,
  checked_at TEXT NOT NULL
);

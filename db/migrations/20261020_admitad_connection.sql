-- Admitad integration Stage 2: connection state, synced campaigns, admin selection.
-- Idempotent and additive. Tokens are stored AES-256-GCM encrypted only
-- (see app/lib/admitadTokenCrypto.ts); plaintext tokens must never be written.

-- Singleton connection row (id is always 1).
CREATE TABLE IF NOT EXISTS admitad_connection (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('disconnected', 'connected', 'error')),
  client_id TEXT NOT NULL DEFAULT '',
  website_id INTEGER NULL,
  website_name TEXT NOT NULL DEFAULT '',
  website_site_url TEXT NOT NULL DEFAULT '',
  access_token_enc TEXT NULL,
  refresh_token_enc TEXT NULL,
  token_expires_at TIMESTAMPTZ NULL,
  token_scope TEXT NOT NULL DEFAULT '',
  websites_cache JSONB NOT NULL DEFAULT '[]'::jsonb,
  connected_by_user_id TEXT NOT NULL DEFAULT '',
  connected_at TIMESTAMPTZ NULL,
  last_sync_at TIMESTAMPTZ NULL,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO admitad_connection (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Synced affiliate programs (catalog of campaigns visible to / relevant for us).
CREATE TABLE IF NOT EXISTS admitad_campaigns (
  id SERIAL PRIMARY KEY,
  admitad_campaign_id INTEGER NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  connection_status TEXT NOT NULL DEFAULT '',
  goods_type TEXT NOT NULL DEFAULT '',
  feed_csv_url TEXT NULL,
  feed_xml_url TEXT NULL,
  feeds_info JSONB NOT NULL DEFAULT '[]'::jsonb,
  tools JSONB NOT NULL DEFAULT '{}'::jsonb,
  rates JSONB NOT NULL DEFAULT '{}'::jsonb,
  raw JSONB NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS admitad_campaigns_connection_status_idx
  ON admitad_campaigns (connection_status);

-- Admin curation: which synced campaigns may feed future public surfaces.
CREATE TABLE IF NOT EXISTS admitad_campaign_selection (
  campaign_row_id INTEGER PRIMARY KEY REFERENCES admitad_campaigns(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  selected_by_user_id TEXT NOT NULL DEFAULT '',
  selected_at TIMESTAMPTZ NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

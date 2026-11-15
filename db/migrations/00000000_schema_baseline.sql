-- Haliwali — schema baseline reconciliation (idempotent, additive only)
--
-- Purpose: several tables/columns that the application queries exist ONLY in
-- db/init.sql and have no dedicated migration file. Databases built purely from
-- db/schema.sql + db/migrations/* are missing them, which breaks chats,
-- support tickets, reports, calls and admin privilege checks at runtime.
--
-- This file ports those objects from db/init.sql so every database converges
-- to the same schema. It is fully idempotent (IF NOT EXISTS everywhere) and
-- safe to run on:
--   * a fresh database (creates the objects before later migrations ALTER them)
--   * an existing database that already ran db/init.sql (no-op)
--   * a partially migrated database (fills only the gaps)
--
-- It intentionally does NOT drop, truncate, or rewrite anything.
-- Later migrations (20260514, 20260528, ...) ALTER these tables and rely on
-- them existing — this baseline sorts first (00000000_) for that reason.

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- users: admin privilege columns (referenced by serverUsersPg / serverAdminSession)
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE IF EXISTS users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE IF EXISTS users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';

CREATE INDEX IF NOT EXISTS users_is_admin_idx ON users (is_admin);
CREATE INDEX IF NOT EXISTS users_role_idx ON users (role);

-- ─────────────────────────────────────────────────────────────────────────────
-- support tickets (admin + user support inbox)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  category TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  listing_id TEXT,
  listing_title TEXT
);

CREATE INDEX IF NOT EXISTS support_tickets_updated_at_idx ON support_tickets (updated_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_user_updated_at_idx ON support_tickets (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS support_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets (id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  sender_type TEXT,
  text TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS support_messages_ticket_created_at_idx ON support_messages (ticket_id, created_at ASC);

ALTER TABLE IF EXISTS support_tickets ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'account';
ALTER TABLE IF EXISTS support_tickets ADD COLUMN IF NOT EXISTS contact_name TEXT;
ALTER TABLE IF EXISTS support_tickets ADD COLUMN IF NOT EXISTS contact_email TEXT;
ALTER TABLE IF EXISTS support_tickets ADD COLUMN IF NOT EXISTS contact_phone TEXT;
ALTER TABLE IF EXISTS support_tickets ALTER COLUMN user_id DROP NOT NULL;

-- ─────────────────────────────────────────────────────────────────────────────
-- reports / complaints (admin moderation inbox)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  comment TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  dismissed BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS reports_created_at_idx ON reports (created_at DESC);
CREATE INDEX IF NOT EXISTS reports_target_idx ON reports (target_type, target_id);
CREATE INDEX IF NOT EXISTS reports_dismissed_created_at_idx ON reports (dismissed, created_at DESC);

-- ─────────────────────────────────────────────────────────────────────────────
-- listing chats
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS listing_conversations (
  conversation_id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL,
  listing_title TEXT NOT NULL,
  listing_owner_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  participant_ids TEXT[] NOT NULL,
  last_message_text TEXT NOT NULL DEFAULT '',
  last_message_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

-- Columns owned by later migrations (20260514, 20260528) are also ensured here
-- so databases that skipped those files still converge. All idempotent.
ALTER TABLE IF EXISTS listing_conversations
  ADD COLUMN IF NOT EXISTS deal_status TEXT NOT NULL DEFAULT 'new',
  ADD COLUMN IF NOT EXISTS deal_status_updated_at BIGINT,
  ADD COLUMN IF NOT EXISTS deal_status_updated_by TEXT,
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'internal',
  ADD COLUMN IF NOT EXISTS external_chat_id TEXT;

CREATE INDEX IF NOT EXISTS listing_conversations_buyer_last_message_at_idx
  ON listing_conversations (buyer_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS listing_conversations_owner_last_message_at_idx
  ON listing_conversations (listing_owner_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS listing_conversations_listing_last_message_at_idx
  ON listing_conversations (listing_id, last_message_at DESC);
-- Hot path: /api/chats filters WHERE $1 = ANY(participant_ids) per request.
CREATE INDEX IF NOT EXISTS listing_conversations_participant_ids_gin
  ON listing_conversations USING GIN (participant_ids);
CREATE INDEX IF NOT EXISTS listing_conversations_deal_status_idx
  ON listing_conversations (deal_status);

CREATE TABLE IF NOT EXISTS listing_messages (
  conversation_id TEXT NOT NULL REFERENCES listing_conversations (conversation_id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  listing_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  type TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  file_url TEXT,
  file_name TEXT,
  sender_name TEXT,
  reply_to_message_id TEXT,
  reply_to_text TEXT,
  edited_at TEXT,
  created_at BIGINT NOT NULL,
  read_at BIGINT,
  PRIMARY KEY (conversation_id, message_id)
);

ALTER TABLE IF EXISTS listing_messages
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'internal',
  ADD COLUMN IF NOT EXISTS external_message_id TEXT,
  ADD COLUMN IF NOT EXISTS provider_metadata JSONB;

CREATE INDEX IF NOT EXISTS listing_messages_conversation_created_at_idx
  ON listing_messages (conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS listing_messages_recipient_read_at_idx
  ON listing_messages (recipient_id, read_at);

-- ─────────────────────────────────────────────────────────────────────────────
-- audio calls (call lifecycle + legacy WebRTC signaling columns)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audio_calls (
  call_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  room_token TEXT NOT NULL,
  caller_id TEXT NOT NULL,
  caller_display_name TEXT,
  participant_ids TEXT[] NOT NULL,
  status TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS audio_calls_chat_id_idx ON audio_calls (chat_id);
CREATE INDEX IF NOT EXISTS audio_calls_expires_at_idx ON audio_calls (expires_at);
CREATE INDEX IF NOT EXISTS audio_calls_participant_ids_gin ON audio_calls USING GIN (participant_ids);

-- Columns added by code but not covered by any other migration.
ALTER TABLE IF EXISTS audio_calls ADD COLUMN IF NOT EXISTS offer_json TEXT;
ALTER TABLE IF EXISTS audio_calls ADD COLUMN IF NOT EXISTS answer_json TEXT;
ALTER TABLE IF EXISTS audio_calls ADD COLUMN IF NOT EXISTS ice_from_caller TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE IF EXISTS audio_calls ADD COLUMN IF NOT EXISTS ice_from_callee TEXT[] NOT NULL DEFAULT '{}'::text[];

-- ─────────────────────────────────────────────────────────────────────────────
-- chat message bookkeeping (delete-for-everyone registry)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS chat_message_registry (
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);

CREATE TABLE IF NOT EXISTS chat_message_deletions (
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  deleted_for_everyone BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at BIGINT,
  deleted_by_user_id TEXT,
  deleted_for_user_ids TEXT[],
  PRIMARY KEY (chat_id, message_id)
);

COMMIT;

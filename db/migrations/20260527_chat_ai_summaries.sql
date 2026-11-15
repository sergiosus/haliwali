CREATE TABLE IF NOT EXISTS chat_ai_summaries (
  id BIGSERIAL PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  summary_text TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

-- Databases built from init.sql already have the canonical chat_ai_summaries
-- shape (chat_id + summary_json, no user_id/summary_text). Only create the
-- legacy index when the legacy column actually exists.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'chat_ai_summaries' AND column_name = 'user_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS chat_ai_summaries_conversation_user_created_idx
      ON chat_ai_summaries (conversation_id, user_id, created_at DESC);
  END IF;
END $$;

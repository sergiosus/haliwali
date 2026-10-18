-- Public contact methods chosen per listing.
-- Existing phones stay private: both flags default to false.
-- Apply locally: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261018_listing_public_contact.sql

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS contact_phone_public BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS contact_max_public BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS contact_max_url TEXT NOT NULL DEFAULT '';

-- P2 remediation: hot-path indexes, legacy status normalization, view stats support.
-- Idempotent and additive; safe to run on databases that already have the objects.

-- 1) Legacy 'published' listing status is canonicalized to 'approved' on read
--    (serverListingsMap.asListingStatus) and in public-status SQL lists.
--    Normalize existing rows so all feeds agree.
UPDATE listings SET status = 'approved' WHERE status = 'published';

-- 2) Public feed: bootstrap/category/search queries filter on public statuses
--    and order by created_at DESC on every page load.
CREATE INDEX IF NOT EXISTS listings_public_feed_created_idx
  ON listings (created_at DESC)
  WHERE status IN ('auto', 'approved', 'published');

-- 3) Expired soft-delete cleanup scans lifecycle='deleted' rows by
--    delete_permanently_at; keep that sweep index-only.
CREATE INDEX IF NOT EXISTS listings_deleted_cleanup_idx
  ON listings (delete_permanently_at)
  WHERE listing_lifecycle = 'deleted';

-- 4) Admin catalog reports inbox filters/orders by status + created_at.
CREATE INDEX IF NOT EXISTS catalog_reports_status_created_idx
  ON catalog_reports (status, created_at DESC);

-- 5) Viewer location for per-city view stats (was accepted by the API but
--    never persisted, leaving the "cities" breakdown permanently empty).
ALTER TABLE listing_view_events
  ADD COLUMN IF NOT EXISTS viewer_city TEXT NULL,
  ADD COLUMN IF NOT EXISTS viewer_region TEXT NULL,
  ADD COLUMN IF NOT EXISTS viewer_country TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_listing_view_events_viewer_city
  ON listing_view_events (viewer_city)
  WHERE viewer_city IS NOT NULL;

-- 6) View counter table: replaces per-request COUNT(*) scans over
--    listing_view_events for the aggregate count. Maintained in the same
--    transaction as the dedup insert in serverListingViews.recordListingView.
CREATE TABLE IF NOT EXISTS listing_view_counts (
  listing_id TEXT PRIMARY KEY,
  views_count BIGINT NOT NULL DEFAULT 0
);

INSERT INTO listing_view_counts (listing_id, views_count)
SELECT listing_id, COUNT(*)::bigint
FROM listing_view_events
GROUP BY listing_id
ON CONFLICT (listing_id) DO NOTHING;

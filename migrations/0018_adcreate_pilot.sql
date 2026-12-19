CREATE TABLE IF NOT EXISTS gearswipe_ad_pilot_submissions (
  id TEXT PRIMARY KEY,
  advertiser TEXT NOT NULL,
  title TEXT NOT NULL,
  destination TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('article-inline','loop-insert','template-header')),
  creative_data_url TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','approved','rejected')),
  created_at INTEGER NOT NULL,
  reviewer TEXT,
  reviewed_at INTEGER,
  CHECK ((state = 'submitted' AND reviewer IS NULL AND reviewed_at IS NULL)
    OR (state IN ('approved','rejected') AND reviewer IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS gearswipe_ad_pilot_advertiser ON gearswipe_ad_pilot_submissions(advertiser, created_at DESC);

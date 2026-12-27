-- Match the Suwayri fallback used by the application. Never rewrite saved centers.
ALTER TABLE `map_settings`
  ALTER COLUMN `defaultLat` SET DEFAULT 14.5425,
  ALTER COLUMN `defaultLon` SET DEFAULT 49.1242;

-- Phase 33: Starlink Automated Sync (WebView Session + Enterprise Billing API v2 + Usage/Plan)
-- Stores ONLY encrypted session/API tokens via secret-vault; NEVER stores Starlink passwords or card numbers.

ALTER TABLE `starlink_profiles`
  ADD COLUMN `sync_mode` VARCHAR(24) NOT NULL DEFAULT 'PORTAL_MANUAL' AFTER `portal_session_state`,
  ADD COLUMN `encrypted_session_token` TEXT NULL AFTER `sync_mode`,
  ADD COLUMN `session_expires_at` DATETIME(3) NULL AFTER `encrypted_session_token`,
  ADD COLUMN `enterprise_client_id` VARCHAR(191) NULL AFTER `session_expires_at`,
  ADD COLUMN `monthly_usage_gb` DECIMAL(10, 2) NULL AFTER `enterprise_client_id`,
  ADD COLUMN `service_plan` VARCHAR(120) NULL AFTER `monthly_usage_gb`;

CREATE INDEX `idx_starlink_profiles_sync_mode` ON `starlink_profiles` (`sync_mode`);

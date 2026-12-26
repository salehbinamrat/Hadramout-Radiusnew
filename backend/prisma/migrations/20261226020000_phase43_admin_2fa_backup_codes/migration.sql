-- Phase 43: Admin 2FA Backup Recovery Codes & TOTP Replay Protection
-- Adds hashed one-time recovery codes and last-used TOTP time-step counter to admin_users.

ALTER TABLE `admin_users`
  ADD COLUMN IF NOT EXISTS `two_factor_backup_codes` TEXT NULL,
  ADD COLUMN IF NOT EXISTS `two_factor_last_counter` BIGINT NULL;

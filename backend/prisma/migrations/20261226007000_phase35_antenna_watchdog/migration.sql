-- Phase 35: Smart Antenna Watchdog Auto-Reboot columns (with 24h anti-loop cooldown)
ALTER TABLE `antenna_reboot_schedules`
  ADD COLUMN `watchdog_enabled` BOOLEAN NOT NULL DEFAULT FALSE AFTER `enabled`,
  ADD COLUMN `last_watchdog_reboot_at` DATETIME(3) NULL AFTER `last_reboot_trigger`;

CREATE INDEX `antenna_reboot_schedules_watchdog_enabled_idx`
  ON `antenna_reboot_schedules` (`watchdog_enabled`);

-- Phase 34: Antenna Quick Services & Real Scheduled Reboot Timer
-- Stores per-antenna weekly/custom reboot schedules executed via verified SSH.

CREATE TABLE IF NOT EXISTS `antenna_reboot_schedules` (
  `id` VARCHAR(191) NOT NULL,
  `node_id` VARCHAR(191) NOT NULL,
  `device_os` VARCHAR(24) NOT NULL DEFAULT 'airos',
  `enabled` BOOLEAN NOT NULL DEFAULT false,
  `interval_days` INT NOT NULL DEFAULT 7,
  `preferred_hour` INT NOT NULL DEFAULT 4,
  `next_reboot_at` DATETIME(3) NULL,
  `last_reboot_at` DATETIME(3) NULL,
  `last_reboot_status` VARCHAR(24) NULL,
  `last_reboot_error` VARCHAR(255) NULL,
  `last_reboot_trigger` VARCHAR(24) NULL,
  `reboot_count` INT NOT NULL DEFAULT 0,
  `created_by` VARCHAR(191) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_antenna_reboot_node` (`node_id`),
  INDEX `idx_antenna_reboot_due` (`enabled`, `next_reboot_at`),
  CONSTRAINT `fk_antenna_reboot_node`
    FOREIGN KEY (`node_id`) REFERENCES `antenna_nodes`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

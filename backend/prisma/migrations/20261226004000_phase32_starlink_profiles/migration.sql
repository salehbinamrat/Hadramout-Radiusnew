-- Phase 32: Simple Starlink Account Profiles (Starlink Cash workflow)
-- Never stores Starlink passwords or credit card numbers.

CREATE TABLE IF NOT EXISTS `starlink_profiles` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `phone` VARCHAR(40) NULL,
  `starlink_email` VARCHAR(191) NULL,
  `account_number` VARCHAR(64) NULL,
  `account_holder` VARCHAR(150) NULL,
  `billing_status` VARCHAR(20) NOT NULL DEFAULT 'UNKNOWN',
  `balance_due` DECIMAL(12, 2) NULL,
  `currency` VARCHAR(12) NOT NULL DEFAULT 'USD',
  `currency_symbol` VARCHAR(12) NULL,
  `due_date` DATETIME(3) NULL,
  `last_synced_at` DATETIME(3) NULL,
  `portal_session_state` VARCHAR(24) NOT NULL DEFAULT 'SIGNED_OUT',
  `terminal_id` VARCHAR(191) NULL,
  `notes` TEXT NULL,
  `created_by` VARCHAR(191) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `idx_starlink_profiles_billing_status` (`billing_status`),
  INDEX `idx_starlink_profiles_due_date` (`due_date`),
  INDEX `idx_starlink_profiles_terminal_id` (`terminal_id`),
  INDEX `idx_starlink_profiles_account_number` (`account_number`),
  CONSTRAINT `fk_starlink_profiles_terminal`
    FOREIGN KEY (`terminal_id`) REFERENCES `starlink_terminals`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

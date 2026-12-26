-- Phase 38: Enterprise Backup Engine (Independent Local Schedule, GFS Retention, Critical/Full Scope, Google Drive Resumable Sync)

ALTER TABLE `telegram_backup_settings`
  ADD COLUMN `autoLocalEnabled` BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN `backupScope` VARCHAR(32) NOT NULL DEFAULT 'full',
  ADD COLUMN `keepWeekly` INT NOT NULL DEFAULT 4,
  ADD COLUMN `keepMonthly` INT NOT NULL DEFAULT 3,
  ADD COLUMN `telegramApiBase` VARCHAR(255) NULL,
  ADD COLUMN `gdriveEnabled` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `gdriveFolderId` VARCHAR(255) NULL,
  ADD COLUMN `gdriveServiceAccountEnc` TEXT NULL,
  ADD COLUMN `gdriveKeepLastN` INT NOT NULL DEFAULT 14;

ALTER TABLE `backup_history`
  ADD COLUMN `scope` VARCHAR(32) NOT NULL DEFAULT 'full',
  ADD COLUMN `gdriveFileId` VARCHAR(255) NULL,
  ADD COLUMN `sha256` VARCHAR(128) NULL;

CREATE INDEX `voucher_templates_router_default_idx` ON `voucher_templates`(`router_id`, `isDefault`);

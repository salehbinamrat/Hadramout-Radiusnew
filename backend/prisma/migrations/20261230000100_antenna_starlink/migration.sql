-- Old profile numbers have not been verified. Keep them unbound until confirmation.
CREATE TABLE starlink_accounts (
 id VARCHAR(191) NOT NULL PRIMARY KEY,
 tenant CHAR(64) NOT NULL,
 number VARCHAR(64) NULL,
 UNIQUE KEY starlink_accounts_tenant_number_key (tenant,number)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE starlink_browsers (
 id VARCHAR(191) NOT NULL PRIMARY KEY,
 accountId VARCHAR(191) NOT NULL,
 operatorId VARCHAR(191) NOT NULL,
 installation CHAR(64) NOT NULL,
 state VARCHAR(24) NOT NULL DEFAULT 'SIGNED_OUT',
 verifiedAt DATETIME(3) NULL,
 updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_starlink_browser (accountId,operatorId,installation),
 CONSTRAINT starlink_browsers_accountId_fkey FOREIGN KEY (accountId) REFERENCES starlink_accounts(id) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE starlink_profiles
 ADD accountId VARCHAR(191) NULL,
 ADD region VARCHAR(100) NULL,
 ADD tenant CHAR(64) NULL,
 ADD kit VARCHAR(64) NULL,
 ADD UNIQUE KEY starlink_profiles_tenant_kit_key (tenant,kit),
 ADD serviceLine VARCHAR(100) NULL,
 ADD subscription VARCHAR(100) NULL,
 ADD invoices JSON NULL,
 ADD source VARCHAR(24) NULL,
 ADD archivedAt DATETIME(3) NULL,
 ADD syncLease DATETIME(3) NULL,
 ADD syncFailed BOOLEAN NOT NULL DEFAULT FALSE,
 ADD CONSTRAINT starlink_profiles_accountId_fkey FOREIGN KEY (accountId) REFERENCES starlink_accounts(id) ON DELETE SET NULL ON UPDATE CASCADE;

-- Historical counters included commands without proof of a new boot.
ALTER TABLE antenna_reboot_schedules
 ADD `rule` JSON NULL,
 ADD attemptAt DATETIME(3) NULL,
 ADD sentAt DATETIME(3) NULL,
 ADD priorUptime DOUBLE NULL,
 ADD confirmedAt DATETIME(3) NULL,
 ADD confirmedCount INT NOT NULL DEFAULT 0,
 ADD INDEX idx_reboot_pending (last_reboot_status,attemptAt);

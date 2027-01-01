-- Historical manual/profile amounts are never promoted to provider balances.
ALTER TABLE starlink_accounts
 ADD balances JSON NULL, ADD verifiedAt DATETIME(3) NULL,
 ADD attemptedAt DATETIME(3) NULL, ADD failure VARCHAR(24) NULL;

CREATE TABLE starlink_bills (
 id VARCHAR(191) NOT NULL PRIMARY KEY,
 accountId VARCHAR(191) NOT NULL,
 reference VARCHAR(110) NOT NULL,
 `current` JSON NOT NULL,
 origin VARCHAR(24) NOT NULL,
 review BOOLEAN NOT NULL DEFAULT FALSE,
 updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY starlink_bills_accountId_reference_key (accountId, reference),
 CONSTRAINT starlink_bills_accountId_fkey FOREIGN KEY (accountId) REFERENCES starlink_accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE starlink_bill_events (
 id VARCHAR(191) NOT NULL PRIMARY KEY,
 billId VARCHAR(191) NOT NULL,
 kind VARCHAR(24) NOT NULL,
 actor VARCHAR(191) NOT NULL,
 data JSON NOT NULL,
 createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 INDEX starlink_bill_events_billId_createdAt_idx (billId,createdAt),
 CONSTRAINT starlink_bill_events_billId_fkey FOREIGN KEY (billId) REFERENCES starlink_bills(id) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE starlink_tasks (
 id VARCHAR(191) NOT NULL PRIMARY KEY,
 tenant CHAR(64) NOT NULL,
 operatorId VARCHAR(191) NOT NULL,
 batch CHAR(36) NOT NULL,
 accountId VARCHAR(191) NOT NULL,
 profileId VARCHAR(191) NOT NULL,
 version DATETIME(3) NOT NULL,
 state VARCHAR(24) NOT NULL,
 createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updatedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY starlink_tasks_batch_accountId_key (batch,accountId),
 INDEX starlink_tasks_tenant_operatorId_state_idx (tenant,operatorId,state)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Retain one review item per pre-migration snapshot, including duplicates and missing references.
INSERT INTO starlink_bills (id, accountId, reference, `current`, origin, review, updatedAt)
 SELECT UUID(), p.accountId, CONCAT('legacy:',SHA2(p.id,256)), JSON_OBJECT('invoices',JSON_EXTRACT(p.invoices,'$'),'asOf',p.last_synced_at),
 'LEGACY', TRUE, p.updated_at
 FROM starlink_profiles p JOIN starlink_accounts a ON a.id=p.accountId AND a.tenant=p.tenant
 WHERE p.invoices IS NOT NULL;


CREATE TABLE starlink_assignments (
 id VARCHAR(191) NOT NULL PRIMARY KEY,
 billId VARCHAR(191) NOT NULL,
 revision DATETIME(3) NOT NULL,
 employee VARCHAR(191) NOT NULL,
 grantedBy VARCHAR(191) NOT NULL,
 expiresAt DATETIME(3) NOT NULL,
 revokedAt DATETIME(3) NULL,
 INDEX starlink_assignments_employee_expiresAt_idx (employee,expiresAt),
 CONSTRAINT starlink_assignments_billId_fkey FOREIGN KEY (billId) REFERENCES starlink_bills(id) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE starlink_attachments (
 id VARCHAR(191) NOT NULL PRIMARY KEY,
 billId VARCHAR(191) NOT NULL,
 fingerprint CHAR(64) NOT NULL,
 document LONGTEXT NOT NULL,
 UNIQUE KEY starlink_attachments_billId_fingerprint_key (billId,fingerprint),
 CONSTRAINT starlink_attachments_billId_fkey FOREIGN KEY (billId) REFERENCES starlink_bills(id) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

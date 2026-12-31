-- No backfill of ownership, global grants, accounting receipts or balances.
CREATE TABLE radius_networks (
 id VARCHAR(191) NOT NULL PRIMARY KEY,
 ownerId VARCHAR(191) NOT NULL,
 name VARCHAR(191) NOT NULL,
 createdBy VARCHAR(191) NOT NULL,
 createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 INDEX radius_network_owner (ownerId)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE radius_members (
 routerId VARCHAR(191) NOT NULL PRIMARY KEY,
 networkId VARCHAR(191) NOT NULL,
 assignedBy VARCHAR(191) NOT NULL,
 assignedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 INDEX radius_network_members (networkId),
 CONSTRAINT radius_members_networkId_fkey FOREIGN KEY(networkId) REFERENCES radius_networks(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT radius_members_routerId_fkey FOREIGN KEY(routerId) REFERENCES nas(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE voucher_usage_scopes (
 batchCode VARCHAR(191) NOT NULL PRIMARY KEY,
 kind VARCHAR(20) NOT NULL,
 ownerId VARCHAR(191) NULL,
 issuedBy VARCHAR(191) NOT NULL,
 primaryRouter VARCHAR(191) NULL,
 label TEXT NOT NULL,
 snapshot JSON NOT NULL,
 digest CHAR(64) NOT NULL,
 approvedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE voucher_usage_bindings (
 voucherId VARCHAR(191) NOT NULL PRIMARY KEY,
 batchCode VARCHAR(191) NOT NULL,
 INDEX usage_scope_bindings (batchCode),
 CONSTRAINT voucher_usage_bindings_batchCode_fkey FOREIGN KEY(batchCode) REFERENCES voucher_usage_scopes(batchCode) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT voucher_usage_bindings_voucherId_fkey FOREIGN KEY(voucherId) REFERENCES hotspot_vouchers(id) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- No dangling primary can silently become global after router deletion.
ALTER TABLE hotspot_vouchers DROP FOREIGN KEY hotspot_vouchers_routerId_fkey,
 ADD CONSTRAINT voucher_primary_nas FOREIGN KEY (routerId) REFERENCES nas(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX radius_receipts ON radacct(nasipaddress,receivedAt);
-- Run after the cumulative counter and receipt triggers. Only forward progress
-- in a still-open accounting identity refreshes display evidence.
CREATE TRIGGER hadramout_receipt_progress BEFORE UPDATE ON radacct FOR EACH ROW
FOLLOWS hadramout_radacct_received_update
SET NEW.receivedAt = IF(OLD.acctstoptime IS NULL AND NEW.acctstoptime IS NULL
  AND NEW.acctuniqueid = OLD.acctuniqueid AND NEW.nasipaddress = OLD.nasipaddress
  AND NEW.acctsessionid = OLD.acctsessionid AND BINARY NEW.username = BINARY OLD.username
  AND (COALESCE(NEW.acctsessiontime,0)>COALESCE(OLD.acctsessiontime,0)
    OR COALESCE(NEW.acctinputoctets,0)>COALESCE(OLD.acctinputoctets,0)
    OR COALESCE(NEW.acctoutputoctets,0)>COALESCE(OLD.acctoutputoctets,0)),
  UTC_TIMESTAMP(3), OLD.receivedAt);
-- Changes invalidate evidence. Do not turn administrative edits into a link.
CREATE TRIGGER hadramout_nas_epoch AFTER UPDATE ON nas FOR EACH ROW
INSERT INTO session_observations(router_id,kind,read_at)
 SELECT NEW.id,'epoch',UTC_TIMESTAMP(3) FROM DUAL WHERE NOT
 (NEW.isActive=OLD.isActive AND NEW.authMode=OLD.authMode AND NEW.nasname=OLD.nasname
 AND NEW.ipAddress=OLD.ipAddress AND NEW.port=OLD.port AND BINARY NEW.secret=BINARY OLD.secret
 AND NEW.vpnClientId <=> OLD.vpnClientId)
 ON DUPLICATE KEY UPDATE read_at=VALUES(read_at);
CREATE TRIGGER hadramout_path_epoch AFTER UPDATE ON router_connections FOR EACH ROW
INSERT INTO session_observations(router_id,kind,read_at)
 SELECT NEW.routerId,'epoch',UTC_TIMESTAMP(3) FROM DUAL WHERE NOT
 (NEW.source=OLD.source AND NEW.serverIp=OLD.serverIp AND NEW.backupIp <=> OLD.backupIp
 AND NEW.service=OLD.service AND NEW.accountingPort=OLD.accountingPort)
 ON DUPLICATE KEY UPDATE read_at=VALUES(read_at);

CREATE TRIGGER hadramout_accounting_insert AFTER INSERT ON radacct FOR EACH ROW
INSERT INTO session_observations (router_id,kind,read_at)
 SELECT MIN(n.id),IF(NEW.acctstoptime IS NOT NULL,'acct-stop','acct-insert'),UTC_TIMESTAMP(3)
 FROM nas n LEFT JOIN router_connections c ON n.id=c.routerId
 WHERE (n.nasname=NEW.nasipaddress OR (c.routerId IS NULL AND n.ipAddress=NEW.nasipaddress))
 AND NEW.acctsessionid NOT LIKE 'mt-sync-%' AND NEW.acctsessionid NOT LIKE 'hs-sync-%'
 AND (NEW.receivedAt IS NOT NULL OR NEW.acctstoptime IS NOT NULL)
 HAVING COUNT(*)=1 AND MIN(n.isActive)=1 AND MIN(n.authMode)='radius'
 ON DUPLICATE KEY UPDATE read_at=GREATEST(read_at,VALUES(read_at));

CREATE TRIGGER hadramout_accounting_update AFTER UPDATE ON radacct FOR EACH ROW
INSERT INTO session_observations (router_id,kind,read_at)
 SELECT MIN(n.id),IF(NEW.acctstoptime IS NOT NULL,'acct-stop','acct-update'),UTC_TIMESTAMP(3)
 FROM nas n LEFT JOIN router_connections c ON n.id=c.routerId
 WHERE (n.nasname=NEW.nasipaddress OR (c.routerId IS NULL AND n.ipAddress=NEW.nasipaddress))
 AND NEW.acctsessionid NOT LIKE 'mt-sync-%' AND NEW.acctsessionid NOT LIKE 'hs-sync-%'
 AND (NEW.receivedAt > COALESCE(OLD.receivedAt,'1970-01-01') OR
 (OLD.acctstoptime IS NULL AND NEW.acctstoptime IS NOT NULL AND NEW.acctterminatecause NOT IN ('Stale-Session-Cleanup','Session-Timeout-Cron')))
 HAVING COUNT(*)=1 AND MIN(n.isActive)=1 AND MIN(n.authMode)='radius'
 ON DUPLICATE KEY UPDATE read_at=GREATEST(read_at,VALUES(read_at));

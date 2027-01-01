-- Preserve the original principal and pin the verified adoption, never infer
-- tenant identity from an administrator ID or rewrite an issued scope.
CREATE TABLE IF NOT EXISTS radius_adoptions (
 networkId VARCHAR(191) NOT NULL PRIMARY KEY,
 legacyOwner VARCHAR(191) NOT NULL,
 organizationId VARCHAR(191) NOT NULL,
 eventId VARCHAR(191) NOT NULL UNIQUE,
 adoptedAt DATETIME(3) NOT NULL,
 CONSTRAINT adoption_network FOREIGN KEY(networkId) REFERENCES radius_networks(id) ON DELETE RESTRICT,
 CONSTRAINT adoption_organization FOREIGN KEY(organizationId) REFERENCES management_organizations(id) ON DELETE RESTRICT,
 CONSTRAINT adoption_event FOREIGN KEY(eventId) REFERENCES management_events(id) ON DELETE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
INSERT INTO radius_adoptions(networkId, legacyOwner, organizationId, eventId, adoptedAt)
 SELECT w.id,w.ownerId,w.organizationId,MIN(e.id),MIN(e.createdAt)
 FROM radius_networks w JOIN management_events e ON e.action='NETWORK_ADOPT' AND e.resource=w.id
 LEFT JOIN radius_adoptions prior ON prior.networkId=w.id
 WHERE w.organizationId IS NOT NULL AND w.organizationId<>w.ownerId AND prior.networkId IS NULL
 GROUP BY w.id,w.ownerId,w.organizationId
 HAVING COUNT(*)=1 AND MIN(e.organizationId)=w.organizationId
   AND MIN(JSON_UNQUOTE(JSON_EXTRACT(e.evidence,'$.legacyOwner')))=w.ownerId;

CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW voucher_nas_access AS
SELECT v.id AS voucherId, n.id AS routerId
FROM hotspot_vouchers v JOIN nas n ON n.isActive=1 AND n.authMode='radius'
LEFT JOIN router_connections c ON c.routerId=n.id
LEFT JOIN voucher_radius_grants g ON g.voucher_id=v.id AND g.owner_id=v.routerId AND g.router_id=n.id
LEFT JOIN voucher_usage_bindings b ON b.voucherId=v.id
LEFT JOIN voucher_usage_scopes s ON s.batchCode=b.batchCode
LEFT JOIN radius_members m ON m.routerId=n.id
LEFT JOIN radius_networks w ON w.id=m.networkId
LEFT JOIN radius_adoptions proof ON proof.networkId=w.id AND proof.organizationId=w.organizationId AND proof.legacyOwner=w.ownerId
WHERE (c.service IS NULL OR c.service IN ('hotspot','both')) AND
 ((v.routerId IS NULL AND s.kind='system' AND s.primaryRouter IS NULL)
  OR (v.routerId IS NOT NULL AND (v.routerId=n.id OR g.router_id=n.id)
      AND (b.voucherId IS NULL OR
        (s.kind IN ('routers','networks','owner') AND s.primaryRouter=v.routerId AND
          ((s.ownerId IS NULL AND n.id=v.routerId AND m.networkId IS NULL) OR
            (((s.ownerId=w.ownerId AND (w.organizationId IS NULL OR w.organizationId=w.ownerId
                 OR (proof.networkId IS NOT NULL AND s.approvedAt<=proof.adoptedAt))) OR
              (s.ownerId=w.organizationId AND proof.networkId IS NOT NULL AND s.approvedAt>=proof.adoptedAt))
            AND JSON_CONTAINS(s.snapshot,JSON_OBJECT('id',n.id,'networkId',m.networkId))))))));

-- Never look up a present-day customer assignment to backfill a historical
-- area. Unknown rows remain outside all area-constrained reports.
ALTER TABLE management_origins ADD COLUMN IF NOT EXISTS areaId VARCHAR(191),
 ADD COLUMN IF NOT EXISTS installerId VARCHAR(191),
 ADD INDEX IF NOT EXISTS origin_site (kind,routerId,recordId);
CREATE OR REPLACE TRIGGER capture_invoice_area AFTER INSERT ON invoices
FOR EACH ROW FOLLOWS management_invoice_origin
 UPDATE management_origins o JOIN pppoe_users u ON u.id=NEW.userId
 SET o.areaId=u.areaId,o.installerId=u.installer_id WHERE o.kind='invoice' AND o.recordId=NEW.id;
CREATE OR REPLACE TRIGGER capture_receipt_area AFTER INSERT ON payments
FOR EACH ROW FOLLOWS management_payment_origin
 UPDATE management_origins o JOIN invoices i ON i.id=NEW.invoiceId JOIN pppoe_users u ON u.id=i.userId
 SET o.areaId=u.areaId,o.installerId=u.installer_id WHERE o.kind='receipt' AND o.recordId=NEW.id;
CREATE OR REPLACE TRIGGER capture_settlement_area AFTER UPDATE ON payments
FOR EACH ROW FOLLOWS management_completed_origin
 UPDATE management_origins o JOIN invoices i ON i.id=NEW.invoiceId JOIN pppoe_users u ON u.id=i.userId
 SET o.areaId=u.areaId,o.installerId=u.installer_id WHERE o.kind='receipt' AND o.recordId=NEW.id
 AND OLD.status NOT IN ('completed','paid','success') AND NEW.status IN ('completed','paid','success')
 AND o.areaId IS NULL AND o.routerId=u.routerId;

-- A pending or reversed payment is still a financial record. It is not a
-- receipt. Keep its creation context distinct from a later settlement.
CREATE OR REPLACE TRIGGER capture_payment_origin AFTER INSERT ON payments
FOR EACH ROW FOLLOWS capture_receipt_area
 INSERT INTO management_origins(kind,recordId,organizationId,networkId,routerId,areaId,installerId)
 SELECT 'payment',NEW.id,n.organizationId,n.id,u.routerId,u.areaId,u.installer_id
 FROM invoices i LEFT JOIN pppoe_users u ON u.id=i.userId
 LEFT JOIN radius_members r ON r.routerId=u.routerId LEFT JOIN radius_networks n ON n.id=r.networkId
 WHERE i.id=NEW.invoiceId AND NEW.status NOT IN ('completed','paid','success');

-- Verified observation policy, not a router provisioning instruction. A
-- changed NAS identity automatically invalidates its old calibration.
CREATE TABLE IF NOT EXISTS radius_service_intervals (
 routerId VARCHAR(191) NOT NULL,
 service ENUM('hotspot','pppoe') NOT NULL,
 seconds INT UNSIGNED NOT NULL CHECK (seconds BETWEEN 60 AND 86400),
 missed SMALLINT UNSIGNED NOT NULL DEFAULT 3 CHECK (missed BETWEEN 2 AND 10),
 margin SMALLINT UNSIGNED NOT NULL DEFAULT 0 CHECK (margin<=300),
 verifiedAt DATETIME(3) NOT NULL,
 actorId VARCHAR(191) NOT NULL,
 PRIMARY KEY(routerId,service),
 CONSTRAINT interval_nas FOREIGN KEY(routerId) REFERENCES nas(id) ON DELETE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE OR REPLACE ALGORITHM=MERGE SQL SECURITY INVOKER VIEW radius_windows AS
 SELECT p.routerId,p.service,p.seconds,p.margin,p.missed,p.verifiedAt,
   p.seconds*p.missed+p.margin AS windowSeconds
 FROM radius_service_intervals p
 LEFT JOIN session_observations e ON e.router_id=p.routerId AND e.kind='epoch'
 WHERE (e.read_at IS NULL OR p.verifiedAt>e.read_at) AND p.verifiedAt<=UTC_TIMESTAMP(3);

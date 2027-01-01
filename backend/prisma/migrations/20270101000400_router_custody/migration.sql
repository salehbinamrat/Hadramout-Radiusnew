-- Carry a pre-existing destination through a recorded change of custody.
-- No backfill, no replicated cards, no rewrite of already issued scopes.
-- The primary or explicit secondary grant and active service still have to match.
CREATE TABLE IF NOT EXISTS voucher_transfer_rights (
  voucherId VARCHAR(191) NOT NULL,
  routerId VARCHAR(191) NOT NULL,
  batchCode VARCHAR(191) NOT NULL,
  scopeDigest CHAR(64) NOT NULL,
  networkId VARCHAR(191) NOT NULL,
  organizationId VARCHAR(191) NOT NULL,
  eventId VARCHAR(191) NOT NULL,
  PRIMARY KEY(voucherId,routerId),
  INDEX transfer_router(routerId),
  CONSTRAINT transfer_binding FOREIGN KEY(voucherId) REFERENCES voucher_usage_bindings(voucherId) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT transfer_member FOREIGN KEY(routerId) REFERENCES radius_members(routerId) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT transfer_event FOREIGN KEY(eventId) REFERENCES management_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
LEFT JOIN voucher_transfer_rights t ON t.voucherId=v.id AND t.routerId=n.id
 AND t.batchCode=s.batchCode AND t.scopeDigest=s.digest AND t.networkId=m.networkId
 AND t.organizationId=w.organizationId
WHERE (c.service IS NULL OR c.service IN ('hotspot','both')) AND
 ((v.routerId IS NULL AND s.kind='system' AND s.primaryRouter IS NULL)
  OR (v.routerId IS NOT NULL AND (v.routerId=n.id OR g.router_id=n.id)
      AND (b.voucherId IS NULL OR
        (s.kind IN ('routers','networks','owner') AND s.primaryRouter=v.routerId AND
          (t.voucherId IS NOT NULL OR (s.ownerId IS NULL AND n.id=v.routerId AND m.networkId IS NULL) OR
            (((s.ownerId=w.ownerId AND (w.organizationId IS NULL OR w.organizationId=w.ownerId
                 OR (proof.networkId IS NOT NULL AND s.approvedAt<=proof.adoptedAt))) OR
              (s.ownerId=w.organizationId AND proof.networkId IS NOT NULL AND s.approvedAt>=proof.adoptedAt))
            AND JSON_CONTAINS(s.snapshot,JSON_OBJECT('id',n.id,'networkId',m.networkId))))))));

-- Audit only. Run on a disposable schema-46 copy before migration.
START TRANSACTION READ ONLY;
SELECT classification,COUNT(*) networks FROM (
  SELECT n.id,CASE
    WHEN n.organizationId IS NULL THEN 'UNASSIGNED'
    WHEN n.ownerId=n.organizationId THEN 'NATIVE'
    WHEN COUNT(e.id)=1 AND MIN(e.organizationId)=n.organizationId
      AND MIN(JSON_UNQUOTE(JSON_EXTRACT(e.evidence,'$.legacyOwner')))=n.ownerId THEN 'ADOPTION'
    ELSE 'REVIEW' END classification
  FROM radius_networks n LEFT JOIN management_events e ON e.action='NETWORK_ADOPT' AND e.resource=n.id
  GROUP BY n.id,n.organizationId,n.ownerId
) x GROUP BY classification;
SELECT COUNT(DISTINCT b.voucherId) AS vouchersOnConflictingNetworks,
 COUNT(DISTINCT s.batchCode) AS batchesToCompare
FROM radius_networks n JOIN radius_members m ON m.networkId=n.id
JOIN voucher_usage_scopes s ON JSON_CONTAINS(s.snapshot,JSON_OBJECT('networkId',n.id,'id',m.routerId))
JOIN voucher_usage_bindings b ON b.batchCode=s.batchCode
WHERE n.organizationId IS NOT NULL AND n.organizationId<>n.ownerId;
SELECT s.kind,COUNT(*) stock,COUNT(v.soldAt) sold,COUNT(v.firstLoginAt) activated
 FROM hotspot_vouchers v LEFT JOIN voucher_usage_bindings b ON b.voucherId=v.id
 LEFT JOIN voucher_usage_scopes s ON s.batchCode=b.batchCode GROUP BY s.kind;
SELECT COUNT(*) rowsInLedger,COUNT(*)-COUNT(acctstoptime) unclosed,SUM(acctinputoctets) upstream,
 SUM(acctoutputoctets) downstream,SUM(acctsessiontime) secondsRecorded FROM radacct;
SELECT COUNT(*) unassignedReceipts, SUM(p.amount) externalAmountYER FROM payments p JOIN invoices i ON i.id=p.invoiceId
 LEFT JOIN management_origins o ON o.kind='receipt' AND o.recordId=p.id
 WHERE (o.organizationId IS NULL OR o.routerId IS NULL OR o.networkId IS NULL)
 AND p.status IN ('completed','paid','success') AND p.method NOT IN ('wallet','balance','discount','collector_discount')
 AND (i.paymentMethod IS NULL OR i.paymentMethod NOT IN ('wallet','balance','discount','collector_discount'));
COMMIT;

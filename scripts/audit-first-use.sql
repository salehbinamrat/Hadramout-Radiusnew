-- Schema 50. Read only, aggregate counts. Candidates are NOT evidence of
-- misbilling. Resolve the original approvals and archive before any review.
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
SELECT review, COUNT(*) AS cards, SUM(firstLoginAt IS NOT NULL) AS activated,
       SUM(hasIncome) AS with_income
FROM (
  SELECT v.firstLoginAt,
    EXISTS(SELECT 1 FROM transactions t WHERE t.reference=CONCAT('VOUCHER-',v.code) AND t.type='INCOME') AS hasIncome,
    CASE
      WHEN v.routerId IS NULL AND (s.kind IS NULL OR s.kind<>'system') THEN 'NO_PRIMARY_OR_SYSTEM'
      WHEN v.firstLoginAt<v.createdAt THEN 'ACTIVATED_BEFORE_ISSUE'
      WHEN s.approvedAt>v.firstLoginAt THEN 'APPROVED_LATER'
      WHEN EXISTS(SELECT 1 FROM pppoe_users p WHERE p.username=v.code) THEN 'AMBIGUOUS_IDENTITY'
      WHEN EXISTS(SELECT 1 FROM radacct a WHERE a.username=v.code AND a.acctstoptime IS NULL AND
        (a.acctstarttime<v.createdAt OR BINARY a.username<>BINARY v.code OR NOT EXISTS(
          SELECT 1 FROM voucher_nas_access av JOIN nas n ON n.id=av.routerId
          LEFT JOIN router_connections c ON c.routerId=n.id
          WHERE av.voucherId=v.id AND (a.nasipaddress=n.nasname OR (c.routerId IS NULL AND a.nasipaddress=n.ipAddress))
        ))) THEN 'REVIEW_OPEN_SESSION'
      ELSE 'NO_FLAG_NOT_VERIFIED' END AS review
  FROM hotspot_vouchers v LEFT JOIN voucher_usage_bindings b ON b.voucherId=v.id
  LEFT JOIN voucher_usage_scopes s ON s.batchCode=b.batchCode
) AS candidates GROUP BY review;
COMMIT;

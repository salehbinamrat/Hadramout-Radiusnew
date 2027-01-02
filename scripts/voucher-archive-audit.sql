-- DRY_RUN. Run through mariadb with a SELECT-only account on a restored snapshot.
-- Output is aggregate only. Never infer a commercial owner or issue a credit.
START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
WITH evidence AS (
 SELECT v.id, v.status, v.retired_at,
   EXISTS(SELECT 1 FROM radacct_archive a WHERE a.username=v.code) AS detail,
   EXISTS(SELECT 1 FROM radacct_usage_archive s WHERE s.username=v.code) AS summary_present,
   EXISTS(SELECT 1 FROM radacct l WHERE l.username=v.code) AS live_history,
   EXISTS(SELECT 1 FROM radacct_archive a JOIN radacct l ON l.acctuniqueid=a.acctuniqueid WHERE a.username=v.code) AS overlap_found,
   EXISTS(SELECT 1 FROM radacct_usage_archive s WHERE s.username=v.code AND
     (s.archived_total_bytes<>s.archived_input_bytes+s.archived_output_bytes OR s.archived_sessions_count=0 OR s.last_archived_radacct_id=0)) AS unbound_total,
   EXISTS(SELECT 1 FROM pppoe_users p WHERE p.username=v.code) AS collision_found,
   (v.soldAt IS NOT NULL OR v.settledAt IS NOT NULL OR v.orderId IS NOT NULL OR
    EXISTS(SELECT 1 FROM agent_sales a WHERE a.voucherCode=v.code)) AS sale,
   (v.agentPrintedAt IS NOT NULL OR EXISTS(SELECT 1 FROM voucher_protection p WHERE p.voucher_id=v.id AND p.kind='OUTPUT')) AS printed,
   EXISTS(SELECT 1 FROM transactions t WHERE t.reference=CONCAT('VOUCHER-',v.code)
     OR t.reference=CONCAT('COMMISSION-',v.code) OR t.reference=v.id OR t.reference=v.code) AS ledger,
   (s.ownerId IS NULL AND n.organizationId IS NULL AND n.ownerId IS NULL) AS missing_origin,
   (s.ownerId IS NOT NULL AND n.organizationId IS NOT NULL AND n.organizationId<>s.ownerId) AS owner_review,
   (s.primaryRouter IS NOT NULL AND NOT (v.routerId <=> s.primaryRouter)) AS moved,
   (v.retired_at IS NULL) <> (r.voucher_id IS NULL) AS removal_mismatch
 FROM hotspot_vouchers v LEFT JOIN voucher_usage_bindings b ON b.voucherId=v.id
 LEFT JOIN voucher_usage_scopes s ON s.batchCode=b.batchCode
 LEFT JOIN radius_members m ON m.routerId=v.routerId
 LEFT JOIN radius_networks n ON n.id=m.networkId
 LEFT JOIN voucher_retirements r ON r.voucher_id=v.id
), checks AS (
 SELECT *, (detail AND NOT summary_present) OR unbound_total OR overlap_found OR collision_found
   OR (status='WAITING' AND (detail OR live_history OR summary_present OR sale OR printed))
   OR (ledger AND NOT sale) OR missing_origin OR owner_review OR moved OR removal_mismatch AS review
 FROM evidence
)
SELECT 'DRY_RUN' AS mode,COUNT(*) AS examined,COUNT(IF(NOT review,1,NULL)) AS matched,
 COUNT(IF(review,1,NULL)) AS human_review,0 AS automatic_repairs,
 SUM(detail AND NOT summary_present) AS detail_without_total,SUM(unbound_total) AS unbound_total,
 SUM(overlap_found) AS mirrored,SUM(collision_found) AS ppp_conflict,
 SUM(status='WAITING' AND (detail OR summary_present OR live_history)) AS waiting_with_usage,
 SUM(status='WAITING' AND sale) AS waiting_sold,SUM(status='WAITING' AND printed) AS waiting_printed,
 SUM(ledger AND NOT sale) AS ledger_review,SUM(missing_origin) AS missing_origin,
 SUM(owner_review) AS owner_review,SUM(moved) AS transfer_review,SUM(removal_mismatch) AS removal_mismatch
FROM checks;
SELECT 'current' AS source_table,COUNT(*) AS sessions,
 COUNT(IF(acctinputoctets IS NULL OR acctoutputoctets IS NULL OR acctsessiontime IS NULL,1,NULL)) AS incomplete,
 COUNT(IF(acctinputoctets<0 OR acctoutputoctets<0 OR acctstoptime<acctstarttime,1,NULL)) AS invalid
 FROM radacct
UNION ALL SELECT 'detail',COUNT(*),
 COUNT(IF(acctinputoctets IS NULL OR acctoutputoctets IS NULL OR acctsessiontime IS NULL,1,NULL)),
 COUNT(IF(acctinputoctets<0 OR acctoutputoctets<0 OR acctstoptime<acctstarttime OR acctstoptime IS NULL,1,NULL))
 FROM radacct_archive;
SELECT COUNT(*) AS unmatched_summaries FROM radacct_usage_archive s
 WHERE NOT EXISTS(SELECT 1 FROM hotspot_vouchers v WHERE v.code=s.username);
ROLLBACK;

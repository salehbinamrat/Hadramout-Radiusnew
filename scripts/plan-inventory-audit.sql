-- Schema 49+ read only. One repeatable snapshot, aggregate counts only.
-- No code, credential, customer identifier, design bytes or account name.
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY;
SELECT 'profiles',COUNT(*),
       'assigned',COUNT(m.resourceId),
       'unassigned_review',COUNT(*)-COUNT(m.resourceId)
FROM hotspot_profiles p LEFT JOIN management_resources m ON m.kind='profile' AND m.resourceId=p.id;
SELECT 'legacy_multiple_routers_review',COUNT(*) FROM (
  SELECT profileId FROM hotspot_vouchers GROUP BY profileId HAVING COUNT(DISTINCT routerId)>1
) AS shared;
SELECT 'cards',COUNT(*),'retired',COUNT(retired_at),'activated',COUNT(firstLoginAt),
       'expiry',COUNT(expiresAt),'paused',COUNT(pausedAt),'frozen',COALESCE(SUM(pauseFreeze=1),0),
       'complete_prices',COALESCE(SUM(snapshot_selling_price IS NOT NULL AND snapshot_cost_price IS NOT NULL AND snapshot_reseller_fee IS NOT NULL),0),
       'snapshot_value',SUM(snapshot_selling_price),'commission_terms',SUM(snapshot_reseller_fee)
FROM hotspot_vouchers;
SELECT 'historical_price_differs_review',COUNT(*) FROM hotspot_vouchers v
JOIN hotspot_profiles p ON p.id=v.profileId
WHERE v.snapshot_selling_price<>p.sellingPrice OR v.snapshot_cost_price<>p.costPrice OR v.snapshot_reseller_fee<>p.resellerFee;
SELECT 'scope_review',COUNT(*) FROM hotspot_vouchers v JOIN management_resources m
ON m.kind='profile' AND m.resourceId=v.profileId
WHERE m.routerId IS NOT NULL AND NOT(m.routerId <=> v.routerId);
SELECT 'orders',COUNT(*),'order_amount',SUM(totalAmount) FROM voucher_orders;
SELECT 'designs',COUNT(*) FROM voucher_print_designs;
SELECT 'batches',COUNT(*),'prepared',SUM(printCount),'pinned',COUNT(printDesignId),
 'invalid_snapshot_review',COALESCE(SUM(NOT JSON_VALID(profile_snapshot)),0) FROM voucher_issue_batches;
SELECT 'templates',COUNT(*),'legacy_html',COUNT(*)-COUNT(visualConfig),
 'incomplete_sheet_review',COALESCE(SUM(COALESCE(JSON_CONTAINS_PATH(visualConfig,'all',
 '$.a4.columns','$.a4.rows','$.a4.marginMm','$.a4.gapMm'),0)=0),0),
 'fill',COALESCE(SUM(JSON_UNQUOTE(JSON_EXTRACT(visualConfig,'$.fit'))='fill'),0) FROM voucher_templates;
SELECT 'access',COUNT(*) FROM voucher_nas_access;
SELECT 'ledger_rows',COUNT(*) FROM transactions;
SELECT 'current',COUNT(*),SUM(acctinputoctets),SUM(acctoutputoctets),SUM(acctsessiontime) FROM radacct;
SELECT 'details_only_count',COUNT(*) FROM radacct_archive;
SELECT 'summaries_only_count',COUNT(*) FROM radacct_usage_archive;
COMMIT;

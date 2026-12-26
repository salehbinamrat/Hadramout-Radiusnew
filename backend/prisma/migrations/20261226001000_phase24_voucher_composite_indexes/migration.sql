-- Phase 24: Composite indexes for high-volume voucher aggregation & Aden creation-day filtering
-- Eliminates full-table (ALL) scans on 10,000–100,000+ voucher multi-router queries.

CREATE INDEX IF NOT EXISTS `idx_voucher_router_status_created`
  ON `hotspot_vouchers` (`routerId`, `status`, `createdAt`);

CREATE INDEX IF NOT EXISTS `idx_voucher_agent_status_created`
  ON `hotspot_vouchers` (`agentId`, `status`, `createdAt`);

CREATE INDEX IF NOT EXISTS `idx_voucher_created_status`
  ON `hotspot_vouchers` (`createdAt`, `status`);

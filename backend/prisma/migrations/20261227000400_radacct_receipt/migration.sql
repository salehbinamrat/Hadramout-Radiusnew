-- Preserve historical rows and NAS times. Do not backfill a fictitious receipt.
ALTER TABLE radacct ADD COLUMN IF NOT EXISTS receivedAt DATETIME(3) NULL;

CREATE TRIGGER IF NOT EXISTS hadramout_radacct_received_insert
BEFORE INSERT ON radacct FOR EACH ROW
SET NEW.receivedAt = IF(NEW.acctstoptime IS NULL, UTC_TIMESTAMP(3), NULL);

-- Refresh even on an identical retransmission. An administrative close must
-- preserve the last live receipt. Older builds may keep omitting the column.
CREATE TRIGGER IF NOT EXISTS hadramout_radacct_received_update
BEFORE UPDATE ON radacct FOR EACH ROW
SET NEW.receivedAt = IF(OLD.acctstoptime IS NULL AND NEW.acctstoptime IS NULL,
  UTC_TIMESTAMP(3), OLD.receivedAt);

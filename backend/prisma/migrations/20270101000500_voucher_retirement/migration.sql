-- Existing vouchers retain their lifecycle, balance and commercial origin.
ALTER TABLE hotspot_vouchers
  ADD COLUMN retired_at DATETIME(3) NULL,
  ADD COLUMN retirement_retry_at DATETIME(3) NULL,
  ADD INDEX voucher_retired_status (retired_at, status, createdAt),
  ADD INDEX voucher_retirement_queue (retirement_retry_at),
  ADD CONSTRAINT retired_voucher_paused CHECK (retired_at IS NULL OR pausedAt IS NOT NULL);

CREATE TABLE voucher_removal_previews (
  token_hash CHAR(64) NOT NULL PRIMARY KEY,
  actor_id VARCHAR(191) NOT NULL,
  snapshot CHAR(64) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  INDEX removal_expiry (expires_at)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- A previous version attempting to resume a paused card must fail atomically.
CREATE TRIGGER keep_voucher_retired BEFORE UPDATE ON hotspot_vouchers FOR EACH ROW
  SET NEW.retired_at = COALESCE(OLD.retired_at, NEW.retired_at);

CREATE TABLE voucher_retirements (
  voucher_id VARCHAR(191) NOT NULL PRIMARY KEY,
  actor_id VARCHAR(191) NOT NULL,
  retired_at DATETIME(3) NOT NULL,
  CONSTRAINT keep_retired_history FOREIGN KEY (voucher_id) REFERENCES hotspot_vouchers(id) ON DELETE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE voucher_protection (
  voucher_id VARCHAR(191) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY(voucher_id,kind),
  CONSTRAINT protect_voucher_outputs FOREIGN KEY(voucher_id) REFERENCES hotspot_vouchers(id) ON DELETE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

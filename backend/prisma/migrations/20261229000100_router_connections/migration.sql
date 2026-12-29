-- Opt in only. Existing NAS rows and credential envelopes remain unchanged.
CREATE TABLE router_connections (
  routerId VARCHAR(191) NOT NULL PRIMARY KEY,
  method VARCHAR(191) NOT NULL,
  source VARCHAR(45) NOT NULL,
  serverIp VARCHAR(191) NOT NULL,
  backupIp VARCHAR(191),
  accountingPort INT NOT NULL DEFAULT 1813,
  service VARCHAR(191) NOT NULL,
  branch VARCHAR(191),
  model VARCHAR(191),
  version VARCHAR(191),
  managed BOOLEAN NOT NULL,
  syncedAt DATETIME(3),
  revision INT NOT NULL DEFAULT 1,
  createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updatedAt DATETIME(3) NOT NULL,
  UNIQUE INDEX router_connections_source_key (source),
  CONSTRAINT router_connections_routerId_fkey FOREIGN KEY (routerId) REFERENCES nas(id) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Retain sanitized operation history even after a device is retired.
CREATE TABLE router_provisions (
  id VARCHAR(36) NOT NULL PRIMARY KEY,
  routerId VARCHAR(191) NOT NULL,
  actorId VARCHAR(191) NOT NULL,
  intent VARCHAR(191) NOT NULL,
  state VARCHAR(191) NOT NULL,
  snapshot LONGTEXT,
  createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expiresAt DATETIME(3) NOT NULL,
  updatedAt DATETIME(3) NOT NULL,
  INDEX router_provisions_routerId_createdAt_idx (routerId,createdAt)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Phase 41: Per-router custom CoA/Disconnect UDP port (default 3799, supports 1700 / NATed WireGuard ports)
ALTER TABLE `nas` ADD COLUMN `coa_port` INTEGER NOT NULL DEFAULT 3799;

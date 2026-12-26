-- Phase 37: Per-Router & Per-Package Visual Voucher Templates (OpenWISP / MKController hierarchy)
ALTER TABLE `voucher_templates`
  ADD COLUMN `router_id` VARCHAR(191) NULL AFTER `name`,
  ADD INDEX `voucher_templates_router_id_idx` (`router_id`),
  ADD CONSTRAINT `voucher_templates_router_id_fkey`
    FOREIGN KEY (`router_id`) REFERENCES `nas`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE `router_profile_templates` (
  `id` VARCHAR(191) NOT NULL,
  `router_id` VARCHAR(191) NOT NULL,
  `profile_id` VARCHAR(191) NOT NULL,
  `template_id` VARCHAR(191) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  PRIMARY KEY (`id`),
  UNIQUE INDEX `router_profile_templates_router_profile_key` (`router_id`, `profile_id`),
  INDEX `router_profile_templates_template_id_idx` (`template_id`),
  INDEX `router_profile_templates_profile_id_idx` (`profile_id`),
  CONSTRAINT `router_profile_templates_router_id_fkey`
    FOREIGN KEY (`router_id`) REFERENCES `nas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `router_profile_templates_profile_id_fkey`
    FOREIGN KEY (`profile_id`) REFERENCES `hotspot_profiles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `router_profile_templates_template_id_fkey`
    FOREIGN KEY (`template_id`) REFERENCES `voucher_templates`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Additive only. An existing profile is never adopted or repriced by this migration.
-- The profile resource is the sole commercial owner, never the primary NAS.
CREATE TABLE IF NOT EXISTS plan_editions (
  profileId VARCHAR(191) NOT NULL PRIMARY KEY,
  kind VARCHAR(24) NOT NULL DEFAULT 'profile',
  family VARCHAR(36) NOT NULL,
  edition INT NOT NULL,
  title VARCHAR(80) NOT NULL,
  status VARCHAR(24) NOT NULL,
  startsAt DATETIME(3), endsAt DATETIME(3),
  revision INT NOT NULL DEFAULT 1,
  createdBy VARCHAR(191) NOT NULL,
  createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  designId CHAR(64),
  description VARCHAR(256) NOT NULL DEFAULT '',
  category VARCHAR(48) NOT NULL DEFAULT '',
  UNIQUE KEY plan_family_version(family,edition),
  INDEX plan_visibility(status,startsAt,endsAt),
  UNIQUE KEY plan_binding(kind,profileId),
  INDEX plan_design(designId),
  CONSTRAINT plan_owner_fk FOREIGN KEY(kind,profileId) REFERENCES management_resources(kind,resourceId) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT plan_profile_fk FOREIGN KEY(profileId) REFERENCES hotspot_profiles(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT plan_art_fk FOREIGN KEY(designId) REFERENCES voucher_print_designs(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (kind='profile' AND edition>0 AND (startsAt IS NULL OR endsAt IS NULL OR startsAt < endsAt)),
  CHECK (status IN ('DRAFT','PENDING_APPROVAL','PUBLISHED','UNPUBLISHED','REJECTED','ARCHIVED'))
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS plan_destinations (
  profileId VARCHAR(191) NOT NULL,
  routerId VARCHAR(191) NOT NULL,
  networkId VARCHAR(191) NOT NULL,
  assignedAt DATETIME(3) NOT NULL,
  PRIMARY KEY(profileId,routerId),
  INDEX plan_router(routerId,profileId),
  INDEX plan_network(networkId,profileId),
  CONSTRAINT plan_version_fk FOREIGN KEY(profileId) REFERENCES plan_editions(profileId) ON UPDATE RESTRICT ON DELETE CASCADE,
  CONSTRAINT plan_nas_fk FOREIGN KEY(routerId) REFERENCES nas(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT plan_network_fk FOREIGN KEY(networkId) REFERENCES radius_networks(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS plan_policies (
  organizationId VARCHAR(191) NOT NULL PRIMARY KEY,
  rules JSON NOT NULL,
  revision INT NOT NULL DEFAULT 1,
  CONSTRAINT plan_org_fk FOREIGN KEY(organizationId) REFERENCES management_organizations(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- A prior client cannot silently edit an edition or enable its legacy sales channels.
CREATE TRIGGER IF NOT EXISTS immutable_plan_terms BEFORE UPDATE ON hotspot_profiles FOR EACH ROW
  SET NEW.id = IF(EXISTS(SELECT 1 FROM plan_editions p WHERE p.profileId=OLD.id), NULL, NEW.id);

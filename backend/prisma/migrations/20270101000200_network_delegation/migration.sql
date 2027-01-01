-- Additive only. No conversion of collector identities or legacy money.
ALTER TABLE admin_users MODIFY role ENUM('SUPER_ADMIN','FINANCE','CUSTOMER_SERVICE','TECHNICIAN','MARKETING','VIEWER','COLLECTOR','NETWORK_ADMIN') NOT NULL DEFAULT 'CUSTOMER_SERVICE';
ALTER TABLE role_permissions MODIFY role ENUM('SUPER_ADMIN','FINANCE','CUSTOMER_SERVICE','TECHNICIAN','MARKETING','VIEWER','COLLECTOR','NETWORK_ADMIN') NOT NULL;
CREATE TABLE management_organizations (
 id VARCHAR(191) PRIMARY KEY, name VARCHAR(191) NOT NULL,
 active BOOLEAN NOT NULL DEFAULT true, version INTEGER NOT NULL DEFAULT 1,
 createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE radius_networks ADD organizationId VARCHAR(191),
 ADD INDEX network_organization (organizationId),
 ADD CONSTRAINT radius_networks_organizationId_fkey FOREIGN KEY (organizationId) REFERENCES management_organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE TABLE management_memberships (
 id VARCHAR(191) PRIMARY KEY, organizationId VARCHAR(191) NOT NULL, userId VARCHAR(191) NOT NULL,
 version INTEGER NOT NULL DEFAULT 1, active BOOLEAN NOT NULL DEFAULT true,
 web BOOLEAN NOT NULL, app BOOLEAN NOT NULL, startsAt DATETIME(3) NOT NULL, endsAt DATETIME(3),
 grants JSON NOT NULL, updatedAt DATETIME(3) NOT NULL,
 UNIQUE INDEX management_org_user (organizationId,userId), INDEX management_user_active (userId,active),
 CONSTRAINT management_memberships_userId_fkey FOREIGN KEY (userId) REFERENCES admin_users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT management_memberships_organizationId_fkey FOREIGN KEY (organizationId) REFERENCES management_organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE management_sessions (
 id VARCHAR(191) PRIMARY KEY, digest CHAR(64) NOT NULL, membershipId VARCHAR(191) NOT NULL,
 version INTEGER NOT NULL, orgVersion INTEGER NOT NULL, channel VARCHAR(8) NOT NULL,
 createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), expiresAt DATETIME(3) NOT NULL, revokedAt DATETIME(3),
 UNIQUE INDEX management_sessions_digest_key (digest), INDEX management_session_scope (membershipId,revokedAt,expiresAt),
 CONSTRAINT management_sessions_membershipId_fkey FOREIGN KEY (membershipId) REFERENCES management_memberships(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE management_events (
 id VARCHAR(191) PRIMARY KEY, actorId VARCHAR(191) NOT NULL, organizationId VARCHAR(191),
 membershipId VARCHAR(191), version INTEGER, action VARCHAR(64) NOT NULL,
 resource VARCHAR(191), evidence JSON NOT NULL, createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 INDEX management_event_org (organizationId,createdAt), INDEX management_event_actor (actorId,createdAt)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE management_origins (
 kind VARCHAR(24) NOT NULL, recordId VARCHAR(191) NOT NULL, organizationId VARCHAR(191),
 networkId VARCHAR(191), routerId VARCHAR(191), capturedAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY (kind,recordId), INDEX management_finance_scope (organizationId,kind,routerId,capturedAt)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Keep invoice issuance and collection separate. Unknown provenance stays NULL.
CREATE TRIGGER management_invoice_origin AFTER INSERT ON invoices FOR EACH ROW
INSERT INTO management_origins(kind,recordId,organizationId,networkId,routerId)
 SELECT 'invoice', NEW.id, n.organizationId, n.id, u.routerId
 FROM (SELECT 1) seed LEFT JOIN pppoe_users u ON u.id=NEW.userId
 LEFT JOIN radius_members r ON r.routerId=u.routerId LEFT JOIN radius_networks n ON n.id=r.networkId;
CREATE TRIGGER management_payment_origin AFTER INSERT ON payments FOR EACH ROW
INSERT INTO management_origins(kind,recordId,organizationId,networkId,routerId)
 SELECT 'receipt', NEW.id, n.organizationId, n.id, u.routerId
 FROM invoices i LEFT JOIN pppoe_users u ON u.id=i.userId
 LEFT JOIN radius_members r ON r.routerId=u.routerId LEFT JOIN radius_networks n ON n.id=r.networkId
 WHERE i.id=NEW.invoiceId AND NEW.status IN ('completed','paid','success');
CREATE TRIGGER management_completed_origin AFTER UPDATE ON payments FOR EACH ROW
INSERT INTO management_origins(kind,recordId,organizationId,networkId,routerId)
 SELECT 'receipt', NEW.id, n.organizationId, n.id, u.routerId
 FROM invoices i LEFT JOIN pppoe_users u ON u.id=i.userId
 LEFT JOIN radius_members r ON r.routerId=u.routerId LEFT JOIN radius_networks n ON n.id=r.networkId
 WHERE i.id=NEW.invoiceId AND NEW.status IN ('completed','paid','success')
 AND OLD.status NOT IN ('completed','paid','success')
 ON DUPLICATE KEY UPDATE recordId=NEW.id;

CREATE TABLE management_resources (
 kind VARCHAR(24) NOT NULL, resourceId VARCHAR(191) NOT NULL, organizationId VARCHAR(191) NOT NULL,
 routerId VARCHAR(191), proof VARCHAR(191) NOT NULL, createdAt DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(kind,resourceId), INDEX management_resource_scope (organizationId,kind,routerId),
 CONSTRAINT management_resources_organizationId_fkey FOREIGN KEY (organizationId) REFERENCES management_organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

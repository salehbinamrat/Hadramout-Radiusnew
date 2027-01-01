-- Disposable lab only. Archived invoices must remain unverified through recovery.
INSERT INTO starlink_accounts (id,tenant,number) VALUES ('prior',REPEAT('e',64),'ACC-PRIOR');
INSERT INTO starlink_profiles (id,name,tenant,accountId,invoices,archivedAt)
VALUES ('prev','prev',REPEAT('e',64),'prior','[{"amount":17}]',UTC_TIMESTAMP());

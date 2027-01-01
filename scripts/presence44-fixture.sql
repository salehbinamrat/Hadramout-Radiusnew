-- Disposable, legacy single-NAS stock. Never grant a second serving NAS implicitly.
INSERT INTO nas (id,name,nasname,shortname,ipAddress,secret,isActive,authMode,updatedAt)
VALUES ('owner44','fixture owner','192.0.2.44','fixture44','192.0.2.44','fixture-only',1,'radius',UTC_TIMESTAMP(3));
INSERT INTO hotspot_vouchers (id,code,profileId,routerId,status,batchCode,updatedAt)
VALUES ('prior','P44-LEGACY','p5-wifi','owner44','WAITING','P44-LAB',UTC_TIMESTAMP(3));

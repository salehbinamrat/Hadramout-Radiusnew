-- Optional inventory only. Never install this prefix as an AllowedIP.
ALTER TABLE remote_sites ADD COLUMN lanPrefix VARCHAR(18) NULL;

"""Run from the project root with the disposable upgrade lab prerequisites.
Reuse its loopback server, data, snapshots, postconditions and teardown.
"""
from pathlib import Path
import subprocess

source = Path('scripts/central-failover.lab.sh').read_text()
boundary = '  local_sql phase_radsql < "$x"'
assert source.count(boundary) == 1
seed = r"""
  if [[ $x == */20270101000300_radius_remediation/migration.sql ]]; then
    local_sql phase_radsql <<'SQL'
INSERT INTO management_organizations(id,name) VALUES ('company','synthetic'),('other','synthetic');
INSERT INTO radius_networks(id,ownerId,organizationId,createdBy,name) VALUES
 ('adopted','historical','company','lab','A'),
 ('undecided','historical','company','lab','B'),
 ('conflict','historical','company','lab','C'),
 ('unassigned','historical',NULL,'lab','D'),
 ('twice','historical','company','lab','E');
INSERT INTO management_events(id,actorId,organizationId,action,resource,evidence) VALUES
 ('one','lab','company','NETWORK_ADOPT','adopted',JSON_OBJECT('legacyOwner','historical')),
 ('two','lab','other','NETWORK_ADOPT','conflict',JSON_OBJECT('legacyOwner','historical')),
 ('three','lab','company','NETWORK_ADOPT','twice',JSON_OBJECT('legacyOwner','historical')),
 ('four','lab','company','NETWORK_ADOPT','twice',JSON_OBJECT('legacyOwner','historical'));
SQL
    local_sql phase_radsql < docs/qualification/central-radius-remediation/EVIDENCE/preflight.sql
    # Keep the original backup/diff assertions intact. A second copy has
    # sold vouchers issued before adoption, after adoption and at a conflict.
    local_sql -e 'CREATE DATABASE phase_ambiguous DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci'
    mariadb-dump --no-defaults --socket="$DB/lab.sock" --user="$(id -un)" --single-transaction --triggers phase_radsql | local_sql phase_ambiguous
    local_sql phase_ambiguous <<'SQL'
INSERT INTO radius_members(routerId,networkId,assignedBy) VALUES
 ('old1','adopted','lab'),('old2','conflict','lab'),('old3','unassigned','lab');
INSERT INTO voucher_usage_scopes(batchCode,kind,ownerId,issuedBy,primaryRouter,label,snapshot,digest,approvedAt)
 SELECT f.batch,'owner',f.owner,'lab',m.routerId,f.batch,
  JSON_ARRAY(JSON_OBJECT('id',m.routerId,'networkId',m.networkId)),REPEAT('0',64),
  TIMESTAMPADD(DAY, f.offsetday, UTC_TIMESTAMP(3))
 FROM (SELECT 'a-before' AS batch,'historical' AS owner,'old1' AS nas,-1 AS offsetday
       UNION ALL SELECT 'b-after','company','old1',0
       UNION ALL SELECT 'c-conflict','historical','old2',-1
       UNION ALL SELECT 'd-unassigned','historical','old3',-1
       UNION ALL SELECT 'e-unknown',NULL,'old3',-1) f JOIN radius_members m ON m.routerId=f.nas;
INSERT INTO hotspot_vouchers(id,code,profileId,routerId,status,soldAt,batchCode,updatedAt)
 SELECT batchCode,UUID(),'classic',primaryRouter,'SOLD',approvedAt,batchCode,UTC_TIMESTAMP(3) FROM voucher_usage_scopes;
INSERT INTO voucher_usage_bindings(voucherId,batchCode) SELECT batchCode,batchCode FROM voucher_usage_scopes;
SQL
    local_sql phase_ambiguous < docs/qualification/central-radius-remediation/EVIDENCE/preflight.sql
    function rights {
      local_sql -BN phase_ambiguous -e "SELECT GROUP_CONCAT(CONCAT(a.voucherId,'=',a.routerId) ORDER BY a.voucherId) FROM voucher_nas_access a JOIN voucher_usage_bindings b ON b.voucherId=a.voucherId"
    }
    function capture_stock {
      local_sql -BN phase_ambiguous -e "SELECT id,code,routerId,profileId,status,soldAt,batchCode FROM hotspot_vouchers ORDER BY id; SELECT * FROM voucher_usage_scopes ORDER BY batchCode; SELECT * FROM radacct ORDER BY radacctid" | sha256sum
    }
    before=$(capture_stock)
    [[ $(rights) == 'a-before=old1,c-conflict=old2,d-unassigned=old3' ]]
    for pass in 1 2; do
      local_sql phase_ambiguous < "$x"
      [[ $(rights) == 'a-before=old1,b-after=old1,d-unassigned=old3' ]]
      [[ $(local_sql -BN phase_ambiguous -e "SELECT COUNT(*) FROM voucher_nas_access WHERE voucherId='legacy2'") == 0 ]]
      [[ $(capture_stock) == "$before" ]]
    done
    echo 'PASS R39 copied schema 46, five sold scopes, 47 replayed twice, conflict for review, NULL denied, before/after adoption honored, stock and accounting unchanged'
    custody=backend/prisma/migrations/20270101000400_router_custody/migration.sql
    sed '/^CREATE OR REPLACE ALGORITHM/,$d' "$custody" | local_sql phase_ambiguous
    [[ $(local_sql -BN phase_ambiguous -e 'SELECT COUNT(*) FROM voucher_transfer_rights') == 0 ]]
    for pass in 1 2; do
      local_sql phase_ambiguous < "$custody"
      [[ $(rights) == 'a-before=old1,b-after=old1,d-unassigned=old3' ]]
      [[ $(capture_stock) == "$before" ]]
    done
    echo 'PASS 47 to 48 partial interrupted at table boundary, replayed twice, no inferred transfers, same grants, vouchers and radacct'
    # Interrupt the sequence after the first two complete statements.
    sed '/^CREATE OR REPLACE ALGORITHM/,$d' "$x" | local_sql phase_radsql
    [[ $(local_sql -BN phase_radsql -e 'SELECT networkId FROM radius_adoptions') == adopted ]]
    echo 'PASS populated 46, unique verified adoption only before interruption'
  fi
"""
check = """
  if [[ $x == */20270101000300_radius_remediation/migration.sql ]]; then
    [[ $(local_sql -BN phase_radsql -e 'SELECT networkId FROM radius_adoptions') == adopted ]]
    [[ $(local_sql -BN phase_radsql -e "SELECT COUNT(*) FROM radius_networks WHERE ownerId='historical'") == 5 ]]
    [[ $(local_sql -BN phase_radsql -e "SELECT COUNT(*) FROM radius_networks WHERE organizationId IS NULL") == 1 ]]
    echo 'PASS replay 47, five legacy principals preserved, missing/conflicting/duplicate/NULL not adopted'
  fi
"""
script = source.replace(boundary, seed + boundary + check)
subprocess.run(['bash', '-c', 'export LAB_SCENARIO=upgrade\n' + script], check=True)

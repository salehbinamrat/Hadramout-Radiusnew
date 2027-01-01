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

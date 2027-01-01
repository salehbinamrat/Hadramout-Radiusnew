from pathlib import Path
import subprocess

source=Path('scripts/central-failover.lab.sh').read_text()
marker='"${runNode[@]}" tests/remediation.lab.cjs'
assert source.count(marker)==1
extra='"${runNode[@]}" ../docs/qualification/central-radius-remediation/EVIDENCE/transfer.cjs'
subprocess.run(['bash','-c','export LAB_SCENARIO=remediation\n'+source.replace(marker,marker+'\n    '+extra)],check=True)

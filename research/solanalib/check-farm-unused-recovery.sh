#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
lake build ThusFarmUnusedRecovery
lake env leanchecker ThusFarmUnusedRecovery
lake env lean FarmUnusedRecoveryAudit.lean | tee farm-unused-recovery-audit.txt
python3 - <<'PY'
import re
from pathlib import Path
allowed={'propext','Classical.choice','Quot.sound'}
names={'ThusFarmUnusedRecovery.no_early','ThusFarmUnusedRecovery.no_liabilities','ThusFarmUnusedRecovery.no_replay','ThusFarmUnusedRecovery.preserves_principal','ThusFarmUnusedRecovery.physical_conservation','ThusFarmUnusedRecovery.only_credited_free','ThusFarmUnusedRecovery.budget_conservation','ThusFarmUnusedRecovery.fixed_margin_recoverable','ThusFarmUnusedRecovery.no_positions_of_zero_total','ThusFarmUnusedRecovery.zero_principal_empty'}
found={}
for line in Path('farm-unused-recovery-audit.txt').read_text().splitlines():
    m=re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
    if m:
        assert m[1] not in found
        found[m[1]]=set(a.strip() for a in (m[3] or '').split(',') if a.strip())
assert set(found)==names,found
assert all(a<=allowed for a in found.values()),found
PY

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
lake build ThusFarmWalletPolicy
lake env leanchecker ThusFarmWalletPolicy
lake env lean FarmWalletPolicyAudit.lean | tee farm-wallet-policy-audit.txt
python3 - <<'PY'
import re
from pathlib import Path
allowed={'propext','Classical.choice','Quot.sound'}
names={'ThusFarmWalletPolicy.claim_delta_exact','ThusFarmWalletPolicy.claims_telescope','ThusFarmWalletPolicy.claim_reservation_exact','ThusFarmWalletPolicy.claim_preserves','ThusFarmWalletPolicy.claim_reachable','ThusFarmWalletPolicy.unrequested_exit_rejected','ThusFarmWalletPolicy.early_exit_rejected','ThusFarmWalletPolicy.exit_ready_at_deadline','ThusFarmWalletPolicy.exit_ready_after_deadline'}
found={}
for line in Path('farm-wallet-policy-audit.txt').read_text().splitlines():
    m=re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
    if m:
        assert m[1] not in found
        found[m[1]]=set(a.strip() for a in (m[3] or '').split(',') if a.strip())
assert set(found)==names,found
assert all(a<=allowed for a in found.values()),found
PY

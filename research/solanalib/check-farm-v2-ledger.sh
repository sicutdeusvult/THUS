#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
lake build ThusFarmV2Ledger
lake env leanchecker ThusFarmV2Ledger
lake env lean FarmV2LedgerAudit.lean | tee farm-v2-ledger-audit.txt
python3 - <<'PY'
import re
from pathlib import Path
allowed={'propext','Classical.choice','Quot.sound'}
names={'ThusFarmV2Ledger.total_append','ThusFarmV2Ledger.total_split','ThusFarmV2Ledger.earned_mono','ThusFarmV2Ledger.claimed_scaled_le','ThusFarmV2Ledger.pending_advance_one','ThusFarmV2Ledger.pending_advance_all','ThusFarmV2Ledger.claim_pending_exact','ThusFarmV2Ledger.claim_reserve_exact','ThusFarmV2Ledger.initial_valid','ThusFarmV2Ledger.advance_preserves','ThusFarmV2Ledger.deposit_preserves','ThusFarmV2Ledger.claim_preserves','ThusFarmV2Ledger.exit_preserves','ThusFarmV2Ledger.projected_payout_envelope','ThusFarmV2Ledger.fixed_campaign_margin'}
found={}
for line in Path('farm-v2-ledger-audit.txt').read_text().splitlines():
    m=re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
    if m:
        assert m[1] not in found
        found[m[1]]=set(a.strip() for a in (m[3] or '').split(',') if a.strip())
assert set(found)==names,found
assert all(a<=allowed for a in found.values()),found
PY

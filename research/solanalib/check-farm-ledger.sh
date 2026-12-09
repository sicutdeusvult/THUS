#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
lake build ThusFarmLedger thus-farm-ledger
lake env leanchecker ThusFarmLedger
lake env lean FarmLedgerAudit.lean | tee farm-ledger-audit.txt
python3 - <<'PY'
import re
from pathlib import Path
allowed={'propext','Classical.choice','Quot.sound'}
names={'ThusFarmLedger.claims_append_one','ThusFarmLedger.claims_clear','ThusFarmLedger.clear_same','ThusFarmLedger.clear_other','ThusFarmLedger.clear_length','ThusFarmLedger.append_new_id','ThusFarmLedger.append_preserves_old','ThusFarmLedger.earned_le_reserved','ThusFarmLedger.initial_valid','ThusFarmLedger.fund_preserves','ThusFarmLedger.advance_preserves','ThusFarmLedger.deposit_progress','ThusFarmLedger.deposit_preserves','ThusFarmLedger.deposit_cannot_overreserve','ThusFarmLedger.deposit_allocates_new_id','ThusFarmLedger.deposit_isolates_existing','ThusFarmLedger.withdraw_description','ThusFarmLedger.withdraw_wrong_owner','ThusFarmLedger.unsigned_withdraw_rejected','ThusFarmLedger.withdraw_progress','ThusFarmLedger.exit_assets_cover','ThusFarmLedger.withdraw_preserves','ThusFarmLedger.withdraw_exact_payment','ThusFarmLedger.withdraw_no_double_redemption','ThusFarmLedger.withdraw_isolates_other','ThusFarmLedger.paid_rewards_bounded'}
found={}
for line in Path('farm-ledger-audit.txt').read_text().splitlines():
    m=re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
    if m: found[m[1]]=set(a.strip() for a in (m[3] or '').split(',') if a.strip())
assert set(found)==names,found
assert all(a<=allowed for a in found.values()),found
PY
python3 farm-ledger-differential.py .lake/build/bin/thus-farm-ledger

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
lake build ThusFarmBudget
lake env leanchecker ThusFarmBudget
lake env lean FarmBudgetAudit.lean | tee farm-budget-audit.txt
python3 - <<'PY'
import re
from pathlib import Path
allowed={'propext','Classical.choice','Quot.sound'}
names={'ThusFarmBudget.initial_valid','ThusFarmBudget.advance_preserves','ThusFarmBudget.deposit_preserves','ThusFarmBudget.settle_preserves','ThusFarmBudget.reachable_valid','ThusFarmBudget.payout_envelope','ThusFarmBudget.paid_within_budget','ThusFarmBudget.reserve_not_exhausted_before_end'}
found={}
for line in Path('farm-budget-audit.txt').read_text().splitlines():
    m=re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
    if m:
        assert m[1] not in found
        found[m[1]]=set(a.strip() for a in (m[3] or '').split(',') if a.strip())
assert set(found)==names,found
assert all(a<=allowed for a in found.values()),found
PY

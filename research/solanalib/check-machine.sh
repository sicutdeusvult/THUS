#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
lake build
lake env leanchecker ThusMachine
lake env lean Audit.lean | tee audit.txt
python3 - <<'PY'
import re
from pathlib import Path
s = Path('audit.txt').read_text()
allowed = {'propext', 'Classical.choice', 'Quot.sound'}
names = {'ThusMachine.conservation_iff', 'ThusMachine.system_transfer_passes', 'ThusMachine.graduation_iff'}
found = {}
for line in s.splitlines():
    m = re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])", line.strip())
    if m:
        found[m[1]] = set(a.strip() for a in (m[3] or '').split(',') if a.strip())
assert set(found) == names, found
assert all(axioms <= allowed for axioms in found.values()), found
PY
bin=.lake/build/bin/thus-machine
"$bin" version
"$bin" conserve 121 121
"$bin" graduation 100000 10000 180 89820
reject() {
  local expected=$1; shift
  local actual=0
  "$bin" "$@" || actual=$?
  test "$actual" = "$expected"
}
reject 1 conserve 121 122
reject 1 graduation 100000 10000 181 89819
reject 1 graduation 100000 10000 180 89819
reject 2 conserve -1 0
reject 2 graduation 1 0 0

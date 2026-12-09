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
names = {'ThusMachine.conservation_iff', 'ThusMachine.system_transfer_passes', 'ThusMachine.graduation_iff', 'ThusMachine.fee_check_iff', 'ThusMachine.fee_check_conserves', 'ThusMachine.fee_check_rounding', 'ThusMachine.modeled_transfer_conserves', 'ThusMachine.modeled_transfer_unsigned_rejected'}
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

# Assert actual CLI results, not just exit status, at positive and negative boundaries.
python3 - "$bin" <<'PY'
import json, subprocess, sys
bin = sys.argv[1]
def run(args, status=0):
    p = subprocess.run([bin, *map(str, args)], capture_output=True, text=True, timeout=10)
    assert p.returncode == status, (args, p.returncode, p.stdout, p.stderr)
    return json.loads(p.stdout) if p.stdout.strip() else None
identity = run(['identity'])
assert identity['version'] == '0.1.0'
assert identity['solanalibCommit'] == '06f9e500a973055139810516bd23f39697799794'
for args in [
    [1001, 300, 970, 25, 5, 1, 1],
    [1001, 300, 970, 25, 6, 0, 0],
    [1, 1, 0, 1, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0],
]:
    assert run(['fee-check', *args])['ok'] is True
for args in [
    [1001, 300, 971, 24, 5, 1, 1],  # rounds down instead of up
    [1001, 300, 970, 25, 6, 0, 1],  # wrong referral
    [1001, 300, 970, 26, 4, 1, 1],  # wrong protocol allocation
    [1001, 300, 969, 25, 5, 1, 1],  # lost unit
    [1, 10001, 0, 1, 0, 0, 0],   # over 100% rate
]:
    assert run(['fee-check', *args], 1)['ok'] is False
def transfer(s,d,a,signed=1,sw=1,dw=1,status=0):
    return run(['transfer',s,d,a,signed,sw,dw], status)
r=transfer(100,20,7)
assert r == {'ok':True,'scope':'modeled System instruction only','sourceBefore':'100',
    'destinationBefore':'20','sourceAfter':'93','destinationAfter':'27',
    'totalBefore':'121','totalAfter':'121','conserved':True}, r
assert transfer(100,20,100)['sourceAfter'] == '0'
assert transfer(0,0,0)['destinationAfter'] == '0'
maximum = 2**64-1
assert transfer(maximum,0,maximum)['destinationAfter'] == str(maximum)
assert transfer(100,20,7,signed=0,status=1)['error'] == 'missing-signature-flag'
assert transfer(100,20,7,sw=0,status=1)['error'] == 'readonly-account'
assert transfer(100,20,7,dw=0,status=1)['error'] == 'readonly-account'
assert transfer(100,20,101,status=1)['error'] == 'insufficient-funds'
assert transfer(1,maximum,1,status=1)['error'] == 'arithmetic-overflow'
run(['transfer',maximum+1,0,1,1,1,1],2)
run(['transfer',100,20,7,2,1,1],2)
run(['fee-check',1,1,0,1,0,0,2],2)
print('Machine 0.1.0 executable witness and modeled System transfer checks passed.')
PY

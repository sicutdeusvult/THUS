#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
lake build ThusDex thus-dex
lake env leanchecker ThusDex
lake env lean DexAudit.lean | tee dex-audit.txt
python3 - <<'PY'
import re
from pathlib import Path
allowed={'propext','Classical.choice','Quot.sound'}
names={'ThusDex.fee_bounded','ThusDex.fee_rounds_up','ThusDex.fee_partition','ThusDex.output_lt_reserve','ThusDex.output_rounds_down','ThusDex.reserve_product_nondecreasing','ThusDex.roundtrip_no_free_profit','ThusDex.redemption_bounded','ThusDex.full_redemption','ThusDex.swap_quote_progress','ThusDex.accepted_quote_safe'}
found={}
for line in Path('dex-audit.txt').read_text().splitlines():
    m=re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
    if m: found[m[1]]=set(a.strip() for a in (m[3] or '').split(',') if a.strip())
assert set(found)==names,found
assert all(a<=allowed for a in found.values()),found
PY
python3 - .lake/build/bin/thus-dex <<'PY'
import json,subprocess,sys
bin=sys.argv[1]
def run(args,code=0):
    p=subprocess.run([bin,*map(str,args)],capture_output=True,text=True,timeout=10)
    assert p.returncode==code,(args,p.returncode,p.stdout,p.stderr)
    return json.loads(p.stdout) if p.stdout.strip() else None
assert run(['identity'])['version']=='0.1.0'
r=run(['quote',1000,2000,100,30,180])
assert r=={'ok':True,'scope':'hypothetical constant-product pool','fee':'1','net':'99',
    'output':'180','reserveX':'1100','reserveY':'1820','kBefore':'2000000','kAfter':'2002000'},r
back=run(['quote',1820,1100,180,30,0])
assert int(back['output'])<=100
assert run(['quote',1000,2000,100,30,181],1)['reason']=='inadmissible-swap'
for x,y,g,b in [(0,2,1,0),(1,0,1,0),(1,2,0,0),(10,100,1,10001),(10,100,1,10000),(100,1,1,0),(2**64-1,2,1,0)]:
    assert not run(['quote',x,y,g,b,0],1)['ok']
m=2**64-1
assert run(['quote',m-1,m,1,0,1])['reserveX']==str(m)
run(['quote',m+1,2,1,0,0],2)
run(['quote','-1',2,1,0,0],2)
r=run(['redeem',1001,2001,3,10])
assert (r['amountX'],r['amountY'],r['remainingShares'])==('300','600','7'),r
assert run(['redeem',m,m,10,10])['reserveX']=='0'
for shares,total in [(0,10),(11,10),(1,0)]:
    assert not run(['redeem',10,20,shares,total],1)['ok']
print('DEX native integer quote, redemption, bounds, slippage and round-trip fixtures passed.')
PY

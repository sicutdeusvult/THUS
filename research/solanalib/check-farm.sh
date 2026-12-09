#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
lake build ThusFarm thus-farm
lake env leanchecker ThusFarm
lake env lean FarmAudit.lean | tee farm-audit.txt
python3 - <<'PY'
import re
from pathlib import Path
allowed={'propext','Classical.choice','Quot.sound'}
names={'ThusFarm.reward_rounds_down','ThusFarm.reward_bounded','ThusFarm.empty_solvent','ThusFarm.fund_preserves','ThusFarm.deposit_preserves','ThusFarm.exit_preserves','ThusFarm.exit_progress','ThusFarm.empty_exit_rejected'}
found={}
for line in Path('farm-audit.txt').read_text().splitlines():
    m=re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
    if m: found[m[1]]=set(a.strip() for a in (m[3] or '').split(',') if a.strip())
assert set(found)==names,found
assert all(a<=allowed for a in found.values()),found
PY
python3 - .lake/build/bin/thus-farm <<'PY'
import json,subprocess,sys
bin=sys.argv[1]
def run(args,code=0):
    p=subprocess.run([bin,*map(str,args)],capture_output=True,text=True,timeout=10)
    assert p.returncode==code,(args,p.returncode,p.stdout,p.stderr)
    return json.loads(p.stdout) if p.stdout.strip() else None
assert run(['identity'])['version']=='0.1.0'
def scenario(start=10,end=20,num=1,den=100,budget=10,principal=100,opened=10,slot=15,owner=7,caller=7,nonce=0,signed=1,code=0):
    return run(['scenario',start,end,num,den,budget,principal,opened,slot,owner,caller,nonce,signed],code)
def expected(budget,principal,reserved,earned):
    return {'ok':True,'reserved':str(reserved),'freeAfterDeposit':str(budget-reserved),'principalPaid':str(principal),
            'rewardPaid':str(earned),'principalBalance':'0','rewardBalance':str(budget-earned),
            'freeRewards':str(budget-earned),'nextNonce':'1','replayRejected':'1'}
assert scenario()==expected(10,100,10,5)
assert scenario(slot=10)==expected(10,100,10,0)
assert scenario(slot=20)==expected(10,100,10,10)
assert scenario(slot=100)==expected(10,100,10,10)
assert scenario(principal=101,den=300,budget=3,slot=15)==expected(3,101,3,1)
assert scenario(num=0,budget=0)==expected(0,100,0,0)
for kwargs in [{'budget':9},{'den':0},{'principal':0},{'opened':9},{'opened':20},{'end':10}]:
    assert scenario(**kwargs,code=1)['reason']=='deposit'
for kwargs in [{'caller':8},{'signed':0},{'nonce':1},{'slot':9}]:
    assert scenario(**kwargs,code=1)['reason']=='exit'
m=2**64-1
assert scenario(start=0,end=m,num=m,den=m,budget=m,principal=1,opened=0,slot=m)==expected(m,1,m,m)
assert scenario(start=0,end=m,num=m,den=1,budget=m,principal=m,opened=0,slot=m,code=1)['reason']=='deposit'
scenario(principal=m+1,code=2)
scenario(signed=2,code=2)
print('Farm: native reservation, rounding, authorization, early/late exit, replay and u64 boundary fixtures passed.')
PY

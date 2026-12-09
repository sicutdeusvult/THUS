#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
lake build ThusSimulator thus-simulator
lake env leanchecker ThusSimulator
lake env lean SimulatorAudit.lean | tee simulator-audit.txt
python3 - <<'PY'
import re
from pathlib import Path
allowed={'propext','Classical.choice','Quot.sound'}
names={'ThusSimulator.step_conserves','ThusSimulator.unsigned_step_rejected','ThusSimulator.replay_conserves','ThusSimulator.failed_replay_retains_initial'}
found={}
for line in Path('simulator-audit.txt').read_text().splitlines():
    m=re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])",line.strip())
    if m: found[m[1]]=set(a.strip() for a in (m[3] or '').split(',') if a.strip())
assert set(found)==names,found
assert all(a<=allowed for a in found.values()),found
PY
python3 - .lake/build/bin/thus-simulator <<'PY'
import json,subprocess,sys
bin=sys.argv[1]
def run(args,code=0):
    p=subprocess.run([bin,*map(str,args)],capture_output=True,text=True,timeout=10)
    assert p.returncode==code,(args,p.returncode,p.stdout,p.stderr)
    return json.loads(p.stdout) if p.stdout.strip() else None
def replay(a,b,*steps,code=0):
    return run(['replay',a,b,*steps],code)
identity=run(['identity'])
assert identity['version']=='0.1.0'
assert identity['solanalibCommit']=='06f9e500a973055139810516bd23f39697799794'
initial={'a':'100','b':'20','total':'121'}
r=replay(100,20,'A:7:1:1:1','B:3:1:1:1')
assert r['initial']==initial
assert r['trace']==[{'a':'93','b':'27','total':'121'},{'a':'96','b':'24','total':'121'}]
assert r['final']==r['trace'][-1] and r['conserved'] and r['ok'] and not r['committed']
assert r==replay(100,20,'A:7:1:1:1','B:3:1:1:1')
r=replay(100,20)
assert r['trace']==[] and r['final']==initial
for steps,index,error in [
    (['A:7:0:1:1'],0,'missing-signature-flag'),
    (['A:7:1:0:1'],0,'readonly-account'),
    (['A:7:1:1:0'],0,'readonly-account'),
    (['A:7:1:1:1','B:28:1:1:1'],1,'insufficient-funds'),
    (['A:7:1:1:1','B:3:0:1:1','A:1:1:1:1'],1,'missing-signature-flag'),
]:
    r=replay(100,20,*steps,code=1)
    assert r['failedStep']==index and r['error']==error,(steps,r)
    assert r['retained']==initial and not r['committed'] and not r['ok'] and 'final' not in r,r
m=2**64-1
assert replay(1,m,'A:1:1:1:1',code=1)['error']=='arithmetic-overflow'
assert replay(m,0,'A:'+str(m)+':1:1:1')['final']['b']==str(m)
assert len(replay(100,20,*(['A:0:1:1:1']*64))['trace'])==64
for a,b,steps in [(m+1,0,[]),(1,0,['C:1:1:1:1']),(1,0,['A:1:2:1:1']),(1,0,['A:-1:1:1:1']),(1,0,['A:0:1:1:1']*65)]:
    replay(a,b,*steps,code=2)
print('Simulator native replay, conservation, deterministic trace, bounds and failure cases passed.')
PY

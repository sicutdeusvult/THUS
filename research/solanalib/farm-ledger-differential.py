"""Independent exact-integer ledger oracle, using a dictionary of live claims.
This compares the native Lean reference with a different data representation,
not with a deployed SPL program. Synthetic inputs only; no RPC or secrets."""
import hashlib
import json
from pathlib import Path
import random
import subprocess
import sys

BIN = Path(sys.argv[1]).resolve()
MAX = 2**64 - 1
SCOPE = 'offline modeled multi-position farm ledger'

def native(args, status=0):
    p = subprocess.run([str(BIN), *map(str, args)], capture_output=True, text=True, timeout=10)
    assert p.returncode == status, (args, p.returncode, p.stdout, p.stderr)
    return json.loads(p.stdout) if p.stdout.strip() else None

def reference(terms, budget, actions):
    start, end, rate, den = terms
    active = {}
    next_id = 0
    now = start
    pv, rv, free, funded, paid = 0, budget, budget, budget, 0
    trace = []
    def reward(p, slot):
        return p['principal'] * rate * max(0, min(slot, end) - p['opened']) // den
    def strings(values):
        return {k:str(v) for k,v in values.items()}
    def snapshot():
        due = sum(p['principal'] for p in active.values())
        committed = sum(p['reserved'] for p in active.values())
        assert pv == due and rv == free + committed and rv + paid == funded
        assert 0 <= pv <= MAX and 0 <= rv <= MAX and free >= 0
        return {**strings(dict(slot=now, principalBalance=pv, rewardBalance=rv,
                  freeRewards=free, reservedRewards=committed, principalClaims=due,
                  fundedRewards=funded, paidRewards=paid, nextId=next_id)),
                'book':[strings(active[i]) if i in active else None for i in range(next_id)]}
    header = dict(schema='thus-farm-ledger-v1', scope=SCOPE, committed=False)
    for i, action in enumerate(actions):
        kind,*parts = action.split(':')
        nums = list(map(int,parts))
        event = None
        if kind == 'fund':
            (amount,) = nums
            if amount > 0 and rv + amount <= MAX:
                rv += amount; free += amount; funded += amount
                event = dict(amount=amount)
        elif kind == 'time':
            (slot,) = nums
            if slot >= now:
                now = slot
                event = dict(slot=slot)
        elif kind == 'deposit':
            owner, amount, signed = nums
            p = dict(owner=owner, principal=amount, opened=now)
            cap = reward(p,end)
            if signed == 1 and start <= now < end and amount > 0 and pv+amount <= MAX and cap <= free:
                active[next_id] = {**p, 'reserved':cap}
                event = dict(id=next_id,owner=owner,principal=amount,reserved=cap)
                next_id += 1; pv += amount; free -= cap
        elif kind == 'exit':
            owner, pid, signed = nums
            p = active.get(pid)
            if p is not None and signed == 1 and owner == p['owner'] and now >= p['opened']:
                r = reward(p,now)
                assert r <= p['reserved'] and p['principal'] <= pv and r <= rv
                pv -= p['principal']; rv -= r; free += p['reserved']-r; paid += r
                event = dict(id=pid,owner=owner,principal=p['principal'],reward=r)
                del active[pid]
        else:
            raise AssertionError('unknown fixture action')
        if event is None:
            return {**header,'ok':False,'failedStep':i,'reason':'rejected-action',
                    'trace':trace,'stateBeforeFailure':snapshot()}
        trace.append(dict(event={'kind':kind,**strings(event)},state=snapshot()))
    return {**header,'ok':True,'trace':trace,'final':snapshot()}

assert native(['identity'])['version'] == '0.1.0-dev.1'
cases = []
def compare(budget, actions, terms=(0,10,1,100)):
    expected = reference(terms,budget,actions)
    observed = native(['replay',*terms,budget,*actions], 0 if expected['ok'] else 1)
    assert observed == expected, (terms,budget,actions,expected,observed)
    cases.append(dict(terms=list(map(str,terms)),budget=str(budget),actions=actions,expected=expected))
    return observed

seq = ['deposit:7:1000:1','deposit:8:2000:1','time:5','exit:7:0:1','time:10','exit:8:1:1']
r = compare(300,seq)
assert r['trace'][1]['state']['freeRewards'] == '0'
assert r['trace'][3]['event'] == {'kind':'exit','id':'0','owner':'7','principal':'1000','reward':'50'}
assert r['trace'][3]['state']['book'][1] == r['trace'][1]['state']['book'][1]
assert r['trace'][5]['event']['reward'] == '200'
assert r['final']['book'] == [None,None] and r['final']['freeRewards'] == '50'
assert r['final']['paidRewards'] == '250' and r['final']['principalBalance'] == '0'
assert native(['replay',0,10,1,100,300,*seq]) == r
r = compare(100,['deposit:1:1000:1','time:20','exit:1:0:1'])
assert r['final']['paidRewards'] == '100' and r['final']['rewardBalance'] == '0'
r = compare(100,['deposit:1:1000:1','exit:1:0:1','deposit:2:1000:1'])
assert r['final']['book'][0] is None and r['final']['nextId'] == '2'
r = compare(100,['deposit:1:1000:1','exit:1:0:1','deposit:2:1000:1','exit:1:0:1'])
assert r['failedStep'] == 3 and r['stateBeforeFailure']['principalBalance'] == '1000'
for budget,actions,index in [
    (99,['deposit:1:1000:1'],0),
    (100,['deposit:1:1000:1','deposit:2:1000:1'],1),
    (100,['deposit:1:1000:1','exit:2:0:1'],1),
    (100,['deposit:1:1000:1','exit:1:0:0'],1),
    (100,['deposit:1:1000:0'],0),
    (100,['exit:1:0:1'],0),
    (100,['deposit:1:1000:1','exit:1:0:1','exit:1:0:1'],2),
    (100,['time:10','deposit:1:1000:1'],1),
    (100,['time:5','time:4'],1),
    (100,['deposit:1:0:1'],0),
    (100,['fund:0'],0),
]:
    assert compare(budget,actions)['failedStep'] == index
r = compare(100,['deposit:1:1000:1','fund:200','deposit:2:2000:1','time:10','exit:1:0:1','exit:2:1:1'])
assert r['final']['paidRewards'] == '300'
r = compare(1,['deposit:1:19:1','time:5','exit:1:0:1'])
assert r['final']['paidRewards'] == '0'
r = compare(MAX,['deposit:1:'+str(MAX)+':1','time:10','exit:1:0:1'],(0,10,1,10))
assert r['final']['paidRewards'] == str(MAX)
assert compare(MAX,['fund:1'])['failedStep'] == 0
assert compare(0,['deposit:1:'+str(MAX)+':1','deposit:2:1:1'],(0,10,0,1))['failedStep'] == 1
assert compare(MAX,['deposit:1:'+str(MAX)+':1'],(0,MAX,MAX,1))['failedStep'] == 0
# Lifetime funding counters can exceed a physical vault's u64 balance.
r = compare(MAX,['deposit:1:'+str(MAX)+':1','time:10','exit:1:0:1','fund:'+str(MAX)],(0,10,1,10))
assert r['final']['fundedRewards'] == str(MAX*2)
# Deterministic generated traces; some deliberately attempt unauthorized,
# backwards-time, over-budget or replayed actions.
rng = random.Random(20261209)
for _ in range(120):
    terms = (0,rng.randrange(2,20),rng.randrange(0,6),rng.randrange(1,100))
    budget = rng.randrange(0,400)
    actions = []
    for _ in range(rng.randrange(1,17)):
        k = rng.randrange(5)
        if k == 0: actions.append('fund:'+str(rng.randrange(0,100)))
        elif k == 1: actions.append('time:'+str(rng.randrange(0,25)))
        elif k <= 3: actions.append(f'deposit:{rng.randrange(1,5)}:{rng.randrange(0,200)}:{rng.randrange(0,2)}')
        else: actions.append(f'exit:{rng.randrange(1,5)}:{rng.randrange(0,5)}:{rng.randrange(0,2)}')
    compare(budget,actions,terms)
# Successful multi-owner traces deliberately stress isolation and exit order.
for _ in range(50):
    owners = list(range(1,9))
    principals = [rng.randrange(1,1000) for _ in owners]
    actions = [f'deposit:{o}:{p}:1' for o,p in zip(owners,principals)]
    order = list(range(len(owners))); rng.shuffle(order)
    for slot,pid in enumerate(order,1):
        actions += ['time:'+str(slot),f'exit:{owners[pid]}:{pid}:1']
    r = compare(10000,actions,(0,10,1,100))
    assert r['ok'] and r['final']['principalClaims'] == '0' and r['final']['book'] == [None]*8
for args in [
    ['replay',0,10,1,0,100], ['replay',10,10,1,100,100],
    ['replay',0,10,1,100,MAX+1], ['replay',0,10,1,100,100,'deposit:1:-1:1'],
    ['replay',0,10,1,100,100,'deposit:1:1:2'],
    ['replay',0,10,1,100,100,*(['time:0']*65)],
]:
    native(args,2)
report = {'schema':1,'scope':'Lean versus independent Python accounting oracle; not SPL execution',
          'nativeSha256':hashlib.sha256(BIN.read_bytes()).hexdigest(),
          'oracleSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
          'cases':cases}
Path('farm-ledger-differential.json').write_text(json.dumps(report,indent=2)+'\n')
print(f'Farm ledger: {len(cases)} native Lean / Python differential scenarios passed, including multi-owner exits and u64 bounds.')

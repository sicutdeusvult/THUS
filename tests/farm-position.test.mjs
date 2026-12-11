import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, TERM, DELAY, depositRaw, readTotals, previewPosition, reward, thus } from '../src/lib/farm-position.mjs';

test('Farm amounts stay in six-decimal raw units, including the last microtoken', () => {
  assert.equal(depositRaw('300000'), 300000000000n);
  assert.equal(thus(depositRaw('300000.000001')), '300,000.000001 THUS');
  assert.equal(thus(depositRaw('500000.000000')), '500,000 THUS');
  assert.equal(thus(1n), '0.000001 THUS');
  for (const v of ['299999.999999','500000.000001','300000.0000000','300000.','3e5','300,000',' 300000','-300000','',300000]) {
    assert.equal(depositRaw(v), null);
  }
});

test('Farm preview keeps claim rounding, the seven-day wait and full-term reservation distinct', () => {
  const p = previewPosition('300000.000001', 0, 0, null);
  assert.equal(p.exit, DELAY);
  assert.equal(p.earned, 2100000000n);
  assert.equal(p.maximum, 109500000000n);
  assert.equal(previewPosition('300000',0,30,null).earned,11100000000n);
  const q = previewPosition('500000', TERM - 1, 3, null);
  assert.equal(q.earned, 5787n);
  assert.equal(q.afterClaim, 0n);
  assert.equal(q.exit, TERM - 1 + 10 * DAY);
  const end = previewPosition('300000', TERM - 1, 0, null);
  assert.equal(end.earned, 3472n);
  assert.equal(end.exit, TERM - 1 + DELAY);
  assert.ok(previewPosition('500000',TERM,0,null).error);
  assert.throws(() => reward(1n, DAY, DAY - 1));
  for (const days of [-1, 1.2, 366, Infinity]) assert.ok(previewPosition('300000',0,days,null).error);
});

test('Farm cumulative rounding across 366 withdrawal dates stays within the original reservation', () => {
  for (let d=0; d<=365; d++) {
    const r=previewPosition('499999.999999', 0, d, null);
    assert.equal(r.atRequest + r.afterClaim, r.earned);
    assert.equal(r.earned, 499999999999n * BigInt(Math.min(365,d+7)) / 1000n);
    assert.ok(r.afterClaim >= 0n && r.earned <= r.maximum);
  }
});

test('Farm rejects an over-cap deposit and reserves for the full term even on immediate request', () => {
  const state = { principal: 163700000000000n, free: 109500000000n };
  assert.ok(previewPosition('300000', 0, 0, state).earned);
  assert.match(previewPosition('300000.000001', 0, 0, state).error, /capacity/);
  assert.match(previewPosition('300000', 0, 0, { ...state, free: state.free - 1n }).error, /uncommitted/);
});

test('Farm ledger values reject malformed, unbalanced or mixed terminal totals', () => {
  const open={ principalRaw:'0', freeRaw:'60000000000000', paidRaw:'0', reservedRaw:'0', recoveredRaw:'0' };
  const closed={ ...open, freeRaw:'0', recoveredRaw:open.freeRaw };
  for (const invalid of [undefined, '00', '-1', 0, '1e3', '164000000000001']) {
    assert.equal(readTotals({...open, principalRaw:invalid},false),null);
  }
  assert.equal(readTotals({...open, paidRaw:'1'},false),null);
  assert.equal(readTotals(open,true),null);
  assert.equal(readTotals(closed,false),null);
  assert.equal(readTotals({...closed,principalRaw:'1'},true),null);
  assert.equal(readTotals(closed,true).recovered,60000000000000n);
  assert.equal(readTotals(open,false).free,60000000000000n);
});

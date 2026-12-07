// The kernel program (compiled from lean/Main.lean) and the JavaScript mirror, held to each other and to Meteora's own numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { check, findKernel, readMenu, kernelInput } from '../server/kernel.mjs';
import * as M from '../src/lib/mirror.mjs';
import BN from 'bn.js';
import { getFeeNumeratorOnExponentialFeeScheduler, getFeeNumeratorOnLinearFeeScheduler } from '@meteora-ag/dynamic-bonding-curve-sdk/math';

const menu = readMenu(); const kernel = findKernel({ fresh: true });
const bare = r => { const { kernel: _k, backend: _b, kernelSha256: _s, ...rest } = r; return rest; };
const spec = (over = {}) => ({ name: 'Sample Coin', ticker: 'SMPL', tax: 100, shield: 0, guard: 0, shares: [1], creatorSide: 8000, amount: 1_000_000_000, ...over });

test('the kernel program runs here and says what it is', { skip: !kernel && 'no kernel binary for this platform: run npm run lean:build' }, () => {
  assert.equal(kernel.versions.name, 'thus-kernel'); assert.match(kernel.versions.lean, /^4\./); assert.match(kernel.sha256, /^[0-9a-f]{64}$/);
});

test('lean/menu.json is the menu the Lean files state: Block 0 is 88%', () => {
  assert.equal(menu.block0Bps, 8800); assert.deepEqual(menu.taxMenu, [25, 50, 100, 150, 200, 250, 300, 400, 500, 1000]);
  assert.deepEqual(menu.shieldMenu, [0, 10, 20, 30]); assert.deepEqual(menu.guardMenu, [0, 100, 200, 500]); assert.equal(menu.shields.length, 30);
  assert.ok(menu.shields.every(s => s.cliff === 880_000_000));
});

test('the kernel and the mirror give the same answer on every menu choice, and on choices off the menu', { skip: !kernel && 'no kernel binary', timeout: 300_000 }, async () => {
  const shares = [[1], [8000, 2000], [5, 3, 2], [1, 1, 1, 1, 1, 1, 1, 1], [1, 1_000_000], [0], [1, 1, 1, 1, 1, 1, 1, 1, 1]];
  const amounts = [1, 1_000_000_000, 999_999_999_999_999]; const cases = [];
  for (const tax of [...menu.taxMenu, 123, 8800]) for (const shield of [...menu.shieldMenu, 15]) for (const guard of [...menu.guardMenu, 300]) for (const [i, sh] of shares.entries()) cases.push(spec({ tax, shield, guard, shares: sh, amount: amounts[(tax + shield + guard + i) % amounts.length] }));
  let good = 0; const queue = [...cases];
  const worker = async () => { for (let c = queue.pop(); c; c = queue.pop()) { const k = await check(c, { menu }); assert.equal(k.backend, 'lean'); assert.deepEqual(bare(k), bare(M.check(c, menu)), `differs on ${JSON.stringify(c)}`); if (k.ok) good++; } };
  await Promise.all(Array.from({ length: 8 }, worker));
  assert.ok(good > 500 && good < cases.length, `${good} of ${cases.length} launches were stated well`);
});

test('for a coin on chain too: the curve, the raise fee, the creator\'s side and what the chain cannot carry yet', { skip: !kernel && 'no kernel binary', timeout: 300_000 }, async () => {
  const cases = [];
  for (const tax of [25, 100, 1000]) for (const shield of [0, 20]) for (const guard of [0, 200]) for (const shares of [[1], [8000, 2000]]) for (const creatorSide of [8000, 8050, 10000, 10100]) for (const [openCap, gradCap] of [[50e9, 450e9], [450e9, 450e9], [1, 2], [0, 5]]) for (const raiseFee of [0, 10, 51]) for (const chain of [false, true]) cases.push(spec({ tax, shield, guard, shares, creatorSide, openCap, gradCap, raiseFee, chain }));
  let good = 0, onchain = 0; const queue = [...cases];
  const worker = async () => { for (let c = queue.pop(); c; c = queue.pop()) { const k = await check(c, { menu }); assert.equal(k.backend, 'lean'); assert.deepEqual(bare(k), bare(M.check(c, menu)), `differs on ${JSON.stringify(c)}`); if (k.ok) { good++; if (k.chain) { onchain++; assert.equal(k.onchain, true); assert.match(k.certificate, /theorem proven_onchain : ChainPromises launch := thus_onchain launch stated onchain/); } else assert.doesNotMatch(k.certificate, /onchain/); } } };
  await Promise.all(Array.from({ length: 8 }, worker));
  assert.ok(onchain > 20 && good > onchain && good < cases.length, `${good} of ${cases.length} stated well, ${onchain} of them for the chain`);
});

test('a coin on chain: one wallet, no Guard, a whole percent, and the pool\'s numbers in the plan', async () => {
  const r = await check(spec({ tax: 100, shield: 20, chain: true }), { menu }); assert.equal(r.ok, true); assert.equal(r.chain, true); assert.equal(r.onchain, true);
  assert.deepEqual([r.plan.creatorFeePct, r.plan.creatorLockedLp, r.plan.platformLockedLp, r.plan.graduatedFee, r.plan.openCap, r.plan.gradCap, r.plan.raiseFee, r.plan.supplyRaw], [80, 80, 20, 100, 50_000_000_000, 450_000_000_000, 0, 1_000_000_000_000_000]);
  const refused = async (over, why) => { const x = await check(spec({ chain: true, ...over }), { menu }); assert.equal(x.ok, false, JSON.stringify(over)); assert.equal(x.plan, undefined); assert.match(x.problems.join(' | '), why); return x; };
  await refused({ shares: [8000, 2000] }, /pays one wallet/); await refused({ guard: 200 }, /Guard is a model/); await refused({ creatorSide: 8050 }, /whole percent/);
  assert.equal((await check(spec({ shares: [8000, 2000], guard: 200, creatorSide: 8050 }), { menu })).ok, true, 'the same launch is stated well as a model: it is the chain that cannot carry it yet');
  assert.deepEqual((await check(spec({ chain: true, openCap: 450e9, gradCap: 450e9 }), { menu })).conditions.filter(c => !c.ok).map(c => c.id), ['curve']);
  assert.deepEqual((await check(spec({ chain: true, raiseFee: 51 }), { menu })).conditions.filter(c => !c.ok).map(c => c.id), ['raise']);
  assert.match((await check(spec({ name: 'ééééééééééééééééé' }), { menu })).problems.join(' '), /fit in 32 bytes/, 'seventeen two-byte letters are 34 bytes: more than a coin\'s record on chain holds');
  assert.equal((await check(spec({ name: 'éééééééééééééééé' }), { menu })).ok, true);
});

test('the schedule is, to the unit, what Meteora\'s own fee arithmetic gives: every Shield, every minute, and Block 0', async () => {
  let points = 0;
  for (const s of menu.shields) { const plan = (await check(spec({ tax: s.tax, shield: s.minutes }), { menu })).plan; assert.equal(plan.schedule.length, s.minutes + 1);
    for (let p = 0; p <= s.minutes; p++, points++) assert.equal(String(plan.schedule[p]), getFeeNumeratorOnExponentialFeeScheduler(new BN(s.cliff), new BN(s.reduction), p).toString(), `tax ${s.tax}, ${s.minutes} min, minute ${p}`);
    assert.equal(M.scheduleAt(plan, s.minutes + 7), plan.schedule[s.minutes]); }
  for (const tax of menu.taxMenu) { const plan = (await check(spec({ tax }), { menu })).plan; for (let p = 0; p <= 1; p++, points++) assert.equal(String(plan.schedule[p]), getFeeNumeratorOnLinearFeeScheduler(new BN(plan.cliff), new BN(plan.reduction), p).toString()); }
  assert.equal(points, 30 * 21 + 20);
});

test('the plan is what Meteora\'s SDK computes for the same inputs (the capture in tests/sdk-fee-params.json)', async () => {
  const cap = JSON.parse(fs.readFileSync(new URL('./sdk-fee-params.json', import.meta.url), 'utf8')); assert.equal(cap.peakBps, menu.block0Bps);
  for (const r of cap.exponential) { const p = (await check(spec({ tax: r.tax, shield: r.minutes }), { menu })).plan; assert.deepEqual([p.linear, p.cliff, p.periods, p.frequency, p.reduction, p.slotClock], [false, Number(r.cliff), r.periods, Number(r.frequency), Number(r.reduction), false]); }
  for (const r of cap.linear) { const p = (await check(spec({ tax: r.tax }), { menu })).plan; assert.deepEqual([p.linear, p.cliff, p.periods, p.frequency, p.reduction, p.slotClock], [true, Number(r.cliff), r.periods, Number(r.frequency), Number(r.reduction), true]); }
});

test('Block 0: a trade in the creation block pays 88%, and the next block pays the tax', async () => {
  const r = await check(spec({ tax: 100 }), { menu }); assert.equal(r.ok, true);
  assert.deepEqual(r.plan.schedule, [880_000_000, 10_000_000]); assert.equal(r.plan.firstSwapAtMinFee, false);
  assert.equal(r.preview.block0.fee, 880_000_000); assert.equal(r.preview.block0.net, 120_000_000); assert.equal(r.preview.settled.fee, 10_000_000);
  const b = r.preview.block0; assert.equal(b.protocol + b.claim, b.fee); assert.equal(b.creatorSide + b.platformSide, b.claim); assert.equal(b.payouts.reduce((a, x) => a + x, 0), b.creatorSide);
});

test('a Shield starts at 88%, only falls, and ends within 1.2 basis points of the tax', async () => {
  for (const tax of menu.taxMenu) for (const shield of [10, 20, 30]) {
    const s = (await check(spec({ tax, shield }), { menu })).plan.schedule; assert.equal(s.length, shield + 1); assert.equal(s[0], 880_000_000);
    for (let i = 1; i < s.length; i++) assert.ok(s[i] <= s[i - 1]);
    const end = s[s.length - 1]; assert.ok(end >= tax * 100_000 && end < tax * 100_000 + 120_000, `${tax}/${shield} ends at ${end}`);
  }
});

test('what is not stated well is refused, with the reason', async () => {
  const bad = async over => { const r = await check(spec(over), { menu }); assert.equal(r.ok, false); assert.equal(r.plan, undefined); assert.equal(r.certificate, undefined); return r; };
  assert.deepEqual((await bad({ tax: 123 })).conditions.filter(c => !c.ok).map(c => c.id), ['tax']);
  assert.deepEqual((await bad({ shield: 15 })).conditions.filter(c => !c.ok).map(c => c.id), ['shield']);
  assert.deepEqual((await bad({ guard: 300 })).conditions.filter(c => !c.ok).map(c => c.id), ['guard']);
  assert.deepEqual((await bad({ shares: [1, 1, 1, 1, 1, 1, 1, 1, 1] })).conditions.filter(c => !c.ok).map(c => c.id), ['wallets']);
  assert.deepEqual((await bad({ shares: [1, 1_000_000] })).conditions.filter(c => !c.ok).map(c => c.id), ['everyone']);
  assert.match((await bad({ name: 'two\nlines' })).problems.join(' '), /name must be/);
  assert.match((await bad({ ticker: 'lower' })).problems.join(' '), /ticker must be/);
  for (const name of ['a -/ axiom cheat : False /- b', 'back\\slash', 'quo"te', '']) assert.match((await bad({ name })).problems.join(' '), /name must be/, name);
});

test('a name can never add a line to what the kernel reads', async () => {
  const r = await check(spec({ name: 'x\ntax 25', ticker: 'OK' }), { menu }); assert.equal(r.ok, false); assert.equal(r.backend, 'none');
  assert.equal(kernelInput(spec()).split('\n').length, 9);
});

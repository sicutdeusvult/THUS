// The random tests (scripts/fuzz.mjs) and the model program they ask (lean/Model.lean): a short run of them, the same every time, and
// a run in which the model is made to answer wrongly, which has to be found.
import test from 'node:test';
import assert from 'node:assert/strict';
import { skip } from './helpers/chain.mjs';
import { runFuzz, rng, addTallies, fuzzMissing } from '../scripts/fuzz.mjs';
import { askModel, findModel, modelCandidates } from '../scripts/lib/model.mjs';
import { readManifest, sha256 } from '../server/proofs.mjs';
import { LEAN_DIR, platformDir } from '../server/kernel.mjs';
import fs from 'node:fs';
import path from 'node:path';

const model = await findModel(); const noModel = model ? false : 'no model program for this platform: run npm run lean:build';
const opts = { skip: skip || noModel, timeout: 240_000 };

test('the model program answers in the numbers of the Lean definitions', { skip: noModel }, async () => {
  assert.match(model.version, /^\d+\.\d+\.\d+$/); assert.ok(modelCandidates({ THUS_MODEL: '/x/y' })[0] === '/x/y');
  const ask = async lines => askModel(model.file, lines);
  assert.deepEqual(await ask(['plan 300 10 8000 50000000000 450000000000 50', 'plan 100 0 6500 50000000000 450000000000 0']),
    ['1 1 0 880000000 10 60 2867 0 80 80 20 300 50000000000 450000000000 50 1000000000000000', '1 1 1 880000000 1 1 870000000 1 65 65 35 100 50000000000 450000000000 0 1000000000000000']);
  /* Block 0 pays 88% in the creation block and the tax a block later; a referral is a fifth of Meteora's fifth, and only when one is named */
  assert.deepEqual(await ask(['trade 100 0 8000 0 0 1000000007 0', 'trade 100 0 8000 1 0 1000000007 1', 'trade 100 0 8000 1 0 1000000007 0', 'trade 100 0 8000 9999999 0 1 1']),
    ['0 880000000 880000007 704000006 176000001 0 563200004 140800002', '1 10000000 10000001 8000001 1600000 400000 6400000 1600001', '1 10000000 10000001 8000001 2000000 0 6400000 1600001', '9999999 10000000 1 1 0 0 0 1']);
  /* a Shield counts seconds, a minute a step, and stays at its last step */
  const shield = await ask(['trade 300 10 8000 5 59 1234567891 0', 'trade 300 10 8000 5 60 1234567891 0', 'trade 300 10 8000 5 600 1234567891 0', 'trade 300 10 8000 5 99999 1234567891 0']);
  assert.deepEqual(shield.map(l => l.split(' ').slice(0, 2).join(' ')), ['0 880000000', '1 627704000', '10 30005779', '1666 30005779']);
  /* the raise: the platform's part, what Meteora's program keeps of the pool's part, and what the pool locks */
  assert.deepEqual(await ask(['raise 128571428571 50', 'raise 112500000000 0', 'raise 115384615384 10']), ['64285714286 64285714285 128571428 64157142858', '112500000000 0 225000000 112275000000', '103846153846 11538461538 207692307 103638461539']);
  assert.deepEqual(await ask(['pool 300 1234567891', 'pool 300 7', 'pool 25 1']), ['30000000 37037037 29629630 7407407', '30000000 1 1 0', '2500000 1 1 0']);
  /* what it cannot read it says, one line for one line */
  assert.deepEqual(await ask(['trade 77 0 8000 1 0 5 0', 'trade 1 2', 'plan x', 'nonsense', '', 'raise 1 2 3']), ['err the launch is not stated well', 'err trade takes seven whole numbers', 'err plan takes six whole numbers', 'err the line starts with plan, trade, pool, raise or version', 'err the line starts with plan, trade, pool, raise or version', 'err raise takes two whole numbers']);
  assert.deepEqual(await ask([]), []);
});

test('the model program that is shipped is the one the manifest names, built from lean/Model.lean as it is', { skip: noModel }, () => {
  const man = readManifest(); const where = platformDir(); const shipped = path.join(LEAN_DIR, 'bin', where, process.platform === 'win32' ? 'thus-model.exe' : 'thus-model');
  if (!fs.existsSync(shipped)) return; /* a platform the package ships no programs for */
  const named = man.model?.[where]; assert.ok(named, 'the manifest names the model program'); assert.equal(named.source, sha256(fs.readFileSync(path.join(LEAN_DIR, 'Model.lean'), 'utf8').replace(/\r/g, '')));
  assert.equal(named.bytes, fs.statSync(shipped).size); assert.match(named.sha256, /^[0-9a-f]{64}$/); assert.match(named.version, /^\d+\.\d+\.\d+$/);
});

test('a seed gives the same run, and tallies add up', () => {
  const a = rng('x'), b = rng('x'), c = rng('y'); const xs = Array.from({ length: 50 }, () => a()); assert.deepEqual(xs, Array.from({ length: 50 }, () => b())); assert.notDeepEqual(xs, Array.from({ length: 50 }, () => c())); assert.ok(xs.every(v => v >= 0 && v < 1));
  const t = (over = {}) => ({ seed: 's', launches: 2, trades: 10, graduations: 1, refused: 3, compared: 100, differences: 0, first: null, reasons: { small: 2 }, seconds: 7, ...over });
  assert.deepEqual(addTallies([t(), t({ seed: 'r', differences: 2, first: { what: 'fee' }, reasons: { small: 1, other: 4 }, seconds: 9 })]), { seed: 's,r', launches: 4, trades: 20, graduations: 2, refused: 6, compared: 200, differences: 2, first: { what: 'fee' }, reasons: { small: 3, other: 4 }, seconds: 9 });
});

test("random launches and trades through Meteora's own program: every number is what the Lean model and Meteora's SDK say", opts, async () => {
  assert.equal(await fuzzMissing(), '');
  const t = await runFuzz({ seed: 'thus-test-1', maxTrades: 160, seconds: 200, gradChance: 0.5, modelFile: model.file });
  assert.equal(t.differences, 0, JSON.stringify(t.first)); assert.equal(t.first, null); assert.equal(t.trades, 160); assert.ok(t.launches >= 3, `${t.launches} launches`); assert.ok(t.graduations >= 1, 'a coin was taken through graduation');
  assert.ok(t.compared > 160 * 14, `${t.compared} numbers compared`); assert.equal(t.seed, 'thus-test-1');
  /* the same seed makes the same trades */
  const again = await runFuzz({ seed: 'thus-test-1', maxTrades: 160, seconds: 200, gradChance: 0.5, modelFile: model.file });
  assert.deepEqual([again.launches, again.trades, again.graduations, again.refused, again.compared, again.differences], [t.launches, t.trades, t.graduations, t.refused, t.compared, 0]);
});

test('a model that is one lamport off is found, and the first difference says where', opts, async () => {
  let seen = 0; const offByOne = (line, answer) => { if (!line.startsWith('trade ') || ++seen !== 7) return answer; const a = answer.split(' '); a[2] = String(BigInt(a[2]) + 1n); return a.join(' '); };
  const t = await runFuzz({ seed: 'thus-test-2', maxTrades: 40, seconds: 120, gradChance: 0, modelFile: model.file, tamper: offByOne });
  assert.ok(t.differences >= 2, 'the chain and the SDK both disagree with the wrong number'); assert.equal(t.first.what, 'the fee the pool charged'); assert.equal(BigInt(t.first.model) - BigInt(t.first.got), 1n);
  assert.match(t.first.line, /^trade \d+ \d+ \d+ \d+ \d+ \d+ [01]$/); assert.ok(menuHas(t.first.coin));
  /* an answer that is not numbers at all is a difference too */
  const broken = await runFuzz({ seed: 'thus-test-3', maxTrades: 8, seconds: 60, gradChance: 0, modelFile: model.file, tamper: (line, a) => (line.startsWith('plan ') ? 'err the launch is not stated well' : a) });
  assert.ok(broken.differences >= 1); assert.equal(broken.first.what, "the model program's answer");
});
const menuHas = c => Number.isInteger(c?.tax) && Number.isInteger(c?.shield) && Number.isInteger(c?.creatorSide);

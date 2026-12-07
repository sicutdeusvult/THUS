// What the site may say about the proofs: only what the Lean files and the manifest say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LEAN_DIR, findKernel, readMenu, check, leanCheck } from '../server/kernel.mjs';
import * as P from '../server/proofs.mjs';
import { shieldLean, SHIELD_FILE } from '../scripts/shield-menu.mjs';

const lake = process.env.LAKE || 'lake'; const haveLean = spawnSync(lake, ['--version'], { encoding: 'utf8' }).status === 0;

test('the sources keep the rules: nothing stated without a proof, nothing imported from outside', () => {
  const lint = P.lintProofs(); assert.deepEqual(lint.problems, []); assert.ok(lint.theorems >= 90);
});

test('the Shield menu on disk is what the capture gives', () => {
  assert.equal(fs.readFileSync(SHIELD_FILE, 'utf8').replace(/\r/g, ''), shieldLean());
});

test('Lean checked exactly the files that are here, and every theorem rests on Lean\'s own axioms only', () => {
  const v = P.proofsView(); assert.equal(v.problem, null); assert.ok(v.checked); assert.equal(v.counts.proven, v.counts.theorems);
  assert.equal(v.counts.promisesProven, v.counts.promises); assert.ok(v.counts.promises >= 20);
  assert.equal(v.counts.chainPromisesProven, v.counts.chainPromises); assert.equal(v.counts.chainPromises, 7); assert.ok(v.chainPromises.every(p => p.module === 'Chain' && p.words && p.proven));
  for (const m of v.modules) for (const t of m.theorems) assert.ok(t.axioms.every(a => P.ALLOWED_AXIOMS.includes(a)), t.name);
  assert.ok(v.modules.find(m => m.id === 'block0').theorems.some(t => t.short === 'creation_block_pays_88' && /88%/.test(t.words)));
});

test('a changed source stops everything from being shown as proven', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-lean-')); fs.cpSync(LEAN_DIR, tmp, { recursive: true, filter: f => !f.includes(`${path.sep}.lake`) && !f.includes(`${path.sep}bin`) });
  const file = path.join(tmp, 'Thus', 'Block0.lean'); fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('def bps : Nat := 8800', 'def bps : Nat := 8700'));
  const v = P.proofsView({ dir: tmp }); assert.equal(v.checked, null); assert.match(v.problem, /Thus\/Block0\.lean/); assert.equal(v.counts.proven, 0); assert.equal(v.counts.promisesProven, 0);
  fs.rmSync(path.join(tmp, 'manifest.json')); assert.match(P.proofsView({ dir: tmp }).problem, /not checked/);
});

test('the lint catches a theorem that is stated and not proven', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-lean-')); fs.cpSync(LEAN_DIR, tmp, { recursive: true, filter: f => !f.includes(`${path.sep}.lake`) && !f.includes(`${path.sep}bin`) });
  fs.appendFileSync(path.join(tmp, 'Thus', 'Fee.lean'), '\ntheorem free_money (a : Nat) : a < a := by sorry\n');
  assert.match(P.lintProofs(tmp).problems.join('\n'), /Thus\/Fee\.lean uses `sorry`/);
});

test('only the listed sources can be read through the API', () => {
  assert.equal(P.proofSource('../package.json'), null); assert.equal(P.proofSource('Thus/../../server.mjs'), null);
  const s = P.proofSource('Thus/Block0.lean'); assert.match(s.text, /def bps : Nat := 8800/); assert.equal(s.checked, true);
});

test('the shipped kernel binary is the one the manifest names', { skip: !(process.platform === 'linux' && process.arch === 'x64') && 'the shipped binary is for linux-x64' }, () => {
  const man = P.readManifest(); const k = findKernel({ fresh: true, env: { THUS_KERNEL: path.join(LEAN_DIR, 'bin', 'linux-x64', 'thus-kernel') } });
  assert.equal(k.sha256, man.kernel['linux-x64'].sha256);
});

test('a certificate is a Lean file that Lean itself accepts, on Lean\'s own axioms', { skip: !haveLean && 'Lean is not installed here', timeout: 180_000 }, async () => {
  const menu = readMenu();
  for (const over of [{}, { tax: 25, shield: 30, guard: 500, shares: [1, 2, 3, 4, 5, 6, 7, 8] }, { name: 'Ünïcode ok', ticker: 'A1', tax: 1000, shield: 10 }, { chain: true, tax: 100, shield: 20 }, { chain: true, tax: 1000, creatorSide: 5000, openCap: 30e9, gradCap: 300e9, raiseFee: 10 }]) {
    const r = await check({ name: 'Sample Coin', ticker: 'SMPL', tax: 100, shield: 0, guard: 0, shares: [1], creatorSide: 8000, amount: 1, ...over }, { menu }); assert.equal(r.ok, true);
    const c = await leanCheck(r.certificate); assert.equal(c.checked, true, c.reason); assert.ok(c.axioms.every(a => P.ALLOWED_AXIOMS.includes(a))); assert.deepEqual(c.theorems, over.chain ? ['proven', 'proven_onchain'] : ['proven']);
  }
  const chain = (await check({ name: 'Sample Coin', ticker: 'SMPL', tax: 100, shield: 0, guard: 0, shares: [1], creatorSide: 8000, amount: 1, chain: true }, { menu })).certificate;
  assert.equal((await leanCheck(chain.replace('shares := [1]', 'shares := [1, 1]'))).checked, false, 'two wallets are stated well and are not fit for the chain: Lean must refuse the second theorem');
  assert.equal((await leanCheck(chain.replace('#print axioms proven_onchain\n', ''))).checked, false, 'a chain certificate that does not ask Lean about its pool is not one');
  const forged = (await check({ name: 'Sample Coin', ticker: 'SMPL', tax: 100, shield: 0, guard: 0, shares: [1], creatorSide: 8000, amount: 1 }, { menu })).certificate.replace('tax := 100', 'tax := 123');
  assert.equal((await leanCheck(forged)).checked, false, 'a certificate for a launch that is not stated well must not check');
});

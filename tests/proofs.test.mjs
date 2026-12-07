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
/* THUS Lean is a Lean with the `thus` tool beside it. Where the Lean on hand is another one, or none, the tests that need the tool are skipped. */
const thusTool = (() => { if (!haveLean) return null; const r = spawnSync(lake, ['env', 'lean', '--print-prefix'], { cwd: LEAN_DIR, encoding: 'utf8' }); const tool = path.join(String(r.stdout || '').trim(), 'bin', 'thus'); return r.status === 0 && fs.existsSync(tool) ? tool : null; })();
const noTool = !thusTool && 'THUS Lean is not installed here';

test('the sources keep the rules: nothing stated without a proof, nothing imported from outside', () => {
  const lint = P.lintProofs(); assert.deepEqual(lint.problems, []); assert.ok(lint.theorems >= 90);
});

test('the reader of the sources finds a theorem whatever it begins with, and every theorem the manifest names', () => {
  const read = P.leanTheorems('namespace A\n/-- One. -/\ntheorem one (n : Nat) : n = n := rfl\n/-- Two. -/\n@[simp] theorem two : (2 : Nat) = 2 := rfl\n/-- Three. -/\n@[simp]\ntheorem three {n : Nat} : n = n := rfl\n@[simp, grind] protected theorem B.four : True := trivial\ndef five : Nat := 5\nend A\n');
  assert.deepEqual(read.map(t => [t.name, t.doc, t.statement]), [['A.one', 'One.', 'one (n : Nat) : n = n'], ['A.two', 'Two.', 'two : (2 : Nat) = 2'], ['A.three', 'Three.', 'three {n : Nat} : n = n'], ['A.B.four', '', 'B.four : True']]);
  /* the two that begin with an attribute went uncounted until 0.3.0: 110 were shown of the 112 Lean has */
  const inSources = P.leanFiles().filter(f => f.startsWith('Thus/')).flatMap(f => P.leanTheorems(fs.readFileSync(path.join(LEAN_DIR, f), 'utf8')).map(t => t.name)).sort();
  assert.ok(inSources.includes('Thus.sumTo_zero') && inSources.includes('Thus.sumTo_succ'));
  assert.deepEqual(inSources, Object.keys(P.readManifest().theorems).sort()); assert.equal(P.proofsView().counts.theorems, inSources.length);
});

test('the manifest was written by the Lean the proofs are pinned to, and says what its audit walked', () => {
  const man = P.readManifest(); const pinned = fs.readFileSync(path.join(LEAN_DIR, 'lean-toolchain'), 'utf8').trim();
  assert.equal(man.toolchain, pinned); assert.ok(man.lean.includes(`version ${pinned.split(':v')[1]},`), man.lean);
  assert.deepEqual(P.officialOf('sicutdeusvult/thus-lean:v4.36.0-thus.1'), { version: '4.36.0', toolchain: 'leanprover/lean4:v4.36.0' }); assert.equal(P.officialOf('leanprover/lean4:v4.36.0'), null);
  const v = P.proofsView(); const official = P.officialOf(pinned); assert.equal(v.checked.toolchain, pinned); assert.equal(v.checked.official, official ? official.toolchain : null);
  /* a THUS Lean audits what it builds; with the official Lean pinned instead there is no audit, and the manifest says nothing of a library */
  if (!official) return assert.equal(v.checked.library, null);
  assert.ok(v.checked.library.declarations > v.counts.theorems); assert.ok(v.checked.library.modules >= P.MODULES.length); assert.equal(typeof v.checked.library.inToolchain, 'boolean');
});

test('a page may print the one-command check only when the manifest says the toolchain carries these very files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-lean-')); fs.cpSync(LEAN_DIR, tmp, { recursive: true, filter: f => !f.includes(`${path.sep}.lake`) && !f.includes(`${path.sep}bin`) });
  const file = path.join(tmp, 'manifest.json'); const man = JSON.parse(fs.readFileSync(file, 'utf8')); const write = m => fs.writeFileSync(file, JSON.stringify(m)); const walked = { declarations: 610, modules: 11 };
  write({ ...man, library: { ...walked, inToolchain: true } }); assert.deepEqual(P.proofsView({ dir: tmp }).checked.library, { ...walked, inToolchain: true });
  write({ ...man, library: { ...walked, inToolchain: false } }); assert.equal(P.proofsView({ dir: tmp }).checked.library.inToolchain, false);
  write({ ...man, library: { ...walked, inToolchain: 'yes' } }); assert.equal(P.proofsView({ dir: tmp }).checked.library.inToolchain, false, 'only true is true');
  write({ ...man, library: { inToolchain: true } }); assert.equal(P.proofsView({ dir: tmp }).checked.library, null, 'a library that does not say what was walked says nothing');
  /* a manifest written before there was an audit: still a manifest, with nothing said about a library */
  const { library, ...old } = man; write(old); const v = P.proofsView({ dir: tmp }); assert.ok(v.checked); assert.equal(v.checked.library, null); assert.equal(v.counts.proven, v.counts.theorems);
  write({ ...old, toolchain: 'leanprover/lean4:v4.36.0' }); assert.equal(P.proofsView({ dir: tmp }).checked.official, null);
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

test('THUS Lean alone checks a certificate, from a folder with nothing else in it, and refuses one with a number changed', { skip: noTool, timeout: 180_000 }, async () => {
  const menu = readMenu(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-buyer-')); const env = { ...process.env }; delete env.LEAN_PATH;
  const run = file => spawnSync(thusTool, ['check', file], { cwd: dir, env, encoding: 'utf8' });
  for (const [file, over] of [['SMPL.lean', { chain: true, shield: 20 }], ['PREV.lean', { tax: 25, guard: 500, shares: [1, 2, 3] }]]) {
    const r = await check({ name: 'Sample Coin', ticker: 'SMPL', tax: 100, shield: 0, guard: 0, shares: [1], creatorSide: 8000, amount: 1, ...over }, { menu }); assert.equal(r.ok, true);
    fs.writeFileSync(path.join(dir, file), r.certificate); const said = run(file);
    assert.equal(said.status, 0, said.stdout + said.stderr); assert.match(said.stdout, /^'proven' depends on axioms: \[propext, Classical\.choice, Quot\.sound\]$/m); assert.match(said.stdout, /^ok: every proof is finished and rests on nothing but Lean's own three axioms$/m);
    if (over.chain) assert.match(said.stdout, /^'proven_onchain' depends on axioms: /m);
  }
  fs.writeFileSync(path.join(dir, 'FORGED.lean'), fs.readFileSync(path.join(dir, 'SMPL.lean'), 'utf8').replace('tax := 100', 'tax := 123'));
  const forged = run('FORGED.lean'); assert.equal(forged.status, 1); assert.match(forged.stdout, /^NOT ok: Lean did not accept FORGED\.lean$/m);
  fs.writeFileSync(path.join(dir, 'UNFINISHED.lean'), 'import Thus\nopen Thus\ntheorem free_money (a : Nat) : a < a := by sorry\n');
  const unfinished = run('UNFINISHED.lean'); assert.equal(unfinished.status, 1); assert.match(unfinished.stdout, /^NOT ok: /m); assert.match(unfinished.stdout, /`free_money` is not proven: it uses `sorry`/);
});

test('THUS Lean\'s audit of this build names the theorems the manifest names, each on the same axioms', { skip: noTool, timeout: 300_000 }, async () => {
  assert.equal((await leanCheck((await check({ name: 'Sample Coin', ticker: 'SMPL', tax: 100, shield: 0, guard: 0, shares: [1], creatorSide: 8000, amount: 1 }, { menu: readMenu() })).certificate)).checked, true, 'the package is built');
  const said = spawnSync(lake, ['env', thusTool, 'audit', '--json', 'Thus'], { cwd: LEAN_DIR, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }); assert.equal(said.status, 0, said.stderr);
  const audit = JSON.parse(said.stdout); const man = P.readManifest(); assert.equal(audit.ok, true); assert.deepEqual(audit.findings, []);
  assert.deepEqual(Object.keys(audit.theorems).sort(), Object.keys(man.theorems).sort());
  for (const [name, axioms] of Object.entries(audit.theorems)) assert.deepEqual([...axioms].sort(), man.theorems[name], name);
  if (man.library) { assert.equal(audit.declarations, man.library.declarations); assert.equal(audit.modules.length, man.library.modules); }
});

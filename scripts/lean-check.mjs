#!/usr/bin/env node
// The Lean side, checked.
//
//   npm run lean:lint      no Lean needed. The sources against the rules: nothing stated without a proof (sorry, an axiom, native_decide
//                          and the like), nothing imported from outside, the Shield menu is what the capture gives. Part of `npm run check`.
//   npm run lean:build     needs Lean. Builds every proof and the kernel program, asks Lean which axioms each theorem rests on, and only if
//                          every one rests on nothing but Lean's own three does it write lean/manifest.json (the Lean version, the hash of
//                          every source, the axioms theorem by theorem), lean/menu.json (the menus, printed by the kernel program itself)
//                          and the kernel binary for this platform under lean/bin/.
//   npm run lean:verify    needs Lean. The same build, changing nothing: are the manifest and the menu that are checked in what this
//                          build gives? What CI runs.
//
// Lean: install elan (https://lean-lang.org/install/manual), which reads lean/lean-toolchain and fetches that version; or put a Lean release's bin
// directory on the PATH; or point LAKE at its `lake`. Exit code 0 when all is well, 1 when something is wrong, 2 when Lean is not here.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { LEAN_DIR, platformDir } from '../server/kernel.mjs';
import { ALLOWED_AXIOMS, MANIFEST_VERSION, lintProofs, readManifest, hashSources, leanFiles, leanTheorems, proofsView } from '../server/proofs.mjs';
import { shieldLean, SHIELD_FILE } from './shield-menu.mjs';

const args = new Set(process.argv.slice(2)); const build = args.has('--build'), verify = args.has('--verify'); const lake = process.env.LAKE || 'lake';
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };
const run = (argv, opts = {}) => spawnSync(lake, argv, { cwd: LEAN_DIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
const read = f => fs.readFileSync(path.join(LEAN_DIR, f), 'utf8').replace(/\r/g, '');

const lint = lintProofs(); if (!lint.ok) fail(`lean: ${lint.problems.length} problem(s)\n` + lint.problems.map(p => `  - ${p}`).join('\n'));
if (fs.readFileSync(SHIELD_FILE, 'utf8').replace(/\r/g, '') !== shieldLean()) fail('lean: lean/Thus/Shield.lean is not what the capture gives. Run: node scripts/shield-menu.mjs');
console.log(`lean: ${lint.theorems} theorems in ${lint.files} files. The sources keep the rules.`);

if (!build && !verify) {
  const v = proofsView();
  console.log(v.checked ? `lean: ${v.counts.proven} of ${v.counts.theorems} theorems proven, by ${v.checked.lean.split(',')[0]}) on ${v.checked.at.slice(0, 10)}; the files are the ones it checked.` : `lean: ${v.problem}. Nothing is shown as proven. Run: npm run lean:build`);
  process.exit(0);
}

const version = run(['env', 'lean', '--version']);
if (version.error || version.status !== 0) fail(`lean: Lean is not here (${lake}: ${String(version.error?.code || version.stderr || 'no answer').trim().slice(0, 160)}).\nInstall elan (https://lean-lang.org/install/manual) and run this again, or set LAKE to the path of a Lean release's lake.`, 2);
const lean = version.stdout.trim().split('\n')[0]; const toolchain = read('lean-toolchain').trim(); const want = toolchain.split(':v')[1] || '';
if (!want || !lean.includes(`version ${want},`)) fail(`lean: the proofs are pinned to ${toolchain} and this is ${lean}. A manifest says which Lean checked the files, so it is written by that one only.`);

console.log(`lean: building with ${lean}`);
const built = run(['build']); const log = `${built.stdout || ''}${built.stderr || ''}`;
if (built.status !== 0) fail(`lean: the build failed. Nothing is proven until it passes.\n${log.split('\n').filter(l => !/^(trace|info):/.test(l)).join('\n').trim()}`);
if (/declaration uses [`']sorry/.test(log)) fail(`lean: a declaration uses sorry.\n${log}`);

/* which axioms does each theorem rest on? Lean answers, theorem by theorem */
const names = leanFiles().filter(f => f.startsWith('Thus/')).flatMap(f => leanTheorems(read(f)).map(t => t.name));
const audit = path.join(LEAN_DIR, '.lake', 'Audit.lean'); fs.writeFileSync(audit, `import Thus\n${names.map(n => `#print axioms ${n}`).join('\n')}\n`);
const asked = run(['env', 'lean', audit]); if (asked.status !== 0) fail(`lean: Lean could not answer for the axioms.\n${asked.stdout}${asked.stderr}`);
const theorems = {}; for (const m of asked.stdout.matchAll(/'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])/g)) theorems[m[1]] = m[3] ? m[3].split(',').map(a => a.trim()).filter(Boolean).sort() : [];
const missing = names.filter(n => !(n in theorems)); if (missing.length) fail(`lean: Lean gave no answer for ${missing.length} theorem(s): ${missing.slice(0, 8).join(', ')}`);
const outside = Object.entries(theorems).filter(([, ax]) => ax.some(a => !ALLOWED_AXIOMS.includes(a)));
if (outside.length) fail('lean: these rest on more than Lean\'s own axioms, so they are not proofs here:\n' + outside.map(([n, ax]) => `  - ${n}: ${ax.filter(a => !ALLOWED_AXIOMS.includes(a)).join(', ')}`).join('\n'));

/* the kernel program this build made, and what it says the menus are */
const exe = process.platform === 'win32' ? 'thus-kernel.exe' : 'thus-kernel'; const builtKernel = path.join(LEAN_DIR, '.lake', 'build', 'bin', exe);
if (!fs.existsSync(builtKernel)) fail('lean: the build made no kernel program');
const menuRun = spawnSync(builtKernel, ['menu'], { encoding: 'utf8' }); if (menuRun.status !== 0) fail(`lean: the kernel program does not run: ${menuRun.stderr}`);
const menuText = JSON.stringify(JSON.parse(menuRun.stdout), null, 1) + '\n';

const have = readManifest(); const where = platformDir(); const shipped = path.join(LEAN_DIR, 'bin', where, exe);
const fresh = { version: MANIFEST_VERSION, toolchain, lean, checkedAt: new Date().toISOString(), sources: hashSources(), theorems: Object.fromEntries(Object.keys(theorems).sort().map(n => [n, theorems[n]])), kernel: { ...(have && !have.problem ? have.kernel : {}) } };
const rest = Object.values(theorems).filter(ax => ax.length).length;
console.log(`lean: Lean checked ${names.length} theorems. ${names.length - rest} rest on no axiom at all, ${rest} on Lean's own (${ALLOWED_AXIOMS.filter(a => Object.values(theorems).some(ax => ax.includes(a))).join(', ')}). None on anything else.`);

if (verify) {
  if (!have) fail('lean: no lean/manifest.json is checked in, so there is nothing to hold to this build. Run: npm run lean:build'); if (have.problem) fail(`lean: ${have.problem}`);
  const diff = []; if (have.toolchain !== fresh.toolchain) diff.push(`toolchain: the manifest says ${have.toolchain}`);
  for (const f of new Set([...Object.keys(have.sources), ...Object.keys(fresh.sources)])) if (have.sources[f] !== fresh.sources[f]) diff.push(`${f}: ${have.sources[f] ? (fresh.sources[f] ? 'changed since the manifest was written' : 'in the manifest, not in the files') : 'not in the manifest'}`);
  for (const n of new Set([...Object.keys(have.theorems), ...Object.keys(fresh.theorems)])) if (JSON.stringify(have.theorems[n]) !== JSON.stringify(fresh.theorems[n])) diff.push(`${n}: the manifest says ${JSON.stringify(have.theorems[n] ?? null)}, Lean says ${JSON.stringify(fresh.theorems[n] ?? null)}`);
  const menuHave = fs.existsSync(path.join(LEAN_DIR, 'menu.json')) ? fs.readFileSync(path.join(LEAN_DIR, 'menu.json'), 'utf8').replace(/\r/g, '') : ''; if (menuHave !== menuText) diff.push('menu.json is not what the kernel program prints');
  if (diff.length) fail(`lean: what is checked in is not what this build gives:\n${diff.map(d => `  - ${d}`).join('\n')}\nRun: npm run lean:build`);
  console.log(`lean: the manifest that is checked in (${have.checkedAt}) is what this build gives.`);
  /* and the kernel program that is shipped for this platform: is it this build's, byte for byte? Said, not required: another linker or strip gives other bytes for the same program */
  if (fs.existsSync(shipped)) {
    const mine = path.join(LEAN_DIR, '.lake', `${exe}.stripped`); fs.copyFileSync(builtKernel, mine); if (process.platform !== 'win32') spawnSync('strip', [mine]);
    const sha = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex'); const named = have.kernel?.[where]?.sha256;
    console.log(sha(mine) === sha(shipped) ? `lean: the kernel program shipped in lean/bin/${where} is what this build gives, byte for byte${named === sha(shipped) ? ', and the one the manifest names' : ''}.`
      : `lean: the kernel program shipped in lean/bin/${where} is not byte for byte what this build gives. Another linker or strip can explain that; npm run lean:build ships this build's.`);
  }
} else {
  fs.mkdirSync(path.dirname(shipped), { recursive: true }); fs.copyFileSync(builtKernel, shipped);
  if (process.platform !== 'win32') { spawnSync('strip', [shipped]); fs.chmodSync(shipped, 0o755); }
  const bytes = fs.readFileSync(shipped); fresh.kernel[where] = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, sources: createHash('sha256').update(JSON.stringify(fresh.sources)).digest('hex') };
  fs.writeFileSync(path.join(LEAN_DIR, 'menu.json'), menuText); fs.writeFileSync(path.join(LEAN_DIR, 'manifest.json'), JSON.stringify(fresh, null, 2) + '\n');
  console.log(`lean: wrote lean/manifest.json, lean/menu.json and lean/bin/${where}/${exe} (${(bytes.length / 1e6).toFixed(1)} MB)`);
}
const v = proofsView(); console.log(`lean: ${v.counts.proven} of ${v.counts.theorems} theorems, ${v.counts.promisesProven} of ${v.counts.promises} promises and ${v.counts.chainPromisesProven} of ${v.counts.chainPromises} promises for a coin on chain proven.`);
process.exit(0);

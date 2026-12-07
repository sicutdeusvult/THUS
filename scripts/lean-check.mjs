#!/usr/bin/env node
// The Lean side, checked.
//
//   npm run lean:lint      no Lean needed. The sources against the rules: nothing stated without a proof (sorry, an axiom, native_decide
//                          and the like), nothing imported from outside, the Shield menu is what the capture gives. Part of `npm run check`.
//   npm run lean:build     needs THUS Lean. Builds every proof and the kernel program and asks Lean which axioms each theorem rests on. Then
//                          THUS Lean's own audit walks every declaration of the library in Lean's kernel: every proof finished, nothing taken
//                          from compiled code, no axiom but Lean's own three, and its theorems the very ones this script read in the sources.
//                          Only then does it write lean/manifest.json (the Lean version, the hash of every source, the axioms theorem by
//                          theorem, what the audit walked), lean/menu.json (the menus, printed by the kernel program itself) and the kernel
//                          binary for this platform under lean/bin/, with the model program beside it (lean/Model.lean: what the random
//                          tests ask what a trade pays).
//   npm run lean:verify    needs Lean. The same build, changing nothing: are the manifest and the menu that are checked in what this
//                          build gives? What CI runs. It also takes the official Lean that THUS Lean is built from, as a second opinion on
//                          any machine: ELAN_TOOLCHAIN=leanprover/lean4:v4.36.0 npm run lean:verify
//
// Lean: THUS Lean, the version named in lean/lean-toolchain (https://github.com/sicutdeusvult/thus-lean). It is Lean's own source, unchanged, with
// THUS's theorems and the `thus` tool added, built for Linux x86-64: on Windows, run this in WSL. Install elan (https://lean-lang.org/install/manual),
// which reads lean/lean-toolchain and fetches it; or unpack a release and point LAKE at its `lake`. With the official Lean named in
// lean/lean-toolchain instead, lean:build still writes a manifest: without the audit, and the site then prints no one-command check.
// Exit code 0 when all is well, 1 when something is wrong, 2 when Lean is not here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { LEAN_DIR, platformDir, check } from '../server/kernel.mjs';
import { ALLOWED_AXIOMS, MANIFEST_VERSION, lintProofs, readManifest, hashSources, leanFiles, leanTheorems, proofsView, sha256, officialOf } from '../server/proofs.mjs';
import { leanName } from '../src/lib/toolchain.mjs';
import { shieldLean, SHIELD_FILE } from './shield-menu.mjs';

const args = new Set(process.argv.slice(2)); const build = args.has('--build'), verify = args.has('--verify'); const lake = process.env.LAKE || 'lake';
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };
const run = (argv, opts = {}) => spawnSync(lake, argv, { cwd: LEAN_DIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
const read = f => fs.readFileSync(path.join(LEAN_DIR, f), 'utf8').replace(/\r/g, '');

const lint = lintProofs(); if (!lint.ok) fail(`lean: ${lint.problems.length} problem(s)\n` + lint.problems.map(p => `  - ${p}`).join('\n'));
if (fs.readFileSync(SHIELD_FILE, 'utf8').replace(/\r/g, '') !== shieldLean()) fail('lean: lean/Thus/Shield.lean is not what the capture gives. Run: node scripts/shield-menu.mjs');
console.log(`lean: ${lint.theorems} theorems in ${lint.files} files. The sources keep the rules.`);
/* the model program that is shipped was built from lean/Model.lean as it was then: one that changed since is said, with or without Lean here */
const modelSource = fs.existsSync(path.join(LEAN_DIR, 'Model.lean')) ? sha256(read('Model.lean')) : null;
{ const m = readManifest(); const old = m && !m.problem && m.model ? Object.entries(m.model).filter(([, x]) => x.source !== modelSource).map(([w]) => w) : [];
  if (old.length && !build) fail(`lean: lean/Model.lean changed since the model program was built (${old.join(', ')}). The random tests would ask an old program. Run: npm run lean:build`); }

if (!build && !verify) {
  const v = proofsView();
  console.log(v.checked ? `lean: ${v.counts.proven} of ${v.counts.theorems} theorems proven, by ${leanName(v.checked)} on ${v.checked.at.slice(0, 10)}; the files are the ones it checked.` : `lean: ${v.problem}. Nothing is shown as proven. Run: npm run lean:build`);
  process.exit(0);
}

const toolchain = read('lean-toolchain').trim(); const want = toolchain.split(':v')[1] || ''; const official = officialOf(toolchain);
const elsewhere = process.platform === 'linux' && process.arch === 'x64' ? '' : `\nTHUS Lean is built for Linux x86-64: on Windows, run this in WSL.${official ? ` The same proofs can be checked on this machine by the official Lean it is built from: set ELAN_TOOLCHAIN=${official.toolchain} and run npm run lean:verify.` : ''}`;
const version = run(['env', 'lean', '--version']);
if (version.error || version.status !== 0) fail(`lean: Lean is not here (${lake}: ${String(version.error?.code || version.stderr || 'no answer').trim().slice(0, 240)}).\nInstall elan (https://lean-lang.org/install/manual) and run this again, or set LAKE to the path of a THUS Lean release's lake.${elsewhere}`, 2);
const lean = version.stdout.trim().split('\n')[0];
/* a second opinion: the official Lean that THUS Lean is built from may hold the manifest to its own build. It never writes one. */
const second = Boolean(verify && official && lean.includes(`version ${official.version},`));
if (!want || !(lean.includes(`version ${want},`) || second)) fail(`lean: the proofs are pinned to ${toolchain} and this is ${lean}. A manifest says which Lean checked the files, so it is written by that one only.${official ? ` npm run lean:verify also takes the official Lean ${official.version}, as a second opinion.` : ''}`);

console.log(second ? `lean: building with ${lean}, the official Lean that ${toolchain} is built from: a second opinion` : `lean: building with ${lean}`);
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
/* the model program this build made: it has to answer */
const modelExe = process.platform === 'win32' ? 'thus-model.exe' : 'thus-model'; const builtModel = path.join(LEAN_DIR, '.lake', 'build', 'bin', modelExe);
if (!fs.existsSync(builtModel)) fail('lean: the build made no model program');
const modelRun = spawnSync(builtModel, [], { input: 'version\ntrade 100 0 8000 0 0 1000000000 0\n', encoding: 'utf8' }); const modelSays = String(modelRun.stdout || '').trim().split('\n');
const modelVersion = modelSays[0]?.match(/^thus-model (\d+\.\d+\.\d+) \S+$/)?.[1];
if (modelRun.status !== 0 || !modelVersion || modelSays[1] !== '0 880000000 880000000 704000000 176000000 0 563200000 140800000') fail(`lean: the model program does not answer as it should:\n${modelRun.stdout}${modelRun.stderr}`);
const sources = hashSources();
const rest = Object.values(theorems).filter(ax => ax.length).length;
console.log(`lean: Lean checked ${names.length} theorems. ${names.length - rest} rest on no axiom at all, ${rest} on Lean's own (${ALLOWED_AXIOMS.filter(a => Object.values(theorems).some(ax => ax.includes(a))).join(', ')}). None on anything else.`);

/* THUS Lean's own audit of the same build. It does not read the sources: it walks every declaration the library has in Lean's kernel, the
   definitions too, and names its theorems itself. So it also holds this script's reading of the sources to what Lean has. */
let library = null;
if (second) { /* the official Lean has no audit: its own answers above are the second opinion */ }
else if (!official) console.log(`lean: ${toolchain} is not a THUS Lean, so there is no audit of the library, and a certificate is checked next to these sources, not by the toolchain alone.`);
else {
  const prefix = String(run(['env', 'lean', '--print-prefix']).stdout || '').trim(); const tool = path.join(prefix, 'bin', 'thus');
  if (!prefix || !fs.existsSync(tool)) fail(`lean: this Lean has no \`thus\` tool beside it (${tool}), so it is not a whole THUS Lean.`);
  const walked = run(['env', tool, 'audit', '--json', 'Thus']); let audit = null; try { audit = JSON.parse(walked.stdout); } catch { /* said below */ }
  if (!audit || audit.audit !== 1 || typeof audit.theorems !== 'object') fail(`lean: THUS Lean's audit gave no answer this script reads.\n${walked.stdout}${walked.stderr}`.trim());
  if (walked.status !== 0 || audit.ok !== true) fail(`lean: THUS Lean's audit does not pass, so nothing is proven here.\n${run(['env', tool, 'audit', 'Thus']).stdout}`.trim());
  const unread = Object.keys(audit.theorems).filter(n => !names.includes(n)), unknown = names.filter(n => !(n in audit.theorems));
  if (unread.length || unknown.length) fail('lean: the theorems read in the sources are not the theorems Lean has, so the site would count them wrong:\n'
    + [...unread.map(n => `  - ${n}: a theorem in Lean that the reader of the sources (leanTheorems in server/proofs.mjs) did not find`), ...unknown.map(n => `  - ${n}: read in the sources, and not a theorem in Lean`)].join('\n'));
  const apart = names.filter(n => JSON.stringify([...audit.theorems[n]].sort()) !== JSON.stringify(theorems[n]));
  if (apart.length) fail('lean: Lean and THUS Lean\'s audit name different axioms:\n' + apart.map(n => `  - ${n}: #print axioms says ${JSON.stringify(theorems[n])}, the audit says ${JSON.stringify(audit.theorems[n])}`).join('\n'));
  console.log(`lean: THUS Lean's audit walked all ${audit.declarations} declarations of the library in ${audit.modules.length} modules: every proof is finished, nothing is taken from compiled code, no axiom is ours. Its ${Object.keys(audit.theorems).length} theorems are the ${names.length} read in the sources, on the same axioms.`);

  /* does this toolchain carry these very files, built in? Then a certificate can be checked by the toolchain alone: no copy of this package, one command */
  const inside = f => path.join(prefix, 'src', 'lean', f); const lib = Object.keys(sources).filter(f => f !== 'Main.lean');
  let theirs = []; try { theirs = ['Thus.lean', ...fs.readdirSync(inside('Thus')).filter(f => f.endsWith('.lean')).sort().map(f => `Thus/${f}`)]; } catch { /* a Lean with no THUS library in it */ }
  let inToolchain = JSON.stringify(theirs) === JSON.stringify(lib) && lib.every(f => sha256(fs.readFileSync(inside(f), 'utf8')) === sources[f]);
  if (inToolchain) {
    /* tried, not only compared: certificates this build's kernel program writes, handed to the toolchain in an empty folder */
    const menu = JSON.parse(menuText); const base = { name: 'Sample Coin', ticker: 'SMPL', tax: menu.taxMenu[0], shield: 0, guard: 0, shares: [1], creatorSide: menu.creatorSideDefault, amount: 1 };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-certificate-')); const alone = { ...process.env }; delete alone.LEAN_PATH;
    try {
      for (const [file, spec] of [['PREVIEW.lean', base], ['ONCHAIN.lean', { ...base, chain: true }]]) {
        const made = await check(spec, { menu, env: { ...process.env, THUS_KERNEL: builtKernel, THUS_REQUIRE_KERNEL: '1' } });
        if (!made.ok || made.backend !== 'lean' || !made.certificate) fail(`lean: the kernel program wrote no certificate for a sample launch: ${JSON.stringify(made.problems || made).slice(0, 300)}`);
        fs.writeFileSync(path.join(tmp, file), made.certificate);
        const tried = spawnSync(tool, ['check', file], { cwd: tmp, env: alone, encoding: 'utf8' });
        if (tried.status !== 0 || !/^ok: /m.test(tried.stdout)) fail(`lean: this toolchain carries these files, and \`thus check\` does not accept a certificate of this build:\n${tried.stdout}${tried.stderr}`.trim());
      }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    console.log(`lean: ${toolchain} carries these very files built in, and \`thus check\` accepted two certificates of this build with nothing else beside it.`);
  } else console.log(`lean: ${toolchain} does not carry these very files built in, so a certificate is checked next to these sources, not by the toolchain alone. The site will say so.`);
  library = { declarations: audit.declarations, modules: audit.modules.length, inToolchain };
}

const have = readManifest(); const where = platformDir(); const shipped = path.join(LEAN_DIR, 'bin', where, exe);
const fresh = { version: MANIFEST_VERSION, toolchain, lean, checkedAt: new Date().toISOString(), sources, theorems: Object.fromEntries(Object.keys(theorems).sort().map(n => [n, theorems[n]])), library, kernel: { ...(have && !have.problem ? have.kernel : {}) },
  model: { ...(have && !have.problem ? have.model : {}) } };
const shippedModel = path.join(LEAN_DIR, 'bin', where, modelExe);

if (verify) {
  if (!have) fail('lean: no lean/manifest.json is checked in, so there is nothing to hold to this build. Run: npm run lean:build'); if (have.problem) fail(`lean: ${have.problem}`);
  const diff = []; if (have.toolchain !== fresh.toolchain) diff.push(`toolchain: the manifest says ${have.toolchain}`);
  for (const f of new Set([...Object.keys(have.sources), ...Object.keys(fresh.sources)])) if (have.sources[f] !== fresh.sources[f]) diff.push(`${f}: ${have.sources[f] ? (fresh.sources[f] ? 'changed since the manifest was written' : 'in the manifest, not in the files') : 'not in the manifest'}`);
  for (const n of new Set([...Object.keys(have.theorems), ...Object.keys(fresh.theorems)])) if (JSON.stringify(have.theorems[n]) !== JSON.stringify(fresh.theorems[n])) diff.push(`${n}: the manifest says ${JSON.stringify(have.theorems[n] ?? null)}, Lean says ${JSON.stringify(fresh.theorems[n] ?? null)}`);
  if (!second && JSON.stringify(have.library ?? null) !== JSON.stringify(fresh.library)) diff.push(`what the audit walked: the manifest says ${JSON.stringify(have.library ?? null)}, this build ${JSON.stringify(fresh.library)}`);
  /* the kernel program names the Lean that compiled it, so in a second opinion that one line is another Lean's and everything else must be the same */
  const menuHave = fs.existsSync(path.join(LEAN_DIR, 'menu.json')) ? fs.readFileSync(path.join(LEAN_DIR, 'menu.json'), 'utf8').replace(/\r/g, '') : '';
  const sameMenu = () => { try { const a = JSON.parse(menuHave), b = JSON.parse(menuText); a.kernel.lean = b.kernel.lean = ''; return JSON.stringify(a) === JSON.stringify(b); } catch { return false; } };
  if (second ? !sameMenu() : menuHave !== menuText) diff.push('menu.json is not what the kernel program prints');
  if (diff.length) fail(`lean: what is checked in is not what this build gives:\n${diff.map(d => `  - ${d}`).join('\n')}\nRun: npm run lean:build`);
  console.log(second ? `lean: the official Lean ${official.version} agrees with the manifest that is checked in (${have.checkedAt}): the same files, the same ${names.length} theorems, each on the same axioms, and a kernel program that prints the same menus.`
    : `lean: the manifest that is checked in (${have.checkedAt}) is what this build gives.`);
  /* and the kernel program that is shipped for this platform: is it this build's, byte for byte? Said, not required: another linker or strip gives other bytes for the same program */
  if (!second && fs.existsSync(shipped)) {
    const mine = path.join(LEAN_DIR, '.lake', `${exe}.stripped`); fs.copyFileSync(builtKernel, mine); if (process.platform !== 'win32') spawnSync('strip', [mine]);
    const sha = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex'); const named = have.kernel?.[where]?.sha256;
    console.log(sha(mine) === sha(shipped) ? `lean: the kernel program shipped in lean/bin/${where} is what this build gives, byte for byte${named === sha(shipped) ? ', and the one the manifest names' : ''}.`
      : `lean: the kernel program shipped in lean/bin/${where} is not byte for byte what this build gives. Another linker or strip can explain that; npm run lean:build ships this build's.`);
    if (fs.existsSync(shippedModel)) {
      const mineM = path.join(LEAN_DIR, '.lake', `${modelExe}.stripped`); fs.copyFileSync(builtModel, mineM); if (process.platform !== 'win32') spawnSync('strip', [mineM]);
      console.log(sha(mineM) === sha(shippedModel) ? `lean: the model program shipped in lean/bin/${where} is what this build gives, byte for byte${have.model?.[where]?.sha256 === sha(shippedModel) ? ', and the one the manifest names' : ''}.`
        : `lean: the model program shipped in lean/bin/${where} is not byte for byte what this build gives. Another linker or strip can explain that; npm run lean:build ships this build's.`);
    }
  }
} else {
  fs.mkdirSync(path.dirname(shipped), { recursive: true }); fs.copyFileSync(builtKernel, shipped);
  if (process.platform !== 'win32') { spawnSync('strip', [shipped]); fs.chmodSync(shipped, 0o755); }
  const bytes = fs.readFileSync(shipped); fresh.kernel[where] = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, sources: createHash('sha256').update(JSON.stringify(fresh.sources)).digest('hex') };
  fs.copyFileSync(builtModel, shippedModel); if (process.platform !== 'win32') { spawnSync('strip', [shippedModel]); fs.chmodSync(shippedModel, 0o755); }
  const modelBytes = fs.readFileSync(shippedModel); fresh.model[where] = { sha256: createHash('sha256').update(modelBytes).digest('hex'), bytes: modelBytes.length, source: modelSource, version: modelVersion };
  fs.writeFileSync(path.join(LEAN_DIR, 'menu.json'), menuText); fs.writeFileSync(path.join(LEAN_DIR, 'manifest.json'), JSON.stringify(fresh, null, 2) + '\n');
  console.log(`lean: wrote lean/manifest.json, lean/menu.json, lean/bin/${where}/${exe} (${(bytes.length / 1e6).toFixed(1)} MB) and lean/bin/${where}/${modelExe} (${(modelBytes.length / 1e6).toFixed(1)} MB)`);
}
const v = proofsView(); console.log(`lean: ${v.counts.proven} of ${v.counts.theorems} theorems, ${v.counts.promisesProven} of ${v.counts.promises} promises and ${v.counts.chainPromisesProven} of ${v.counts.chainPromises} promises for a coin on chain proven.`);
process.exit(0);

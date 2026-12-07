#!/usr/bin/env node
// A night of tests against Meteora's programs as mainnet holds them, and the record of it.
//
//   npm run nightly -- --rpc <a mainnet RPC endpoint>      read the programs off mainnet, run the fixed chain tests and ten minutes of
//                                                          random trades against them, write the record
//   npm run nightly                                        the same against the builds this release pins (no endpoint needed)
//   … --minutes 20 --jobs 2 --seed 20261208                how long the random trades run, in how many processes, from which seed
//   … --post                                               hand the record to the site (THUS_SITE and THUS_NIGHTLY_TOKEN in the environment)
//   … --out <file>                                         where the record is written (.cache/nightly/record.json)
//
// The endpoint is read from --rpc, or from THUS_NIGHTLY_RPC, or from SOLANA_RPC_URL. It is used for one thing: reading the three programs
// and a handful of accounts (scripts/chain-fixture.mjs --chain). Nothing is sent to a cluster, and no key is needed or read.
//
// One run does, for each set of builds: `npm run test:chain` on a local chain started from them, then scripts/fuzz.mjs. The record
// (server/nightly.mjs keeps it, the proofs page shows it) says which builds, how many tests passed, how many random trades were made, how
// many numbers were compared and how many differed. A site counts a build as tested by a night only when that night was clean.
// When mainnet cannot be read, the record says so and the night runs against the pinned builds instead.
// Exit code 0 after a clean night, 1 after one that was not, 2 when it could not run at all.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { BUILDS } from '../server/chain/builds.mjs';
import { withoutEndpoint } from '../server/chain/rpc.mjs';
import { cleanRecord, cleanSet } from '../server/nightly.mjs';
import { leanLabel } from '../src/lib/toolchain.mjs';
import { findModel } from './lib/model.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SVM_DIR = path.resolve(process.env.THUS_SVM_DIR || path.join(ROOT, '.cache', 'chain-svm'));
const arg = (name, fallback = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback; };
const has = name => process.argv.includes(`--${name}`);
const n = v => Number(v).toLocaleString('en-US');

/** Run a command to its end without blocking this process: { code, out }. What it prints is kept, the last megabyte of it. */
function run(cmd, args, { env = process.env, timeoutMs = 30 * 60_000, echo = false } = {}) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; const take = d => { out = (out + d).slice(-1_000_000); if (echo) process.stdout.write(d); };
    child.stdout.on('data', take); child.stderr.on('data', take); const timer = setTimeout(() => { out += '\n(stopped: it took too long)'; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', e => { clearTimeout(timer); resolve({ code: 127, out: String(e?.message || e) }); }); child.on('close', code => { clearTimeout(timer); resolve({ code: code ?? 1, out }); });
  });
}
const version = (dir, name) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', ...name.split('/'), 'package.json'), 'utf8')).version; } catch { return 'unknown'; } };

const minutes = Number(arg('minutes', process.env.THUS_NIGHTLY_MINUTES || '10')); if (!(minutes >= 0.1 && minutes <= 300)) { console.error('nightly: --minutes takes a number from 0.1 to 300'); process.exit(2); }
const jobs = arg('jobs', ''); const seed = arg('seed', new Date().toISOString().slice(0, 10).replace(/-/g, '')); if (!/^[A-Za-z0-9:_.-]{1,48}$/.test(seed)) { console.error('nightly: a seed is letters, digits and . : _ -'); process.exit(2); }
const rpc = arg('rpc', '') || String(process.env.THUS_NIGHTLY_RPC || process.env.SOLANA_RPC_URL || '').trim();
const out = path.resolve(arg('out', path.join(ROOT, '.cache', 'nightly', 'record.json'))); const started = Date.now();

/* what a run needs: the pinned builds and the local chain, the kernel program and the model program */
/* What every process this one starts is given: this job's environment without its two secrets. The tests run on a local chain and
   need neither the endpoint nor the token, and the one process that reads mainnet is handed the endpoint by name. */
const quiet = { ...process.env }; for (const k of ['SOLANA_RPC_URL', 'SOLANA_RPC_URLS', 'THUS_NIGHTLY_RPC', 'THUS_NIGHTLY_TOKEN']) delete quiet[k];
const fixture = await run(process.execPath, ['scripts/chain-fixture.mjs'], { env: quiet, timeoutMs: 10 * 60_000 });
if (fixture.code !== 0) { console.error(`nightly: the local chain could not be set up:\n${fixture.out.trim().slice(-600)}`); process.exit(2); }
const model = await findModel(); if (!model) { console.error('nightly: no model program for this platform (lean/bin): run npm run lean:build'); process.exit(2); }
const lite = (() => { try { return createRequire(path.join(SVM_DIR, 'package.json')).resolve('litesvm/package.json'); } catch { return ''; } })();
const litesvm = lite ? JSON.parse(fs.readFileSync(lite, 'utf8')).version : 'unknown';

/** One set of builds: the fixed tests, then the random trades, on a local chain started from `dir`. */
async function night(from, dir, builds) {
  const env = { ...quiet, THUS_SVM_DIR: SVM_DIR, THUS_SVM_FIXTURES: dir };
  console.log(`nightly: ${from === 'mainnet' ? 'the builds mainnet holds' : 'the builds this release pins'}: ${builds.map(b => `${b.exec.slice(0, 12)}${b.slot ? ` (slot ${b.slot})` : ''}`).join(', ')}`);
  const tests = await run(process.execPath, ['--test', '--test-reporter=tap', 'tests/chain-*.test.mjs'], { env, timeoutMs: 25 * 60_000 });
  const count = k => Number(tests.out.match(new RegExp(`^# ${k} (\\d+)$`, 'm'))?.[1] ?? NaN);
  const tally = { pass: count('pass'), fail: count('fail'), skip: count('skipped') };
  const failed = [...tests.out.matchAll(/^not ok \d+ - (.+)$/gm)].map(m => m[1].slice(0, 100));
  if (![tally.pass, tally.fail, tally.skip].every(Number.isInteger)) return { from, builds, problem: `the fixed tests did not finish: ${tests.out.trim().split('\n').slice(-2).join(' ').slice(0, 160)}`.replace(/[<>]/g, ' '), tests: null, launches: 0, trades: 0, graduations: 0, refused: 0, compared: 0, differences: 0, first: null };
  console.log(`nightly: fixed tests: ${tally.pass} passed, ${tally.fail} failed${tally.skip ? `, ${tally.skip} skipped` : ''}${failed.length ? `\n  - ${failed.join('\n  - ')}` : ''}`);
  const file = path.join(path.dirname(out), `fuzz-${from}.json`); fs.rmSync(file, { force: true });
  const fuzz = await run(process.execPath, ['scripts/fuzz.mjs', '--seconds', String(Math.round(minutes * 60)), '--seed', `${seed}-${from}`, '--json', file, ...(jobs ? ['--jobs', jobs] : [])], { env, timeoutMs: (minutes + 20) * 60_000, echo: true });
  let t = null; try { t = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* said below */ }
  if (!t || (fuzz.code !== 0 && fuzz.code !== 1)) return { from, builds, problem: `the random tests did not finish: ${fuzz.out.trim().split('\n').slice(-1)[0].slice(0, 160)}`.replace(/[<>]/g, ' '), tests: tally, launches: 0, trades: 0, graduations: 0, refused: 0, compared: 0, differences: 0, first: null };
  return { from, builds, problem: null, tests: tally, launches: t.launches, trades: t.trades, graduations: t.graduations, refused: t.refused, compared: t.compared, differences: t.differences, first: t.first || (failed.length ? { what: 'a fixed test failed', test: failed[0] } : null) };
}

fs.mkdirSync(path.dirname(out), { recursive: true }); const sets = [];
const pinned = BUILDS.map(b => ({ program: b.program, exec: b.exec, bytes: b.bytes, slot: null }));
if (rpc) {
  const dir = path.join(SVM_DIR, 'chain'); fs.rmSync(dir, { recursive: true, force: true });
  const read = await run(process.execPath, ['scripts/chain-fixture.mjs', '--chain', rpc, '--into', dir], { env: quiet, timeoutMs: 10 * 60_000 });
  let info = null; try { info = JSON.parse(fs.readFileSync(path.join(dir, 'builds.json'), 'utf8')); } catch { /* said below */ }
  if (read.code !== 0 || !info) { const why = withoutEndpoint(read.out.trim().split('\n').slice(-1)[0] || 'no answer', rpc).replace(/[<>]/g, ' ').slice(0, 200); console.log(`nightly: mainnet could not be read (${why}): this night runs against the pinned builds`); sets.push({ from: 'mainnet', builds: [], problem: `the programs could not be read off mainnet: ${why}`.slice(0, 240), tests: null, launches: 0, trades: 0, graduations: 0, refused: 0, compared: 0, differences: 0, first: null }); }
  else if (info.cluster !== 'mainnet') { console.error(`nightly: the endpoint is on ${info.cluster}, and a night is about mainnet`); process.exit(2); }
  else sets.push(await night('mainnet', dir, info.programs.map(p => ({ program: p.program, exec: p.exec, bytes: p.bytes, slot: p.slot }))));
}
if (!rpc || sets[0]?.problem || has('release')) sets.push(await night('release', path.join(SVM_DIR, 'fixtures'), pinned));

const record = cleanRecord({ v: 1, at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), thus: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, seed, seconds: Math.round((Date.now() - started) / 1000), sets,
  lean: leanLabel(model.lean), model: { sha256: model.sha256 }, sdk: version(ROOT, '@meteora-ag/dynamic-bonding-curve-sdk'), litesvm, run: String(process.env.THUS_NIGHTLY_RUN_URL || '').trim() || null });
fs.writeFileSync(out, JSON.stringify(record, null, 2) + '\n'); const clean = record.sets.every(cleanSet);
for (const s of record.sets) console.log(`nightly: ${s.from}: ${s.problem ? s.problem : `${n(s.trades)} random trades on ${n(s.launches)} launches, ${n(s.compared)} numbers compared, ${s.differences === 0 ? 'no difference' : `${n(s.differences)} DIFFERENCES`}; fixed tests ${s.tests.pass} passed, ${s.tests.fail} failed`}`);
console.log(`nightly: the record is in ${path.relative(ROOT, out) || out} (${clean ? 'a clean night' : 'NOT a clean night'})`);

if (has('post')) {
  const site = String(process.env.THUS_SITE || '').trim().replace(/\/+$/, ''); const token = String(process.env.THUS_NIGHTLY_TOKEN || '').trim();
  if (!/^https?:\/\/[^\s/]+$/.test(site) || token.length < 24) console.log('nightly: not handed to a site: THUS_SITE (its address) and THUS_NIGHTLY_TOKEN (the secret it shares with this job) are not both set');
  else {
    try { const r = await fetch(`${site}/api/nightly`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(record), signal: AbortSignal.timeout(30_000) });
      const j = await r.json().catch(() => ({})); console.log(r.status === 201 ? `nightly: ${new URL(site).host} keeps the record` : `nightly: ${new URL(site).host} did not take the record (${r.status}${j.error ? `: ${String(j.error).slice(0, 120)}` : ''})`); if (r.status !== 201 && clean) process.exitCode = 1; }
    catch (e) { console.log(`nightly: the site could not be reached (${String(e?.message || e).slice(0, 100)})`); if (clean) process.exitCode = 1; }
  }
}
process.exit(clean ? (process.exitCode || 0) : 1);

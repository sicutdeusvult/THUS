// The kernel: the program compiled from lean/Main.lean, run once a check.
//
// Where it is looked for, in order: THUS_KERNEL (a path), the build of this checkout (lean/.lake/build/bin), then the binary shipped for this
// platform (lean/bin/<platform>-<arch>). When none of them runs, the mirror answers instead (src/lib/mirror.mjs) and every answer says so;
// with THUS_REQUIRE_KERNEL=1 the server refuses to launch anything the kernel has not checked.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as M from '../src/lib/mirror.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LEAN_DIR = path.join(ROOT, 'lean');
const exe = process.platform === 'win32' ? 'thus-kernel.exe' : 'thus-kernel';
export const platformDir = (platform = process.platform, arch = process.arch) => `${platform === 'win32' ? 'windows' : platform}-${arch}`;

/** The places a kernel binary may be, in the order they are tried. */
export function kernelCandidates(env = process.env) {
  return [String(env.THUS_KERNEL || '').trim(), path.join(LEAN_DIR, '.lake', 'build', 'bin', exe), path.join(LEAN_DIR, 'bin', platformDir(), exe)].filter(Boolean);
}

let found; // { file, sha256, versions } | null, looked up once
/** The kernel binary that runs here, or null. A binary that is there but does not answer `version` is not one. */
export function findKernel({ env = process.env, fresh = false } = {}) {
  if (found !== undefined && !fresh) return found;
  found = null;
  for (const file of kernelCandidates(env)) {
    try {
      if (!fs.existsSync(file)) continue;
      if (process.platform !== 'win32') { try { fs.chmodSync(file, 0o755); } catch { /* a read-only checkout: it may run anyway */ } }
      const r = spawnSync(file, ['version'], { encoding: 'utf8', timeout: 10_000 }); if (r.status !== 0) continue;
      const versions = JSON.parse(r.stdout); if (versions.name !== 'thus-kernel') continue;
      found = { file, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'), versions }; break;
    } catch { /* not this one */ }
  }
  return found;
}

/** The menus and constants, as the Lean files state them: lean/menu.json, written by `npm run lean:build` from the kernel's own `menu`. */
export function readMenu() { return JSON.parse(fs.readFileSync(path.join(LEAN_DIR, 'menu.json'), 'utf8')); }

/** The lines the kernel reads for a launch. Only clean values get here: names are checked by the caller, numbers are numbers. What a
 *  launch does not state (the curve, the raise fee, whether it goes on chain) is left out, and the kernel assumes what the Lean files do. */
export function kernelInput(spec) {
  const n = v => String(Math.trunc(Number(v))); const opt = (key, v) => (v === undefined || v === null ? [] : [`${key} ${n(v)}`]);
  return [`name ${spec.name}`, `ticker ${spec.ticker}`, `tax ${n(spec.tax)}`, `shield ${n(spec.shield)}`, `guard ${n(spec.guard)}`,
    ...spec.shares.map(w => `share ${n(w)}`), `creator_side ${n(spec.creatorSide)}`, ...opt('open_cap', spec.openCap), ...opt('grad_cap', spec.gradCap),
    ...opt('raise_fee', spec.raiseFee), ...(spec.chain ? ['chain 1'] : []), `amount ${n(spec.amount)}`].join('\n') + '\n';
}

function runKernel(file, input, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ['check'], { stdio: ['pipe', 'pipe', 'pipe'] }); let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('the kernel did not answer in time')); }, timeoutMs);
    child.stdout.on('data', d => { out += d; if (out.length > 1_000_000) child.kill('SIGKILL'); }); child.stderr.on('data', d => { err += d; });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => { clearTimeout(timer); if (code !== 0) return reject(new Error(`the kernel stopped with code ${code}: ${err.slice(0, 200)}`)); try { resolve(JSON.parse(out)); } catch { reject(new Error('the kernel did not answer in JSON')); } });
    child.stdin.on('error', () => { /* a kernel that stopped before it read: the close above says why */ });
    child.stdin.end(input);
  });
}

const isCount = v => Number.isInteger(v) && v >= 0 && v < 1e15;
/** A request's launch, made safe to hand to the kernel: trimmed strings, whole numbers, at most a few shares. Throws in words on anything else. */
export function cleanSpec(body, menu) {
  const fail = m => { throw Object.assign(new Error(m), { statusCode: 400 }); };
  const name = String(body?.name ?? '').trim().replace(/\s+/g, ' '), ticker = String(body?.ticker ?? '').trim().toUpperCase();
  const numOf = (key, fallback) => { const v = body?.[key] === undefined || body?.[key] === '' ? fallback : Number(body[key]); if (!isCount(v)) fail(`${key} must be a whole number`); return v; };
  const raw = Array.isArray(body?.shares) ? body.shares : [1]; if (raw.length > 32) fail('too many shares');
  const shares = raw.map(s => { const v = Number(typeof s === 'object' && s !== null ? s.weight : s); if (!isCount(v)) fail('a share must be a whole number'); return v; });
  /* the curve, the raise fee, the creator's side and whether the launch goes on chain are the server's to state, never the request's */
  return { name, ticker, tax: numOf('tax', 0), shield: numOf('shield', 0), guard: numOf('guard', 0), shares, creatorSide: menu.creatorSideDefault, amount: numOf('amount', 1_000_000_000) };
}

/** Check a launch. Answers what the kernel answers, plus `backend`: 'lean' when the kernel program answered, 'mirror' when it could not. */
export async function check(spec, { menu = readMenu(), env = process.env } = {}) {
  if (!M.nameOk(spec.name) || !M.tickerOk(spec.ticker)) return { ...M.check(spec, menu), backend: 'none' }; /* the words never reach the kernel's input unless they are clean */
  const k = findKernel({ env });
  if (k) { try { return { ...await runKernel(k.file, kernelInput(spec)), backend: 'lean', kernelSha256: k.sha256 }; } catch (e) { if (/^(1|true|yes|on)$/i.test(String(env.THUS_REQUIRE_KERNEL || ''))) throw e; } }
  return { ...M.check(spec, menu), backend: 'mirror' };
}

/** What the server says about its kernel. */
export function kernelStatus({ env = process.env } = {}) {
  const k = findKernel({ env }); const required = /^(1|true|yes|on)$/i.test(String(env.THUS_REQUIRE_KERNEL || ''));
  return k ? { backend: 'lean', version: k.versions.version, lean: k.versions.lean, sha256: k.sha256, required } : { backend: 'mirror', version: M.MIRROR_VERSION, lean: null, sha256: null, required };
}

/** A certificate imports the package, and Lean can only import what the Lean that runs has built. So the first certificate a process checks has
 *  Lake build the package: nothing to do when it is built (a fraction of a second), a few seconds on a fresh checkout, and a rebuild when the
 *  folder was last built by another Lean (the official one, after a second opinion). Answers '' or why it could not be. */
const built = new Set(), building = new Map();
function leanBuilt({ env = process.env, timeoutMs = 600_000 } = {}) {
  const lake = String(env.LAKE || 'lake'); if (built.has(lake)) return Promise.resolve('');
  if (!building.has(lake)) building.set(lake, new Promise(resolve => {
    let child, text = ''; try { child = spawn(lake, ['build', 'Thus'], { cwd: LEAN_DIR, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return resolve(String(e?.message || e)); }
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve('Lean did not finish building the package in time'); }, timeoutMs);
    child.stdout.on('data', d => { text += d; }); child.stderr.on('data', d => { text += d; });
    child.on('error', e => { clearTimeout(timer); resolve(e.code === 'ENOENT' ? 'Lean is not installed here' : String(e.message || e)); });
    child.on('close', code => { clearTimeout(timer); resolve(code === 0 ? '' : `Lean could not build the package: ${text.trim().slice(-300) || `lake stopped with code ${code}`}`); });
  }).then(why => { if (!why) built.add(lake); return why; }).finally(() => { building.delete(lake); }));
  return building.get(lake);
}

/** Hand a certificate to Lean itself, when Lean is here (THUS_LEAN_CHECK=1, LAKE for the path): the kernel checks this one launch. Answers
 *  { checked: true, axioms: [...] } or { checked: false, reason }. */
export async function leanCheck(certificate, { env = process.env, timeoutMs = 120_000 } = {}) {
  const why = await leanBuilt({ env }); if (why) return { checked: false, reason: why };
  return leanAsked(certificate, { env, timeoutMs });
}
function leanAsked(certificate, { env, timeoutMs }) {
  return new Promise(resolve => {
    const lake = String(env.LAKE || 'lake'); let out = '', err = '';
    let child; try { child = spawn(lake, ['env', 'lean', '--stdin'], { cwd: LEAN_DIR, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return resolve({ checked: false, reason: String(e?.message || e) }); }
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ checked: false, reason: 'Lean did not answer in time' }); }, timeoutMs);
    child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    child.on('error', e => { clearTimeout(timer); resolve({ checked: false, reason: e.code === 'ENOENT' ? 'Lean is not installed here' : String(e.message || e) }); });
    child.on('close', code => {
      clearTimeout(timer); const said = new Map(); for (const m of out.matchAll(/'([A-Za-z_]+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])/g)) said.set(m[1], m[3] ? m[3].split(',').map(a => a.trim()).filter(Boolean) : []);
      const wanted = /^theorem proven_onchain /m.test(certificate) ? ['proven', 'proven_onchain'] : ['proven']; /* a coin on chain carries two theorems, and Lean must answer for both */
      if (code !== 0 || !wanted.every(n => said.has(n))) return resolve({ checked: false, reason: (out + err).trim().slice(0, 400) || `Lean stopped with code ${code}` });
      resolve({ checked: true, theorems: wanted, axioms: [...new Set(wanted.flatMap(n => said.get(n)))].sort() });
    });
    child.stdin.on('error', () => { /* Lean stopped before it read: the close above says why */ });
    child.stdin.end(certificate);
  });
}

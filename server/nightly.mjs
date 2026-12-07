// The nightly tests' record: what the last runs of scripts/nightly.mjs reported, kept and shown as it was reported.
//
// Every night a job launches random coins and makes random trades through Meteora's own programs on a local chain, and compares every
// number three ways: what the program did, what the Lean model says (the compiled definitions the theorems are about) and what Meteora's
// SDK quoted. It runs against the builds mainnet holds that night. When it is done it hands this server one small record:
//
//   POST /api/nightly        the record, with `Authorization: Bearer <THUS_NIGHTLY_TOKEN>`
//   GET  /api/nightly        the last record and the nights before it
//
// THUS_NIGHTLY_TOKEN is a secret of at least 24 characters that the job and this server share. Without it nothing can be handed in and
// the site says nothing about nightly tests. The record is a report by whoever holds the token: the site says so, and shows the link
// to the run when the job gave one. A build counts as tested by a night when that night's fixed tests all passed against it and its
// random trades found no difference (server/chain/watch.mjs asks for those builds).
import fs from 'node:fs';
import path from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v, what, max = 1e12) => { if (!Number.isSafeInteger(v) || v < 0 || v > max) throw fail(`${what} is not a count`); return v; };
const text = (v, what, re, max) => { if (typeof v !== 'string' || v.length > max || !re.test(v)) throw fail(`${what} is not what a record carries`); return v; };
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, HEX64 = /^[0-9a-f]{64}$/, PLAIN = /^[A-Za-z0-9 ._:+@/()-]*$/;
export const KEEP = 90;

/** A record as it is kept: every field checked, nothing else carried over. Throws (400) on anything it does not know. */
export function cleanRecord(body) {
  if (!isObj(body) || body.v !== 1) throw fail('this is not a nightly record (v 1)');
  const at = text(body.at, 'at', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/, 30); if (!Number.isFinite(Date.parse(at))) throw fail('at is not a time');
  if (!Array.isArray(body.sets) || body.sets.length < 1 || body.sets.length > 3) throw fail('a record carries one to three sets of builds');
  const sets = body.sets.map((s, i) => {
    if (!isObj(s)) throw fail(`set ${i + 1} is not a set`); const from = text(s.from, 'from', /^(mainnet|release)$/, 8);
    const problem = s.problem === null || s.problem === undefined || s.problem === '' ? null : text(String(s.problem).slice(0, 240), 'problem', /^[^\u0000-\u001f\u007f<>]*$/, 240);
    /* a set that could not run at all (the cluster could not be read) names its problem and may name no builds: every other set names them */
    if (!Array.isArray(s.builds) || s.builds.length > 6 || (s.builds.length < 1 && !problem)) throw fail(`set ${i + 1} names no builds`);
    const builds = s.builds.map(b => { if (!isObj(b)) throw fail('a build is not a build'); return { program: text(b.program, 'program', ADDRESS, 44), exec: text(b.exec, 'exec', HEX64, 64), bytes: count(b.bytes, 'bytes', 5e7), slot: b.slot === null || b.slot === undefined ? null : count(b.slot, 'slot', 1e13) }; });
    const tests = s.tests === null || s.tests === undefined ? null : (() => { if (!isObj(s.tests)) throw fail('tests is not a tally'); return { pass: count(s.tests.pass, 'tests.pass', 1e6), fail: count(s.tests.fail, 'tests.fail', 1e6), skip: count(s.tests.skip ?? 0, 'tests.skip', 1e6) }; })();
    const first = s.first === null || s.first === undefined ? null : (() => { const j = JSON.stringify(s.first); if (!isObj(s.first) || j.length > 2000 || /[<>]/.test(j)) throw fail('the first difference is not what a record carries'); return JSON.parse(j); })();
    return { from, builds, problem, tests, launches: count(s.launches ?? 0, 'launches'), trades: count(s.trades ?? 0, 'trades'), graduations: count(s.graduations ?? 0, 'graduations'), refused: count(s.refused ?? 0, 'refused'),
      compared: count(s.compared ?? 0, 'compared'), differences: count(s.differences ?? 0, 'differences'), first };
  });
  const model = isObj(body.model) ? { sha256: text(body.model.sha256, 'model.sha256', HEX64, 64) } : (() => { throw fail('the record does not say which model program answered'); })();
  const run = body.run === null || body.run === undefined || body.run === '' ? null : text(body.run, 'run', /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/\d{1,20}(\/attempts\/\d{1,4})?$/, 200);
  return { v: 1, at, thus: text(body.thus, 'thus', /^\d+\.\d+\.\d+$/, 20), seed: text(String(body.seed ?? ''), 'seed', /^[A-Za-z0-9:_.-]{1,64}$/, 64), seconds: count(body.seconds ?? 0, 'seconds', 1e6), sets,
    lean: text(body.lean, 'lean', PLAIN, 60), model, sdk: text(body.sdk, 'sdk', PLAIN, 40), litesvm: text(body.litesvm, 'litesvm', PLAIN, 40), run };
}

/** Whether a set of a record is a clean run: its fixed tests ran and all passed, it traded, and nothing differed. */
export const cleanSet = s => !s.problem && s.differences === 0 && s.trades > 0 && Boolean(s.tests) && s.tests.fail === 0 && s.tests.pass > 0;

/** The records kept in `dataDir`. `token` is THUS_NIGHTLY_TOKEN: without one (or with one too short to be a secret) nothing is taken in. */
export function openNightly({ dataDir, env = process.env, now = () => Date.now() } = {}) {
  const token = String(env.THUS_NIGHTLY_TOKEN || '').trim(); const enabled = token.length >= 24; const file = path.join(dataDir, 'nightly.json'); let records = [];
  if (fs.existsSync(file)) { try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(d.records)) records = d.records.flatMap(r => { try { return [cleanRecord(r)]; } catch { return []; } }).slice(-KEEP); } catch { records = []; } }
  const save = () => { fs.mkdirSync(dataDir, { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ version: 1, records }) + '\n'); fs.renameSync(tmp, file); };
  const digest = s => createHash('sha256').update(String(s)).digest();
  /** Whether a request carries the token. The comparison takes the same time whatever was sent. */
  const allowed = header => { if (!enabled) return false; const m = String(header || '').match(/^Bearer\s+(\S{1,256})$/); return Boolean(m) && timingSafeEqual(digest(m[1]), digest(token)); };
  /** Take a record in. One that is older than the newest kept, or more than a day ahead of this server's clock, is refused. */
  function add(body) {
    if (!enabled) throw fail('no such route', 404);
    const r = cleanRecord(body); const t = Date.parse(r.at); if (t > now() + 86_400_000) throw fail('the record is from the future', 400);
    const last = records[records.length - 1]; if (last && Date.parse(last.at) >= t) throw fail('a newer record is already kept', 409);
    records.push(r); records = records.slice(-KEEP); save(); return r;
  }
  const latest = () => records[records.length - 1] || null;
  /** The builds clean runs ran against, newest first, for the watch: [{ program, exec, at, run }]. Only the last 30 nights count. */
  const testedBuilds = () => records.slice(-30).reverse().flatMap(r => r.sets.filter(cleanSet).flatMap(s => s.builds.map(b => ({ program: b.program, exec: b.exec, bytes: b.bytes, at: r.at, run: r.run }))));
  /** What the site is told: the last record whole, and one line for each night before it. */
  const view = () => { if (!enabled) return { enabled: false, latest: null, nights: [] };
    return { enabled: true, latest: latest(), nights: records.slice(-30).reverse().map(r => ({ at: r.at, trades: r.sets.reduce((n, s) => n + s.trades, 0), compared: r.sets.reduce((n, s) => n + s.compared, 0), differences: r.sets.reduce((n, s) => n + s.differences, 0), clean: r.sets.every(cleanSet), run: r.run })) }; };
  return { enabled, allowed, add, latest, testedBuilds, view };
}

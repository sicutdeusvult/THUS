// The watch: is the program on chain a build THUS's tests have run against?
//
// What a pool charges is decided by Meteora's program, and Meteora can replace that program: its upgrade authority is a key of theirs.
// THUS's theorems are about the rule and the numbers THUS writes into a pool; that the program follows them is tested, against one
// build at a time. So the server keeps looking at the programs a coin lives in and says, for each:
//
//   tested     the code on chain is, byte for byte, a build the chain tests have run against: one of the builds this release was
//              written against (builds.mjs), or the build a clean run of the nightly tests ran against (server/nightly.mjs)
//   untested   the code on chain is some other build: the tests have not run against it
//   unread     the chain has not answered yet
//
// A program's code is a megabyte or two, so it is read in full once and again only when the program was deployed anew: every few
// minutes the watch reads 45 bytes, the head that carries the slot of the last deployment and who may still upgrade it.
//
// The proofs page always says which of the three a program is. The notice on every page is for news: it is shown when the watch
// itself saw the code change, a new deployment, and the tests have not run against the new build yet. A server that finds an untested
// build the first time it looks says so on the proofs page and waits for its first clean night, without a notice on every page.
//
//   THUS_WATCH=0                 no watch (the site then says nothing about the builds on chain)
//   THUS_WATCH_MINUTES=5         how often the heads are read
//   THUS_WATCH_NOTICE=changes    when every page says "untested build on chain": after a change the watch saw (changes, the default),
//                                whenever the curve or the pool program is untested (always), or not at all (never)
//   THUS_HOLD_UNTESTED=1         refuse new launches while the curve or the pool program is a build the tests have not run against
//
// Nothing here signs or sends anything.
import fs from 'node:fs';
import path from 'node:path';
import { PublicKey } from '@solana/web3.js';
import { BUILDS, SOURCE, execOf, programDataOf, programDataHead, PROGRAM_DATA_HEAD, LOADER_UPGRADEABLE, LOADER_FINAL } from './builds.mjs';

const b58 = bytes => new PublicKey(bytes).toBase58();
const off = v => /^(0|false|off|no)$/i.test(String(v ?? '').trim());
const on = v => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());

/** How the watch is set up, read from the environment. */
export function watchConfig(env = process.env) {
  const m = Number(String(env.THUS_WATCH_MINUTES ?? '').trim() || 5);
  const said = String(env.THUS_WATCH_NOTICE ?? '').trim().toLowerCase(); const notice = ['always', 'never', 'changes'].includes(said) ? said : 'changes';
  return { enabled: !off(env.THUS_WATCH ?? '1'), everyMs: Math.round(Math.min(1440, Math.max(1, Number.isFinite(m) ? m : 5)) * 60_000), hold: on(env.THUS_HOLD_UNTESTED), notice };
}

/** Read one program off a chain: where its code is, when it was last deployed, who may upgrade it, and its code as one number.
 *  `known` is what the last reading found: when the program has not been deployed since, its code is not read again. */
export async function readBuild(conn, program, known = null) {
  const pk = new PublicKey(program); const info = await conn.getAccountInfo(pk, 'confirmed');
  if (!info) throw new Error('the program is not on this cluster'); if (!info.executable) throw new Error('the account is not a program');
  const owner = b58(info.owner.toBytes ? info.owner.toBytes() : info.owner);
  if (owner === LOADER_FINAL) { /* the old loader: the account is the code, and nobody can change it */
    const e = execOf(info.data); return { program, loader: 'final', programData: null, slot: null, authority: null, upgradeable: false, ...e, read: true };
  }
  if (owner !== LOADER_UPGRADEABLE) throw new Error(`the program is kept by a loader THUS does not read (${owner})`);
  const at = programDataOf(info.data); if (!at) throw new Error("the program's own account is not what the upgradeable loader writes");
  const dataPk = new PublicKey(at); const programData = dataPk.toBase58();
  const headInfo = await conn.getAccountInfo(dataPk, { commitment: 'confirmed', dataSlice: { offset: 0, length: PROGRAM_DATA_HEAD } });
  if (!headInfo) throw new Error("the account that holds the program's code is not on this cluster");
  const head = programDataHead(Buffer.from(headInfo.data).subarray(0, PROGRAM_DATA_HEAD)); if (!head) throw new Error("the account that holds the program's code does not start the way the loader writes it");
  const authority = head.authority ? b58(head.authority) : null; const base = { program, loader: 'upgradeable', programData, slot: head.slot, authority, upgradeable: Boolean(authority) };
  if (known && known.programData === programData && known.slot === head.slot && /^[0-9a-f]{64}$/.test(known.exec || '') && Number.isInteger(known.bytes)) return { ...base, exec: known.exec, bytes: known.bytes, read: false };
  const full = await conn.getAccountInfo(dataPk, 'confirmed'); if (!full) throw new Error("the account that holds the program's code is not on this cluster");
  const data = Buffer.from(full.data); const again = programDataHead(data); if (!again) throw new Error("the account that holds the program's code does not start the way the loader writes it");
  /* the code is read after the head: if the program was deployed between the two readings, the head that came with the code is the one kept */
  return { ...base, slot: again.slot, authority: again.authority ? b58(again.authority) : null, upgradeable: Boolean(again.authority), ...execOf(data.subarray(PROGRAM_DATA_HEAD)), read: true };
}

/** The watch over `builds`. `tested()` hands in the builds a clean nightly run ran against: [{ program, exec, at, run }]. */
export function openWatch({ conn, dataDir, env = process.env, builds = BUILDS, tested = () => [], log = console.log, now = () => Date.now() } = {}) {
  const cfg = watchConfig(env); const file = path.join(dataDir, 'programs.json');
  /** program -> what the last good reading found */
  const seen = new Map(); let history = []; let checkedAt = 0; let timer = null; let looking = null;
  if (fs.existsSync(file)) {
    try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); for (const [k, v] of Object.entries(d.programs || {})) if (builds.some(b => b.program === k) && v && typeof v === 'object') seen.set(k, v); if (Array.isArray(d.history)) history = d.history.slice(-40); }
    catch { /* a file that cannot be read is a reading that was never made: the chain is asked again */ }
  }
  const save = () => { try { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ version: 1, programs: Object.fromEntries(seen), history }) + '\n'); fs.renameSync(tmp, file); } catch (e) { log(`[thus] the watch could not keep its reading: ${String(e?.message || e).slice(0, 120)}`); } };
  const problems = new Map();

  async function lookOne(b) {
    const before = seen.get(b.program) || null;
    const r = await readBuild(conn, b.program, before);
    let deployedAt = before && before.slot === r.slot ? before.deployedAt ?? null : null;
    if (deployedAt === null && Number.isInteger(r.slot) && r.slot > 0) { try { const t = await conn.getBlockTime(r.slot); if (Number.isFinite(t) && t > 0) deployedAt = new Date(t * 1000).toISOString(); } catch { /* an old slot the node no longer keeps: the slot itself is shown */ } }
    const entry = { programData: r.programData, loader: r.loader, slot: r.slot, authority: r.authority, upgradeable: r.upgradeable, exec: r.exec, bytes: r.bytes, deployedAt, seenAt: before && before.exec === r.exec && before.slot === r.slot ? before.seenAt : new Date(now()).toISOString() };
    if (before && before.exec && before.exec !== r.exec) { history.push({ program: b.program, from: before.exec, to: r.exec, slot: r.slot, deployedAt, seenAt: entry.seenAt }); history = history.slice(-40); log(`[thus] ${b.name} was deployed anew at slot ${r.slot}: the code on chain changed`); }
    seen.set(b.program, entry); problems.delete(b.program);
  }
  /** Look at every program. One that cannot be read keeps what was last read of it, and says why it could not be read now. */
  function look() {
    if (looking) return looking;
    looking = (async () => {
      for (const b of builds) { try { await lookOne(b); } catch (e) { problems.set(b.program, String(e?.message || e).slice(0, 160)); } }
      checkedAt = now(); save(); return view();
    })().finally(() => { looking = null; });
    return looking;
  }

  /** What is said of one program. */
  function row(b, extra) {
    const s = seen.get(b.program) || null; const base = { id: b.id, program: b.program, name: b.name, does: b.does, problem: problems.get(b.program) || null };
    if (!s) return { ...base, state: 'unread' };
    const pinned = s.exec === b.exec && s.bytes === b.bytes; const night = pinned ? null : extra.find(t => t.program === b.program && t.exec === s.exec) || null;
    const by = pinned ? { by: 'release', source: `${SOURCE.repo.replace('https://github.com/', '')}@${SOURCE.commit.slice(0, 8)}` } : night ? { by: 'nightly', at: night.at || null, run: night.run || null } : null;
    /* `changed`: the watch saw this code replace other code. Until then an untested build is one it found the first time it looked. */
    return { ...base, state: by ? 'tested' : 'untested', tested: by, changed: history.some(h => h.program === b.program && h.to === s.exec), loader: s.loader, programData: s.programData, slot: s.slot, deployedAt: s.deployedAt ?? null, upgradeable: Boolean(s.upgradeable), authority: s.authority ?? null, exec: s.exec, bytes: s.bytes, seenAt: s.seenAt ?? null };
  }
  /** Everything the site is told. `money` is the two programs a coin's SOL is in: a notice and a hold are about those. */
  function view() {
    let extra = []; try { extra = tested() || []; } catch { extra = []; }
    const programs = builds.map(b => row(b, extra)); const money = programs.filter(p => p.id === 'curve' || p.id === 'pool');
    const untested = money.filter(p => p.state === 'untested'); const state = !cfg.enabled ? 'off' : untested.length ? 'untested' : money.some(p => p.state === 'unread') ? 'unread' : 'tested';
    return { enabled: cfg.enabled, state, hold: cfg.enabled && cfg.hold && untested.length > 0, checkedAt: checkedAt ? new Date(checkedAt).toISOString() : null, everyMinutes: cfg.everyMs / 60_000, programs, changes: history.slice(-10).reverse(),
      pinned: { repo: SOURCE.repo, commit: SOURCE.commit, path: SOURCE.path } };
  }
  /** The short form every page gets with the site's settings: the state, whether launches wait, and the programs to say on every page
   *  that they are untested. Which those are is THUS_WATCH_NOTICE's to say; a site that holds launches always says why. */
  function notice() {
    const v = view(); if (!v.enabled) return { state: 'off', hold: false, programs: [] };
    const tell = p => (p.id === 'curve' || p.id === 'pool') && p.state === 'untested' && (v.hold || cfg.notice === 'always' || (cfg.notice === 'changes' && p.changed));
    return { state: v.state, hold: v.hold, programs: v.programs.filter(tell).map(p => ({ id: p.id, name: p.name, slot: p.slot, deployedAt: p.deployedAt })) };
  }
  const start = () => { if (!cfg.enabled || timer) return; timer = setInterval(() => { look().catch(() => undefined); }, cfg.everyMs); timer.unref?.(); };
  const stop = () => { if (timer) clearInterval(timer); timer = null; };
  return { cfg, look, view, notice, start, stop };
}

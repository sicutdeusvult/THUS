// The watch over the builds on chain (server/chain/watch.mjs) and the nightly tests' record (server/nightly.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Keypair, PublicKey } from '@solana/web3.js';
import { BUILDS, SOURCE, DBC_PROGRAM, DAMM_V2_PROGRAM, METAPLEX_PROGRAM, execOf, programDataOf, programDataHead, PROGRAM_DATA_HEAD, LOADER_UPGRADEABLE, LOADER_FINAL } from '../server/chain/builds.mjs';
import { readBuild, openWatch, watchConfig } from '../server/chain/watch.mjs';
import { cleanRecord, cleanSet, openNightly, KEEP } from '../server/nightly.mjs';
import * as P from '../server/chain/params.mjs';
import * as E from '../server/chain/engine.mjs';
import { svmMissing, startBank, FIXTURES } from './helpers/bank.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'thus-watch-'));
const sha = b => createHash('sha256').update(b).digest('hex');
const pk = () => Keypair.generate().publicKey;

/** A chain of a few accounts, as a Connection answers getAccountInfo. `slice: false` is a node that ignores dataSlice. */
function fakeChain({ slice = true } = {}) {
  const accounts = new Map(); const calls = { head: 0, full: 0, program: 0, time: 0 };
  const put = (address, owner, data, executable = false) => accounts.set(new PublicKey(address).toBase58(), { owner: new PublicKey(owner), data: Buffer.from(data), executable, lamports: 1 });
  /** Deploy `code` as an upgradeable program: its own account and the one that holds the code, `pad` zeros after it. */
  const deploy = (program, code, { slot = 400_000_000, authority = pk(), pad = 64, dataAt = pk() } = {}) => {
    const own = Buffer.alloc(36); own.writeUInt32LE(2, 0); dataAt.toBuffer().copy(own, 4); put(program, LOADER_UPGRADEABLE, own, true);
    const head = Buffer.alloc(PROGRAM_DATA_HEAD); head.writeUInt32LE(3, 0); head.writeBigUInt64LE(BigInt(slot), 4); if (authority) { head[12] = 1; authority.toBuffer().copy(head, 13); }
    put(dataAt, LOADER_UPGRADEABLE, Buffer.concat([head, Buffer.from(code), Buffer.alloc(pad)])); return { dataAt, authority };
  };
  const conn = {
    async getAccountInfo(key, cfg) {
      const a = accounts.get(key.toBase58()); if (!a) return null; const ds = typeof cfg === 'object' ? cfg?.dataSlice : null;
      if (a.executable) calls.program++; else if (ds) calls.head++; else calls.full++;
      return { ...a, data: ds && slice ? a.data.subarray(ds.offset, ds.offset + ds.length) : a.data };
    },
    async getBlockTime(slot) { calls.time++; return 1_796_000_000 + (slot % 1000); },
  };
  return { conn, accounts, put, deploy, calls };
}

test('the builds file names the programs the engine uses, and tells a build by its code without the zeros after it', () => {
  assert.equal(DBC_PROGRAM, P.DBC_PROGRAM); assert.equal(DAMM_V2_PROGRAM, E.DAMM_V2_PROGRAM);
  assert.deepEqual(BUILDS.map(b => b.program), [DBC_PROGRAM, DAMM_V2_PROGRAM, METAPLEX_PROGRAM]); assert.deepEqual(BUILDS.map(b => b.id), ['curve', 'pool', 'metadata']);
  for (const b of BUILDS) { assert.match(b.sha256, /^[0-9a-f]{64}$/); assert.match(b.exec, /^[0-9a-f]{64}$/); assert.ok(Number.isInteger(b.bytes) && b.bytes > 100_000); assert.ok(b.name && b.does && b.file.endsWith('.so')); }
  assert.match(SOURCE.commit, /^[0-9a-f]{40}$/);
  const code = Buffer.from([1, 2, 3, 0, 4]); const e = execOf(code);
  assert.deepEqual(e, { exec: sha(code), bytes: 5 }); assert.deepEqual(execOf(Buffer.concat([code, Buffer.alloc(900)])), e, 'zeros after the code do not make another build');
  assert.notEqual(execOf(Buffer.from([1, 2, 3, 0, 5])).exec, e.exec); assert.deepEqual(execOf(Buffer.alloc(7)), { exec: sha(Buffer.alloc(0)), bytes: 0 });
  assert.equal(programDataOf(Buffer.alloc(36)), null); assert.equal(programDataOf(Buffer.alloc(10)), null); assert.equal(programDataHead(Buffer.alloc(45)), null); assert.equal(programDataHead(Buffer.alloc(44)), null);
  const bad = Buffer.alloc(45); bad.writeUInt32LE(3, 0); bad[12] = 7; assert.equal(programDataHead(bad), null, 'the byte that says whether there is an authority is 0 or 1');
});

/* a folder read off a cluster (npm run chain:fixture -- --chain) holds that cluster's builds, whatever they are, and says so in builds.json */
const offChain = !svmMissing() && fs.existsSync(path.join(FIXTURES, 'builds.json'));
const loaded = () => BUILDS.map(b => ({ ...b, ...execOf(fs.readFileSync(path.join(FIXTURES, b.file))) }));
test('a fixture on disk is the build the file names', { skip: svmMissing() || (offChain ? 'the fixtures were read off a cluster' : false) }, () => {
  for (const b of BUILDS) { const bytes = fs.readFileSync(path.join(FIXTURES, b.file)); assert.equal(sha(bytes), b.sha256, b.file); assert.deepEqual(execOf(bytes), { exec: b.exec, bytes: b.bytes }, b.file); }
});

test('a program is read off the chain: where its code is, when it was deployed, who may upgrade it, and its code once', async () => {
  for (const slice of [true, false]) {
    const c = fakeChain({ slice }); const program = pk(); const code = Buffer.from('a program, as bytes'); const { dataAt, authority } = c.deploy(program, code, { slot: 412_345_678 });
    const r = await readBuild(c.conn, program.toBase58());
    assert.deepEqual({ ...r }, { program: program.toBase58(), loader: 'upgradeable', programData: dataAt.toBase58(), slot: 412_345_678, authority: authority.toBase58(), upgradeable: true, ...execOf(code), read: true });
    assert.deepEqual(c.calls, { head: 1, full: 1, program: 1, time: 0 });
    /* nothing was deployed since: the megabytes are not read again */
    const again = await readBuild(c.conn, program.toBase58(), r); assert.equal(again.read, false); assert.equal(again.exec, r.exec); assert.equal(c.calls.full, 1); assert.equal(c.calls.head, 2);
    /* a new deployment: another slot, other code, and this time nobody may upgrade it */
    c.deploy(program, Buffer.from('another program'), { slot: 412_999_999, authority: null, dataAt });
    const next = await readBuild(c.conn, program.toBase58(), r); assert.equal(next.read, true); assert.equal(next.slot, 412_999_999); assert.equal(next.upgradeable, false); assert.equal(next.authority, null); assert.notEqual(next.exec, r.exec);
  }
  const c = fakeChain(); const old = pk(); c.put(old, LOADER_FINAL, Buffer.concat([Buffer.from('final'), Buffer.alloc(9)]), true);
  assert.deepEqual(await readBuild(c.conn, old.toBase58()), { program: old.toBase58(), loader: 'final', programData: null, slot: null, authority: null, upgradeable: false, ...execOf(Buffer.from('final')), read: true });
  await assert.rejects(() => readBuild(c.conn, pk().toBase58()), /not on this cluster/);
  const wallet = pk(); c.put(wallet, '11111111111111111111111111111111', Buffer.alloc(0)); await assert.rejects(() => readBuild(c.conn, wallet.toBase58()), /not a program/);
  const odd = pk(); c.put(odd, pk(), Buffer.alloc(36), true); await assert.rejects(() => readBuild(c.conn, odd.toBase58()), /a loader THUS does not read/);
  const torn = pk(); const own = Buffer.alloc(36); own.writeUInt32LE(2, 0); pk().toBuffer().copy(own, 4); c.put(torn, LOADER_UPGRADEABLE, own, true); await assert.rejects(() => readBuild(c.conn, torn.toBase58()), /holds the program's code is not on this cluster/);
});

test('the watch says tested, untested or unread, keeps what it read, and notes a change', async () => {
  const dir = tmp(); const c = fakeChain(); const code = { curve: Buffer.from('the curve program'), pool: Buffer.from('the pool program'), metadata: Buffer.from('the metadata program') };
  const builds = BUILDS.map(b => ({ ...b, program: pk().toBase58(), ...execOf(code[b.id]) })); const at = {};
  for (const b of builds) at[b.id] = c.deploy(new PublicKey(b.program), code[b.id], { slot: 400_000_100 }).dataAt;
  const logs = []; let extra = []; const open = (env = {}) => openWatch({ conn: c.conn, dataDir: dir, env, builds, tested: () => extra, log: m => logs.push(m), now: () => 1_796_400_000_000 });
  let w = open(); assert.equal(w.view().state, 'unread'); assert.deepEqual(w.view().programs.map(p => p.state), ['unread', 'unread', 'unread']); assert.equal(w.view().checkedAt, null);
  let v = await w.look(); assert.equal(v.state, 'tested'); assert.equal(v.hold, false); assert.deepEqual(v.programs.map(p => [p.id, p.state, p.tested.by, p.slot, p.upgradeable]), [['curve', 'tested', 'release', 400_000_100, true], ['pool', 'tested', 'release', 400_000_100, true], ['metadata', 'tested', 'release', 400_000_100, true]]);
  assert.equal(v.programs[0].tested.source, `MeteoraAg/meteora-invent@${SOURCE.commit.slice(0, 8)}`); assert.match(v.programs[0].deployedAt, /^20\d\d-/); assert.equal(v.checkedAt, '2026-12-04T16:00:00.000Z'); assert.deepEqual(v.changes, []);
  assert.deepEqual(w.notice(), { state: 'tested', hold: false, programs: [] }); assert.deepEqual(c.calls, { head: 3, full: 3, program: 3, time: 3 });
  /* a second look reads three heads and no code; a server that starts again knows what the last one read */
  await w.look(); assert.equal(c.calls.full, 3); w = open(); assert.equal(w.view().programs[0].state, 'tested'); await w.look(); assert.equal(c.calls.full, 3); assert.equal(c.calls.time, 3);
  /* Meteora deploys the curve program anew */
  c.deploy(new PublicKey(builds[0].program), Buffer.from('the curve program, changed'), { slot: 400_777_000, dataAt: at.curve });
  v = await w.look(); assert.equal(v.state, 'untested'); assert.deepEqual(v.programs.map(p => p.state), ['untested', 'tested', 'tested']); assert.equal(v.programs[0].tested, null); assert.equal(v.programs[0].slot, 400_777_000);
  assert.equal(v.changes.length, 1); assert.deepEqual([v.changes[0].program, v.changes[0].from, v.changes[0].to, v.changes[0].slot], [builds[0].program, builds[0].exec, execOf(Buffer.from('the curve program, changed')).exec, 400_777_000]);
  assert.match(logs.join('\n'), /Meteora's Dynamic Bonding Curve was deployed anew at slot 400777000/);
  assert.deepEqual(w.notice().programs.map(p => [p.id, p.slot]), [['curve', 400_777_000]]); assert.equal(v.hold, false, 'launches are not held unless the server is told to');
  const held = open({ THUS_HOLD_UNTESTED: '1' }); assert.equal(held.view().hold, true); assert.equal(held.view().state, 'untested', 'what was read is kept across a restart');
  /* a clean night ran against the new build */
  extra = [{ program: builds[0].program, exec: v.programs[0].exec, at: '2026-12-02T02:10:00Z', run: 'https://github.com/a/b/actions/runs/1' }];
  v = w.view(); assert.equal(v.state, 'tested'); assert.deepEqual(v.programs[0].tested, { by: 'nightly', at: '2026-12-02T02:10:00Z', run: 'https://github.com/a/b/actions/runs/1' }); assert.equal(held.view().hold, false);
  /* the metadata program is not where a coin's SOL is: a change there is shown and holds nothing */
  extra = []; c.deploy(new PublicKey(builds[0].program), code.curve, { slot: 400_888_000, dataAt: at.curve }); c.deploy(new PublicKey(builds[2].program), Buffer.from('metadata, changed'), { slot: 400_888_001, dataAt: at.metadata });
  v = await held.look(); assert.deepEqual(v.programs.map(p => p.state), ['tested', 'tested', 'untested']); assert.equal(v.state, 'tested'); assert.equal(v.hold, false);
  /* a node that stops answering: what was read stays, and the row says why it could not be read now */
  const down = openWatch({ conn: { getAccountInfo: async () => { throw new Error('the RPC node rpc.example did not answer in 10000 ms'); }, getBlockTime: async () => null }, dataDir: dir, env: {}, builds, log: () => undefined });
  v = await down.look(); assert.deepEqual(v.programs.map(p => p.state), ['tested', 'tested', 'untested']); assert.match(v.programs[0].problem, /did not answer/);
  /* off is off */
  const offW = open({ THUS_WATCH: '0' }); assert.equal(offW.view().state, 'off'); assert.deepEqual(offW.notice(), { state: 'off', hold: false, programs: [] }); assert.equal(offW.cfg.enabled, false);
  assert.deepEqual(watchConfig({}), { enabled: true, everyMs: 300_000, hold: false, notice: 'changes' }); assert.equal(watchConfig({ THUS_WATCH_NOTICE: 'Always' }).notice, 'always'); assert.equal(watchConfig({ THUS_WATCH_NOTICE: 'loud' }).notice, 'changes'); assert.equal(watchConfig({ THUS_WATCH_MINUTES: '0.2' }).everyMs, 60_000); assert.equal(watchConfig({ THUS_WATCH_MINUTES: 'x' }).everyMs, 300_000); assert.equal(watchConfig({ THUS_WATCH_MINUTES: '99999' }).everyMs, 86_400_000);
});

test("on the local chain, the watch finds Meteora's own builds: the ones the tests run against", { skip: svmMissing() || false }, async () => {
  const B = startBank(); const w = openWatch({ conn: B.connection, dataDir: tmp(), env: {}, log: () => undefined }); const v = await w.look();
  /* whatever builds the bank was started from, the watch reads exactly those; they count as tested when they are the ones this release pins */
  const pinned = b => BUILDS.some(x => x.program === b.program && x.exec === b.exec && x.bytes === b.bytes);
  assert.deepEqual(v.programs.map(p => [p.id, p.state, p.tested?.by ?? null, p.exec, p.bytes]), loaded().map(b => [b.id, pinned(b) ? 'tested' : 'untested', pinned(b) ? 'release' : null, b.exec, b.bytes]));
  assert.equal(v.state, loaded().slice(0, 2).every(pinned) ? 'tested' : 'untested');
  for (const p of v.programs) { assert.equal(p.loader, 'upgradeable'); assert.match(p.programData, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/); assert.equal(p.problem, null); }
});

/* ------------------------------------------------------------ the nightly record */
const record = (over = {}, set = {}) => ({ v: 1, at: '2026-12-08T02:14:07Z', thus: '0.4.0', seed: '20261208', seconds: 612, lean: 'THUS Lean 4.36.0-thus.1', model: { sha256: 'ab'.repeat(32) }, sdk: '2.0.0', litesvm: '0.8.0', run: 'https://github.com/sicutdeusvult/THUS/actions/runs/123456',
  sets: [{ from: 'mainnet', builds: [{ program: DBC_PROGRAM, exec: 'cd'.repeat(32), bytes: 1_700_000, slot: 412_000_000 }, { program: DAMM_V2_PROGRAM, exec: 'ef'.repeat(32), bytes: 1_400_000, slot: 399_000_000 }], tests: { pass: 31, fail: 0, skip: 0 }, launches: 412, trades: 61_234, graduations: 12, refused: 87, compared: 428_638, differences: 0, problem: null, first: null, ...set }], ...over });

test('a nightly record is kept only as what a record carries', () => {
  const r = cleanRecord(record()); assert.equal(r.sets[0].trades, 61_234); assert.equal(cleanSet(r.sets[0]), true); assert.deepEqual(Object.keys(r), ['v', 'at', 'thus', 'seed', 'seconds', 'sets', 'lean', 'model', 'sdk', 'litesvm', 'run']);
  assert.equal(cleanRecord({ ...record(), extra: '<script>' }).extra, undefined, 'nothing else is carried over');
  for (const [bad, why] of [[{ v: 2 }, /not a nightly record/], [{ at: 'yesterday' }, /at is not/], [{ sets: [] }, /one to three sets/], [{ run: 'https://evil.example/actions/runs/1' }, /run is not/], [{ thus: '0.4' }, /thus is not/], [{ model: null }, /which model program/], [{ seed: 'a b' }, /seed is not/]])
    assert.throws(() => cleanRecord(record(bad)), why);
  for (const [bad, why] of [[{ from: 'devnet' }, /from is not/], [{ builds: [] }, /names no builds/], [{ trades: -1 }, /trades is not a count/], [{ differences: 1.5 }, /differences is not a count/], [{ builds: [{ program: 'x', exec: 'cd'.repeat(32), bytes: 1 }] }, /program is not/], [{ first: { note: '<img>' } }, /first difference/], [{ tests: { pass: 'many', fail: 0 } }, /tests.pass/]])
    assert.throws(() => cleanRecord(record({}, bad)), why);
  /* a night is clean only when its fixed tests ran and passed, it traded, and nothing differed */
  for (const dirty of [{ differences: 1 }, { tests: null }, { tests: { pass: 30, fail: 1, skip: 0 } }, { tests: { pass: 0, fail: 0, skip: 31 } }, { trades: 0 }, { problem: 'the programs could not be read off mainnet' }]) assert.equal(cleanSet(cleanRecord(record({}, dirty)).sets[0]), false, JSON.stringify(dirty));
  assert.equal(cleanRecord(record({ run: '' })).run, null); assert.equal(cleanRecord(record({}, { first: { what: 'fee', chain: '10', lean: '11' } })).sets[0].first.lean, '11');
});

test('records are taken in only with the token, in order, and name the builds a clean night ran against', () => {
  const dir = tmp(); const token = 'a-secret-of-at-least-24-characters'; let clock = Date.parse('2026-12-08T03:00:00Z');
  const none = openNightly({ dataDir: dir, env: {} }); assert.equal(none.enabled, false); assert.deepEqual(none.view(), { enabled: false, latest: null, nights: [] }); assert.equal(none.allowed(`Bearer ${token}`), false); assert.throws(() => none.add(record()), e => e.statusCode === 404);
  assert.equal(openNightly({ dataDir: dir, env: { THUS_NIGHTLY_TOKEN: 'short' } }).enabled, false, 'a token too short to be a secret is no token');
  const n = openNightly({ dataDir: dir, env: { THUS_NIGHTLY_TOKEN: token }, now: () => clock });
  assert.equal(n.allowed(`Bearer ${token}`), true); for (const h of ['', undefined, token, `Bearer ${token}x`, `Bearer wrong-token-that-is-long-enough-000`, `Basic ${token}`]) assert.equal(n.allowed(h), false, String(h));
  assert.deepEqual(n.view(), { enabled: true, latest: null, nights: [] }); assert.deepEqual(n.testedBuilds(), []);
  n.add(record()); assert.equal(n.latest().at, '2026-12-08T02:14:07Z'); assert.deepEqual(n.testedBuilds().map(b => [b.program, b.exec, b.at]), [[DBC_PROGRAM, 'cd'.repeat(32), '2026-12-08T02:14:07Z'], [DAMM_V2_PROGRAM, 'ef'.repeat(32), '2026-12-08T02:14:07Z']]);
  assert.throws(() => n.add(record()), e => e.statusCode === 409, 'the same night is not kept twice'); assert.throws(() => n.add(record({ at: '2026-12-07T02:00:00Z' })), e => e.statusCode === 409);
  assert.throws(() => n.add(record({ at: '2026-12-11T02:00:00Z' })), /from the future/);
  /* the next night found a difference: it is kept and shown, and its builds do not count as tested */
  clock += 86_400_000; n.add(record({ at: '2026-12-09T02:10:00Z' }, { differences: 2, first: { what: 'fee', chain: '10', lean: '11' }, builds: [{ program: DBC_PROGRAM, exec: '11'.repeat(32), bytes: 1_700_001, slot: 412_500_000 }] }));
  const v = n.view(); assert.equal(v.latest.sets[0].differences, 2); assert.deepEqual(v.nights.map(x => [x.at, x.trades, x.differences, x.clean]), [['2026-12-09T02:10:00Z', 61_234, 2, false], ['2026-12-08T02:14:07Z', 61_234, 0, true]]);
  assert.deepEqual(n.testedBuilds().map(b => b.exec), ['cd'.repeat(32), 'ef'.repeat(32)]);
  /* kept on disk, and read back checked */
  const again = openNightly({ dataDir: dir, env: { THUS_NIGHTLY_TOKEN: token } }); assert.equal(again.view().nights.length, 2); assert.equal(again.latest().at, '2026-12-09T02:10:00Z'); assert.ok(KEEP >= 30);
  fs.writeFileSync(path.join(dir, 'nightly.json'), JSON.stringify({ version: 1, records: [record(), { v: 1, at: 'broken' }] })); assert.equal(openNightly({ dataDir: dir, env: { THUS_NIGHTLY_TOKEN: token } }).view().nights.length, 1, 'a record that is not one is left out');
});

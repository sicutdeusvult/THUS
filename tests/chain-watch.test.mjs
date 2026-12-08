// The watch and the nightly record over HTTP, on the real server with a local bank as its chain: what the site is told about the builds
// on chain, who may hand a night's record in, and a launch that waits while the curve program is a build the tests have not run against.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Keypair, PublicKey } from '@solana/web3.js';
import { createApp } from '../server.mjs';
import { startBank, FIXTURES } from './helpers/bank.mjs';
import { skip, world } from './helpers/chain.mjs';
import { BUILDS, DBC_PROGRAM, DAMM_V2_PROGRAM, execOf } from '../server/chain/builds.mjs';

const TOKEN = 'a-test-secret-of-more-than-24-characters';
let base, app, B, dir; const fee = Keypair.generate();
const read = async r => ({ status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() });
const get = async p => read(await fetch(base + p));
const post = async (p, body, headers = {}) => read(await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));
const opts = { skip, timeout: 120_000 };
const key = a => ({ toBytes: () => new PublicKey(a).toBytes() });
/* the builds the local chain was started from: the ones this release pins, or a cluster's own (npm run chain:fixture -- --chain) */
const LOADED = skip ? [] : BUILDS.map(b => ({ ...b, ...execOf(fs.readFileSync(path.join(FIXTURES, b.file))) }));
const pinned = b => BUILDS.some(x => x.program === b.program && x.exec === b.exec && x.bytes === b.bytes); const allPinned = LOADED.slice(0, 2).every(pinned);
const night = (over = {}, set = {}) => ({ v: 1, at: new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z'), thus: '0.4.0', seed: 'test-1', seconds: 60, lean: 'THUS Lean 4.36.0-thus.1', model: { sha256: 'ab'.repeat(32) }, sdk: '2.0.0', litesvm: '0.8.0', run: null,
  sets: [{ from: 'mainnet', builds: LOADED.slice(0, 2).map(b => ({ program: b.program, exec: b.exec, bytes: b.bytes, slot: 1 })), tests: { pass: 30, fail: 0, skip: 0 }, launches: 5, trades: 400, graduations: 1, refused: 2, compared: 2800, differences: 0, problem: null, first: null, ...set }], ...over });

before(async () => {
  if (skip) return;
  B = startBank(); B.fund(fee.publicKey, 1); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-'));
  app = await createApp({ env: { THUS_DATA_DIR: dir, THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9', THUS_NIGHTLY_TOKEN: TOKEN }, chainOptions: { connection: B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: () => undefined } });
  await new Promise(r => app.server.listen(0, r)); base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => { app?.server.close(); });

test('the site is told which builds the chain holds, and that the tests ran against them', opts, async () => {
  let v; for (let i = 0; i < 100; i++) { v = (await get('/api/programs')).body; if (v.state !== 'unread') break; await new Promise(r => setTimeout(r, 20)); } /* the first look runs while the server already answers */
  assert.equal(v.enabled, true); assert.equal(v.state, allPinned ? 'tested' : 'untested'); assert.equal(v.hold, false); assert.equal(v.everyMinutes, 5); assert.match(v.checkedAt, /^20\d\d-/);
  assert.deepEqual(v.programs.map(p => [p.id, p.program, p.state, p.tested?.by ?? null, p.exec]), LOADED.map(b => [b.id, b.program, pinned(b) ? 'tested' : 'untested', pinned(b) ? 'release' : null, b.exec]));
  assert.equal(v.pinned.repo, 'https://github.com/MeteoraAg/meteora-invent'); assert.deepEqual(v.changes, []);
  const short = (await get('/api/config')).body.chain.watch; assert.equal(short.state, v.state); assert.equal(short.hold, false); assert.deepEqual(short.programs.map(p => p.id), LOADED.slice(0, 2).filter(b => !pinned(b)).map(b => b.id));
  assert.ok(fs.existsSync(path.join(dir, 'programs.json')), 'what was read is kept in the data folder');
});

test('a night\'s record is taken only from whoever holds the token, and shown as it was handed in', opts, async () => {
  assert.deepEqual((await get('/api/nightly')).body, { enabled: true, latest: null, nights: [] });
  assert.equal((await post('/api/nightly', night())).status, 401); assert.equal((await post('/api/nightly', night(), { authorization: 'Bearer not-the-token-but-long-enough-0000' })).status, 401);
  const bad = await post('/api/nightly', { ...night(), v: 7 }, { authorization: `Bearer ${TOKEN}` }); assert.equal(bad.status, 400); assert.match(bad.body.error, /not a nightly record/);
  const rec = night(); const ok = await post('/api/nightly', rec, { authorization: `Bearer ${TOKEN}` }); assert.equal(ok.status, 201); assert.deepEqual(ok.body, { kept: rec.at });
  assert.equal((await post('/api/nightly', rec, { authorization: `Bearer ${TOKEN}` })).status, 409);
  const v = (await get('/api/nightly')).body; assert.equal(v.latest.sets[0].trades, 400); assert.deepEqual(v.nights.map(n => [n.at, n.trades, n.compared, n.differences, n.clean]), [[rec.at, 400, 2800, 0, true]]);
  assert.equal(JSON.stringify(v).includes(TOKEN), false);
});

test('a launch waits while the curve program is a build the tests have not run against, when the server is told to hold', opts, async () => {
  /* the builds the bank runs count as tested here whichever they are, as after a clean night against them */
  const asTested = { testedBuilds: () => LOADED.map(b => ({ program: b.program, exec: b.exec, at: null, run: null })) };
  const w = await world({ env: { THUS_HOLD_UNTESTED: '1' }, engine: asTested }); let v = await w.chain.watch.look(); assert.equal(v.state, 'tested');
  const first = await w.launch({ ticker: 'BEFORE' }); assert.ok(first.coin.id);
  /* the account that holds the curve program's code gets other bytes and a later slot: to the watch, a new deployment */
  const dataAt = v.programs[0].programData; const a = w.B.svm.getAccount(key(dataAt)); const data = Buffer.from(a.data); data.writeBigUInt64LE(BigInt(w.B.slot() + 5), 4); data[data.length - 1] ^= 0x5a; data[100] ^= 0x01;
  w.B.svm.setAccount(key(dataAt), { lamports: a.lamports, data, owner: a.owner, executable: a.executable, rentEpoch: a.rentEpoch ?? 0n });
  v = await w.chain.watch.look(); assert.equal(v.state, 'untested'); assert.equal(v.hold, true); assert.equal(v.changes.length, 1);
  await assert.rejects(() => w.prepare({ ticker: 'AFTER' }), e => e.statusCode === 503 && /Meteora's Dynamic Bonding Curve was deployed anew at slot \d+, and THUS's tests have not run against that build yet/.test(e.message));
  assert.deepEqual(w.chain.info().watch.programs.map(p => p.id), ['curve']);
  /* without the hold the launch form still answers: the notice is all that changes */
  const free = await world(); const fv = await free.chain.watch.look(); assert.equal(fv.hold, false);
});

test('a clean night against the build on chain is what makes an unknown build a tested one', opts, async () => {
  /* a server whose chain holds builds this release does not know: here, the same local builds under a release that pins nothing */
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-')); const { openWatch } = await import('../server/chain/watch.mjs'); const { openNightly } = await import('../server/nightly.mjs');
  const nightly = openNightly({ dataDir: dir2, env: { THUS_NIGHTLY_TOKEN: TOKEN } }); const unknown = BUILDS.map(b => ({ ...b, exec: '00'.repeat(32) }));
  const w = openWatch({ conn: B.connection, dataDir: dir2, env: {}, builds: unknown, tested: () => nightly.testedBuilds(), log: () => undefined });
  /* found untested the first time it looked: the proofs page says so, and no page carries a notice unless the server is told to say it always, or holds launches */
  let v = await w.look(); assert.equal(v.state, 'untested'); assert.deepEqual(v.programs.map(p => [p.state, p.changed]), [['untested', false], ['untested', false], ['untested', false]]); assert.deepEqual(w.notice(), { state: 'untested', hold: false, programs: [] });
  const loud = openWatch({ conn: B.connection, dataDir: dir2, env: { THUS_WATCH_NOTICE: 'always' }, builds: unknown, log: () => undefined }); assert.deepEqual(loud.notice().programs.map(p => p.id), ['curve', 'pool']);
  const holding = openWatch({ conn: B.connection, dataDir: dir2, env: { THUS_HOLD_UNTESTED: '1' }, builds: unknown, log: () => undefined }); assert.equal(holding.notice().hold, true); assert.deepEqual(holding.notice().programs.map(p => p.id), ['curve', 'pool']);
  assert.deepEqual(openWatch({ conn: B.connection, dataDir: dir2, env: { THUS_WATCH_NOTICE: 'never' }, builds: unknown, log: () => undefined }).notice().programs, []);
  nightly.add(night({}, { differences: 3 })); assert.equal(w.view().state, 'untested', 'a night that found differences tests nothing');
  nightly.add(night({ at: new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z$/, 'Z') })); v = w.view(); assert.equal(v.state, 'tested');
  assert.deepEqual(v.programs.map(p => [p.id, p.state, p.tested?.by ?? null]), [['curve', 'tested', 'nightly'], ['pool', 'tested', 'nightly'], ['metadata', 'untested', null]]);
  assert.ok([DBC_PROGRAM, DAMM_V2_PROGRAM].every(p => nightly.testedBuilds().some(b => b.program === p)));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PublicKey } from '@solana/web3.js';
import { openTape } from '../server/chain/tape.mjs';
import { makeRpc } from '../server/chain/rpc.mjs';
import { openStore } from '../server/store.mjs';

const address = n => new PublicKey(Buffer.alloc(32, n)).toBase58();
const time = Date.parse('2026-12-08T10:00:00Z');
function coin(i) { return { id: `test-${i}`, ticker: `T${i}`, name: `Test ${i}`, createdAt: new Date(time - 100_000).toISOString(), creator: address(5), plan: { openCap: '50000000000', supplyRaw: '1000000000' }, chain: { mint: address(i + 10), pool: address(i + 20) }, launch: { shares: [], tax: 100, shield: 0, guard: 0 }, kernel: { backend: 'lean' } }; }
function fixture(t, { coins = [coin(1), coin(2)], conn = {}, overview = async () => ({}), env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-market-test-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const defaults = { getSignaturesForAddress: async () => [], getProgramAccounts: async () => [] };
  return openTape({ conn: { ...defaults, ...conn }, client: { state: { program: { coder: {} } } }, cp: { _program: { coder: {} } }, cfg: { feeWallet: address(4) }, store: { all: () => coins }, dataDir: dir, env: { THUS_TAPE_RPS: '1000', ...env }, now: () => time, overview, log: () => {} });
}

test('a broken pool and unavailable overview cannot block healthy pools or holders', async t => {
  const a = coin(1), b = coin(2);
  const tape = fixture(t, { coins: [a, b], overview: async () => { throw Error('unavailable'); }, conn: { getSignaturesForAddress: async pk => { if (pk.toBase58() === a.chain.pool) throw Error('history unavailable'); return []; } } });
  const result = await tape.pass({ force: true });
  assert.equal(result.synced, 1); assert.equal(result.holders, 2);
  assert.equal(tape.trades(a).historyError, true); assert.equal(tape.trades(a).synced, false);
  assert.equal(tape.trades(b).synced, true); assert.equal(tape.stats(b).holders, 0);
});

test('full holder search aggregates wallet balances and paginates beyond twenty', async t => {
  const c = coin(1); const rows = Array.from({ length: 42 }, (_, i) => { const data = Buffer.alloc(40); Buffer.alloc(32, i + 30).copy(data); data.writeBigUInt64LE(BigInt(i + 1), 32); return { account: { data } }; });
  const tape = fixture(t, { coins: [c], conn: { getProgramAccounts: async () => rows } });
  await tape.pass({ force: true });
  const p1 = await tape.holderPage(c, { limit: 20 }); const p2 = await tape.holderPage(c, { limit: 20, offset: 20 }); const p3 = await tape.holderPage(c, { limit: 20, offset: 40 });
  assert.deepEqual([p1.count, p1.total, p1.top.length, p2.top.length, p3.top.length], [42, 42, 20, 20, 2]);
  assert.equal(new Set([...p1.top, ...p2.top, ...p3.top].map(x => x.owner)).size, 42);
});

test('cursor and offset trade pages never repeat a missing cursor', async t => {
  const c = coin(1); const tape = fixture(t, { coins: [c] }); tape.stats(c);
  const tp = tape._tapes.get(c.chain.mint); tp.trades = Array.from({ length: 45 }, (_, i) => ({ t: time / 1000, slot: i, buy: true, sol: 1000, units: 10, cap: '50000000000', fee: 0, by: address(6), sig: `sig-${i}`, n: 0, on: 'curve' }));
  const first = tape.trades(c, { limit: 20 }); const second = tape.trades(c, { limit: 20, before: first.trades.at(-1).key }); const third = tape.trades(c, { limit: 20, offset: 40 });
  assert.deepEqual([first.trades.length, second.trades.length, third.trades.length], [20, 20, 5]);
  assert.equal(new Set([...first.trades, ...second.trades, ...third.trades].map(x => x.key)).size, 45);
  assert.equal(tape.trades(c, { before: 'missing' }).trades.length, 0);
});

test('preview market pagination preserves total and filtering', () => {
  const store = openStore(); store.setSamples(Array.from({ length: 51 }, (_, i) => ({ ...coin(i % 3 + 1), id: `coin-${i}`, name: `Coin ${i}`, createdAt: new Date(time + i).toISOString() })));
  const p1 = store.list({ limit: 24 }); const p2 = store.list({ limit: 24, offset: 24 }); const p3 = store.list({ limit: 24, offset: 48 });
  assert.deepEqual([p1.total, p1.coins.length, p2.coins.length, p3.coins.length], [51, 24, 24, 3]);
  assert.equal(new Set([...p1.coins, ...p2.coins, ...p3.coins].map(x => x.id)).size, 51);
});

test('read-only RPC methods fail over on provider JSON-RPC errors', async () => {
  const calls = [];
  const rpc = makeRpc({ urls: ['https://a.example', 'https://b.example'], fetchImpl: async (url, init) => { calls.push(url); const body = JSON.parse(init.body); return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(url.includes('a.example') ? { error: { code: -32601, message: 'not available' } } : { result: [] }) }), { headers: { 'content-type': 'application/json' } }); } });
  assert.deepEqual(await rpc.connection.getSignaturesForAddress(new PublicKey(address(1))), []);
  assert.equal(calls.length, 2);
});

 test('blank environment settings retain the documented defaults', t => {
   const tape = fixture(t, { env: { THUS_TAPE_RPS: '', THUS_TAPE_SECONDS: '', THUS_TAPE_BACKFILL: '', THUS_TAPE_KEEP: '' } });
   const s = tape.status(); assert.deepEqual([s.callsASecond, s.everySeconds, s.reach, s.keep], [5, 15, 5000, 20000]);
 });

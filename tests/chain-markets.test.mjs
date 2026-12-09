// The markets over HTTP, the way the front page reads them: every coin with where it stands and what its day was, the largest market cap
// first; a coin's trades, candles and holders; and the price of SOL in dollars from one source, never waited for.
// The server is the real one (server.mjs) on a local bank; the price source is a small server on this machine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Keypair } from '@solana/web3.js';
import { createApp } from '../server.mjs';
import { startBank } from './helpers/bank.mjs';
import { skip, hands } from './helpers/chain.mjs';

let base, app, B, H, price, heron, thus, owl; const fee = Keypair.generate(), creator = Keypair.generate(); const logs = []; const SOL = 1_000_000_000n;
const priced = { status: 200, body: { So11111111111111111111111111111111111111112: { usdPrice: 150.5, blockId: 1, decimals: 9, priceChange24h: 0 } }, asked: 0 };
const get = async p => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };
const opts = { skip, timeout: 120_000 };

before(async () => {
  if (skip) return;
  price = http.createServer((req, res) => { priced.asked++; res.writeHead(priced.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(priced.body)); }); await new Promise(r => price.listen(0, '127.0.0.1', r));
  // Exercise the production HTTPS-only URL policy, routing only this fixture's requests to the local HTTP server.
  const priceUrl = `https://127.0.0.1:${price.address().port}/price?ids=SOL`;
  const fixtureFetch = (url, init) => { assert.equal(String(url), priceUrl, 'no external price source in the chain test'); return fetch(priceUrl.replace('https:', 'http:'), init); };
  B = startBank(); B.fund(creator.publicKey, 50); B.fund(fee.publicKey, 30); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-'));
  app = await createApp({ env: { THUS_DATA_DIR: dir, THUS_CHAIN: 'mainnet', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9', THUS_TAPE_RPS: '1000', THUS_USD_URL: priceUrl, THUS_USD_FALLBACK: '0' },
    chainOptions: { connection: B.connection, fetchImpl: fixtureFetch, pollMs: 1, clockMs: 0, stateMs: 0, now: () => B.time() * 1000, log: m => logs.push(m) } });
  await new Promise(r => app.server.listen(0, r)); base = `http://127.0.0.1:${app.server.address().port}`; H = await hands({ chain: app.chain, B, creator });
});
after(() => { app?.server.close(); price?.close(); });

test('the list comes with the largest market cap first, each coin with its day, and the platform\'s own coin named', opts, async () => {
  /* nothing launched: an empty list, and totals of nothing */
  let { body } = await get('/api/coins'); assert.deepEqual([body.total, body.coins, body.sort], [0, [], 'cap']); assert.deepEqual(body.stats, { coins: 0, graduated: 0, launched: 0, volume: '0', trades: 0 });
  heron = (await H.launch({ name: 'Night Heron', ticker: 'HERON' })).coin; thus = (await H.launch({ name: 'THUS', ticker: 'THUS', tax: 200, shield: 20 }, fee)).coin; owl = (await H.launch({ name: 'Barn Owl', ticker: 'OWL' })).coin;
  const a = H.wallet(100), b = H.wallet(100); B.nextSlot(100);
  await H.trade(owl, a, 'buy', 3n * SOL, 5000); await H.trade(heron, b, 'buy', SOL, 5000); await H.trade(thus, a, 'buy', SOL / 5n, 5000); B.nextSlot(20); await H.trade(heron, b, 'sell', 2_000_000_000_000n, 5000);
  await app.chain.tape.pass({ force: true });
  ({ body } = await get('/api/coins')); assert.deepEqual([body.total, body.sort, body.coins.map(c => c.ticker)], [3, 'cap', ['OWL', 'HERON', 'THUS']]);
  const caps = body.coins.map(c => BigInt(c.cap)); assert.ok(caps[0] > caps[1] && caps[1] > caps[2] && caps[2] > 50n * SOL);
  for (const c of body.coins) {
    const s = (await get(`/api/coins/${c.id}/state`)).body; assert.equal(c.cap, s.marketCap, 'the list\'s market cap is the pool\'s own price'); assert.deepEqual([c.phase, c.since, c.pinned, c.spark.length, c.mode, c.backend, c.verified], ['curve', 'launch', true, 33, 'mainnet', 'lean', true]); /* pinned: the record on chain names the SHA-256 of the certificate, and the one kept here is that text */
    assert.ok(c.progress > 0 && c.progress < 0.1); assert.equal(c.change, Number((BigInt(c.cap) - 50n * SOL) * 1_000_000n / (50n * SOL)) / 1_000_000); assert.equal(c.spark[0], 50); assert.equal(c.spark.at(-1), Number(BigInt(c.cap)) / 1e9);
    assert.deepEqual([s.change, s.since, s.volume, s.trades, s.holders], [c.change, c.since, c.volume, c.trades, c.holders], 'a coin\'s own page says the same of its day');
  }
  const [o, h, t] = body.coins; assert.deepEqual([o.volume, o.trades, o.holders, h.trades, h.holders, t.volume, t.trades, t.holders], ['3000000000', 1, 1, 2, 1, '200000000', 1, 1]); assert.ok(BigInt(h.volume) > SOL && BigInt(h.volume) < 2n * SOL);
  assert.deepEqual([o.tax, o.shield, t.tax, t.shield, h.tax], [100, 0, 200, 20, 100], 'and how each was launched');
  /* the platform's own coin is named, and no other is */
  assert.deepEqual(body.coins.map(c => c.platform), [undefined, undefined, true]); assert.equal((await get('/api/config')).body.chain.platformMint, thus.chain.mint);
  assert.deepEqual(body.stats, { coins: 3, graduated: 0, launched: 3, volume: String(BigInt(o.volume) + BigInt(h.volume) + BigInt(t.volume)), trades: 4 });

  /* other orders, and what is left out */
  const order = async q => (await get(`/api/coins?${q}`)).body;
  assert.deepEqual([(await order('sort=new')).coins.map(c => c.ticker), (await order('sort=new')).sort], [['OWL', 'THUS', 'HERON'], 'new']);
  assert.deepEqual((await order('sort=volume')).coins.map(c => c.ticker), ['OWL', 'HERON', 'THUS']); assert.deepEqual((await order('sort=trades')).coins.map(c => c.ticker), ['HERON', 'OWL', 'THUS']);
  assert.equal((await order('sort=holders')).sort, 'holders'); assert.equal((await order('sort=loudest')).sort, 'new', 'an order the list does not know is newest first, and says so');
  assert.deepEqual([(await order('phase=graduated')).total, (await order('phase=curve')).total, (await order('q=owl')).coins.map(c => c.ticker), (await order(`q=${heron.chain.mint}`)).coins.map(c => c.ticker), (await order('limit=1')).coins.length, (await order('limit=1')).total], [0, 3, ['OWL'], ['HERON'], 1, 3]);
  /* the totals are of every coin, whatever is searched for */
  assert.deepEqual((await order('q=owl')).stats, body.stats);
});

test('a coin\'s trades, candles and holders are served by its id or by its mint', opts, async () => {
  for (const key of [heron.id, heron.chain.mint]) {
    const t = (await get(`/api/coins/${key}/trades`)).body; assert.deepEqual([t.total, t.more, t.whole, t.synced, t.trades.map(x => x.side)], [2, false, true, true, ['sell', 'buy']]); assert.deepEqual(Object.keys(t.trades[0]).sort(), ['by', 'cap', 'fee', 'key', 'on', 'side', 'signature', 'slot', 'sol', 't', 'units']);
    const one = (await get(`/api/coins/${key}/trades?limit=1`)).body; assert.deepEqual([one.trades.length, one.more], [1, true]); const next = (await get(`/api/coins/${key}/trades?limit=1&before=${encodeURIComponent(one.trades[0].key)}`)).body; assert.deepEqual([next.trades[0].side, next.more], ['buy', false]);
    const c = (await get(`/api/coins/${key}/candles?step=60`)).body; assert.deepEqual([c.step, c.open, c.whole], [60, 50, true]); assert.equal(c.candles.reduce((sum, k) => sum + k[6], 0), 2); assert.equal(c.candles[0][1], 50);
    assert.equal((await get(`/api/coins/${key}/candles?step=7`)).body.step, 300);
    const h = (await get(`/api/coins/${key}/holders`)).body; assert.equal(h.count, 1); assert.deepEqual(h.top.map(r => r.what), ['curve', '']); assert.ok(h.top[1].share > 0 && h.top[1].share < 0.05);
  }
  for (const part of ['trades', 'candles', 'holders']) { const r = await get(`/api/coins/nothing-here/${part}`); assert.equal(r.status, 404); assert.match(r.body.error, /no such launch/); }
  /* a graduated coin: counted among the graduated, listed first, and still found among the others by where it stands */
  await H.graduate(owl); B.nextSlot(20); await app.chain.tape.pass({ force: true }); const list = (await get('/api/coins')).body; assert.equal(list.coins[0].ticker, 'OWL'); assert.deepEqual([list.coins[0].phase, list.coins[0].progress, list.stats.graduated], ['graduated', 1, 1]);
  assert.ok(BigInt(list.coins[0].cap) > 400n * SOL); assert.deepEqual([(await get('/api/coins?phase=graduated')).body.coins.map(c => c.ticker), (await get('/api/coins?phase=curve')).body.coins.map(c => c.ticker)], [['OWL'], ['HERON', 'THUS']]);
  assert.deepEqual(logs.filter(l => /tape|could not be read/.test(l)), []);
});

test('dollars come from one source, are never waited for, and are not shown once they are old', opts, async () => {
  /* the first answers went out without a price: nobody waited for the source */
  await app.usd.ask(); const asked = priced.asked; assert.ok(asked >= 1);
  const u = (await get('/api/coins')).body.usd; assert.deepEqual([u.sol, u.source], [150.5, `127.0.0.1:${price.address().port}`]); assert.ok(Date.parse(u.at) > 0);
  assert.deepEqual((await get('/api/config')).body.usd, u); assert.deepEqual((await get(`/api/coins/${heron.id}/state`)).body.usd, u); assert.equal(priced.asked, asked, 'a price a minute old or younger is not asked for again');
  assert.equal(JSON.stringify(u).includes('ids=SOL'), false, 'the source is named by its host, not by its address');
});

test('a server set not to read trades still lists each coin at its pool\'s price, and says nothing of its day', opts, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-')); fs.cpSync(path.join(app.config.dataDir, 'coins.json'), path.join(dir, 'coins.json'));
  const off = await createApp({ env: { THUS_DATA_DIR: dir, THUS_CHAIN: 'mainnet', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9', THUS_TAPE: '0', THUS_USD: '0', THUS_READ_BACK: '0' }, chainOptions: { connection: B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: () => undefined } });
  await new Promise(r => off.server.listen(0, r)); const at = `http://127.0.0.1:${off.server.address().port}`; const ask = async p => { const r = await fetch(at + p); return { status: r.status, body: await r.json() }; };
  try {
    assert.equal((await ask('/api/config')).body.chain.tape, false); assert.equal((await get('/api/config')).body.chain.tape, true);
    const list = (await ask('/api/coins')).body; assert.deepEqual([list.total, list.sort, list.coins[0].ticker, list.coins[0].phase], [3, 'cap', 'OWL', 'graduated']); assert.deepEqual(list.stats, { coins: 3, graduated: 1, launched: 3 }); assert.equal(list.usd, null);
    for (const c of list.coins) { assert.ok(BigInt(c.cap) > 50n * SOL); assert.equal(typeof c.progress, 'number'); for (const k of ['change', 'since', 'volume', 'trades', 'holders', 'spark']) assert.equal(c[k], undefined, k); assert.equal(c.cap, (await get(`/api/coins/${c.id}/state`)).body.marketCap); }
    assert.deepEqual(list.coins.map(c => c.platform), [undefined, undefined, true]);
    const s = (await ask(`/api/coins/${heron.id}/state`)).body; assert.equal(s.phase, 'curve'); assert.equal(s.volume, undefined); assert.equal(s.change, undefined);
    for (const part of ['trades', 'candles', 'holders']) { const r = await ask(`/api/coins/${heron.id}/${part}`); assert.equal(r.status, 404); assert.match(r.body.error, /does not read trades from the chain/); }
    assert.equal(fs.existsSync(path.join(dir, 'tape')), false, 'and it keeps no tape');
  } finally { off.server.close(); }
});

test('a server that has not read a coin\'s trades yet says so, where it would otherwise show a day that is too small', opts, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-')); fs.cpSync(path.join(app.config.dataDir, 'coins.json'), path.join(dir, 'coins.json'));
  /* a server that reads one transaction a pass, so that its first pass leaves most of the history unread */
  const slow = await createApp({ env: { THUS_DATA_DIR: dir, THUS_CHAIN: 'mainnet', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9', THUS_TAPE_RPS: '1000', THUS_USD: '0', THUS_READ_BACK: '0' }, chainOptions: { connection: B.connection, pollMs: 1, clockMs: 0, stateMs: 0, now: () => B.time() * 1000, tape: { perPass: 1 }, log: () => undefined } });
  await new Promise(r => slow.server.listen(0, r)); const at = `http://127.0.0.1:${slow.server.address().port}`; const ask = async p => (await fetch(at + p)).json();
  try {
    await slow.chain.tape.pass(); const list = await ask('/api/coins'); assert.equal(list.stats.reading, true); const unread = list.coins.filter(c => c.reading); assert.ok(unread.length >= 2, 'most coins are not read yet');
    for (const c of unread) { assert.equal((await ask(`/api/coins/${c.id}/state`)).reading, true); assert.equal((await ask(`/api/coins/${c.id}/trades`)).synced, false); assert.equal((await ask(`/api/coins/${c.id}/candles`)).synced, false); assert.ok(BigInt(c.cap) > 50n * SOL, 'its market cap is its pool\'s own all the same'); }
    await slow.chain.tape.pass({ force: true }); const read = await ask('/api/coins'); assert.equal(read.stats.reading, undefined); assert.deepEqual(read.coins.map(c => c.reading), [undefined, undefined, undefined]);
    assert.deepEqual(read.coins.map(c => [c.ticker, c.volume, c.trades]), (await get('/api/coins')).body.coins.map(c => [c.ticker, c.volume, c.trades]), 'and once it has read them, it says what the first server says');
  } finally { slow.server.close(); }
});

test('a preview server has no market to show', async () => {
  const preview = await createApp({ env: { THUS_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-')), THUS_CHAIN: 'preview', THUS_SAMPLES: '1', THUS_USD: '0' } }); await new Promise(r => preview.server.listen(0, r)); const at = `http://127.0.0.1:${preview.server.address().port}`;
  try {
    const list = await (await fetch(`${at}/api/coins`)).json(); assert.equal(list.total, 4); assert.equal(list.stats, undefined); assert.equal(list.coins[0].cap, undefined); assert.equal((await (await fetch(`${at}/api/config`)).json()).usd, null);
    for (const part of ['trades', 'candles', 'holders']) { const r = await fetch(`${at}/api/coins/${list.coins[0].id}/${part}`); assert.equal(r.status, 404); assert.match((await r.json()).error, /preview/); }
  } finally { preview.server.close(); }
});

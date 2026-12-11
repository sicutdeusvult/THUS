// The whole road of a coin over HTTP, the way the site walks it: a picture is uploaded, a launch is prepared, a wallet signs, the server
// sends, and the coin is read, traded and claimed from. The server is the real one (server.mjs) with a local bank handed in as its chain.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Keypair } from '@solana/web3.js';
import { createApp } from '../server.mjs';
// Compare the HTTP contract to the packaged version, not a prior release.
const expectedRelease = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
import { startBank } from './helpers/bank.mjs';
import { skip, sign, PNG } from './helpers/chain.mjs';

let base, app, B, dir; const fee = Keypair.generate(), creator = Keypair.generate(), buyer = Keypair.generate(); const logs = [];
const read = async r => ({ status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text(), headers: r.headers });
const get = async p => read(await fetch(base + p));
const post = async (p, body, headers = { 'content-type': 'application/json' }) => read(await fetch(base + p, { method: 'POST', headers, body: Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body) }));
const launchBody = (over = {}) => ({ name: 'Night Heron', ticker: 'HERON', tax: 100, shield: 0, guard: 0, shares: [{ weight: 1 }], creator: creator.publicKey.toBase58(), description: 'A bird that fishes at night.', links: { website: 'https://heron.example' }, ...over });
const opts = { skip, timeout: 120_000 };
const testNightlyToken = 'synthetic-nightly-fixture-token-not-a-secret';

before(async () => {
  if (skip) return;
  B = startBank(); B.fund(creator.publicKey, 20); B.fund(buyer.publicKey, 50); B.fund(fee.publicKey, 1); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-'));
  app = await createApp({ env: { THUS_DATA_DIR: dir, THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9', THUS_SAMPLES: '1', THUS_NIGHTLY_TOKEN:testNightlyToken }, chainOptions: { connection: B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: m => logs.push(m) } });
  await new Promise(r => app.server.listen(0, r)); base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => { app?.server.close(); });

test('on chain, the server says so, shows no samples, and takes no preview launch', opts, async () => {
  const { body } = await get('/api/config'); assert.equal(body.mode, 'mainnet'); assert.equal(body.samples, false); assert.equal(body.kernel.backend, 'lean');
  assert.deepEqual([body.chain.cluster, body.chain.ready, body.chain.problem, body.chain.feeWallet, body.chain.openCap, body.chain.gradCap, body.chain.raiseFee, body.chain.creatorSideBps, body.chain.quote], ['mainnet', true, null, fee.publicKey.toBase58(), 50_000_000_000, 450_000_000_000, 0, 8000, 'SOL']);
  assert.equal(JSON.stringify(body).includes('127.0.0.1:9'), false, 'the RPC endpoint is nobody else\'s business');
  assert.deepEqual((await get('/api/health')).body, { ok: true, release: expectedRelease, mode: 'mainnet', chain: true }); assert.equal((await get('/api/coins')).body.total, 0);
  const old = await post('/api/coins', launchBody()); assert.equal(old.status, 409); assert.match(old.body.error, /launches on chain/);
  /* the live check on the form already speaks for the chain */
  const two = await post('/api/check', launchBody({ shares: [{ weight: 1 }, { weight: 1 }] })); assert.equal(two.body.ok, false); assert.equal(two.body.chain, true); assert.match(two.body.problems.join(' '), /pays one wallet/);
  const one = await post('/api/check', launchBody()); assert.equal(one.body.ok, true); assert.equal(one.body.backend, 'lean'); assert.equal(one.body.plan.creatorFeePct, 80); assert.match(one.body.certificate, /proven_onchain/);
});

let coin, image;
test('a picture, a launch, a signature: a coin on chain, listed with its pool set next to Lean\'s plan', opts, async () => {
  const up = await post('/api/upload/image', PNG, { 'content-type': 'image/png' }); assert.equal(up.status, 201); assert.match(up.body.url, /^\/media\/[0-9a-f]{64}\.png$/); image = up.body.id;
  const pic = await fetch(base + up.body.url); assert.equal(pic.status, 200); assert.equal(pic.headers.get('content-type'), 'image/png'); assert.equal(pic.headers.get('access-control-allow-origin'), '*'); assert.equal(pic.headers.get('x-content-type-options'), 'nosniff'); assert.deepEqual(Buffer.from(await pic.arrayBuffer()), PNG);
  assert.equal((await post('/api/upload/image', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), { 'content-type': 'image/png' })).status, 415, 'what the request calls a file does not matter: its bytes do');
  assert.equal((await post('/api/upload/image', Buffer.alloc(5_000_000), { 'content-type': 'image/png' })).status, 413); assert.equal((await get(`/media/${'0'.repeat(64)}.png`)).status, 404);
  /* not stated well: refused with the check, nothing built */
  const bad = await post('/api/launch/prepare', launchBody({ image, guard: 200 })); assert.equal(bad.status, 422); assert.match(bad.body.check.problems.join(' '), /Guard is a model/);
  assert.equal((await post('/api/launch/prepare', launchBody({ image: '' }))).status, 400);
  const prep = await post('/api/launch/prepare', launchBody({ image })); assert.equal(prep.status, 200); assert.equal(prep.body.newConfig, true); assert.equal(prep.body.check.backend, 'lean');
  assert.deepEqual((await get(`/api/launch/${prep.body.launchId}`)).body, { status: 'waiting', signature: null, mint: prep.body.mint, pool: prep.body.pool });
  assert.equal((await post('/api/tx/submit', { id: prep.body.launchId, signedTransaction: prep.body.transaction })).status, 400, 'unsigned');
  const sent = await post('/api/tx/submit', { id: prep.body.launchId, signedTransaction: sign(prep.body.transaction, creator) }); assert.equal(sent.status, 201); coin = sent.body.coin;
  assert.equal(coin.chain.mint, prep.body.mint); assert.equal(coin.chain.verified, true); assert.equal(coin.image, up.body.url); assert.equal(coin.links.website, 'https://heron.example'); assert.match(sent.body.explorer, /^https:\/\/solscan\.io\/tx\//);
  assert.equal((await get(`/api/launch/${prep.body.launchId}`)).body.status, 'listed');
  const list = (await get('/api/coins')).body; assert.equal(list.total, 1); assert.deepEqual([list.coins[0].mint, list.coins[0].verified, list.coins[0].backend, list.coins[0].phase, list.coins[0].progress, list.coins[0].image], [coin.chain.mint, true, 'lean', 'curve', 0, up.body.url]);
  const one = (await get(`/api/coins/${coin.id}`)).body; assert.equal(one.chain.pool, prep.body.pool); assert.equal(one.mode, 'mainnet');
  const cert = await fetch(`${base}/api/coins/${coin.id}/certificate.lean`); assert.match(await cert.text(), /theorem proven_onchain/); assert.equal(cert.headers.get('access-control-allow-origin'), '*');
  const meta = await fetch(base + new URL(coin.chain.uri).pathname); assert.equal(meta.status, 200); assert.equal(meta.headers.get('access-control-allow-origin'), '*'); assert.equal((await meta.json()).symbol, 'HERON');
  const onchain = (await get(`/api/coins/${coin.id}/onchain`)).body; assert.equal(onchain.verified, true); assert.ok(onchain.rows.every(r => r.ok && r.words && r.want === r.got));
  assert.deepEqual((await get('/api/configs')).body.configs.map(c => c.config), [coin.chain.config]);
  assert.deepEqual(logs, []);
});

test('the coin is read, bought, sold and claimed from, each time with a transaction the wallet signs', opts, async () => {
  const s0 = (await get(`/api/coins/${coin.id}/state`)).body; assert.deepEqual([s0.phase, s0.fee.numerator, s0.fee.settled, s0.reserve, s0.threshold], ['curve', 880_000_000, false, '0', '112500000000']);
  B.nextSlot(1); const s1 = (await get(`/api/coins/${coin.id}/state`)).body; assert.deepEqual([s1.fee.numerator, s1.fee.settled], [10_000_000, true]);
  const owner = buyer.publicKey.toBase58(); const q = (await post('/api/trade/quote', { coin: coin.id, side: 'buy', amount: '2000000000' })).body; assert.equal(q.fee.total, '20000000'); assert.ok(BigInt(q.out) > BigInt(q.minOut));
  const p = await post('/api/trade/prepare', { coin: coin.id, side: 'buy', amount: '2000000000', owner, slippageBps: 100 }); assert.equal(p.status, 200); assert.equal(p.body.quote.out, q.out);
  /* a trade is held to the least its quote named: once the pool is past that, the answer is the new quote and nothing to sign */
  const held = await post('/api/trade/prepare', { coin: coin.id, side: 'buy', amount: '2000000000', owner, minOut: q.minOut }); assert.equal(held.status, 200); assert.equal(held.body.quote.minOut, q.minOut);
  const past = await post('/api/trade/prepare', { coin: coin.id, side: 'buy', amount: '2000000000', owner, minOut: '18446744073709551615' }); assert.equal(past.status, 409); assert.match(past.body.error, /the price moved since the quote/); assert.equal(past.body.quote.out, q.out); assert.equal(past.body.transaction, undefined);
  assert.equal((await post('/api/trade/prepare', { coin: coin.id, side: 'buy', amount: '2000000000', owner, minOut: 'a lot' })).status, 400);
  const done = await post('/api/tx/submit', { id: p.body.txId, signedTransaction: sign(p.body.transaction, buyer) }); assert.equal(done.status, 200); assert.equal(done.body.kind, 'trade'); assert.match(done.body.signature, /^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
  const mine = (await get(`/api/coins/${coin.id}/wallet?owner=${owner}`)).body; assert.equal(mine.tokens, q.out); assert.equal(mine.role, ''); assert.equal(mine.claimable, null);
  B.nextSlot(1); const sell = await post('/api/trade/prepare', { coin: coin.id, side: 'sell', amount: String(BigInt(q.out) / 2n), owner }); assert.equal((await post('/api/tx/submit', { id: sell.body.txId, signedTransaction: sign(sell.body.transaction, buyer) })).status, 200);
  assert.equal((await get(`/api/coins/${coin.id}/wallet?owner=${owner}`)).body.tokens, String(BigInt(q.out) - BigInt(q.out) / 2n));
  /* the creator's side waits in the pool, and the creator claims it */
  const theirs = (await get(`/api/coins/${coin.id}/wallet?owner=${creator.publicKey.toBase58()}`)).body; assert.equal(theirs.role, 'creator'); assert.ok(BigInt(theirs.claimable.curve) > 12_000_000n);
  const waiting = (await get('/api/fees')).body; assert.equal(waiting.feeWallet, fee.publicKey.toBase58()); assert.equal(waiting.coins.length, 1); assert.equal(BigInt(waiting.coins[0].curve) * 4n <= BigInt(theirs.claimable.curve) + 4n, true, 'a fifth of the claim is the platform\'s, four fifths the creator\'s');
  const c = await post('/api/claim/prepare', { coin: coin.id, owner: creator.publicKey.toBase58() }); assert.equal(c.body.amount, theirs.claimable.curve); assert.equal((await post('/api/tx/submit', { id: c.body.txId, signedTransaction: sign(c.body.transaction, creator) })).body.kind, 'claim');
  assert.equal((await get(`/api/coins/${coin.id}/wallet?owner=${creator.publicKey.toBase58()}`)).body.claimable.total, '0');
  assert.equal((await post('/api/claim/prepare', { coin: coin.id, owner })).status, 403); assert.equal((await post('/api/graduate/prepare', { coin: coin.id, owner })).status, 409);
  /* a claim may name its side, as the fees page does: the platform's is the fee wallet's alone, and a side has one of two names */
  const me = creator.publicKey.toBase58(); assert.deepEqual(theirs.sides, ['creator']); assert.deepEqual(theirs.next, { what: 'curve', as: 'creator', amount: theirs.claimable.curve }); assert.equal(theirs.claims, 1);
  const wrong = await post('/api/claim/prepare', { coin: coin.id, owner: me, as: 'platform' }); assert.equal(wrong.status, 403); assert.match(wrong.body.error, /not the platform's fee wallet/);
  const odd = await post('/api/claim/prepare', { coin: coin.id, owner: me, as: 'everything' }); assert.equal(odd.status, 400); assert.match(odd.body.error, /creator or platform/);
  const theirSide = await post('/api/claim/prepare', { coin: coin.id, owner: fee.publicKey.toBase58(), as: 'platform' }); assert.equal(theirSide.status, 200); assert.equal(theirSide.body.as, 'platform'); assert.equal(theirSide.body.amount, waiting.coins[0].curve);
  /* what is asked wrongly is answered in words */
  assert.equal((await post('/api/tx/submit', { id: 'f'.repeat(24), signedTransaction: 'AAAA' })).status, 410); assert.equal((await post('/api/trade/quote', { coin: 'nothing-here', side: 'buy', amount: '1' })).status, 404);
  assert.equal((await post('/api/trade/quote', { coin: coin.id, side: 'buy', amount: 'lots' })).status, 400); assert.equal((await post('/api/trade/prepare', '{not json')).status, 400); assert.equal((await get(`/api/coins/${coin.id}/wallet?owner=nobody`)).status, 400);
  assert.equal((await get('/api/launch/' + '0'.repeat(24))).body.status, 'unknown'); assert.equal((await get(`/api/meta/${'0'.repeat(40)}.json`)).status, 404);
  /* bytes that are not a whole transaction are refused in words, never with a server error */
  const p9 = await post('/api/trade/prepare', { coin: coin.id, side: 'buy', amount: '1000000000', owner }); const good = sign(p9.body.transaction, buyer);
  for (const bad of [good.replace(/^.{40}/, 'A'.repeat(40)), good.slice(0, 200), `AA${good.slice(2)}`, good.replace(/^./, 'D')]) { const r = await post('/api/tx/submit', { id: p9.body.txId, signedTransaction: bad }); assert.equal(r.status, 400, r.body.error); assert.match(r.body.error, /not a Solana transaction|not the transaction THUS built|did not sign/); }
  /* a pool config over HTTP: the one this coin was launched with is there, numbers off the menu are refused in words, and a new one is built for whoever pays */
  const there = await post('/api/config/prepare', { tax: coin.launch.tax, shield: coin.launch.shield, owner }); assert.equal(there.status, 200); assert.deepEqual(there.body, { done: true, config: coin.chain.config, tax: coin.launch.tax, shield: coin.launch.shield });
  const off = await post('/api/config/prepare', { tax: 123, shield: 0, owner }); assert.equal(off.status, 422); assert.equal(off.body.check.ok, false); assert.equal((await post('/api/config/prepare', { tax: 100, shield: 0 })).status, 400);
  const fresh = await post('/api/config/prepare', { tax: 500, shield: 30, owner }); assert.equal(fresh.status, 200); assert.ok(fresh.body.cost.total > 8_000_000 && fresh.body.cost.total < 9_000_000);
  const made = await post('/api/tx/submit', { id: fresh.body.txId, signedTransaction: sign(fresh.body.transaction, buyer) }); assert.equal(made.status, 200); assert.deepEqual([made.body.kind, made.body.verified, made.body.config], ['config', true, fresh.body.config]);
  const known = (await get('/api/configs')).body; assert.ok(known.configs.some(c => c.config === fresh.body.config && c.tax === 500 && c.shield === 30)); assert.equal(known.feeWallet, fee.publicKey.toBase58());
  /* handing a server a config over HTTP: one it has is there already, one under the wrong numbers is refused with the rows that differ, and what is no config is not found */
  const taken = await post('/api/config/adopt', { config: fresh.body.config, tax: 500, shield: 30 }); assert.equal(taken.status, 200); assert.deepEqual(taken.body, { done: true, config: fresh.body.config, tax: 500, shield: 30, same: true });
  const cross = await post('/api/config/adopt', { config: fresh.body.config, tax: 400, shield: 0 }); assert.equal(cross.status, 409); assert.match(cross.body.error, /is not what this server's numbers give/); assert.ok(cross.body.rows.length >= 1 && cross.body.rows.every(r => r.words && r.want !== r.got));
  assert.equal((await post('/api/config/adopt', { config: owner, tax: 400, shield: 0 })).status, 404); assert.equal((await post('/api/config/adopt', { config: 'x', tax: 400, shield: 0 })).status, 400); assert.equal((await post('/api/config/adopt', { config: fresh.body.config, tax: 123, shield: 0 })).status, 422);
});

test('the list read back from the chain, over HTTP: what the last reading found, a coin by its mint, and the same server after its disk was lost', opts, async () => {
  /* this server read its list back when it started: everything was in its place */
  let first; for (let i = 0; i < 400; i++) { first = (await get('/api/relist')).body; if (first.runs >= 1 && !first.running) break; await new Promise(r => setTimeout(r, 25)); }
  assert.equal(first.running, false); assert.equal(first.problem, null); assert.ok(first.runs >= 1); assert.deepEqual(first.listed, []);
  /* a coin's page is found by its mint and by its pool as well as by its id */
  for (const key of [coin.chain.mint, coin.chain.pool]) { const byKey = await get(`/api/coins/${key}`); assert.equal(byKey.status, 200); assert.equal(byKey.body.id, coin.id); }
  assert.equal((await get(`/api/coins/${coin.chain.mint}/state`)).body.id, coin.id); assert.equal((await get(`/api/coins/${Keypair.generate().publicKey.toBase58()}`)).status, 404);
  const known = await post('/api/relist', { mint: coin.chain.mint }); assert.equal(known.status, 200); assert.equal(known.body.added, false); assert.equal(known.body.coin.id, coin.id);
  const none = await post('/api/relist', {}); assert.equal(none.status, 400); assert.match(none.body.error, /name the coin to look for/);
  const stranger = await post('/api/relist', { mint: Keypair.generate().publicKey.toBase58() }); assert.equal(stranger.status, 404); assert.match(stranger.body.error, /no pool made from this site's pool configs holds that coin/);

  /* the same site on a new, empty disk: it starts, reads the chain, and the coin is in its list again without anybody asking */
  const lostLogs = []; const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-'));
  const again = await createApp({ env: { THUS_DATA_DIR: empty, THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9' }, chainOptions: { connection: B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: m => lostLogs.push(m) } });
  await new Promise(r => again.server.listen(0, r)); const at = `http://127.0.0.1:${again.server.address().port}`;
  try {
    let report; for (let i = 0; i < 200; i++) { report = await (await fetch(`${at}/api/relist`)).json(); if (report.runs >= 1 && !report.running) break; await new Promise(r => setTimeout(r, 25)); }
    assert.equal(report.problem, null); assert.deepEqual(report.listed.map(c => c.mint), [coin.chain.mint]); assert.ok(report.configs.found >= 1); assert.equal(report.configs.other, 0);
    const list = await (await fetch(`${at}/api/coins`)).json(); assert.equal(list.total, 1); assert.equal(list.coins[0].mint, coin.chain.mint); assert.equal(list.coins[0].ticker, 'HERON'); assert.equal(list.coins[0].verified, true);
    const page = await (await fetch(`${at}/api/coins/${coin.chain.mint}`)).json(); assert.equal(page.chain.pool, coin.chain.pool); assert.equal(page.certificate, coin.certificate); assert.deepEqual(page.readBack.missing, ['its metadata file']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(empty, 'coins.json'), 'utf8')).coins.length, 1, 'and it is on the new disk');
    assert.ok(lostLogs.some(l => /the list was read back from the chain: \d+ configs? \(\d+ found by the fee wallet\), 1 pool, 1 coin listed again/.test(l)));
  } finally { again.server.close(); }
});

test('a preview server has no chain routes, and says why', async () => {
  const preview = await createApp({ env: { THUS_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-')), THUS_CHAIN: 'preview' } }); await new Promise(r => preview.server.listen(0, r)); const at = `http://127.0.0.1:${preview.server.address().port}`;
  try {
    assert.equal(preview.chain, null); const cfg = await (await fetch(`${at}/api/config`)).json(); assert.equal(cfg.mode, 'preview'); assert.equal(cfg.chain, null);
    for (const [route, method] of [['/api/launch/prepare', 'POST'], ['/api/config/prepare', 'POST'], ['/api/config/adopt', 'POST'], ['/api/trade/quote', 'POST'], ['/api/tx/submit', 'POST'], ['/api/fees', 'GET'], ['/api/upload/image', 'POST']]) { const r = await fetch(at + route, { method, ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}) }); assert.equal(r.status, 404, route); assert.match((await r.json()).error, /preview: nothing here is on a chain/); }
    /* no picture is served either: the address falls through to the site, which has no such file (404), or is not built yet and says so (503) */
    assert.ok([404, 503].includes((await fetch(`${at}/media/${'0'.repeat(64)}.png`)).status));
  } finally { preview.server.close(); }
});

test('a server set up wrongly for the chain does not start, and says everything that is wrong', async () => {
  await assert.rejects(() => createApp({ env: { THUS_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-')), THUS_CHAIN: 'mainnet' } }), e => /cannot go on chain as it is set up/.test(e.message) && /SOLANA_RPC_URL is not set/.test(e.message) && /THUS_FEE_WALLET is not set/.test(e.message) && /THUS_PUBLIC_URL is not set/.test(e.message));
});

test('a server pointed at the wrong cluster refuses to launch, in words', opts, async () => {
  const other = startBank({ genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' }); const d = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-'));
  const wrong = await createApp({ env: { THUS_DATA_DIR: d, THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9' }, chainOptions: { connection: other.connection, log: () => {} } });
  await new Promise(r => wrong.server.listen(0, r)); const at = `http://127.0.0.1:${wrong.server.address().port}`;
  try {
    const cfg = await (await fetch(`${at}/api/config`)).json(); assert.equal(cfg.chain.ready, false); assert.match(cfg.chain.problem, /THUS_CHAIN says mainnet and the RPC endpoint is on devnet/);
    const up = await (await fetch(`${at}/api/upload/image`, { method: 'POST', body: PNG })).json(); const r = await fetch(`${at}/api/launch/prepare`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(launchBody({ image: up.id })) });
    assert.equal(r.status, 503); assert.match((await r.json()).error, /cannot be used right now: THUS_CHAIN says mainnet/);
  } finally { wrong.server.close(); }
});

test('a chain that is out of reach: the site still answers at once, the list still shows, and what needs the chain says so in words', opts, async () => {
  /* a second server on the same folder (so it knows the coin launched above), whose RPC endpoint refuses every connection */
  const t0 = Date.now(); const down = await createApp({ env: { THUS_DATA_DIR: dir, THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9/?api-key=SECRET' }, waitForChain: false });
  await new Promise(r => down.server.listen(0, r)); const at = `http://127.0.0.1:${down.server.address().port}`; assert.ok(Date.now() - t0 < 1500, 'the server listens before the chain has answered');
  const timed = async (p, init) => { const t = Date.now(); const r = await fetch(at + p, init); const body = (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text(); return { status: r.status, body, ms: Date.now() - t }; };
  const asJson = data => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  try {
    const health = await timed('/api/health'); assert.deepEqual([health.status, health.body.ok, health.body.chain], [200, true, false]); assert.ok(health.ms < 500);
    const home = await timed('/'); assert.ok([200, 503].includes(home.status), 'the site, or the words that it is not built yet (npm run build)'); assert.ok(home.ms < 1500, `the page took ${home.ms} ms`);
    const list = await timed('/api/coins'); assert.equal(list.status, 200); assert.ok(list.body.coins.some(c => c.id === coin.id), 'the list comes from the folder, not from the chain'); assert.ok(list.ms < 3000, `the list took ${list.ms} ms`);
    assert.equal((await timed(`/api/coins/${coin.id}`)).status, 200);
    await down.started; assert.equal(down.chain.status.ready, false); assert.match(down.chain.status.problem, /127\.0\.0\.1:9 (could not be reached|is not answering)/);
    for (const [p, init] of [[`/api/coins/${coin.id}/state`], ['/api/trade/quote', asJson({ coin: coin.id, side: 'buy', amount: '1000000000' })], [`/api/coins/${coin.id}/wallet?owner=${buyer.publicKey.toBase58()}`], ['/api/fees']]) {
      const r = await timed(p, init); assert.equal(r.status, 503, `${p}: ${JSON.stringify(r.body)}`); assert.match(r.body.error, /the chain cannot be reached right now/); assert.ok(r.ms < 4000, `${p} took ${r.ms} ms`); assert.equal(JSON.stringify(r.body).includes('SECRET'), false);
    }
    const launch = await timed('/api/launch/prepare', asJson(launchBody({ ticker: 'LATER', image: 'x'.repeat(64) }))); assert.equal(launch.status, 503); assert.match(launch.body.error, /the chain cannot be (used|reached) right now/); assert.equal(JSON.stringify(launch.body).includes('SECRET'), false);
    const again = await timed('/api/coins'); assert.equal(again.status, 200); assert.ok(again.ms < 2000, `the list took ${again.ms} ms the second time`);
  } finally { down.server.close(); }
});

test("a coin's certificate is pinned by its SHA-256, and the pinned copy is served by that number", opts, async () => {
  const { createHash } = await import('node:crypto'); const c = (await get(`/api/coins/${coin.id}`)).body; const text = (await get(`/api/coins/${coin.id}/certificate.lean`)).body;
  const sha = createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'); assert.deepEqual(c.chain.certificate, { sha256: sha, uri: `https://thus.example/api/certificates/${sha}.lean`, held: true });
  const kept = await fetch(`${base}/api/certificates/${sha}.lean`); assert.equal(kept.status, 200); assert.equal(await kept.text(), text); assert.match(kept.headers.get('cache-control'), /immutable/); assert.equal(kept.headers.get('access-control-allow-origin'), '*');
  assert.equal((await get(`/api/certificates/${'0'.repeat(64)}.lean`)).status, 404); assert.equal((await get('/api/certificates/nothex.lean')).status, 404);
  /* the metadata file the record on chain names carries the same number */
  const meta = (await get(new URL(c.chain.uri).pathname)).body; assert.equal(meta.extensions.thus.certificateSha256, sha); assert.equal(meta.extensions.thus.certificate, `https://thus.example/api/coins/${coin.id}/certificate.lean`);
});


test('Nightly rejects unauthorized records without charging the authenticated writer', opts, async () => {
  const accepted = { 'content-type':'application/json', authorization:'Bearer '+testNightlyToken };
  // This app is the local synthetic bank fixture, with an in-memory quota.
  // Rejected authentication must not consume any trusted-writer allowance.
  for (let i=0;i<13;i++) {
    const rejected = await post('/api/nightly',{}, {'content-type':'application/json', authorization:'Bearer synthetic-invalid'});
    assert.equal(rejected.status,401);
  }
  const record = {v:1,at:new Date().toISOString(),thus:expectedRelease,seed:'synthetic-fixture',
    sets:[{from:'release',problem:'local synthetic record',builds:[]}],lean:'fixture',
    model:{sha256:'0'.repeat(64)},sdk:'fixture',litesvm:'fixture'};
  assert.equal((await post('/api/nightly',record,accepted)).status,201);
  assert.equal((await get('/api/nightly')).body.latest.seed,'synthetic-fixture');
});

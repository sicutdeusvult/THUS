// The tape (server/chain/tape.mjs): every trade of a coin, read from the chain, and who holds it.
//
// The chain here is the local bank running Meteora's own programs. Each test trades the way a wallet does, then lets the tape read the
// chain and compares what it says with what the pool's own counters and the wallets' own balances say. The tape is never told of a
// trade: it has to find each one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import BN from 'bn.js';
import { PublicKey } from '@solana/web3.js';
import { startBank } from './helpers/bank.mjs';
import { skip, world } from './helpers/chain.mjs';
import { candlesOf, capOf, STEPS } from '../server/chain/tape.mjs';

const opts = { skip, timeout: 180_000 };
const SOL = 1_000_000_000n;
const CURVE = 'FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM', POOL = 'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC'; /* the two programs' own accounts that hold a coin's unsold and pooled coins */
/** A world whose tape tells the time by the bank's clock: a day on the tape is a day of the chain's. */
const tapeWorld = (B, over = {}) => world({ B, ...over, engine: { now: () => B.time() * 1000, ...(over.engine || {}) } });
const emptyDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'thus-tape-'));
const capNow = async (w, coin) => (await w.chain.state(coin.id, { fresh: true })).marketCap;

test('the tape reads each trade from the chain: who made it, what it paid, the fee and the price it left', opts, async () => {
  const B = startBank(); const w = await tapeWorld(B); const T = w.chain.tape; const { coin } = await w.launch(); const a = w.wallet(100), b = w.wallet(100);
  /* a coin nobody has traded: it stands where it opened, and its tape says so without a guess */
  assert.deepEqual(await T.pass({ force: true }), { ran: true, due: 1, synced: 1, read: 1, holders: 1 });
  let s = T.stats(coin); assert.deepEqual([s.cap, s.change, s.since, s.volume, s.trades, s.lastTrade, s.holders, s.synced], ['50000000000', 0, 'launch', '0', 0, null, 0, true]); assert.equal(s.spark.length, 33); assert.ok(s.spark.every(v => v === 50));
  assert.deepEqual(T.trades(coin), { trades: [], more: false, total: 0, offset: 0, limit: 50, since: null, whole: true, synced: true, now: B.time() }); assert.deepEqual(T.candles(coin, { step: 60 }).candles, []);

  B.nextSlot(260); const d1 = await w.delta(coin, () => w.trade(coin, a, 'buy', SOL, 5000)); const cap1 = await capNow(w, coin);
  B.nextSlot(260); const d2 = await w.delta(coin, () => w.trade(coin, b, 'buy', 2n * SOL + SOL / 2n, 5000)); const cap2 = await capNow(w, coin);
  B.nextSlot(260); const d3 = await w.delta(coin, () => w.trade(coin, a, 'sell', 3_000_000_000_000n, 5000)); const cap3 = await capNow(w, coin);
  assert.deepEqual(await T.pass({ force: true }), { ran: true, due: 1, synced: 1, read: 3, holders: 1 });
  const t = T.trades(coin); assert.deepEqual([t.total, t.more, t.whole, t.synced], [3, false, true, true]); const [x3, x2, x1] = t.trades; /* newest first */
  /* a swap on the curve is said by the program in three events, an older shape beside two newer ones: it is one trade on the tape */
  assert.deepEqual([x1, x2, x3].map(x => [x.side, x.by, x.on, x.signature]), [['buy', a.publicKey.toBase58(), 'curve', d1.out.signature], ['buy', b.publicKey.toBase58(), 'curve', d2.out.signature], ['sell', a.publicKey.toBase58(), 'curve', d3.out.signature]]);
  assert.deepEqual([x1.sol, x2.sol, x1.units, x2.units, x3.units], ['1000000000', '2500000000', d1.out.quote.out, d2.out.quote.out, '3000000000000']); assert.equal(x3.sol, d3.out.quote.out, 'a sell is counted at what the seller got');
  /* the fee of each is the whole fee the program took: its trading part and its own part, which the pool counts, and the part it paid on */
  for (const [x, d] of [[x1, d1], [x2, d2], [x3, d3]]) { const f = d.out.quote.fee; assert.equal(x.fee, f.total); assert.equal(BigInt(x.fee), d.trading + d.protocol + BigInt(f.referral)); }
  assert.deepEqual([x1.fee, x2.fee], ['10000000', '25000000'], 'one percent of what a buy paid');
  /* and the pool's own reserve moved by exactly that: what a buy paid less its fee went in, what a sell got and its fee came out */
  assert.equal(d1.reserve, BigInt(x1.sol) - BigInt(x1.fee)); assert.equal(d2.reserve, BigInt(x2.sol) - BigInt(x2.fee)); assert.equal(-d3.reserve, BigInt(x3.sol) + BigInt(x3.fee));
  /* the price each left is the pool's own price right after it */
  assert.deepEqual([x1.cap, x2.cap, x3.cap], [cap1, cap2, cap3]); assert.ok(BigInt(cap1) > 50n * SOL && BigInt(cap2) > BigInt(cap1) && BigInt(cap3) < BigInt(cap2));
  assert.ok(x1.t < x2.t && x2.t < x3.t && x1.t >= 1_796_300_000, 'the time is the block\'s'); assert.equal(x1.key, `${x1.signature}:0`);

  /* the day so far: a coin younger than a day is measured from where it opened */
  s = T.stats(coin, cap3); assert.deepEqual([s.cap, s.since, s.trades, s.lastTrade, s.holders], [cap3, 'launch', 3, x3.t, 2]);
  assert.equal(s.volume, String(BigInt(x1.sol) + BigInt(x2.sol) + BigInt(x3.sol))); assert.equal(s.change, Number((BigInt(cap3) - 50n * SOL) * 1_000_000n / (50n * SOL)) / 1_000_000);
  assert.equal(s.spark[0], 50, 'the line starts where the coin opened'); assert.equal(s.spark.at(-1), Number(BigInt(cap3)) / 1e9, 'and ends at the price now');
  /* who holds it: the wallets, by what they bought and sold. The curve's unsold coins are named and are nobody's holding */
  const h = await T.holdersPage(coin); const supply = BigInt(coin.plan.supplyRaw); const heldA = BigInt(x1.units) - BigInt(x3.units), heldB = BigInt(x2.units);
  assert.equal(h.count, 2); assert.equal(h.more, undefined);
  assert.deepEqual(h.holders.map(r => [r.owner, r.amount, r.what]), [[CURVE, String(supply - heldA - heldB), 'curve'], [b.publicKey.toBase58(), String(heldB), ''], [a.publicKey.toBase58(), String(heldA), '']]);
  assert.equal(h.holders[1].share, Number(heldB * 1_000_000n / supply) / 1_000_000); assert.deepEqual([h.holders.map(r => r.rank), h.total, h.listed, h.offset, h.limit], [[1, 2, 3], 3, 3, 0, 20]); assert.deepEqual(h.top, h.holders);

  /* A trade nobody made through this site: a swap built with Meteora's SDK and sent straight to the chain. The tape has it like any other. */
  const c = w.wallet(50); const tx = await w.chain.client.pool.swap({ owner: c.publicKey, pool: new PublicKey(coin.chain.pool), swapBaseForQuote: false, referralTokenAccount: null, payer: c.publicKey, amountIn: new BN('700000000'), minimumAmountOut: new BN(0) });
  B.nextSlot(5); const sig = await B.send(tx, [c]); const lists = B.signatureLists.count;
  assert.deepEqual(await T.pass({ force: true }), { ran: true, due: 1, synced: 1, read: 1, holders: 0 }, 'only the transaction that is new is read');
  const newest = T.trades(coin, { limit: 1 }); assert.deepEqual([newest.total, newest.more, newest.trades[0].signature, newest.trades[0].by, newest.trades[0].sol, newest.trades[0].fee], [4, true, sig, c.publicKey.toBase58(), '700000000', '7000000']);
  assert.equal(newest.trades[0].cap, await capNow(w, coin)); assert.equal(B.signatureLists.count, lists + 1);
  /* a pool that has not moved is not asked about at all */
  assert.deepEqual(await T.pass({ force: true }), { ran: true, due: 0, synced: 0, read: 0, holders: 0 }); assert.equal(B.signatureLists.count, lists + 1);
  /* a list that grows downwards: the next part starts after the last trade shown */
  const p1 = T.trades(coin, { limit: 3 }); const p2 = T.trades(coin, { limit: 3, before: p1.trades.at(-1).key }); assert.deepEqual([p1.trades.length, p1.more, p2.trades.length, p2.more, p2.trades[0].signature], [3, true, 1, false, d1.out.signature]);
  /* pages: so many trades down from the newest. Every trade is on exactly one page, and a page past the end is empty */
  const all4 = T.trades(coin, { limit: 10 }).trades.map(x => x.key); const pageOf = n => T.trades(coin, { limit: 3, offset: n * 3 });
  assert.deepEqual([...pageOf(0).trades, ...pageOf(1).trades].map(x => x.key), all4); assert.deepEqual([pageOf(0).offset, pageOf(0).limit, pageOf(0).more, pageOf(1).offset, pageOf(1).more, pageOf(1).trades.length, pageOf(2).trades.length, pageOf(2).more], [0, 3, true, 3, false, 1, 0, false]);
  assert.deepEqual(T.trades(coin, { limit: 2, offset: 1 }).trades.map(x => x.key), all4.slice(1, 3)); assert.equal(T.trades(coin, { limit: 2, offset: -5 }).offset, 0); assert.equal(T.trades(coin, { limit: 2, offset: 'x' }).offset, 0);
  assert.deepEqual(w.logs.filter(l => /tape|trades of|holders of/.test(l)), []);
});

test('candles open where the one before closed, and a day is measured from the price a day ago', opts, async () => {
  const B = startBank(); const w = await tapeWorld(B); const T = w.chain.tape; const { coin } = await w.launch({ ticker: 'OWL' }); const a = w.wallet(200);
  for (const [gap, side, amount] of [[100, 'buy', SOL], [40, 'buy', 3n * SOL], [35, 'sell', 20_000_000_000_000n], [400, 'buy', SOL / 2n], [30, 'sell', 9_000_000_000_000n], [900, 'buy', 2n * SOL]]) { B.nextSlot(gap); await w.trade(coin, a, side, amount, 5000); }
  await T.pass({ force: true }); const trades = T.trades(coin, { limit: 200 }).trades.reverse(); assert.equal(trades.length, 6); const caps = trades.map(x => Number(BigInt(x.cap)) / 1e9);
  for (const step of STEPS) {
    const c = T.candles(coin, { step }); assert.deepEqual([c.step, c.open, c.whole, c.synced, c.since, c.now], [step, 50, true, true, trades[0].t, B.time()]); let close = 50;
    for (const [start, open, high, low, last, volume, n] of c.candles) {
      assert.equal(start % step, 0); const mine = trades.filter(x => Math.floor(x.t / step) * step === start); assert.equal(n, mine.length); assert.ok(n > 0, 'a stretch with no trade has no candle');
      assert.equal(open, close, 'a candle opens where the one before it closed, the first where the coin opened'); const prices = mine.map(x => Number(BigInt(x.cap)) / 1e9);
      assert.equal(high, Math.max(open, ...prices)); assert.equal(low, Math.min(open, ...prices)); assert.equal(last, prices.at(-1)); assert.equal(volume, mine.reduce((sum, x) => sum + Number(x.sol), 0) / 1e9); close = last;
    }
    assert.equal(c.candles.reduce((sum, k) => sum + k[6], 0), 6); assert.equal(close, caps.at(-1)); assert.deepEqual(c.candles.map(k => k[0]), [...c.candles.map(k => k[0])].sort((x, y) => x - y));
  }
  assert.ok(T.candles(coin, { step: 60 }).candles.length >= 3); assert.equal(T.candles(coin, { step: 86400 }).candles.length, 1);
  /* fewer candles are the newest ones, and the first of them still opens at the close before it */
  const all = T.candles(coin, { step: 60 }).candles; const two = T.candles(coin, { step: 60, limit: 2 }).candles; assert.deepEqual(two, all.slice(-2)); assert.equal(two[0][1], all.at(-3)[4]);
  assert.equal(T.candles(coin, { step: 77 }).step, 300, 'a step the tape does not keep is five minutes');
  /* the same from the trades alone, without a tape */
  assert.deepEqual(candlesOf([{ t: 120, cap: '60000000000', sol: 1e9 }, { t: 130, cap: '55000000000', sol: 5e8 }, { t: 400, cap: '70000000000', sol: 25e7 }], { step: 60, open: 50 }), [[120, 50, 60, 50, 55, 1.5, 2], [360, 55, 70, 55, 70, 0.25, 1]]);
  assert.equal(capOf(1n << 64n, 1_000_000_000_000_000n), 1_000_000_000_000_000n, 'at a price of one lamport a unit the supply is worth itself');

  /* a day and an hour later nothing has traded: the day's volume is nothing, and the coin has not moved since the price a day ago */
  const capBefore = await capNow(w, coin); B.ahead(90_000); let s = T.stats(coin, capBefore);
  assert.deepEqual([s.since, s.volume, s.trades, s.change, s.lastTrade], ['day', '0', 0, 0, trades.at(-1).t]); assert.ok(s.spark.every(v => v === caps.at(-1)));
  /* then one trade: the day is that trade, and the change is from the last price before the day began */
  const d = await w.trade(coin, a, 'buy', SOL, 5000); await T.pass({ force: true }); const cap = await capNow(w, coin); s = T.stats(coin, cap);
  assert.deepEqual([s.since, s.volume, s.trades, s.cap], ['day', '1000000000', 1, cap]); assert.equal(s.change, Number((BigInt(cap) - BigInt(trades.at(-1).cap)) * 1_000_000n / BigInt(trades.at(-1).cap)) / 1_000_000); assert.ok(s.change > 0);
  assert.equal(s.spark[0], caps.at(-1)); assert.equal(s.spark.at(-1), Number(BigInt(cap)) / 1e9); assert.equal(T.trades(coin, { limit: 1 }).trades[0].signature, d.signature);
  /* without the pool's price at hand, the price now is the one the last trade left */
  assert.equal(T.stats(coin).cap, cap);
});

test('after graduation the trades are read from the pool, and the pool\'s coins are named as the pool\'s', opts, async () => {
  const B = startBank(); const w = await tapeWorld(B); const T = w.chain.tape; const { coin } = await w.launch({ ticker: 'CRANE' }); const a = w.wallet(100), b = w.wallet(100);
  B.nextSlot(100); await w.trade(coin, a, 'buy', 2n * SOL, 5000); await T.pass({ force: true });
  B.nextSlot(50); const offered = BigInt(coin.chain.threshold) * 2n; const { whale } = await w.graduate(coin); B.nextSlot(100); const kept = w.store.get(coin.id); assert.ok(kept.chain.dammPool, 'the graduated pool is written down with the coin');
  const sell = await w.trade(kept, a, 'sell', 1_000_000_000_000n, 5000); const capAfterSell = await capNow(w, kept); B.nextSlot(40); const buy = await w.trade(kept, b, 'buy', 700_000_000n, 5000); const cap = await capNow(w, kept);
  const r = await T.pass({ force: true }); assert.deepEqual([r.ran, r.due, r.synced], [true, 2, 2], 'the curve that completed and the pool that opened are both read');
  const t = T.trades(kept, { limit: 10 }); assert.equal(t.total, 4); const [x4, x3, x2, x1] = t.trades;
  assert.deepEqual([x1, x2, x3, x4].map(x => [x.on, x.side, x.by]), [['curve', 'buy', a.publicKey.toBase58()], ['curve', 'buy', whale.publicKey.toBase58()], ['pool', 'sell', a.publicKey.toBase58()], ['pool', 'buy', b.publicKey.toBase58()]]);
  /* the last buy on the curve paid only what the curve still took: the rest of what was offered never left the wallet */
  assert.ok(BigInt(x2.sol) < offered && BigInt(x2.sol) > 100n * SOL); assert.ok(450n * SOL - BigInt(x2.cap) >= 0n && 450n * SOL - BigInt(x2.cap) < 10n, 'the curve ends at the market cap a coin graduates at, to within a few lamports');
  /* in the pool: the amounts of the pool's own event, the coin's tax as the fee, taken in SOL, and the pool's price after each */
  assert.deepEqual([x3.signature, x3.units, x3.sol, x4.signature, x4.sol, x4.units, x4.fee], [sell.signature, '1000000000000', sell.quote.out, buy.signature, '700000000', buy.quote.out, '7000000']);
  assert.equal(BigInt(x3.fee), (BigInt(x3.sol) + BigInt(x3.fee) + 99n) / 100n, 'one percent of what the sale was worth, rounded up'); assert.deepEqual([x3.cap, x4.cap], [capAfterSell, cap]);
  /* the list's price of a graduated coin is its pool's */
  const o = await w.chain.progress({ fresh: true }); assert.deepEqual([o[coin.id].phase, o[coin.id].cap], ['graduated', cap]); assert.ok(o[coin.id].dammMark && o[coin.id].dammVaults.length === 2);
  const s = T.stats(kept, o[coin.id].cap); assert.deepEqual([s.cap, s.trades, s.since], [cap, 4, 'launch']); assert.equal(s.volume, String([x1, x2, x3, x4].reduce((sum, x) => sum + BigInt(x.sol), 0n)));
  /* holders: three wallets. The pool's coins and what the curve was left with are named, and neither is a holder */
  const h = await T.holdersPage(kept); assert.equal(h.count, 3); const named = Object.fromEntries(h.holders.map(row => [row.owner, row]));
  assert.equal(named[POOL].what, 'pool'); assert.equal(named[CURVE].what, 'curve'); assert.deepEqual([named[whale.publicKey.toBase58()].what, named[a.publicKey.toBase58()].amount], ['', String(BigInt(x1.units) - 1_000_000_000_000n)]);
  assert.equal(h.holders.reduce((sum, row) => sum + BigInt(row.amount), 0n), BigInt(kept.plan.supplyRaw), 'every coin there is, is somewhere on the list'); assert.deepEqual(h.holders.map(row => row.amount), [...h.holders.map(row => row.amount)].sort((x, y) => (BigInt(y) > BigInt(x) ? 1 : -1)));
  /* one candle chart runs through both: the pool's first trade opens where the curve's last one closed */
  const c = T.candles(kept, { step: 60 }).candles; assert.equal(c.reduce((sum, k) => sum + k[6], 0), 4); assert.equal(c.at(-1)[4], Number(BigInt(cap)) / 1e9);
});

test('holders are counted on the chain, and an endpoint that does not search still gives the largest', opts, async () => {
  const B = startBank(); const w = await tapeWorld(B); const T = w.chain.tape; B.fund(w.fee.publicKey, 20); const { coin } = await w.launch({ ticker: 'IBIS' }, w.fee); const a = w.wallet(100);
  /* the platform's fee wallet launched this one and bought some: it is named as both */
  B.nextSlot(50); await w.trade(coin, a, 'buy', SOL, 5000); await w.trade(coin, w.fee, 'buy', SOL, 5000); await T.pass({ force: true });
  let h = await T.holdersPage(coin); assert.equal(h.count, 2); assert.deepEqual(h.holders.map(r => r.what).sort(), ['', 'creator and platform', 'curve']); const searches = B.programSearches.count;
  /* nothing traded since: asked again, the reading that is kept answers */
  assert.deepEqual(await T.holdersPage(coin), h); assert.equal(B.programSearches.count, searches);
  /* another coin, launched by a creator: named as the creator where it holds its own coin */
  const other = (await w.launch({ ticker: 'KITE' })).coin; await w.trade(other, w.creator, 'buy', SOL / 2n, 5000); await T.pass({ force: true }); assert.deepEqual((await T.holdersPage(other)).holders.map(r => r.what), ['curve', 'creator']);

  /* an endpoint that refuses a search over the token program: the coin's twenty largest accounts are read instead */
  B.refused.add('getProgramAccounts'); B.nextSlot(200); const b = w.wallet(100); await w.trade(coin, b, 'buy', 2n * SOL, 5000); await T.pass({ force: true });
  h = await T.holdersPage(coin); assert.equal(h.count, 3); assert.equal(h.more, undefined, 'fewer than twenty accounts are all there are, so the count is exact'); assert.equal(h.holders[1].owner, b.publicKey.toBase58());
  assert.equal(w.logs.filter(l => /does not search the token program/.test(l)).length, 1); assert.equal(T.stats(coin).holders, 3); assert.equal(T.stats(coin).holdersMore, undefined);
  /* with more than twenty accounts the largest twenty are known, and the count says it is of those only */
  B.nextSlot(200); for (let i = 0; i < 20; i++) await w.trade(coin, w.wallet(5), 'buy', SOL / 10n + BigInt(i) * 1_000_000n, 5000); await T.pass({ force: true });
  h = await T.holdersPage(coin, { limit: 200 }); assert.equal(h.more, true); assert.equal(h.holders.length, 20); assert.equal(h.count, 19, 'twenty accounts, one of them the curve\'s'); assert.equal(T.stats(coin).holdersMore, true);
  assert.equal(w.logs.filter(l => /does not search the token program/.test(l)).length, 1, 'said once, not with every reading');
  /* an hour on the endpoint searches again, and the count is whole */
  B.refused.clear(); B.ahead(3700); await w.trade(coin, a, 'buy', SOL / 10n, 5000); await T.pass({ force: true }); h = await T.holdersPage(coin, { limit: 200 }); assert.equal(h.count, 23); assert.equal(h.more, undefined); assert.equal(T.stats(coin).holdersMore, undefined);
  /* pages of the list: twenty-four accounts (the curve's among them), ten a page. Every account is on exactly one page, in the order of what it holds */
  assert.deepEqual([h.total, h.listed, h.holders.length], [24, 24, 24]); const pages = []; for (let o = 0; o < 30; o += 10) pages.push(await T.holdersPage(coin, { limit: 10, offset: o }));
  assert.deepEqual(pages.map(pg => [pg.offset, pg.limit, pg.holders.length, pg.total, pg.count]), [[0, 10, 10, 24, 23], [10, 10, 10, 24, 23], [20, 10, 4, 24, 23]]); assert.deepEqual(pages.flatMap(pg => pg.holders), h.holders); assert.deepEqual(h.holders.map(r => r.rank), h.holders.map((_, i) => i + 1));
  assert.deepEqual(pages[2].top, h.holders.slice(0, 20), 'the first twenty come with every page'); assert.equal((await T.holdersPage(coin, { limit: 10, offset: 999 })).offset, 23, 'a page past the end is the last row');
  /* an endpoint that gives neither: what was read last is still the answer, and the page is not left without one */
  B.refused.add('getProgramAccounts'); B.refused.add('getTokenLargestAccounts'); B.ahead(3700); await w.trade(coin, a, 'buy', SOL / 10n, 5000); await T.pass({ force: true });
  { const kept = await T.holdersPage(coin, { limit: 200 }); assert.deepEqual([kept.at, kept.count, kept.holders], [h.at, h.count, h.holders]); } assert.ok(w.logs.some(l => /the holders of IBIS could not be read/.test(l)));
  /* and a coin whose holders were never read says so */
  const fresh = (await w.launch({ ticker: 'WREN' })).coin; await assert.rejects(() => T.holders(fresh), /not available on this plan/); assert.equal(T.stats(fresh).holders, null);
});

test('a tape is kept on disk, read on from where it stopped, and says when it is not whole', opts, async () => {
  const B = startBank(); const w = await tapeWorld(B); const T = w.chain.tape; const { coin } = await w.launch({ ticker: 'RAVEN' }); const a = w.wallet(300);
  for (let i = 0; i < 14; i++) { B.nextSlot(20); await w.trade(coin, a, i % 4 === 3 ? 'sell' : 'buy', i % 4 === 3 ? 2_000_000_000_000n : SOL / 2n, 5000); }
  await T.pass({ force: true }); const whole = T.trades(coin, { limit: 200 }); assert.deepEqual([whole.total, whole.whole, whole.synced], [14, true, true]); T.stop();
  const file = path.join(w.dir, 'tape', `${coin.chain.mint}.json`); assert.ok(fs.existsSync(file), 'one file a coin, named by its mint');
  const copyOf = dir => { fs.cpSync(path.join(w.dir, 'coins.json'), path.join(dir, 'coins.json')); return dir; };

  /* the server starts again: the tape is read from its file, and nothing on the chain is read a second time */
  const lists = B.signatureLists.count; const again = await tapeWorld(B, { fee: w.fee, dir: w.dir }); const kept = again.store.get(coin.id);
  assert.deepEqual(again.chain.tape.trades(kept, { limit: 200 }), whole); assert.deepEqual(await again.chain.tape.pass({ force: true }), { ran: true, due: 0, synced: 0, read: 0, holders: 0 }); assert.equal(B.signatureLists.count, lists);

  /* a server that takes three transactions a pass reads the same tape in pieces: nothing twice, nothing left out, oldest first */
  const slow = await tapeWorld(B, { fee: w.fee, dir: copyOf(emptyDir()), engine: { tape: { perPass: 3 } } }); const S = slow.chain.tape; const mine = slow.store.get(coin.id); let passes = 0; let seen = 0;
  for (; passes < 12; passes++) { const r = await S.pass(); assert.equal(r.ran, true); assert.ok(r.read <= 3); const now = S.trades(mine, { limit: 200 }); assert.ok(now.total >= seen); seen = now.total;
    if (now.synced) break; assert.equal(S.stats(mine).synced, false, 'while it is being read the tape says so'); assert.deepEqual(now.trades.map(x => x.signature).reverse(), whole.trades.map(x => x.signature).reverse().slice(0, now.total)); }
  assert.ok(passes >= 4 && passes < 12, `it took ${passes + 1} passes`); assert.deepEqual(S.trades(mine, { limit: 200 }), whole);

  /* a server set to reach back ten transactions has the newest trades and says its tape is not whole */
  const short = await tapeWorld(B, { fee: w.fee, dir: copyOf(emptyDir()), env: { THUS_TAPE_BACKFILL: '10' } }); await short.chain.tape.pass({ force: true }); const part = short.chain.tape.trades(short.store.get(coin.id), { limit: 200 });
  assert.deepEqual([part.total, part.whole, part.synced, part.since], [10, false, true, whole.trades[9].t]); assert.deepEqual(part.trades, whole.trades.slice(0, 10));
  assert.equal(short.chain.tape.candles(short.store.get(coin.id), { step: 60 }).whole, false);
  /* one that keeps ten trades a coin drops the oldest and says the same */
  const small = await tapeWorld(B, { fee: w.fee, dir: copyOf(emptyDir()), env: { THUS_TAPE_KEEP: '10' } }); await small.chain.tape.pass({ force: true }); const few = small.chain.tape.trades(small.store.get(coin.id), { limit: 200 });
  assert.deepEqual([few.total, few.whole], [10, false]); assert.deepEqual(few.trades, whole.trades.slice(0, 10));

  /* a tape file that cannot be read is said in the log and read again from the chain */
  const dir = copyOf(emptyDir()); fs.mkdirSync(path.join(dir, 'tape')); fs.writeFileSync(path.join(dir, 'tape', `${coin.chain.mint}.json`), '{"v":1,"mint":'); const mended = await tapeWorld(B, { fee: w.fee, dir });
  await mended.chain.tape.pass({ force: true }); assert.deepEqual(mended.chain.tape.trades(mended.store.get(coin.id), { limit: 200 }), whole); assert.ok(mended.logs.some(l => /the tape of RAVEN could not be read and is started again/.test(l)));
  /* a transaction the endpoint lists and does not hand out is asked for on three passes, then passed over: the tape goes on behind it, says that one is missing, and keeps its signature */
  const gone = whole.trades[5].signature; const holed = await tapeWorld(B, { fee: w.fee, dir: copyOf(emptyDir()) }); const H = holed.chain.tape; const hc = holed.store.get(coin.id); const sideOf = () => H.status({ detail: true }).pools.find(x => x.id === hc.id).curve; B.withheld.add(gone);
  try {
    await H.pass({ force: true }); assert.equal(H.trades(hc).synced, false); assert.deepEqual(sideOf().waitingFor, { signature: gone, passes: 1 }); assert.match(sideOf().problem.text, /lists it and does not hand it out/); assert.deepEqual([H.trades(hc).read.done, H.trades(hc).read.left], [9, 6], 'the launch and the eight trades before it are read, six are still listed');
    await H.pass({ force: true }); assert.equal(H.trades(hc).synced, false); assert.equal(sideOf().waitingFor.passes, 2); await H.pass({ force: true });
    const holedTape = H.trades(hc, { limit: 200 }); assert.deepEqual([holedTape.total, holedTape.whole, holedTape.missing, holedTape.synced, holedTape.read], [13, true, 1, true, undefined]); assert.deepEqual(holedTape.trades.map(x => x.signature), whole.trades.map(x => x.signature).filter(sig => sig !== gone));
    assert.deepEqual([sideOf().passedOver, sideOf().waitingFor], [[gone], undefined]); assert.equal(H.candles(hc, { step: 60 }).missing, 1); assert.equal(H.status().passedOver, 1);
    assert.ok(holed.logs.some(l => l.includes(gone) && /could not be read on three passes .*lists it and does not hand it out.*asks for it again later/.test(l)));
    /* the server starts again: the signature that was passed over is still known, and still asked for */
    H.stop(); const back = await tapeWorld(B, { fee: w.fee, dir: holed.dir }); const K = back.chain.tape; const bc = back.store.get(coin.id); assert.equal(K.trades(bc).missing, 1);
    /* once the endpoint hands it out it is on the tape, in its place, and the tape is as whole as one that never missed it */
    B.withheld.delete(gone); await K.pass({ force: true }); assert.deepEqual(K.trades(bc, { limit: 200 }), whole); assert.equal(K.status().passedOver, 0); assert.ok(back.logs.some(l => l.includes(gone) && /that was passed over has now been read/.test(l)));
  } finally { B.withheld.clear(); }
  /* a tape that is switched off reads nothing and answers with nothing */
  const off = await tapeWorld(B, { fee: w.fee, dir: copyOf(emptyDir()), env: { THUS_TAPE: '0' } }); assert.equal(off.chain.tape.enabled, false); assert.deepEqual(await off.chain.tape.pass({ force: true }), { ran: false }); assert.equal(off.chain.tape.trades(off.store.get(coin.id)).total, 0);
  assert.equal(fs.existsSync(path.join(off.dir, 'tape')), false);

  /* on disk a trade is a line, and a new trade adds a line: what was written is never written again */
  const lines = () => fs.readFileSync(path.join(w.dir, 'tape', `${coin.chain.mint}.trades`), 'utf8'); const written = lines(); assert.equal(written.trim().split('\n').length, 14); assert.ok(written.endsWith('\n'));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).trades, undefined, 'the file that says where the tape stands holds no trade');
  B.nextSlot(30); const one = await again.trade(kept, a, 'buy', SOL / 4n, 5000); const pass = await again.chain.tape.pass({ force: true }); assert.deepEqual([pass.ran, pass.due, pass.synced, pass.read], [true, 1, 1, 1]);
  const longer = lines(); assert.ok(longer.startsWith(written), 'the lines that were there are untouched'); assert.equal(longer.trim().split('\n').length, 15); assert.ok(longer.includes(one.signature)); again.chain.tape.stop();
  /* a server that stopped in the middle of writing a line: the line is left out, nothing else is lost, and the file is written whole again */
  fs.appendFileSync(path.join(w.dir, 'tape', `${coin.chain.mint}.trades`), '[1796300400,412000900,1,25000');
  const after = await tapeWorld(B, { fee: w.fee, dir: w.dir }); const mine2 = after.store.get(coin.id); const fifteen = after.chain.tape.trades(mine2, { limit: 200 }); assert.deepEqual([fifteen.total, fifteen.whole, fifteen.trades[0].signature], [15, true, one.signature]);
  assert.deepEqual(fifteen.trades.slice(1), whole.trades, 'the fourteen before it are as they were');
  B.nextSlot(30); const two = await after.trade(mine2, a, 'sell', 1_000_000_000_000n, 5000); await after.chain.tape.pass({ force: true }); const mended2 = lines().trim().split('\n'); assert.equal(mended2.length, 16); for (const l of mended2) assert.doesNotThrow(() => JSON.parse(l)); assert.ok(mended2.at(-1).includes(two.signature));
  assert.equal(after.chain.tape.trades(mine2, { limit: 1 }).total, 16);
  /* an endpoint that does not stop at the transaction it is told to stop at: what lies before that one is not read again, and no trade is there twice */
  B.quirks.ignoreUntil = true;
  try { B.nextSlot(30); await after.trade(mine2, a, 'buy', SOL / 5n, 5000); const r = await after.chain.tape.pass({ force: true }); assert.ok(r.read >= 1 && r.read <= 2, `it read ${r.read} transactions`);
    const seventeen = after.chain.tape.trades(mine2, { limit: 200 }); assert.equal(seventeen.total, 17); assert.equal(new Set(seventeen.trades.map(x => x.key)).size, 17); }
  finally { B.quirks.ignoreUntil = false; }
});

test('the platform\'s own coin is the one its fee wallet launched as THUS, or the one the server is told', opts, async () => {
  const B = startBank(); const w = await tapeWorld(B); B.fund(w.fee.publicKey, 30);
  assert.equal(w.chain.platformMint(), ''); assert.equal(w.chain.info().platformMint, '');
  /* a coin somebody else calls THUS is not it */
  const fake = (await w.launch({ name: 'Not It', ticker: 'THUS' })).coin; assert.equal(w.chain.platformMint(), '');
  const real = (await w.launch({ name: 'THUS', ticker: 'THUS' }, w.fee)).coin; assert.equal(w.chain.platformMint(), real.chain.mint); assert.notEqual(real.chain.mint, fake.chain.mint);
  /* a second one by the fee wallet changes nothing: the first stays */
  await w.launch({ name: 'THUS again', ticker: 'THUS' }, w.fee); assert.equal(w.chain.platformMint(), real.chain.mint); assert.equal(w.chain.info().platformMint, real.chain.mint);
  /* told outright, the server takes what it is told, and refuses to start on something that is not an address */
  const told = await tapeWorld(B, { fee: w.fee, dir: w.dir, env: { THUS_PLATFORM_MINT: fake.chain.mint } }); assert.equal(told.chain.platformMint(), fake.chain.mint);
  await assert.rejects(() => tapeWorld(B, { fee: w.fee, dir: emptyDir(), env: { THUS_PLATFORM_MINT: 'thus' } }), /THUS_PLATFORM_MINT is not an address/);
});

/* Three coins, each with one buy, the largest market first in the order given: what the tests below of a tape in trouble start from. */
async function three(B, over = {}) {
  const w = await tapeWorld(B, over); const coins = []; const buys = []; const a = w.wallet(80);
  for (const ticker of ['ONE', 'TWO', 'THREE']) coins.push((await w.launch({ ticker })).coin);
  B.nextSlot(20); for (const [i, c] of coins.entries()) buys.push(await w.trade(c, a, 'buy', SOL * BigInt(3 - i), 5000));
  return { w, T: w.chain.tape, coins, buys, a, sideOf: c => w.chain.tape.status({ detail: true }).pools.find(x => x.id === c.id).curve };
}

test('a transaction in the newest format is read like any other, whatever pool it is in', opts, async () => {
  const B = startBank(); const { w, T, coins, buys, a } = await three(B);
  /* The premise, as mainnet has had it since September 2026: a version 1 transaction is handed out only to a caller that names that
     version. web3.js 1.x, asked the way 0.5.0 asked, is refused every time, and that one refusal held up every pool. */
  B.versions.set(buys[0].signature, 1);
  await assert.rejects(() => B.connection.getParsedTransaction(buys[0].signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }), /not supported by the requesting client/);
  const r = await T.pass(); assert.deepEqual([r.ran, r.due, r.synced, r.read, r.holders], [true, 3, 3, 6, 3], 'one ordinary pass reads every pool and counts every coin\'s holders');
  for (const [i, c] of coins.entries()) { const t = T.trades(c); assert.deepEqual([t.total, t.synced, t.whole, t.missing, t.trades[0].signature, t.trades[0].by, t.trades[0].sol], [1, true, true, undefined, buys[i].signature, a.publicKey.toBase58(), String(SOL * BigInt(3 - i))]); assert.equal(T.stats(c).holders, 1); }
  assert.equal(T.status().transactionVersion, 1);
  /* a format newer than any this reader has heard of: the node names it, and it is asked for again by that name */
  B.nextSlot(20); const later = await w.trade(coins[1], a, 'sell', 1_000_000_000_000n, 5000); B.versions.set(later.signature, 2); await T.pass({ force: true });
  assert.deepEqual([T.trades(coins[1]).total, T.trades(coins[1]).trades[0].signature, T.trades(coins[1]).trades[0].side, T.status().transactionVersion], [2, later.signature, 'sell', 2]);
  /* a version 0 transaction whose accounts came from a lookup table: the pool's vaults and the program are found by the same indexes */
  B.nextSlot(20); const viaTable = await w.trade(coins[2], a, 'buy', SOL / 2n, 5000); B.lookups.set(viaTable.signature, 6); await T.pass({ force: true });
  const x = T.trades(coins[2]).trades[0]; assert.deepEqual([x.signature, x.side, x.sol, x.by, x.approx], [viaTable.signature, 'buy', String(SOL / 2n), a.publicKey.toBase58(), undefined]); assert.equal(x.fee, viaTable.quote.fee.total); assert.equal(x.cap, await capNow(w, coins[2]));
  assert.deepEqual(w.logs.filter(l => /tape|could not|handed out|passed over/.test(l)), [], 'none of this is trouble, and none of it is in the log');
});

test('no pool keeps another waiting: a transaction that cannot be read holds back its own pool only, and is passed over', opts, async () => {
  const B = startBank(); const { w, T, coins, buys, sideOf } = await three(B, { env: { SOLANA_RPC_URL: 'https://rpc.example/?api-key=SECRETSECRET1234' } });
  /* the largest market's only trade is one the endpoint answers with an error, every time, and names itself in doing so */
  B.broken.set(buys[0].signature, { code: -32603, message: 'Internal error at https://rpc.example/?api-key=SECRETSECRET1234 (shard 7)' });
  const r1 = await T.pass(); assert.deepEqual([r1.ran, r1.due, r1.synced, r1.holders], [true, 3, 2, 3], 'the other two pools are read in the same pass, and every coin\'s holders are counted');
  assert.deepEqual(coins.map(c => [T.trades(c).total, T.trades(c).synced]), [[0, false], [1, true], [1, true]]); assert.deepEqual(coins.map(c => T.stats(c).holders), [1, 1, 1]);
  /* what stands in the way is said, with nothing of the endpoint's address in it */
  const said = sideOf(coins[0]); assert.deepEqual(said.waitingFor, { signature: buys[0].signature, passes: 1 }); assert.match(said.problem.text, /Internal error at the endpoint \(shard 7\)/);
  assert.equal(JSON.stringify(T.status({ detail: true })).includes('SECRET'), false); assert.equal(JSON.stringify(T.status({ detail: true })).includes('rpc.example'), false);
  assert.deepEqual([T.stats(coins[0]).synced, T.stats(coins[0]).read], [false, { done: 1, left: 1 }], 'the card of that coin says how far its reading is');
  /* two more passes and it is passed over: the pool is read whole, and says that one transaction is missing */
  const r2 = await T.pass(); assert.deepEqual([r2.due, r2.synced, r2.read], [1, 0, 1]); const r3 = await T.pass(); assert.deepEqual([r3.due, r3.synced], [1, 1]);
  assert.deepEqual([T.trades(coins[0]).total, T.trades(coins[0]).synced, T.trades(coins[0]).missing, T.stats(coins[0]).synced], [0, true, 1, true]); assert.deepEqual(sideOf(coins[0]).passedOver, [buys[0].signature]);
  const line = w.logs.filter(l => /could not be read on three passes/.test(l)); assert.equal(line.length, 1); assert.ok(line[0].includes('ONE') && line[0].includes(buys[0].signature) && !line[0].includes('SECRET') && !line[0].includes('rpc.example'));
  /* it is not asked for with every pass: after ten minutes, then twenty, and so on */
  B.broken.delete(buys[0].signature); await T.pass(); assert.equal(T.trades(coins[0]).missing, 1, 'not yet'); B.ahead(601); await T.pass();
  const t = T.trades(coins[0]); assert.deepEqual([t.total, t.missing, t.trades[0].signature, t.trades[0].sol], [1, undefined, buys[0].signature, String(3n * SOL)]); assert.equal(T.status().passedOver, 0);
});

test('a pool with a long history takes its share of a pass and no more', opts, async () => {
  const B = startBank(); const w = await tapeWorld(B, { engine: { tape: { perPass: 8 } } }); const T = w.chain.tape; const a = w.wallet(200);
  const big = (await w.launch({ ticker: 'BIG' })).coin; const s1 = (await w.launch({ ticker: 'SMALL' })).coin; const s2 = (await w.launch({ ticker: 'LITTLE' })).coin;
  B.nextSlot(20); await w.trade(big, a, 'buy', 20n * SOL, 5000); for (let i = 0; i < 14; i++) { B.nextSlot(3); await w.trade(big, a, i % 2 ? 'sell' : 'buy', i % 2 ? 500_000_000_000n : SOL / 4n, 5000); }
  await w.trade(s1, a, 'buy', SOL, 5000); await w.trade(s2, a, 'buy', SOL / 2n, 5000);
  /* the first pass: the largest market is read first and is not finished, and both small ones are */
  const r = await T.pass(); assert.deepEqual([r.due, r.synced, r.read], [3, 2, 8]); assert.deepEqual([T.trades(big).synced, T.trades(s1).synced, T.trades(s2).synced], [false, true, true]); assert.deepEqual([T.trades(s1).total, T.trades(s2).total], [1, 1]);
  assert.deepEqual(T.trades(big).read, { done: 4, left: 12 }); assert.equal(T.trades(big).total, 3, 'its oldest trades are there, and the page says the rest are being read');
  /* the passes after it are all the large one's, and nothing is read twice or left out */
  let passes = 1; for (; passes < 6 && !T.trades(big).synced; passes++) { const rr = await T.pass(); assert.ok(rr.read <= 8); }
  assert.equal(passes, 3); const t = T.trades(big, { limit: 200 }); assert.deepEqual([t.total, t.synced, t.whole, new Set(t.trades.map(x => x.key)).size], [15, true, true, 15]);
});

test('however many long histories there are, a short one is not kept waiting behind them', opts, async () => {
  const B = startBank(); const w = await tapeWorld(B, { engine: { tape: { perPass: 6 } } }); const T = w.chain.tape; const a = w.wallet(400);
  const long = []; for (const ticker of ['AAA', 'BBB', 'CCC', 'DDD', 'EEE']) long.push((await w.launch({ ticker })).coin); const short = []; for (const ticker of ['XXX', 'YYY', 'ZZZ']) short.push((await w.launch({ ticker })).coin);
  /* five large markets with thirteen transactions each, three small ones with two: more pools than a pass has transactions to give */
  B.nextSlot(20); for (const c of long) { await w.trade(c, a, 'buy', 5n * SOL, 5000); for (let i = 0; i < 11; i++) { B.nextSlot(2); await w.trade(c, a, 'buy', SOL / 10n, 5000); } } for (const c of short) await w.trade(c, a, 'buy', SOL / 10n, 5000);
  let passes = 0; while (passes < 12 && !short.every(c => T.trades(c).synced)) { const r = await T.pass(); assert.ok(r.read <= 6, `a pass read ${r.read}`); passes++; }
  assert.ok(passes <= 4, `the short ones were read in ${passes} passes`); assert.deepEqual(short.map(c => T.trades(c).total), [1, 1, 1]); assert.deepEqual(long.map(c => T.trades(c).synced), [false, false, false, false, false]);
  /* and every long one has had its turns meanwhile: none stands where it started, and none ran ahead of the others */
  const done = long.map(c => T.trades(c).read.done); assert.ok(Math.min(...done) >= 1 && Math.max(...done) - Math.min(...done) <= 2, `read so far: ${done.join(', ')}`);
  for (let i = 0; i < 40 && !long.every(c => T.trades(c).synced); i++) await T.pass();
  for (const c of long) { const t = T.trades(c, { limit: 200 }); assert.deepEqual([t.total, t.synced, t.whole, new Set(t.trades.map(x => x.key)).size], [12, true, true, 12]); }
});

test('an endpoint that hands out no transactions has nothing passed over, and is read once it does', opts, async () => {
  const B = startBank(); const { w, T, coins, a, sideOf } = await three(B);
  /* it lists them and answers every request for one with an error */
  B.refused.add('getTransaction'); const lists = B.signatureLists.count; const r = await T.pass({ force: true });
  assert.deepEqual([r.ran, r.due, r.synced, r.read], [true, 3, 0, 3]); assert.equal(B.signatureLists.count, lists + 3, 'each pool was asked about once');
  for (const c of coins) { assert.equal(T.trades(c).synced, false); assert.match(sideOf(c).problem.text, /not available on this plan/); assert.equal(sideOf(c).waitingFor, undefined, 'a transaction is not blamed for what the endpoint does to all of them'); }
  /* however many passes: nothing is passed over, and the lists of what is to be read are not asked for again */
  for (let i = 0; i < 4; i++) await T.pass({ force: true }); assert.equal(B.signatureLists.count, lists + 3); assert.equal(T.status().passedOver, 0); for (const c of coins) assert.deepEqual([T.trades(c).synced, T.trades(c).total, T.trades(c).missing], [false, 0, undefined]);
  /* the next pass after it answers again starts where the tape stopped, and nothing is missing or there twice */
  B.refused.clear(); const again = await T.pass({ force: true }); assert.deepEqual([again.due, again.synced], [3, 3]); for (const c of coins) { const t = T.trades(c); assert.deepEqual([t.total, t.synced, t.whole, t.missing, t.trades[0].by], [1, true, true, undefined, a.publicKey.toBase58()]); }
  assert.deepEqual(w.logs.filter(l => /could not be read|passed over|not handing out/.test(l)), [], 'a short silence is not a line in the log');
});

test('an endpoint that is over its limit is left alone until the next pass, and the tape says so', opts, async () => {
  const B = startBank(); const { w, T, coins, a } = await three(B);
  B.quirks.down.add('getTransaction'); const lists = B.signatureLists.count; const r = await T.pass({ force: true });
  assert.deepEqual([r.ran, r.due, r.synced, r.read, r.holders], [true, 3, 0, 1, 0]); assert.equal(B.signatureLists.count, lists + 1, 'one pool was asked about, and after the endpoint said it was over its limit it was left alone');
  assert.match(T.status().endpoint.trouble, /429/); assert.ok(T.status().endpoint.since); for (const c of coins) assert.equal(T.trades(c).synced, false);
  B.quirks.down.clear(); const again = await T.pass({ force: true }); assert.deepEqual([again.due, again.synced, again.holders], [3, 3, 3]); assert.equal(T.status().endpoint.trouble, null);
  for (const c of coins) { const t = T.trades(c); assert.deepEqual([t.total, t.synced, t.whole, t.missing, t.trades[0].by], [1, true, true, undefined, a.publicKey.toBase58()]); }
  assert.deepEqual(w.logs.filter(l => /could not be read|passed over|cannot read from the endpoint/.test(l)), [], 'a transaction that was not answered for is asked for again, and is not a line in the log');
});

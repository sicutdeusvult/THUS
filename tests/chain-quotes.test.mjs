// A quote and the trade that follows it, against Meteora's own programs in the local bank. The page shows a quote and, under "at the
// least", what the trade will give whatever happens; the trade itself is built a moment later from a new reading of the pool. These
// tests hold the trade to what the page showed, and a burst of quotes to one question to the chain. They skip themselves where the
// bank or the kernel is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skip, world, sign, big } from './helpers/chain.mjs';
import { readTransaction } from '../server/chain/tx.mjs';
import { DBC, DAMM_V2 } from './helpers/bank.mjs';

const opts = { skip, timeout: 240_000 };
const refused = async (run, status, words) => { let err = null; try { await run(); } catch (e) { err = e; } assert.ok(err, 'it should have been refused'); assert.equal(err.statusCode, status, err.message); if (words) assert.match(err.message, words); return err; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const u64 = v => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
/** Whether the pool program's instruction in a built trade carries `least` as one of its numbers: the least the pool itself will hold the trade to. */
const carries = (prepared, least, program = DBC) => readTransaction(Buffer.from(prepared.transaction, 'base64')).instructions.filter(ix => ix.p === program).some(ix => Buffer.from(ix.d, 'base64').includes(u64(least)));

test('a trade is held to the least its quote named: built to give no less, and not built once the pool has moved past it', opts, async () => {
  const w = await world(); const { coin } = await w.launch(); const buyer = w.wallet(60), other = w.wallet(200); w.B.nextSlot(1); const owner = buyer.publicKey.toBase58();
  const buy = { coin: coin.id, side: 'buy', amount: '1000000000', slippageBps: 300 }; const shown = await w.chain.quote(buy);
  /* nothing moved: the trade carries the least the page showed, which is this quote's own */
  const same = await w.chain.prepareTrade({ ...buy, owner, minOut: shown.minOut }); assert.equal(same.quote.minOut, shown.minOut); assert.equal(same.quote.out, shown.out); assert.ok(carries(same, shown.minOut));
  /* someone buys first, a little. A new quote names less as its least: the trade is held to what the page showed all the same */
  await w.trade(coin, other, 'buy', 200_000_000n); const now = await w.chain.quote(buy);
  assert.ok(BigInt(now.out) < BigInt(shown.out) && BigInt(now.out) >= BigInt(shown.minOut) && BigInt(now.minOut) < BigInt(shown.minOut), `a move inside the slippage (${shown.out} → ${now.out}, least ${shown.minOut} → ${now.minOut})`);
  const held = await w.chain.prepareTrade({ ...buy, owner, minOut: shown.minOut }); assert.equal(held.quote.out, now.out); assert.equal(held.quote.minOut, shown.minOut); assert.ok(carries(held, shown.minOut)); assert.equal(carries(held, now.minOut), false);
  /* a request that names no least is built from the new quote alone, as every caller before this was */
  const plain = await w.chain.prepareTrade({ ...buy, owner }); assert.equal(plain.quote.minOut, now.minOut); assert.ok(carries(plain, now.minOut));
  /* the pool moved the buyer's way instead (the other wallet sells): the trade is held to the new quote's least, which is more than the page showed */
  const coins = BigInt((await w.chain.walletView(coin.id, other.publicKey.toBase58())).tokens);
  await w.trade(coin, other, 'sell', coins); const better = await w.chain.quote(buy); assert.ok(BigInt(better.minOut) > BigInt(now.minOut));
  const more = await w.chain.prepareTrade({ ...buy, owner, minOut: now.minOut }); assert.equal(more.quote.minOut, better.minOut); assert.ok(carries(more, better.minOut));
  /* someone buys a lot: the pool is past what the page showed. Nothing is built, and the answer carries the new quote */
  const waiting = w.chain._pending.size; await w.trade(coin, other, 'buy', 20_000_000_000n);
  const moved = await refused(() => w.chain.prepareTrade({ ...buy, owner, minOut: shown.minOut }), 409, /the price moved since the quote: this trade would now give about [\d,.]+ HERON, less than the [\d,.]+ HERON the quote named as the least/);
  assert.ok(BigInt(moved.quote.out) < BigInt(shown.minOut)); assert.equal(moved.quote.side, 'buy'); assert.equal(w.chain._pending.size, waiting, 'nothing waits for a signature');
  /* the trade that was held lands only while the pool gives at least what the page showed: the one built before the large buy is refused by the pool */
  const late = await refused(() => w.chain.submit(held.txId, sign(held.transaction, buyer)), 409, /slippage/); assert.equal(late.code, 6002);
  /* a sell is held the same way, in lamports */
  const mine = await w.trade(coin, buyer, 'buy', 2_000_000_000n); const sell = { coin: coin.id, side: 'sell', amount: (BigInt(mine.quote.out) / 2n).toString(), slippageBps: 100 }; const q = await w.chain.quote(sell);
  const sold = await w.chain.prepareTrade({ ...sell, owner, minOut: q.minOut }); assert.ok(carries(sold, q.minOut)); const before = w.B.lamports(owner); await w.chain.submit(sold.txId, sign(sold.transaction, buyer));
  assert.ok(BigInt(w.B.lamports(owner) - before) >= BigInt(q.minOut) - 2_100_000n, 'the wallet has what the quote named as the least, less the network fee and the rent of a wrapped SOL account');
  const gone = await refused(() => w.chain.prepareTrade({ ...sell, owner, minOut: (BigInt(q.out) * 2n).toString() }), 409, /this trade would now give about \d+\.\d{6} SOL, less than the \d+\.\d{6} SOL the quote named/); assert.equal(gone.quote.side, 'sell');
  /* what is no amount is refused in words */
  for (const bad of ['-1', '1.5', 'lots', '18446744073709551616', '9'.repeat(21), {}]) await refused(() => w.chain.prepareTrade({ ...buy, owner, minOut: bad }), 400, /the least to receive must be a whole number of raw units/);
  for (const none of [undefined, null, '']) assert.ok((await w.chain.prepareTrade({ ...buy, owner, minOut: none })).txId);
});

test('after graduation a trade is held to its quote the same way, in the pool the coin graduated into', opts, async () => {
  const w = await world(); const { coin } = await w.launch(); w.B.nextSlot(1); await w.graduate(coin); w.B.nextSlot(2); const buyer = w.wallet(50), other = w.wallet(300); const owner = buyer.publicKey.toBase58();
  const buy = { coin: coin.id, side: 'buy', amount: '1000000000', slippageBps: 300 }; const shown = await w.chain.quote(buy); assert.equal(shown.phase, 'graduated');
  /* the slippage a trader chooses is the slippage the trade gets, to the unit, on both sides of the pool and on the curve alike */
  const { coin: young } = await w.launch({ ticker: 'YOUNG' }); w.B.nextSlot(1);
  for (const [c, side, amount] of [[coin, 'buy', '1000000000'], [coin, 'sell', '50000000000'], [young, 'buy', '1000000000']]) for (const bps of [1, 50, 100, 300, 500, 5000]) {
    const q = await w.chain.quote({ coin: c.id, side, amount, slippageBps: bps }); assert.equal(q.minOut, (BigInt(q.out) * BigInt(10000 - bps) / 10000n).toString(), `${q.phase}, ${side}: ${bps} basis points are ${bps} basis points`);
  }
  const same = await w.chain.prepareTrade({ ...buy, owner, minOut: shown.minOut }); assert.equal(same.quote.minOut, shown.minOut); assert.ok(carries(same, shown.minOut, DAMM_V2), 'the pool itself is told the least');
  /* a small buy by someone else first: the trade is held to what the page showed, not to the new quote's lower least */
  await w.trade(coin, other, 'buy', 1_000_000_000n); const now = await w.chain.quote(buy); assert.ok(BigInt(now.minOut) < BigInt(shown.minOut) && BigInt(now.out) >= BigInt(shown.minOut), `${shown.out} → ${now.out}`);
  const held = await w.chain.prepareTrade({ ...buy, owner, minOut: shown.minOut }); assert.equal(held.quote.minOut, shown.minOut); assert.ok(carries(held, shown.minOut, DAMM_V2)); assert.equal(carries(held, now.minOut, DAMM_V2), false);
  /* a large one: past what the page showed, nothing is built */
  await w.trade(coin, other, 'buy', 150_000_000_000n, 5000); const moved = await refused(() => w.chain.prepareTrade({ ...buy, owner, minOut: shown.minOut }), 409, /the price moved since the quote/); assert.equal(moved.quote.phase, 'graduated');
  /* and the held trade from before it lands only at its least or better: the pool refuses it now */
  await refused(() => w.chain.submit(held.txId, sign(held.transaction, buyer)), 409);
  const fresh = await w.chain.quote(buy); const ok = await w.chain.prepareTrade({ ...buy, owner, minOut: fresh.minOut }); const res = await w.chain.submit(ok.txId, sign(ok.transaction, buyer)); assert.ok(res.signature);
  assert.ok(BigInt((await w.chain.walletView(coin.id, owner)).tokens) >= BigInt(fresh.minOut), 'the wallet holds at least what the quote named');
});

test('many quotes of one coin in one moment are one question to the chain, and a reading from before a trade is not kept after it', opts, async () => {
  const w = await world({ engine: { stateMs: 60_000 } }); const { coin } = await w.launch(); const buyer = w.wallet(50); w.B.nextSlot(1); const owner = buyer.publicKey.toBase58();
  const pools = w.chain.client.state; const real = pools.getPool.bind(pools); let asked = 0; let slow = 0;
  pools.getPool = async key => { asked++; const v = await real(key); if (slow) { const ms = slow; slow = 0; await sleep(ms); } return v; };
  const buy = { coin: coin.id, side: 'buy', amount: '1000000000' };
  const quotes = await Promise.all(Array.from({ length: 25 }, () => w.chain.quote(buy))); assert.equal(asked, 1); assert.ok(quotes.every(q => q.out === quotes[0].out));
  await w.chain.quote(buy); assert.equal(asked, 1, 'and the reading is kept for a moment');
  /* a trade is always built from a reading of its own, asked after the request came */
  const p = await w.chain.prepareTrade({ ...buy, owner }); assert.equal(asked, 2);
  /* a reading that fails is nobody's answer: the next one asks again */
  const empty = await world({ engine: { stateMs: 0 } }); const { coin: c2 } = await empty.launch(); empty.B.nextSlot(1); const s2 = empty.chain.client.state; const real2 = s2.getPool.bind(s2); let fail = true;
  s2.getPool = async key => { if (fail) throw new Error('the RPC node h.example could not be reached'); return real2(key); };
  const both = await Promise.allSettled([empty.chain.quote({ coin: c2.id, side: 'buy', amount: '1000000000' }), empty.chain.quote({ coin: c2.id, side: 'buy', amount: '1000000000' })]); assert.deepEqual(both.map(r => r.status), ['rejected', 'rejected']);
  fail = false; assert.ok((await empty.chain.quote({ coin: c2.id, side: 'buy', amount: '1000000000' })).out);

  /* a reading that began before a trade landed comes back after it: what the page is told next is the pool after the trade */
  const first = await w.chain.state(coin.id); await w.chain.submit(p.txId, sign(p.transaction, buyer)); /* landing forgets the pool's reading */
  slow = 300; const n = asked; const old = w.chain.state(coin.id); await sleep(20); /* on its way, holding what the pool was a moment ago */
  const p2 = await w.chain.prepareTrade({ ...buy, owner }); assert.equal(asked, n + 2, 'the trade did not wait for the reading that was on its way: it asked for its own'); await w.chain.submit(p2.txId, sign(p2.transaction, buyer));
  const after = await w.chain.state(coin.id); assert.ok(big(after.reserve) > big((await old).reserve), 'asked again after the trade, not handed the reading that was on its way');
  await sleep(50); assert.equal((await w.chain.state(coin.id)).reserve, after.reserve, 'and the late reading did not take its place'); assert.ok(big(after.reserve) > big(first.reserve));
});

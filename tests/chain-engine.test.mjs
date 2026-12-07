// THUS on chain, against Meteora's own programs: a launch that Lean checked is written into a pool, and what the pool then charges and
// pays is held, to the lamport, to what Lean's kernel program says. The programs run in a local bank (tests/helpers/bank.mjs): Meteora's
// builds of the Dynamic Bonding Curve and of DAMM v2, not a model of them. These tests skip themselves where the bank or the kernel
// program is missing (npm run chain:fixture, npm run lean:build).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction } from '@solana/web3.js';
import { NATIVE_MINT } from '@solana/spl-token';
import * as S from '@meteora-ag/dynamic-bonding-curve-sdk';
import { skip, world, sign, leanSays, menu, big, PNG } from './helpers/chain.mjs';
import { createChain } from '../server/chain/engine.mjs';
import { configParams, compareConfig } from '../server/chain/params.mjs';
import { readTransaction, PACKET } from '../server/chain/tx.mjs';
import { check } from '../server/kernel.mjs';
import { openStore } from '../server/store.mjs';
import * as M from '../src/lib/mirror.mjs';

const opts = { skip, timeout: 240_000 };
const refused = async (run, status, words) => { let err = null; try { await run(); } catch (e) { err = e; } assert.ok(err, 'it should have been refused'); assert.equal(err.statusCode, status, err.message); if (words) assert.match(err.message, words); return err; };

test('a launch: checked by Lean, built from its plan, signed by the creator, read back from the chain and set next to the plan', opts, async () => {
  const w = await world(); const before = w.B.lamports(w.creator.publicKey.toBase58());
  const prep = await w.prepare({ description: 'A bird that fishes at night.', links: { website: 'https://heron.example', x: 'https://x.com/heron' } });
  assert.equal(prep.check.backend, 'lean'); assert.equal(prep.check.chain, true); assert.equal(prep.check.onchain, true); assert.equal(prep.newConfig, true);
  const built = readTransaction(Buffer.from(prep.transaction, 'base64')); assert.ok(Buffer.from(prep.transaction, 'base64').length <= PACKET);
  assert.equal(built.payer, w.creator.publicKey.toBase58()); assert.deepEqual(built.signers.slice().sort(), [w.creator.publicKey.toBase58(), prep.mint, prep.config].sort(), 'the creator, the new mint and the new config sign: nobody else');
  assert.ok(prep.cost.total > 30_000_000 && prep.cost.total < 40_000_000, `a launch with a new config costs about 0.033 SOL (${prep.cost.total})`);
  const res = await w.chain.submit(prep.launchId, sign(prep.transaction, w.creator)); const coin = res.coin;
  assert.equal(coin.id, prep.id); assert.equal(coin.mode, 'mainnet'); assert.equal(coin.kernel.backend, 'lean'); assert.equal(coin.creator, w.creator.publicKey.toBase58()); assert.equal(coin.chain.signature, res.signature);
  assert.equal(coin.chain.verified, true); assert.deepEqual(coin.chain.rows.filter(r => !r.ok), []); assert.ok(coin.chain.rows.length >= 40);
  assert.match(coin.certificate, /theorem proven_onchain : ChainPromises launch := thus_onchain launch stated onchain/);
  const spent = before - w.B.lamports(w.creator.publicKey.toBase58()); assert.ok(Math.abs(spent - prep.cost.total) < 100_000, `what the creator paid (${spent}) is what was shown (${prep.cost.total})`);
  /* the numbers on chain are the plan's own */
  const cfg = await w.chain.client.state.getPoolConfig(new PublicKey(coin.chain.config)); const f = cfg.poolFees.baseFee;
  assert.deepEqual([f.cliffFeeNumerator.toString(), String(f.firstFactor), f.secondFactor.toString(), f.thirdFactor.toString(), cfg.activationType, cfg.enableFirstSwapWithMinFee, cfg.creatorTradingFeePercentage], ['880000000', '1', '1', '870000000', 0, 0, 80]);
  assert.equal(cfg.feeClaimer.toBase58(), w.fee.publicKey.toBase58()); assert.equal(cfg.migrationQuoteThreshold.toString(), '112500000000');
  /* the metadata file is what the record on chain points at */
  const meta = JSON.parse(w.chain.media.readMetadata(coin.chain.uri.match(/meta\/([0-9a-f]{40})\.json$/)[1]).toString('utf8'));
  assert.equal(meta.name, 'Night Heron'); assert.equal(meta.symbol, 'HERON'); assert.equal(meta.website, 'https://heron.example'); assert.equal(meta.twitter, 'https://x.com/heron'); assert.match(meta.image, /^https:\/\/thus\.example\/media\/[0-9a-f]{64}\.png$/); assert.equal(meta.extensions.thus.certificate, `https://thus.example/api/coins/${coin.id}/certificate.lean`);
  /* the same numbers again: the config is found again and the launch is the pool alone */
  const second = await w.launch({ name: 'Second Heron', ticker: 'HERON2' }); assert.equal(second.prep.newConfig, false); assert.equal(second.prep.config, prep.config); assert.equal(second.coin.chain.verified, true);
  assert.ok(second.prep.cost.total < 26_000_000 && Buffer.from(second.prep.transaction, 'base64').length < 900);
  const third = await w.launch({ ticker: 'HERON3', tax: 200, shield: 20 }); assert.equal(third.prep.newConfig, true); assert.notEqual(third.prep.config, prep.config); assert.equal(third.coin.chain.slotClock, false);
  assert.deepEqual(w.chain.configs().map(c => c.config).sort(), [prep.config, third.prep.config].sort());
  assert.equal(w.store.list().total, 3); assert.equal(w.store.list().coins[0].mint, third.coin.chain.mint);
  const again = await w.chain.onchain(coin.id); assert.equal(again.verified, true); assert.equal(again.rows.length, coin.chain.rows.length);
  assert.deepEqual(w.logs, []);
});

test('Block 0 on chain: a buy in the creation block pays 88%, to the lamport what Lean says; the next block pays the tax', opts, async () => {
  const w = await world(); const { coin } = await w.launch({ tax: 100 }); const buyer = w.wallet(500);
  assert.equal((await w.chain.state(coin.id)).fee.numerator, 880_000_000);
  for (const amount of [1_000_000_007n, 123_456_789n, 77_777_777_777n]) {
    const lean = (await leanSays(w.chain, { tax: 100 }, amount)).preview.block0;
    const d = await w.delta(coin, () => w.trade(coin, buyer, 'buy', amount));
    assert.equal(d.out.quote.numerator, 880_000_000); assert.equal(d.out.quote.fee.total, String(lean.fee), `the quote for ${amount}`);
    assert.equal(d.trading + d.protocol, BigInt(lean.fee), `the pool charged what Lean says on ${amount}`); assert.equal(BigInt(lean.fee) * 25n >= amount * 22n, true);
    assert.equal(d.trading, BigInt(lean.claim)); assert.equal(d.protocol, BigInt(lean.protocol), 'no referral is named while the schedule is above the tax');
    assert.equal(d.creator, BigInt(lean.creatorSide)); assert.equal(d.platform, BigInt(lean.platformSide)); assert.equal(d.reserve, amount - BigInt(lean.fee), 'only what is left after the fee reaches the curve');
  }
  w.B.nextSlot(1); const s = await w.chain.state(coin.id); assert.deepEqual([s.fee.numerator, s.fee.period, s.fee.settled], [10_000_000, 1, true]);
  for (const amount of [1_000_000_007n, 123_456_789n]) {
    const lean = (await leanSays(w.chain, { tax: 100 }, amount)).preview.settled;
    const held = w.B.lamports(buyer.publicKey.toBase58()); const d = await w.delta(coin, () => w.trade(coin, buyer, 'buy', amount));
    assert.equal(d.out.quote.numerator, 10_000_000); assert.equal(d.trading + d.protocol + BigInt(lean.referralMost), BigInt(lean.fee)); assert.equal(d.trading, BigInt(lean.claim));
    assert.equal(d.creator, BigInt(lean.creatorSide)); assert.equal(d.platform, BigInt(lean.platformSide));
    assert.equal(d.out.quote.cashback, String(lean.referralMost), "once the schedule has settled, Meteora's referral part comes back to the trader"); assert.equal(d.protocol, BigInt(lean.protocol - lean.referralMost));
    const paid = BigInt(held - w.B.lamports(buyer.publicKey.toBase58())); assert.ok(paid < amount + 3_000_000n && paid > amount - BigInt(lean.referralMost) - 1n, `a buy of ${amount} took ${paid} out of the wallet`);
  }
  /* a sell pays the tax too, on what it brings in */
  w.B.nextSlot(1); const sold = await w.delta(coin, () => w.trade(coin, buyer, 'sell', 5_000_000_000_000n)); const gross = -sold.reserve;
  assert.equal(sold.trading + sold.protocol + BigInt(sold.out.quote.fee.referral), BigInt(M.feeOfNumerator(Number(gross), 10_000_000))); assert.equal(BigInt(sold.out.quote.out), gross - BigInt(sold.out.quote.fee.total));
});

test('a Shield on chain follows Lean\'s schedule, minute by minute, to the unit', opts, async () => {
  for (const [tax, shield] of [[100, 20], [1000, 10], [25, 30]]) {
    const w = await world(); const { coin } = await w.launch({ tax, shield }); const buyer = w.wallet(2000); const plan = coin.plan; assert.equal(plan.schedule.length, shield + 1); assert.equal(plan.slotClock, false);
    const at = coin.chain.activationPoint; assert.equal(at, w.B.time()); const amount = 1_234_567_891n;
    for (const minute of [0, 1, 2, Math.floor(shield / 2), shield - 1, shield, shield + 7]) {
      const target = at + minute * 60 + 1; if (w.B.time() < target) w.B.nextSlot(Math.ceil((target - w.B.time()) * 2.5)); assert.ok(w.B.time() >= target && w.B.time() < target + 59);
      const want = plan.schedule[Math.min(minute, shield)]; const s = await w.chain.state(coin.id); assert.equal(s.fee.numerator, want, `tax ${tax}, ${shield} min, minute ${minute}`); assert.equal(s.fee.settled, minute >= shield);
      const d = await w.delta(coin, () => w.trade(coin, buyer, 'buy', amount)); const fee = BigInt(M.feeOfNumerator(Number(amount), want));
      assert.equal(d.trading + d.protocol + BigInt(d.out.quote.fee.referral), fee, `the pool charged Lean's fee in minute ${minute} of a ${shield} minute Shield at ${tax}`);
      assert.equal(d.out.quote.cashback !== '0', minute >= shield, 'cashback only once the Shield is over');
    }
    assert.equal(plan.schedule[0], 880_000_000); assert.ok(plan.schedule[shield] >= tax * 100_000 && plan.schedule[shield] < tax * 100_000 + 120_000);
  }
});

test('the pool divides a fee as Lean divides it, and each side claims its own with its own wallet', opts, async () => {
  const w = await world({ env: { THUS_CREATOR_SIDE_BPS: '6500' } }); const { coin } = await w.launch({ tax: 300 }); const buyer = w.wallet(500); assert.equal(coin.plan.creatorFeePct, 65);
  let creator = 0n, platform = 0n; const amounts = [999_999_937n, 3_141_592_653n, 271_828_183n];
  for (const [i, amount] of amounts.entries()) { if (i === 1) w.B.nextSlot(1); const lean = (await leanSays(w.chain, { tax: 300 }, amount)).preview[i === 0 ? 'block0' : 'settled']; assert.equal(lean.creatorSide + lean.platformSide, lean.claim);
    const d = await w.delta(coin, () => w.trade(coin, buyer, 'buy', amount)); assert.equal(d.creator, BigInt(lean.creatorSide)); assert.equal(d.platform, BigInt(lean.platformSide)); creator += d.creator; platform += d.platform; }
  const stranger = w.wallet(1);
  assert.deepEqual((await w.chain.walletView(coin.id, w.creator.publicKey.toBase58())).claimable, { curve: creator.toString(), raise: '0', pool: '0', total: creator.toString() });
  assert.equal((await w.chain.walletView(coin.id, stranger.publicKey.toBase58())).claimable, null);
  await refused(() => w.chain.prepareClaim({ coin: coin.id, owner: stranger.publicKey.toBase58() }), 403, /neither the coin's creator nor the platform/);
  /* a claim costs its network fee and nothing else: the token account the pool wants to see is closed again when it is empty */
  const c = await w.claim(coin, w.creator); assert.equal(c.what, 'curve'); assert.equal(c.amount, creator.toString()); assert.equal(c.more, 0); assert.ok(BigInt(c.gained) > creator - 50_000n && BigInt(c.gained) <= creator, `the creator's wallet gained ${c.gained} of ${creator}`);
  const p = await w.claim(coin, w.fee); assert.equal(p.amount, platform.toString()); assert.ok(BigInt(p.gained) > platform - 50_000n && BigInt(p.gained) <= platform, `the fee wallet gained ${p.gained} of ${platform}`);
  /* a creator who holds the coin keeps the account, and the claim still goes through */
  await w.trade(coin, buyer, 'buy', 500_000_000n); const own = await w.trade(coin, w.creator, 'buy', 200_000_000n); assert.ok(BigInt(own.quote.out) > 0n);
  const c2 = await w.claim(coin, w.creator); assert.ok(BigInt(c2.gained) > BigInt(c2.amount) - 50_000n); assert.equal((await w.chain.walletView(coin.id, w.creator.publicKey.toBase58())).tokens, own.quote.out, 'its coins are where they were');
  w.B.nextSlot(1); await w.claim(coin, w.fee); /* a block later: in the same block it would be, byte for byte, the claim it made a moment ago */
  assert.deepEqual(await w.counters(coin).then(x => [x.creator, x.platform]), [0n, 0n]);
  await refused(() => w.chain.prepareClaim({ coin: coin.id, owner: w.creator.publicKey.toBase58() }), 409, /nothing to claim/);
  const over = await w.chain.feesOverview(); assert.equal(over.total, '0'); assert.deepEqual(over.coins, []);
});

test('the last buy completes the curve, anyone graduates the coin, and its liquidity is locked for good', opts, async () => {
  const w = await world({ env: { THUS_RAISE_FEE_PCT: '10' } }); const { coin } = await w.launch({ tax: 100 }); const whale = w.wallet(2000); w.B.nextSlot(2);
  const threshold = BigInt(coin.chain.threshold); assert.equal(coin.plan.raiseFee, 10);
  await w.trade(coin, whale, 'buy', 10_000_000_000n); w.B.nextSlot(1);
  const held = w.B.lamports(whale.publicKey.toBase58()); const last = await w.trade(coin, whale, 'buy', 900_000_000_000n);
  assert.equal(last.quote.partial, true); assert.equal(last.quote.completes, true); assert.equal(BigInt(last.quote.used) + BigInt(last.quote.refund), 900_000_000_000n);
  const paid = BigInt(held - w.B.lamports(whale.publicKey.toBase58())); assert.ok(paid <= BigInt(last.quote.used) && paid > BigInt(last.quote.used) - BigInt(last.quote.cashback) - 10_000n, 'only what the curve still sold left the wallet');
  w.B.nextSlot(2); let s = await w.chain.state(coin.id); assert.equal(s.phase, 'complete'); assert.equal(s.reserve, threshold.toString()); assert.equal(s.progress, 1);
  await refused(() => w.chain.prepareTrade({ coin: coin.id, side: 'buy', amount: '1000000000', owner: whale.publicKey.toBase58() }), 409, /graduating/);
  const young = (await w.launch({ ticker: 'OTHER' })).coin; await refused(() => w.chain.prepareGraduate({ coin: young.id, owner: whale.publicKey.toBase58() }), 409, /not complete/);
  /* a wallet that has nothing to do with the coin graduates it */
  const anyone = w.wallet(1); const g = await w.chain.prepareGraduate({ coin: coin.id, owner: anyone.publicKey.toBase58() }); assert.equal(g.step, 'migrate');
  const done = await w.chain.submit(g.txId, sign(g.transaction, anyone)); assert.equal(done.kind, 'graduate'); w.B.nextSlot(2);
  s = await w.chain.state(coin.id); assert.equal(s.phase, 'graduated'); assert.deepEqual(await w.chain.prepareGraduate({ coin: coin.id, owner: anyone.publicKey.toBase58() }), { done: true });
  const kept = w.store.get(coin.id).chain; assert.equal(kept.graduationSignature, done.signature); assert.equal(kept.dammPool, s.pool); assert.ok(kept.positions[w.creator.publicKey.toBase58()] && kept.positions[w.fee.publicKey.toBase58()]);
  /* all of it locked, split the way the fees are */
  const pool = await w.chain.client.state.getPool(new PublicKey(coin.chain.pool)); assert.equal(pool.poolState.isMigrated, 1);
  const cp = new (await import('@meteora-ag/cp-amm-sdk')).CpAmm(w.B.connection); const st = await cp.fetchPoolState(new PublicKey(kept.dammPool));
  /* Meteora's program leaves ONE unit of liquidity, of some 10^31, unlocked when it splits the liquidity in two: a rounding remainder worth far less than a lamport. Everything else is locked for good. */
  assert.ok(big(st.liquidity) > 10n ** 30n && big(st.liquidity) - big(st.permanentLockLiquidity) <= 1n, 'the liquidity is permanently locked, to one rounding unit');
  const share = async who => { const p = await cp.fetchPositionState(new PublicKey(kept.positions[who.publicKey.toBase58()].position)); assert.ok(big(p.unlockedLiquidity) <= 1n); assert.equal(p.vestedLiquidity.toString(), '0'); return Number(big(p.permanentLockedLiquidity) * 1_000_000n / big(st.liquidity)) / 10_000; };
  assert.ok(Math.abs(await share(w.creator) - 80) < 0.01); assert.ok(Math.abs(await share(w.fee) - 20) < 0.01);
  /* the raise: the pool got its part, the platform's part waits for the fee wallet, exactly as Lean's Graduation divides it */
  const raise = BigInt(M.raiseFee(Number(threshold), 10)); assert.equal(raise + BigInt(M.poolPart(Number(threshold), 10)), threshold); assert.ok(raise * 100n <= threshold * 10n);
  const view = await w.chain.walletView(coin.id, w.fee.publicKey.toBase58()); assert.equal(view.claimable.raise, raise.toString());
  /* trading goes on, on the graduated pool, at the coin's tax */
  const q = await w.chain.quote({ coin: coin.id, side: 'buy', amount: '1000000000' }); assert.equal(q.phase, 'graduated'); assert.equal(q.fee.total, '10000000');
  await w.trade(coin, whale, 'buy', 1_000_000_000n); w.B.nextSlot(1); const sell = await w.trade(coin, whale, 'sell', 1_000_000_000_000n); assert.ok(BigInt(sell.quote.out) > 0n); w.B.nextSlot(1);
  /* and both sides claim: the curve's fees, the raise, the position */
  const order = []; for (;;) { const c = await w.claim(coin, w.fee); order.push(c.what); assert.ok(BigInt(c.gained) > BigInt(c.amount) - 50_000n && BigInt(c.gained) <= BigInt(c.amount), `${c.what}: gained ${c.gained} of ${c.amount}`); if (!c.more) break; }
  assert.deepEqual(order, ['curve', 'raise', 'pool']); await refused(() => w.chain.prepareClaim({ coin: coin.id, owner: w.fee.publicKey.toBase58() }), 409, /nothing to claim/);
  const mine = await w.chain.walletView(coin.id, w.creator.publicKey.toBase58()); assert.equal(mine.claimable.raise, '0'); assert.ok(BigInt(mine.claimable.curve) > 0n && BigInt(mine.claimable.pool) > 0n);
  const first = await w.claim(coin, w.creator); assert.equal(first.what, 'curve'); assert.equal(first.more, 1); const pos = await w.claim(coin, w.creator); assert.equal(pos.what, 'pool');
});

test("a coin the fee wallet launched itself pays that wallet both sides, and it claims each: on the curve, of the raise, in both locked positions", opts, async () => {
  const w = await world({ env: { THUS_RAISE_FEE_PCT: '10' } }); w.B.fund(w.fee.publicKey, 60); const me = w.fee.publicKey.toBase58();
  const { coin } = await w.launch({ tax: 100 }, w.fee); assert.equal(coin.creator, me); assert.equal(coin.chain.feeWallet, me); const buyer = w.wallet(3000); w.B.nextSlot(2);
  const d = await w.delta(coin, () => w.trade(coin, buyer, 'buy', 5_000_000_000n)); assert.ok(d.creator > 0n && d.platform > 0n); assert.equal(d.creator, d.platform * 4n, 'the pool divides 80 to 20');
  /* the wallet is told of both sides: what waits in all, and which claim comes first */
  const v = await w.chain.walletView(coin.id, me); assert.equal(v.role, 'creator'); assert.deepEqual(v.sides, ['creator', 'platform']);
  assert.deepEqual(v.claimable, { curve: (d.creator + d.platform).toString(), raise: '0', pool: '0', total: (d.creator + d.platform).toString() });
  assert.deepEqual(v.next, { what: 'curve', as: 'creator', amount: d.creator.toString() }); assert.equal(v.claims, 2);
  const other = await w.chain.walletView(coin.id, w.creator.publicKey.toBase58()); assert.deepEqual(other.sides, []); assert.equal(other.claimable, null); assert.equal(other.next, null);
  /* the fees page asks for the platform's side alone: the creator's stays where it is */
  const over = await w.chain.feesOverview(); assert.equal(over.total, d.platform.toString()); assert.equal(over.coins.length, 1); assert.equal(over.coins[0].curve, d.platform.toString());
  const p = await w.chain.prepareClaim({ coin: coin.id, owner: me, as: 'platform' }); assert.equal(p.as, 'platform'); assert.equal(p.what, 'curve'); assert.equal(p.amount, d.platform.toString()); assert.equal(p.more, 0);
  const before = w.B.lamports(me); await w.chain.submit(p.txId, sign(p.transaction, w.fee)); const gained = BigInt(w.B.lamports(me) - before); assert.ok(gained > d.platform - 50_000n && gained <= d.platform, `the platform's side: gained ${gained} of ${d.platform}`);
  assert.deepEqual(await w.counters(coin).then(x => [x.creator, x.platform]), [d.creator, 0n]); w.B.nextSlot(1);
  await refused(() => w.chain.prepareClaim({ coin: coin.id, owner: me, as: 'platform' }), 409, /nothing to claim/);
  /* the coin's page claims what is left, side by side: here the creator's */
  const c = await w.claim(coin, w.fee); assert.equal(c.as, 'creator'); assert.equal(c.what, 'curve'); assert.equal(c.amount, d.creator.toString()); assert.equal(c.more, 0); assert.ok(BigInt(c.gained) > d.creator - 50_000n && BigInt(c.gained) <= d.creator);
  assert.deepEqual(await w.counters(coin).then(x => [x.creator, x.platform]), [0n, 0n]); await refused(() => w.chain.prepareClaim({ coin: coin.id, owner: me }), 409, /nothing to claim/);
  /* a side is asked for by its name, and only by the wallet that is paid it */
  await refused(() => w.chain.prepareClaim({ coin: coin.id, owner: me, as: 'both' }), 400, /creator or platform/);
  const two = await world(); const young = (await two.launch()).coin; two.B.nextSlot(2); await two.trade(young, two.wallet(50), 'buy', 1_000_000_000n);
  await refused(() => two.chain.prepareClaim({ coin: young.id, owner: two.creator.publicKey.toBase58(), as: 'platform' }), 403, /not the platform's fee wallet/);
  await refused(() => two.chain.prepareClaim({ coin: young.id, owner: two.fee.publicKey.toBase58(), as: 'creator' }), 403, /did not launch this coin/);
  assert.deepEqual((await two.chain.walletView(young.id, two.fee.publicKey.toBase58())).sides, ['platform']); assert.equal((await two.chain.prepareClaim({ coin: young.id, owner: two.fee.publicKey.toBase58(), as: 'platform' })).as, 'platform');

  /* graduation: the wallet now holds both locked positions of the pool, the creator's four fifths and the platform's fifth */
  w.B.nextSlot(1); const last = await w.trade(coin, buyer, 'buy', 900_000_000_000n); assert.equal(last.quote.completes, true); w.B.nextSlot(2);
  const anyone = w.wallet(1); const g = await w.chain.prepareGraduate({ coin: coin.id, owner: anyone.publicKey.toBase58() }); await w.chain.submit(g.txId, sign(g.transaction, anyone)); w.B.nextSlot(2);
  assert.equal((await w.chain.state(coin.id)).phase, 'graduated'); const kept = w.store.get(coin.id).chain; assert.ok(Array.isArray(kept.positions[me]) && kept.positions[me].length === 2, 'both positions are kept with the coin');
  const cp = new (await import('@meteora-ag/cp-amm-sdk')).CpAmm(w.B.connection); const st = await cp.fetchPoolState(new PublicKey(kept.dammPool));
  const shares = await Promise.all(kept.positions[me].map(async k => Number(big((await cp.fetchPositionState(new PublicKey(k.position))).permanentLockedLiquidity) * 1_000_000n / big(st.liquidity)) / 10_000));
  assert.deepEqual(kept.positions[me].map(k => k.side), ['creator', 'platform']); assert.ok(Math.abs(shares[0] - 80) < 0.01 && Math.abs(shares[1] - 20) < 0.01, `the positions hold ${shares} percent`);
  /* a coin that graduated under 0.2.3 has one position kept for such a wallet, the larger: the other is found the next time the wallet looks */
  w.store.updateChain(coin.id, { positions: { [me]: { position: kept.positions[me][0].position, nftAccount: kept.positions[me][0].nftAccount } } });
  assert.equal((await w.chain.feesOverview()).coins.find(x => x.id === coin.id).pool, null, 'until then the fees page says the position is not read yet');
  await w.chain.walletView(coin.id, me); assert.deepEqual(w.store.get(coin.id).chain.positions[me], kept.positions[me], 'and both are kept again, each with its side');
  /* trades on the graduated pool, then every place is claimed, one transaction each, in a fixed order */
  await w.trade(coin, buyer, 'buy', 2_000_000_000n); w.B.nextSlot(1); await w.trade(coin, buyer, 'sell', 1_000_000_000_000n); w.B.nextSlot(1);
  const raise = BigInt(M.raiseFee(Number(coin.chain.threshold), 10)); const view = await w.chain.walletView(coin.id, me); assert.equal(view.claimable.raise, raise.toString()); assert.equal(view.claims, 5);
  const fees = await w.chain.feesOverview(); const row = fees.coins.find(x => x.id === coin.id); assert.equal(row.raise, raise.toString()); assert.ok(row.pool !== null && BigInt(row.pool) > 0n, "the platform's own position is read");
  const platformWaits = BigInt(row.total); const order = []; let got = { creator: 0n, platform: 0n };
  for (;;) { const x = await w.claim(coin, w.fee); order.push(`${x.what} ${x.as}`); got[x.as] += BigInt(x.amount); assert.ok(BigInt(x.gained) > BigInt(x.amount) - 50_000n && BigInt(x.gained) <= BigInt(x.amount), `${x.what} ${x.as}: gained ${x.gained} of ${x.amount}`); w.B.nextSlot(1); if (!x.more) break; }
  assert.deepEqual(order, ['curve creator', 'curve platform', 'raise platform', 'pool creator', 'pool platform']); assert.equal(got.platform, platformWaits, 'the fees page showed exactly what the platform then claimed');
  await refused(() => w.chain.prepareClaim({ coin: coin.id, owner: me }), 409, /nothing to claim/); assert.equal((await w.chain.feesOverview()).coins.find(x => x.id === coin.id), undefined);
});

test('the server sends only a transaction it built, signed by the wallet it built it for', opts, async () => {
  const w = await world(); const { coin } = await w.launch(); const buyer = w.wallet(50); const thief = w.wallet(50); w.B.nextSlot(1);
  const owner = buyer.publicKey.toBase58(); const prepare = () => w.chain.prepareTrade({ coin: coin.id, side: 'buy', amount: '1000000000', owner });
  await refused(() => w.chain.submit('0'.repeat(24), 'AAAA'), 410, /expired or is not known/);
  let p = await prepare(); await refused(() => w.chain.submit(p.txId, 'not base64 !'), 400, /not base64/);
  await refused(() => w.chain.submit(p.txId, p.transaction), 400, /wallet did not sign/);
  await refused(() => w.chain.submit(p.txId, sign(p.transaction, buyer).replace(/^.{40}/, 'A'.repeat(40))), 400);
  /* another transaction altogether, properly signed */
  const other = new Transaction().add(SystemProgram.transfer({ fromPubkey: buyer.publicKey, toPubkey: thief.publicKey, lamports: 1_000_000_000 })); other.feePayer = buyer.publicKey; other.recentBlockhash = w.B.svm.latestBlockhash(); other.sign(buyer);
  await refused(() => w.chain.submit(p.txId, other.serialize().toString('base64')), 400, /not the transaction THUS built/);
  /* the built one with an instruction slipped in */
  const tampered = Transaction.from(Buffer.from(p.transaction, 'base64')); tampered.add(SystemProgram.transfer({ fromPubkey: buyer.publicKey, toPubkey: thief.publicKey, lamports: 1_000_000_000 })); tampered.sign(buyer);
  await refused(() => w.chain.submit(p.txId, tampered.serialize().toString('base64')), 400, /an instruction THUS did not build/);
  /* the built one with an instruction taken out */
  const cut = Transaction.from(Buffer.from(p.transaction, 'base64')); cut.instructions.pop(); cut.sign(buyer); await refused(() => w.chain.submit(p.txId, cut.serialize().toString('base64')), 400, /missing from it or was changed/);
  /* someone else's wallet paying for it */
  const theirs = Transaction.from(Buffer.from(p.transaction, 'base64')); theirs.feePayer = thief.publicKey; theirs.sign(thief, buyer); await refused(() => w.chain.submit(p.txId, theirs.serialize().toString('base64')), 400, /another wallet pays/);
  assert.equal(w.B.lamports(thief.publicKey.toBase58()), 50_000_000_000); assert.equal((await w.counters(coin)).trading, 0n, 'none of it reached the chain');
  /* the real one goes through, once: asking again gives the same answer and sends nothing twice */
  const signed = sign(p.transaction, buyer); const [a, b] = await Promise.all([w.chain.submit(p.txId, signed), w.chain.submit(p.txId, signed)]); assert.equal(a.signature, b.signature); assert.equal((await w.chain.submit(p.txId, signed)).signature, a.signature);
  assert.equal((await w.counters(coin)).trading, 8_000_000n);
  /* a slippage the market has moved past is refused by the pool before anything is signed, or on chain with nothing moved */
  p = await w.chain.prepareTrade({ coin: coin.id, side: 'buy', amount: '1000000000', owner, slippageBps: 1 }); await w.trade(coin, thief, 'buy', 20_000_000_000n);
  const late = await refused(() => w.chain.submit(p.txId, sign(p.transaction, buyer)), 409, /slippage/); assert.equal(late.code, 6002);
  await refused(() => w.chain.prepareTrade({ coin: coin.id, side: 'sell', amount: '1', owner: thief.publicKey.toBase58() }), 400, /too small/);
  await refused(() => w.chain.quote({ coin: coin.id, side: 'sell', amount: '999999999999999' }), 409, /does not hold that much/);
  await refused(() => w.chain.prepareTrade({ coin: coin.id, side: 'sell', amount: '999999999999999', owner }), 402, /less than it wants to sell/);
  await refused(() => w.chain.prepareTrade({ coin: coin.id, side: 'buy', amount: '60000000000', owner }), 402, /not enough for this buy/);
  for (const bad of [{ amount: '0' }, { amount: '1.5' }, { amount: '-1' }, { side: 'swap' }, { slippageBps: 0 }, { slippageBps: 9000 }, { owner: 'nobody' }, { coin: 'nothing-here' }]) await refused(() => w.chain.prepareTrade({ coin: coin.id, side: 'buy', amount: '1000000000', owner, ...bad }), bad.coin ? 404 : 400);
});

test('what Lean has not checked never reaches the chain', opts, async () => {
  const w = await world(); const waiting = () => w.chain._pending.size;
  const two = await refused(() => w.prepare({ shares: [{ weight: 8000 }, { weight: 2000 }] }), 422, /not stated well/); assert.match(two.check.problems.join(' '), /pays one wallet/); assert.equal(two.check.plan, undefined);
  assert.match((await refused(() => w.prepare({ guard: 200 }), 422)).check.problems.join(' '), /Guard is a model/);
  assert.deepEqual((await refused(() => w.prepare({ tax: 123 }), 422)).check.conditions.filter(c => !c.ok).map(c => c.id), ['tax']);
  await refused(() => w.prepare({ name: 'a -/ axiom cheat : False /- b' }), 422); await refused(() => w.prepare({ ticker: 'lower case' }), 422);
  await refused(() => w.prepare({ image: 'f'.repeat(64) + '.png' }), 400, /needs a picture/); await refused(() => w.prepare({ creator: 'nobody' }), 400, /connect the wallet/);
  await refused(() => w.prepare({ creator: S.deriveDbcPoolAuthority().toBase58() }), 400, /connect the wallet/); /* a program's own account is an address and is not a wallet */ await refused(() => w.prepare({ links: { website: 'javascript:alert(1)' } }), 400, /https/);
  assert.equal(waiting(), 0, 'nothing was built for any of them');
  /* a server whose kernel program is missing answers with the mirror, and the chain path refuses the mirror */
  const mirror = await world({ checkFn: async spec => ({ ...M.check(spec, menu), backend: 'mirror' }) }); await refused(() => mirror.prepare(), 503, /Lean kernel is not running/); assert.equal(mirror.chain._pending.size, 0);
  /* a wallet that cannot pay is told so before it is asked to sign */
  const poor = Keypair.generate(); w.B.fund(poor.publicKey, 0.01); await refused(() => w.prepare({}, poor), 402, /holds 0\.0100 SOL, and a launch needs about/);
  /* the request cannot state the creator's side, the curve or the raise fee: the server does */
  const sneaky = await w.prepare({ creatorSide: 10000, creator_side: 10000, openCap: 1, gradCap: 2, raiseFee: 50, chain: false }); assert.deepEqual([sneaky.check.launch.creatorSide, sneaky.check.launch.openCap, sneaky.check.launch.gradCap, sneaky.check.launch.raiseFee, sneaky.check.chain], [8000, 50_000_000_000, 450_000_000_000, 0, true]);
});

test('a launch whose answer was lost is found on chain again, also after a restart', opts, async () => {
  const w = await world(); const prep = await w.prepare(); assert.deepEqual(w.chain.launchStatus(prep.launchId), { status: 'waiting', signature: null, mint: prep.mint, pool: prep.pool });
  /* it lands, and the server never hears: the bytes the server would send (the wallet's signature, then the address keys') reach the chain and the answer does not come back */
  const whole = (pr, chain) => Buffer.from(sign(pr.transaction, w.creator, ...chain._pending.get(pr.launchId).signers), 'base64');
  const signed = whole(prep, w.chain); const signature = await w.B.connection.sendRawTransaction(signed, { skipPreflight: true });
  w.chain._pending.get(prep.launchId).signature = signature; assert.equal(w.chain.launchStatus(prep.launchId).status, 'sent'); assert.equal(w.store.list().total, 0);
  await w.chain.reconcile(); const s = w.chain.launchStatus(prep.launchId); assert.equal(s.status, 'listed'); assert.equal(s.coin.chain.mint, prep.mint); assert.equal(s.coin.chain.verified, true); assert.equal(w.store.list().total, 1);
  /* the same across a restart: what was waiting is written down, without the address keys */
  const prep2 = await w.prepare({ ticker: 'AGAIN' }); const file = JSON.parse(fs.readFileSync(path.join(w.dir, 'pending.json'), 'utf8')); assert.equal(file.launches.length, 1); assert.equal(JSON.stringify(file).includes('secretKey'), false); assert.equal(file.launches[0].signers, undefined);
  const sig2 = await w.B.connection.sendRawTransaction(whole(prep2, w.chain), { skipPreflight: true }); w.chain._pending.get(prep2.launchId).signature = sig2; w.chain.stop();
  fs.writeFileSync(path.join(w.dir, 'pending.json'), JSON.stringify({ version: 1, launches: [{ ...file.launches[0], signature: sig2 }] }));
  const store = openStore({ dir: w.dir }); const next = await createChain({ env: w.env, menu, dataDir: w.dir, store, check, connection: w.B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: () => {} });
  assert.equal(store.list().total, 1); await next.start(); next.stop(); assert.equal(store.list().total, 2); assert.equal(store.find(prep2.mint).ticker, 'AGAIN'); assert.equal(next.launchStatus(prep2.launchId).status, 'listed');
  assert.deepEqual(next.configs().map(c => c.config), [prep.config], 'and the config it made is known again');
  /* a launch that was built before a restart and not sent has to be built again: the keys of its new accounts lived in memory only.
     It is refused in words, nothing reaches the chain, and building it again works */
  const third = () => next.prepareLaunch({ name: 'Third', ticker: 'THIRD', tax: 100, shield: 0, guard: 0, shares: [1], amount: 1e9 }, w.bodyOf({ name: 'Third', ticker: 'THIRD' }));
  const prep3 = await third(); const kept = sign(prep3.transaction, w.creator); const count = w.B.order.length;
  const later = await createChain({ env: w.env, menu, dataDir: w.dir, store, check, connection: w.B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: () => {} });
  assert.equal(later.launchStatus(prep3.launchId).status, 'waiting'); await refused(() => later.submit(prep3.launchId, kept), 409, /has to be prepared again: the server restarted/);
  assert.equal(w.B.order.length, count, 'nothing was sent'); assert.equal(store.find(prep3.mint), null);
  const again = await later.prepareLaunch({ name: 'Third', ticker: 'THIRD', tax: 100, shield: 0, guard: 0, shares: [1], amount: 1e9 }, w.bodyOf({ name: 'Third', ticker: 'THIRD' }));
  const res = await later.submit(again.launchId, sign(again.transaction, w.creator)); assert.equal(res.coin.ticker, 'THIRD'); assert.equal(res.coin.chain.verified, true); assert.notEqual(again.mint, prep3.mint);
});

test('every raise fee and curve THUS can be set to makes a config the pool program accepts, and reads back as the plan', opts, async () => {
  const w = await world(); const client = w.chain.client; let made = 0;
  for (const raiseFee of [0, 1, 10, 33, 50]) for (const [openCap, gradCap] of [[50e9, 450e9], [33_333_333_333, 333_333_333_337], [1e9, 85e9]]) for (const [tax, shield] of [[25, 0], [100, 20], [1000, 30]]) {
    const r = await check({ name: 'Night Heron', ticker: 'HERON', tax, shield, guard: 0, shares: [1], creatorSide: 7000, openCap, gradCap, raiseFee, chain: true, amount: 1 }, { menu }); assert.equal(r.ok, true);
    const { params } = configParams(r.plan); const configKp = Keypair.generate();
    const tx = await client.partner.createConfig2({ payer: w.creator.publicKey, config: configKp.publicKey, feeClaimer: w.fee.publicKey, leftoverReceiver: w.fee.publicKey, quoteMint: NATIVE_MINT, ...params, transferFeeParameters: null });
    await w.B.send(tx, [w.creator, configKp]); made++; w.B.nextSlot(1);
    const rows = compareConfig(await client.state.getPoolConfig(configKp.publicKey), r.plan, { feeWallet: w.fee.publicKey.toBase58() }); assert.deepEqual(rows.filter(x => !x.ok), [], `raise ${raiseFee}, caps ${openCap}/${gradCap}, tax ${tax}`);
    /* and a config that is NOT the plan's is seen as such, row by row */
    if (made === 1) { const other = (await check({ name: 'Night Heron', ticker: 'HERON', tax: 200, shield: 0, guard: 0, shares: [1], creatorSide: 8000, openCap: 40e9, gradCap: 400e9, chain: true, amount: 1 }, { menu })).plan; const bad = compareConfig(await client.state.getPoolConfig(configKp.publicKey), other, { feeWallet: w.creator.publicKey.toBase58() }).filter(x => !x.ok).map(x => x.id);
      for (const id of ['reduction', 'creator-side', 'fee-wallet', 'leftover', 'graduated-fee', 'creator-locked', 'platform-locked', 'opens-at', 'graduates-at', 'curve']) assert.ok(bad.includes(id), `${id} should differ`); }
  }
  assert.equal(made, 45);
  /* a plan the SDK would write differently is refused before anything is built */
  const plan = (await check({ name: 'Night Heron', ticker: 'HERON', tax: 100, shield: 20, guard: 0, shares: [1], creatorSide: 8000, chain: true, amount: 1 }, { menu })).plan;
  assert.throws(() => configParams({ ...plan, reduction: plan.reduction + 1 }), /another fee schedule/); assert.throws(() => configParams({ ...plan, firstSwapAtMinFee: true }), /first-swap exception/); assert.throws(() => configParams({ ...plan, platformLockedLp: 10 }), /lock all/);
});

test('a pool that is not what the plan says is listed as such, and its config is not used again', opts, async () => {
  const w = await world(); const prep = await w.prepare();
  /* the plan the launch is remembered with is changed behind the server's back: what lands is then NOT what that plan says */
  const p = w.chain._pending.get(prep.launchId); p.data.check = { ...p.data.check, plan: { ...p.data.check.plan, creatorFeePct: 90, creatorLockedLp: 90, platformLockedLp: 10 } };
  const res = await w.chain.submit(prep.launchId, sign(prep.transaction, w.creator)); assert.equal(res.coin.chain.verified, false);
  assert.deepEqual(res.coin.chain.rows.filter(r => !r.ok).map(r => r.id).sort(), ['creator-locked', 'creator-side', 'platform-locked']); assert.equal(w.store.list().coins[0].verified, false);
  assert.deepEqual(w.chain.configs(), []); assert.match(w.logs.join('\n'), /NOT what the plan says/);
  const next = await w.prepare({ ticker: 'NEXT' }); assert.equal(next.newConfig, true, 'the config of a pool that did not verify is never handed to another launch');
});

test('a reading of the clock from just before a pool existed still quotes it: at its first moment, never before it', opts, async () => {
  const w = await world(); const first = (await w.launch({ ticker: 'FIRST' })).coin; const buyer = w.wallet(50);
  /* an engine that keeps its reading of the clock: what a server's few hundred milliseconds look like when a pool is created inside them */
  const stale = await createChain({ env: w.env, menu, dataDir: w.dir, store: w.store, check, connection: w.B.connection, pollMs: 1, clockMs: 3_600_000, stateMs: 0, log: () => {} });
  const seen = await stale.state(first.id); w.B.nextSlot(40);
  const plain = (await w.launch({ ticker: 'PLAIN', tax: 100 })).coin; const shielded = (await w.launch({ ticker: 'SHLD', tax: 100, shield: 10 })).coin;
  assert.ok(plain.chain.activationPoint > seen.slot && shielded.chain.activationPoint > seen.time, 'both pools are younger than the reading');
  for (const coin of [plain, shielded]) {
    const s = await stale.state(coin.id); assert.deepEqual([s.slot, s.time], [seen.slot, seen.time], 'the engine still holds the old reading');
    assert.deepEqual([s.fee.numerator, s.fee.period, s.fee.settled], [880_000_000, 0, false]); assert.ok(s.fee.nextIn > 0 && s.fee.nextIn <= coin.plan.frequency && s.fee.endsIn === coin.plan.periods * coin.plan.frequency);
    const q = await stale.quote({ coin: coin.id, side: 'buy', amount: '1000000007' }); assert.equal(q.numerator, 880_000_000); assert.equal(q.fee.total, '880000007'); assert.ok(BigInt(q.out) > 0n);
    /* and the buy it prepares lands in the creation block and pays what it was quoted */
    const p = await stale.prepareTrade({ coin: coin.id, side: 'buy', amount: '1000000007', owner: buyer.publicKey.toBase58() }); const d = await w.delta(coin, () => stale.submit(p.txId, sign(p.transaction, buyer)));
    assert.equal(d.trading + d.protocol, 880_000_007n, `${coin.ticker} charged 88% in its creation block`);
  }
  /* the same once a coin has graduated: the reading is older than the graduated pool as well */
  const whale = w.wallet(2000); w.B.nextSlot(2); await w.trade(plain, whale, 'buy', 900_000_000_000n); w.B.nextSlot(2);
  const g = await w.chain.prepareGraduate({ coin: plain.id, owner: whale.publicKey.toBase58() }); await w.chain.submit(g.txId, sign(g.transaction, whale));
  const s = await stale.state(plain.id); assert.equal(s.phase, 'graduated'); assert.equal(s.time, seen.time);
  const q = await stale.quote({ coin: plain.id, side: 'buy', amount: '1000000000' }); assert.equal(q.phase, 'graduated'); assert.equal(q.fee.total, '10000000'); assert.ok(BigInt(q.out) > 0n);
  const back = await stale.quote({ coin: plain.id, side: 'sell', amount: '1000000000000' }); assert.ok(BigInt(back.out) > 0n);
  stale.stop();
});

test('the largest launch THUS can build still fits a packet: the longest name, ticker and site address, with a new config', opts, async () => {
  const url = `https://${'a'.repeat(52)}.xyz`; assert.equal(url.length, 64, 'the longest site address the settings take');
  const w = await world({ env: { THUS_PUBLIC_URL: url, THUS_RAISE_FEE_PCT: '50' } });
  for (const over of [{ name: 'N'.repeat(32), ticker: 'T'.repeat(10), shield: 30, tax: 1000 }, { name: '\u{1F525}'.repeat(8), ticker: 'FIRE123456', shield: 20, tax: 25 }]) {
    assert.equal(Buffer.byteLength(over.name), 32); const prep = await w.prepare(over); assert.equal(prep.newConfig, true);
    const bytes = Buffer.from(prep.transaction, 'base64').length; assert.ok(bytes <= PACKET && bytes > 1100, `${bytes} bytes of ${PACKET}`);
    const res = await w.chain.submit(prep.launchId, sign(prep.transaction, w.creator)); assert.equal(res.coin.chain.verified, true); assert.equal(res.coin.name, over.name); assert.equal(res.coin.chain.uri.length, 119); w.B.nextSlot(1);
  }
});

test('the wallet signs first: what it is handed carries no signature, and what it returns may carry instructions of its own', opts, async () => {
  const w = await world(); const prep = await w.prepare({ ticker: 'GUARD' }); const bytesOf = b64 => Buffer.from(b64, 'base64');
  const handed = readTransaction(bytesOf(prep.transaction)); assert.deepEqual(handed.signers.slice(0, 1), [w.creator.publicKey.toBase58()]); assert.equal(handed.signers.length, 3, 'the creator, the new coin and the new config');
  assert.ok(handed.signatures.every(sig => sig.every(x => x === 0)), 'nobody has signed what the wallet is handed');
  /* a wallet that puts an instruction of its own in before it signs, as wallets do with their guard instructions: the message is not the one it was handed any more */
  const mine = Transaction.from(bytesOf(prep.transaction)); mine.add(ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 })); mine.partialSign(w.creator);
  const changed = mine.serialize({ requireAllSignatures: false }).toString('base64'); const read = readTransaction(bytesOf(changed)); assert.notEqual(read.message.toString('hex'), handed.message.toString('hex')); assert.equal(read.instructions.length, handed.instructions.length + 1);
  const res = await w.chain.submit(prep.launchId, changed); assert.equal(res.coin.ticker, 'GUARD'); assert.equal(res.coin.chain.verified, true);
  assert.equal(res.signature, read.signature, "what landed is the message the wallet signed, with the new accounts' signatures beside the wallet's"); assert.ok(w.B.history.get(res.signature));
  /* the same for a trade, which only the wallet signs */
  w.B.nextSlot(1); const buyer = w.wallet(5); const p = await w.chain.prepareTrade({ coin: res.coin.id, side: 'buy', amount: '1000000000', owner: buyer.publicKey.toBase58() });
  const trade = Transaction.from(bytesOf(p.transaction)); trade.add(ComputeBudgetProgram.requestHeapFrame({ bytes: 64 * 1024 })); trade.sign(buyer); const sent = await w.chain.submit(p.txId, trade.serialize().toString('base64')); assert.equal(sent.kind, 'trade');
  /* a wallet with a priority fee setting of its own puts its price in place of the built one: still the built launch, and it lands */
  const prep3 = await w.prepare({ ticker: 'PRICE' }); const own = Transaction.from(bytesOf(prep3.transaction)); const at = own.instructions.findIndex(ix => ix.programId.equals(ComputeBudgetProgram.programId) && ix.data[0] === 3); assert.ok(at >= 0, 'the built launch carries a price');
  own.instructions[at] = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 250_000 }); own.signatures = []; own.partialSign(w.creator);
  const priced = await w.chain.submit(prep3.launchId, own.serialize({ requireAllSignatures: false }).toString('base64')); assert.equal(priced.coin.ticker, 'PRICE'); assert.equal(priced.coin.chain.verified, true);
  /* a returned launch in which the new coin is no longer asked to sign is not the one that was built, and is refused in words */
  const prep2 = await w.prepare({ ticker: 'LOOSE' }); const loose = Transaction.from(bytesOf(prep2.transaction)); for (const ix of loose.instructions) for (const k of ix.keys) if (k.pubkey.toBase58() === prep2.mint) k.isSigner = false;
  loose.signatures = []; loose.partialSign(w.creator); assert.equal(readTransaction(loose.serialize({ requireAllSignatures: false })).signers.includes(prep2.mint), false); const count = w.B.order.length; await refused(() => w.chain.submit(prep2.launchId, loose.serialize({ requireAllSignatures: false }).toString('base64')), 400, /an account that has to sign it is not asked to/); assert.equal(w.B.order.length, count);
  /* and the launch as it was handed over, signed by the wallet alone, goes through */
  const plain = await w.chain.submit(prep2.launchId, sign(prep2.transaction, w.creator)); assert.equal(plain.coin.ticker, 'LOOSE');
});

test('a pool config made beforehand: a launch with those numbers then creates the coin and its pool and nothing else', opts, async () => {
  const w = await world(); const payer = w.wallet(1); const owner = payer.publicKey.toBase58(); const bytesOf = b64 => Buffer.from(b64, 'base64');
  await refused(() => w.chain.prepareConfig({ tax: 123, shield: 0, owner }), 422, /no coin can be launched with these numbers/);
  await refused(() => w.chain.prepareConfig({ tax: 100, shield: 0, owner: 'nobody' }), 400, /name the wallet that pays/);
  await refused(() => w.chain.prepareConfig({ tax: 100, shield: 0, owner: Keypair.generate().publicKey.toBase58() }), 402, /a config needs about 0\.01 SOL/);
  const p = await w.chain.prepareConfig({ tax: 100, shield: 20, owner }); assert.deepEqual([p.tax, p.shield], [100, 20]); assert.ok(p.cost.rent > 7_000_000 && p.cost.rent < 10_000_000, `rent ${p.cost.rent}`);
  const handed = readTransaction(bytesOf(p.transaction)); assert.deepEqual(handed.signers, [owner, p.config]); assert.ok(handed.signatures.every(sig => sig.every(x => x === 0)));
  assert.deepEqual([...new Set(handed.instructions.map(ix => ix.p))].sort(), ['ComputeBudget111111111111111111111111111111', S.DYNAMIC_BONDING_CURVE_PROGRAM_ID.toBase58()].sort(), 'one instruction of the curve program and the compute budget');
  const before = w.B.lamports(owner); const made = await w.chain.submit(p.txId, sign(p.transaction, payer)); assert.equal(made.kind, 'config'); assert.equal(made.verified, true); assert.equal(made.config, p.config);
  const paid = before - w.B.lamports(owner); assert.ok(paid >= p.cost.rent && paid <= p.cost.total, `paid ${paid}, said ${JSON.stringify(p.cost)}`);
  assert.deepEqual(w.chain.configs().map(c => [c.config, c.tax, c.shield, c.creatorSide]), [[p.config, 100, 20, 8000]]);
  assert.deepEqual(await w.chain.prepareConfig({ tax: 100, shield: 20, owner }), { done: true, config: p.config, tax: 100, shield: 20 });
  /* a launch with those numbers: no config in it, two signers, well under a packet with the longest name, and the same cost as any later launch */
  const prep = await w.prepare({ tax: 100, shield: 20, name: 'N'.repeat(32), ticker: 'T'.repeat(10) }); assert.equal(prep.newConfig, false); assert.equal(prep.config, p.config);
  const tx = readTransaction(bytesOf(prep.transaction)); assert.equal(tx.signers.length, 2); assert.ok(bytesOf(prep.transaction).length < 900, `${bytesOf(prep.transaction).length} bytes`); assert.ok(prep.cost.rent < 26_000_000);
  const res = await w.chain.submit(prep.launchId, sign(prep.transaction, w.creator)); assert.equal(res.coin.chain.verified, true); assert.equal(res.coin.chain.config, p.config); assert.equal(res.coin.chain.newConfig, false);
  /* other numbers still bring their own config along */
  assert.equal((await w.prepare({ tax: 200, shield: 0, ticker: 'OTHER' })).newConfig, true);
  /* a config whose answer was lost is taken in when the chain is asked again */
  const whole = (pr, chain) => bytesOf(sign(pr.transaction, payer, ...chain._pending.get(pr.txId).signers));
  const p2 = await w.chain.prepareConfig({ tax: 300, shield: 0, owner }); w.chain._pending.get(p2.txId).signature = await w.B.connection.sendRawTransaction(whole(p2, w.chain), { skipPreflight: true });
  assert.equal(w.chain.configs().length, 1); await w.chain.reconcile(); assert.deepEqual(w.chain.configs().map(c => c.config), [p.config, p2.config]); assert.equal((await w.chain.prepareConfig({ tax: 300, shield: 0, owner })).done, true);
  /* and across a restart: what waits is written down without the key of the new account */
  const p3 = await w.chain.prepareConfig({ tax: 400, shield: 10, owner }); const file = JSON.parse(fs.readFileSync(path.join(w.dir, 'pending.json'), 'utf8')); const row = file.launches.find(l => l.id === p3.txId);
  assert.equal(row.kind, 'config'); assert.equal(row.signers, undefined); assert.equal(JSON.stringify(file).includes('secretKey'), false);
  const sig3 = await w.B.connection.sendRawTransaction(whole(p3, w.chain), { skipPreflight: true }); w.chain.stop();
  fs.writeFileSync(path.join(w.dir, 'pending.json'), JSON.stringify({ version: 1, launches: [{ ...row, signature: sig3 }] }));
  const next = await createChain({ env: w.env, menu, dataDir: w.dir, store: openStore({ dir: w.dir }), check, connection: w.B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: () => {} });
  assert.equal(next.configs().length, 2); await next.start(); next.stop(); assert.deepEqual(next.configs().map(c => [c.config, c.tax, c.shield]), [[p.config, 100, 20], [p2.config, 300, 0], [p3.config, 400, 10]]);
});

test('a config made through another server is taken in when it is exactly what this server\'s numbers give, and only then', opts, async () => {
  const a = await world(); const payer = a.wallet(1); const owner = payer.publicKey.toBase58();
  const make = async (tax, shield) => { const p = await a.chain.prepareConfig({ tax, shield, owner }); const made = await a.chain.submit(p.txId, sign(p.transaction, payer)); assert.equal(made.verified, true); return p.config; };
  const c1 = await make(100, 0), c2 = await make(200, 20);
  /* a second server: the same chain, the same fee wallet and numbers, and a data folder of its own that knows nothing */
  const b = await world({ B: a.B, fee: a.fee }); assert.deepEqual(b.chain.configs(), []); const sent = a.B.order.length;
  await refused(() => b.chain.adoptConfig({ config: 'nonsense', tax: 100, shield: 0 }), 400, /name the config/);
  await refused(() => b.chain.adoptConfig({ config: c1, tax: 123, shield: 0 }), 422, /no coin can be launched/);
  await refused(() => b.chain.adoptConfig({ config: a.creator.publicKey.toBase58(), tax: 100, shield: 0 }), 404, /no pool config of Meteora's curve program is at/);
  /* the right config under the wrong numbers is not taken in, and the rows that differ are named */
  const wrong = await b.chain.adoptConfig({ config: c1, tax: 200, shield: 20 }).then(() => null, e => e); assert.equal(wrong.statusCode, 409);
  assert.match(wrong.message, /is not what this server's numbers give for a tax of 2% with a 20 minute Shield: \d+ of its rows differ/); assert.ok(wrong.rows.length >= 2 && wrong.rows.every(r => r.want !== r.got && r.words)); assert.deepEqual(b.chain.configs(), []);
  assert.deepEqual(await b.chain.adoptConfig({ config: c1, tax: 100, shield: 0 }), { adopted: true, config: c1, tax: 100, shield: 0 });
  assert.deepEqual(await b.chain.adoptConfig({ config: c1, tax: 100, shield: 0 }), { done: true, config: c1, tax: 100, shield: 0, same: true });
  assert.deepEqual(b.chain.configs().map(c => [c.config, c.tax, c.shield, c.adopted, c.creatorSide]), [[c1, 100, 0, true, 8000]]); assert.equal(a.B.order.length, sent, 'taking a config in sends nothing');
  /* its launches use it: the coin and its pool, and nothing else */
  const prep = await b.prepare({ tax: 100, shield: 0, ticker: 'TAKEN' }); assert.equal(prep.newConfig, false); assert.equal(prep.config, c1);
  const res = await b.chain.submit(prep.launchId, sign(prep.transaction, b.creator)); assert.equal(res.coin.chain.verified, true); assert.equal(res.coin.chain.config, c1);
  /* and the list is there again after that server restarts */
  b.chain.stop(); const again = await createChain({ env: b.env, menu, dataDir: b.dir, store: openStore({ dir: b.dir }), check, connection: a.B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: () => {} });
  assert.deepEqual(again.configs().map(c => c.config), [c1]); assert.equal((await again.prepareConfig({ tax: 100, shield: 0, owner })).done, true);
  /* a server with another raise fee, and one with another fee wallet, do not take the same config: each says which rows differ */
  const other = await world({ B: a.B, fee: a.fee, env: { THUS_RAISE_FEE_PCT: '10' } }); const e1 = await other.chain.adoptConfig({ config: c2, tax: 200, shield: 20 }).then(() => null, e => e);
  assert.equal(e1.statusCode, 409); assert.ok(e1.rows.length >= 1, JSON.stringify(e1.rows)); assert.deepEqual(other.chain.configs(), []);
  const stranger = await world({ B: a.B }); const e2 = await stranger.chain.adoptConfig({ config: c2, tax: 200, shield: 20 }).then(() => null, e => e);
  assert.equal(e2.statusCode, 409); assert.ok(e2.rows.some(r => r.want === stranger.fee.publicKey.toBase58() && r.got === a.fee.publicKey.toBase58()), `the fee wallet is one of the rows: ${JSON.stringify(e2.rows)}`);
  /* the server that made them takes its own in as "there already" */
  assert.deepEqual(await a.chain.adoptConfig({ config: c2, tax: 200, shield: 20 }), { done: true, config: c2, tax: 200, shield: 20, same: true });
});

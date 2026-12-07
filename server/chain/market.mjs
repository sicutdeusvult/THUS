// A coin on chain, read and traded: its state, a quote, a trade, a claim, its graduation.
//
// Everything here reads Meteora's programs through Meteora's SDKs and builds transactions for a wallet to sign (engine.mjs `hand`).
// On the curve a trade pays the fee the coin's schedule holds at that moment (88% in the creation block, then down to the tax), and the
// pool divides it by its own rule: a fifth to Meteora, the rest between the creator and the platform by the creator's side. After
// graduation the trade is on a DAMM v2 pool whose fee is the coin's tax and whose liquidity is locked for good, the creator and the
// platform each holding their part of it.
import BN from 'bn.js';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { NATIVE_MINT, TOKEN_PROGRAM_ID, createCloseAccountInstruction, getAssociatedTokenAddressSync, unpackMint } from '@solana/spl-token';
import * as S from '@meteora-ag/dynamic-bonding-curve-sdk';
import { getUnClaimLpFee } from '@meteora-ag/cp-amm-sdk';
import { compareConfig, compareMint, dammConfigOf, LAMPORTS } from './params.mjs';
import { periodAt, scheduleAt, raiseFee as raiseFeeOf } from '../../src/lib/mirror.mjs';
import { isWallet } from '../store.mjs';

const U64_MAX = new BN('18446744073709551615');
const big = v => BigInt(v?.toString?.() ?? v ?? 0);
const b58 = v => (v && typeof v.toBase58 === 'function' ? v.toBase58() : String(v || ''));
const PARTNER_WITHDREW = 4; /* the bit the pool sets in migrationFeeWithdrawStatus once the platform has taken its part of a raise */

export function openMarket({ conn, client, cp, cfg, store, hand, fail, log, clockMs = 400, stateMs = 2500 }) {
  const states = new Map(); const configs = new Map(); const clock = { at: 0, slot: 0, time: 0 };
  const coinOf = key => { const c = store.find(String(key || '')); if (!c || !c.chain) throw fail('no such coin on chain', 404); return c; };
  const wallet = (v, what = 'the wallet') => { const s = String(v || '').trim(); if (!isWallet(s)) throw fail(`${what} is not a Solana address`); return s; };
  const amountOf = v => { const s = String(v ?? '').trim(); if (!/^\d{1,19}$/.test(s) || /^0+$/.test(s)) throw fail('the amount must be a whole number of raw units, more than zero'); return BigInt(s); };
  const slippageOf = v => { const n = v === undefined || v === '' || v === null ? 300 : Number(v); if (!Number.isInteger(n) || n < 1 || n > 5000) throw fail('slippage is 1 to 5000 basis points'); return n; };

  /** The cluster's slot and clock, kept for a block's time. */
  async function now() {
    if (clock.at && Date.now() - clock.at < clockMs) return clock;
    const slot = await conn.getSlot('confirmed'); const time = (await conn.getBlockTime(slot).catch(() => null)) ?? Math.floor(Date.now() / 1000);
    clock.at = Date.now(); clock.slot = slot; clock.time = time; return clock;
  }
  async function configOf(address) { const hit = configs.get(address); if (hit && Date.now() - hit.at < 600_000) return hit.v; const v = await client.state.getPoolConfig(new PublicKey(address)); if (!v) throw fail('the pool config cannot be read', 502); configs.set(address, { at: Date.now(), v }); return v; }
  const dammOf = (coin, config) => S.deriveDammV2PoolAddress(dammConfigOf(config.migrationFeeOption), new PublicKey(coin.chain.mint), NATIVE_MINT);
  /** The whole supply at a pool's price, in lamports: price = (√P / 2^64)², in lamports a raw unit. */
  const capOf = (sqrtPrice, supplyRaw) => (sqrtPrice * sqrtPrice * BigInt(supplyRaw)) >> 128n;

  /** Read a coin's pool. `fresh` skips the few seconds a reading is kept. */
  async function read(coin, { fresh = false } = {}) {
    const hit = states.get(coin.chain.pool); if (!fresh && hit && Date.now() - hit.at < stateMs) return hit.v;
    const [vp, config, t] = await Promise.all([client.state.getPool(new PublicKey(coin.chain.pool)), configOf(coin.chain.config), now()]);
    if (!vp) throw fail('the pool cannot be read', 502);
    const ps = vp.poolState; const migrated = Number(ps.isMigrated) !== 0; const reserve = big(ps.quoteReserve), threshold = big(config.migrationQuoteThreshold);
    const complete = Number(ps.migrationProgress) >= 1 || reserve >= threshold; const phase = migrated ? 'graduated' : complete ? 'complete' : 'curve';
    let damm = null; if (migrated) { const address = dammOf(coin, config); const st = await cp.fetchPoolState(address); damm = { address, st }; }
    const v = { vp, ps, config, t, phase, reserve, threshold, damm }; states.set(coin.chain.pool, { at: Date.now(), v });
    if (migrated && !coin.chain.graduatedAt) graduated(coin.id, null).catch(e => log(`[thus] graduation of ${coin.ticker} is not recorded yet: ${String(e?.message || e).slice(0, 120)}`));
    return v;
  }
  const forget = pool => { if (pool) states.delete(pool); };

  /** The fee a coin's schedule holds right now, by Lean's own plan: the period the cluster's clock is in, and the numerator of that period. */
  function feeNow(coin, t) {
    /* A reading of the clock taken just before the pool existed counts as the pool's first moment, never as a time before it. */
    const plan = coin.plan; const point = Math.max(coin.chain.activationPoint, plan.slotClock ? t.slot : t.time); const period = periodAt(plan, coin.chain.activationPoint, point); const numerator = scheduleAt(plan, period); const settled = period >= plan.periods;
    const left = settled ? 0 : coin.chain.activationPoint + (period + 1) * plan.frequency - point;
    return { numerator, period, periods: plan.periods, settled, unit: plan.slotClock ? 'blocks' : 'seconds', nextIn: Math.max(0, left), endsIn: settled ? 0 : Math.max(0, coin.chain.activationPoint + plan.periods * plan.frequency - point) };
  }

  /** What the page shows of a coin right now. Amounts are whole lamports and raw units, as text. */
  async function state(key, opts) {
    const coin = coinOf(key); const r = await read(coin, opts); const { ps, phase, reserve, threshold, damm, t } = r;
    const sqrt = big(damm ? damm.st.sqrtPrice : ps.sqrtPrice); const cap = capOf(sqrt, coin.plan.supplyRaw);
    const fee = phase === 'graduated' ? { numerator: coin.plan.graduatedFee * 100000, period: coin.plan.periods, periods: coin.plan.periods, settled: true, unit: coin.plan.slotClock ? 'blocks' : 'seconds', nextIn: 0, endsIn: 0 } : feeNow(coin, t);
    return {
      id: coin.id, phase, slot: t.slot, time: t.time, reserve: reserve.toString(), threshold: threshold.toString(), progress: threshold > 0n ? Math.min(1, Number(reserve * 10000n / threshold) / 10000) : 0,
      marketCap: cap.toString(), price: Number(cap) / coin.plan.supplyRaw * 1e6 / LAMPORTS, fee,
      fees: { creator: big(ps.creatorQuoteFee).toString(), platform: big(ps.partnerQuoteFee).toString(), trading: big(ps.metrics.totalTradingQuoteFee).toString(), protocol: big(ps.metrics.totalProtocolQuoteFee).toString() },
      pool: phase === 'graduated' ? b58(damm.address) : coin.chain.pool, graduatedAt: coin.chain.graduatedAt || null,
    };
  }

  /** Where each listed coin is on its curve, read a hundred pools a call and kept ten seconds: { id: { phase, progress } }.
   *  `wait` is how long the caller will wait for a fresh reading, in milliseconds. The list of coins waits a moment and then shows the
   *  last reading (or none): a chain that is slow or out of reach must not keep the list from showing. Without `wait` the reading is
   *  awaited and a failure is the caller's to hear of (the fee wallet's page: its numbers have to be the chain's). */
  let overview = { at: 0, v: {} }; let reading = null;
  const readAll = () => (reading ||= (async () => {
    const coins = store.all().filter(c => c.chain).slice(0, 600); const out = {};
    for (let i = 0; i < coins.length; i += 100) {
      const part = coins.slice(i, i + 100); const pools = await client.state.program.account.virtualPool.fetchMultiple(part.map(c => new PublicKey(c.chain.pool)));
      part.forEach((c, k) => { const ps = pools[k]?.poolState; if (!ps) return; try { const threshold = BigInt(c.chain.threshold || '0'); const reserve = big(ps.quoteReserve); const migrated = Number(ps.isMigrated) !== 0;
        out[c.id] = { phase: migrated ? 'graduated' : Number(ps.migrationProgress) >= 1 ? 'complete' : 'curve', progress: threshold > 0n ? Math.min(1, Number(reserve * 10000n / threshold) / 10000) : 0, platform: big(ps.partnerQuoteFee).toString(), creator: big(ps.creatorQuoteFee).toString(),
          raise: migrated && c.plan.raiseFee > 0 && (Number(ps.migrationFeeWithdrawStatus) & PARTNER_WITHDREW) === 0 ? String(raiseFeeOf(Number(threshold), c.plan.raiseFee)) : '0' }; } catch { /* not a pool this SDK reads: left out */ } });
    }
    overview = { at: Date.now(), v: out }; return out;
  })().finally(() => { reading = null; }));
  async function progress({ wait = null } = {}) {
    if (Date.now() - overview.at < 10_000) return overview.v;
    const fresh = readAll(); if (wait === null) return fresh;
    const last = overview.v; return Promise.race([fresh.catch(() => last), new Promise(resolve => { const t = setTimeout(() => resolve(last), wait); t.unref?.(); })]);
  }

  /* ------------------------------------------------------------ quotes and trades */
  const insufficient = e => /insufficient liquidity|liquidity in bonding curve is insufficient|not enough liquidity/i.test(String(e?.message || e));
  async function quoteOf(coin, { side, amount, slippageBps }, opts) {
    const r = await read(coin, opts); const sell = side === 'sell'; const amountIn = new BN(amount.toString());
    if (r.phase === 'complete') throw fail('the curve is complete: this coin is graduating, and trading goes on in its pool once it has', 409);
    if (r.phase === 'graduated') {
      /* a pool opens at the second it was made, by the cluster's clock: a quote asked in that very moment, with a clock read a moment earlier, finds it not open yet */
      const st = r.damm.st; const opened = Number(st.activationPoint?.toString?.() ?? 0); const bySlot = Number(st.activationType) === 0; /* the clock here is never taken to be before the pool's own first moment */
      let q; try { q = cp.getQuote({ inAmount: amountIn, inputTokenMint: sell ? new PublicKey(coin.chain.mint) : NATIVE_MINT, slippage: slippageBps / 100, poolState: st, currentTime: bySlot ? r.t.time : Math.max(r.t.time, opened), currentSlot: bySlot ? Math.max(r.t.slot, opened) : r.t.slot, tokenADecimal: 6, tokenBDecimal: 9 }); }
      catch (e) { const text = String(e?.message || e); throw fail(/disabled/i.test(text) ? 'the graduated pool is just opening: try again in a moment' : /liquidity|amount/i.test(text) ? 'the pool does not hold that much' : `no quote: ${text.slice(0, 140)}`, 409); }
      const fee = big(q.totalFee); if (big(q.swapOutAmount) <= 0n) throw fail('that amount is too small to trade');
      return { r, q: { phase: 'graduated', side, amountIn: amount.toString(), used: big(q.consumedInAmount ?? amountIn).toString(), refund: '0', out: big(q.swapOutAmount).toString(), minOut: big(q.minSwapOutAmount).toString(),
        fee: { total: fee.toString(), in: 'SOL' }, numerator: coin.plan.graduatedFee * 100000, partial: false, completes: false, cashback: '0', priceImpact: Number(q.priceImpact?.toString?.() ?? 0) } };
    }
    /* A clock read a moment before the launch landed would put "now" before the pool's first block, which no trade can be in: the point a
       quote is worked out at is never earlier than the pool's own. That is the creation block's fee, the highest there is. */
    const fee = feeNow(coin, r.t); const hasReferral = cfg.cashback && fee.settled; const point = new BN(Math.max(coin.chain.activationPoint, coin.plan.slotClock ? r.t.slot : r.t.time));
    /* A buy is always a partial fill: it takes everything it is given while the curve can sell that much, and only what the curve still sells
       when it cannot, leaving the rest in the wallet and completing the curve. An exact buy over the end is refused by the pool, and a fee
       that fell between the quote and the block (a Shield does that every minute) would turn a buy that fitted into one that does not. */
    let q;
    try { q = client.pool.swapQuote2({ virtualPool: r.vp, config: r.config, swapBaseForQuote: sell, hasReferral, eligibleForFirstSwapWithMinFee: false, currentPoint: point, slippageBps, swapMode: sell ? S.SwapMode.ExactIn : S.SwapMode.PartialFill, amountIn }); }
    catch (e) { throw fail(insufficient(e) ? 'the curve does not hold that much' : `no quote: ${String(e?.message || e).slice(0, 140)}`, 409); }
    const used = big(q.includedFeeInputAmount ?? amountIn), left = big(q.amountLeft ?? 0); const partial = !sell && left > 0n; if (big(q.outputAmount) <= 0n || used <= 0n) throw fail('that amount is too small to trade');
    const trading = big(q.tradingFee), protocol = big(q.protocolFee), referral = big(q.referralFee);
    /* `used` is what leaves the wallet, fee and all; what a partial fill does not take stays there */
    return { r, hasReferral, q: { phase: 'curve', side, amountIn: amount.toString(), used: used.toString(), refund: (partial && amount > used ? amount - used : 0n).toString(), out: big(q.outputAmount).toString(), minOut: big(q.minimumAmountOut).toString(),
      fee: { total: (trading + protocol + referral).toString(), trading: trading.toString(), protocol: protocol.toString(), referral: referral.toString(), in: 'SOL' }, numerator: fee.numerator, period: fee.period, settled: fee.settled, partial, completes: partial, cashback: referral.toString() } };
  }
  const sideOf = v => { const s = String(v || '').trim(); if (s !== 'buy' && s !== 'sell') throw fail('a trade is a buy or a sell'); return s; };
  /** What a trade would give right now. A buy states lamports of SOL, a sell raw units of the coin. */
  async function quote(body) { const coin = coinOf(body?.coin); const { q } = await quoteOf(coin, { side: sideOf(body?.side), amount: amountOf(body?.amount), slippageBps: slippageOf(body?.slippageBps) }); return q; }

  async function holdings(coin, owner) {
    const pk = new PublicKey(owner); const ata = getAssociatedTokenAddressSync(new PublicKey(coin.chain.mint), pk, true);
    const [lamports, info] = await Promise.all([conn.getBalance(pk, 'confirmed'), conn.getAccountInfo(ata, 'confirmed')]);
    const tokens = info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : 0n; return { lamports: BigInt(lamports), tokens };
  }
  /** Build a trade for a wallet to sign. */
  async function prepareTrade(body) {
    const coin = coinOf(body?.coin); const owner = wallet(body?.owner); const side = sideOf(body?.side); const amount = amountOf(body?.amount); const slippageBps = slippageOf(body?.slippageBps);
    const have = await holdings(coin, owner); const ownerPk = new PublicKey(owner); const sell = side === 'sell';
    if (sell && have.tokens < amount) throw fail(`the wallet holds ${(Number(have.tokens) / 1e6).toLocaleString('en-US')} ${coin.ticker}, less than it wants to sell`, 402);
    const { r, q, hasReferral } = await quoteOf(coin, { side, amount, slippageBps }, { fresh: true });
    if (!sell && have.lamports < BigInt(q.used) + 5_000_000n) throw fail(`the wallet holds ${(Number(have.lamports) / LAMPORTS).toFixed(4)} SOL: not enough for this buy and the accounts and fees around it (about 0.005 SOL)`, 402);
    let tx;
    if (r.phase === 'graduated') {
      const st = r.damm.st; const mint = new PublicKey(coin.chain.mint);
      tx = await cp.swap({ payer: ownerPk, pool: r.damm.address, inputTokenMint: sell ? mint : NATIVE_MINT, outputTokenMint: sell ? NATIVE_MINT : mint, amountIn: new BN(amount.toString()), minimumAmountOut: new BN(q.minOut), tokenAMint: st.tokenAMint, tokenBMint: st.tokenBMint, tokenAVault: st.tokenAVault, tokenBVault: st.tokenBVault, tokenAProgram: TOKEN_PROGRAM_ID, tokenBProgram: TOKEN_PROGRAM_ID, referralTokenAccount: null });
    } else {
      /* cashback: Meteora pays a fifth of its own part of a fee to an account the trade names. Once a coin's schedule has settled at its tax, THUS names the trader's own. */
      const base = { owner: ownerPk, pool: new PublicKey(coin.chain.pool), swapBaseForQuote: sell, referralTokenAccount: hasReferral ? getAssociatedTokenAddressSync(NATIVE_MINT, ownerPk, true) : null, payer: ownerPk, amountIn: new BN(amount.toString()), minimumAmountOut: new BN(q.minOut) };
      tx = sell ? await client.pool.swap(base) : await client.pool.swap2({ ...base, swapMode: S.SwapMode.PartialFill });
    }
    const handed = await hand('trade', tx, { payer: owner, what: 'this trade', data: { coin: coin.id, pool: coin.chain.pool, side } });
    return { txId: handed.id, transaction: handed.transaction, expiresAt: handed.expiresAt, networkFee: handed.networkFee, quote: q };
  }

  /* ------------------------------------------------------------ claims */
  /** The locked position a wallet holds in a graduated coin's pool: found once, then kept with the coin. */
  async function positionOf(coin, r, owner) {
    const kept = coin.chain.positions?.[owner]; const address = r.damm.address;
    if (kept) { const st = await cp.fetchPositionState(new PublicKey(kept.position)).catch(() => null); if (st) return { position: new PublicKey(kept.position), positionNftAccount: new PublicKey(kept.nftAccount), positionState: st }; }
    const found = (await cp.getUserPositionByPool(address, new PublicKey(owner)))[0]; if (!found) return null;
    store.updateChain(coin.id, { positions: { ...(store.get(coin.id)?.chain.positions || {}), [owner]: { position: b58(found.position), nftAccount: b58(found.positionNftAccount) } } });
    return found;
  }
  const roleOf = (coin, owner) => (owner === coin.creator ? 'creator' : owner === cfg.feeWallet ? 'platform' : '');
  /** What a wallet can claim of a coin right now, in lamports: from the curve's pool, of the raise (the platform's part, once, after
   *  graduation), and from its locked position in the graduated pool. */
  async function claimable(coin, owner, opts) {
    const role = roleOf(coin, owner); if (!role) return { role, curve: 0n, raise: 0n, pool: 0n, position: null, r: null };
    const r = await read(coin, opts); const { ps } = r; const curve = big(role === 'creator' ? ps.creatorQuoteFee : ps.partnerQuoteFee);
    let raise = 0n, pool = 0n, position = null;
    if (r.phase === 'graduated') {
      if (role === 'platform' && coin.plan.raiseFee > 0 && (Number(ps.migrationFeeWithdrawStatus) & PARTNER_WITHDREW) === 0) raise = BigInt(raiseFeeOf(Number(r.threshold), coin.plan.raiseFee));
      position = await positionOf(coin, r, owner).catch(() => null); if (position) pool = big(getUnClaimLpFee(r.damm.st, position.positionState).feeTokenB);
    }
    return { role, curve, raise, pool, position, r };
  }
  /** Build the next claim for a wallet to sign: one transaction for each place fees wait in. `more` says whether another is left after it. */
  async function prepareClaim(body) {
    const coin = coinOf(body?.coin); const owner = wallet(body?.owner); const c = await claimable(coin, owner, { fresh: true });
    if (!c.role) throw fail("this wallet is neither the coin's creator nor the platform's fee wallet: it has nothing to claim here", 403);
    const ownerPk = new PublicKey(owner); const pool = new PublicKey(coin.chain.pool); const waiting = [['curve', c.curve], ['raise', c.raise], ['pool', c.pool]].filter(([, v]) => v > 0n);
    if (!waiting.length) throw fail('there is nothing to claim yet', 409);
    const [what, amount] = waiting[0]; let tx;
    if (what === 'curve') { const p = { payer: ownerPk, pool, maxBaseAmount: new BN(0), maxQuoteAmount: U64_MAX }; tx = c.role === 'creator' ? await client.creator.claimCreatorTradingFee({ ...p, creator: ownerPk }) : await client.partner.claimPartnerTradingFee({ ...p, feeClaimer: ownerPk }); }
    else if (what === 'raise') tx = await client.partner.partnerWithdrawMigrationFee({ pool, sender: ownerPk });
    else { const st = c.r.damm.st; tx = await cp.claimPositionFee({ owner: ownerPk, position: c.position.position, pool: c.r.damm.address, positionNftAccount: c.position.positionNftAccount, tokenAMint: st.tokenAMint, tokenBMint: st.tokenBMint, tokenAVault: st.tokenAVault, tokenBVault: st.tokenBVault, tokenAProgram: TOKEN_PROGRAM_ID, tokenBProgram: TOKEN_PROGRAM_ID }); }
    /* The pool pays fees in SOL only, and all the same wants to be shown an account of the claimer's for the coin: Meteora's SDK opens one,
       at 0.002 SOL of rent. A wallet that holds none of the coin gets that rent back in the same transaction: the empty account is closed again. */
    if (what !== 'raise' && (await holdings(coin, owner)).tokens === 0n) tx.add(createCloseAccountInstruction(getAssociatedTokenAddressSync(new PublicKey(coin.chain.mint), ownerPk, true), ownerPk, ownerPk));
    const handed = await hand('claim', tx, { payer: owner, what: 'this claim', data: { coin: coin.id, pool: coin.chain.pool, what } });
    return { txId: handed.id, transaction: handed.transaction, expiresAt: handed.expiresAt, networkFee: handed.networkFee, what, amount: amount.toString(), more: waiting.length - 1, role: c.role };
  }

  /** A wallet next to a coin: what it holds, and what it can claim when it is the creator's or the platform's. */
  async function walletView(key, ownerRaw) {
    const coin = coinOf(key); const owner = wallet(ownerRaw); const [have, c] = await Promise.all([holdings(coin, owner), claimable(coin, owner)]);
    return { owner, lamports: have.lamports.toString(), tokens: have.tokens.toString(), role: c.role, claimable: c.role ? { curve: c.curve.toString(), raise: c.raise.toString(), pool: c.pool.toString(), total: (c.curve + c.raise + c.pool).toString() } : null };
  }

  /* ------------------------------------------------------------ graduation */
  const metadataOf = pool => PublicKey.findProgramAddressSync([Buffer.from('damm_v2'), pool.toBuffer()], S.DYNAMIC_BONDING_CURVE_PROGRAM_ID)[0];
  /** Build the next step of a graduation for any wallet to sign. Meteora runs a keeper on mainnet that graduates a complete curve of
   *  10 SOL or more; when it has not come (and on devnet, where it does not run), anyone can: the pool program asks for no permission. */
  async function prepareGraduate(body) {
    const coin = coinOf(body?.coin); const owner = wallet(body?.owner); const r = await read(coin, { fresh: true }); const ownerPk = new PublicKey(owner); const pool = new PublicKey(coin.chain.pool);
    if (r.phase === 'graduated') return { done: true };
    if (r.phase !== 'complete') throw fail('the curve is not complete yet: a coin graduates when its curve has raised what it set out to', 409);
    const { transaction, firstPositionNftKeypair, secondPositionNftKeypair } = await client.migration.migrateToDammV2({ payer: ownerPk, pool, dammConfig: dammConfigOf(r.config.migrationFeeOption) });
    try { const handed = await hand('graduate', transaction, { payer: owner, signers: [firstPositionNftKeypair, secondPositionNftKeypair], what: 'the graduation', data: { coin: coin.id, pool: coin.chain.pool, step: 'migrate' } }); return { done: false, step: 'migrate', txId: handed.id, transaction: handed.transaction, expiresAt: handed.expiresAt, networkFee: handed.networkFee }; }
    catch (e) {
      /* an older pool program wants a small record made first; when it is already there, the refusal stands */
      const meta = metadataOf(pool); if (e.statusCode === 402 || await conn.getAccountInfo(meta, 'confirmed')) throw e;
      const tx = await client.state.program.methods.migrationDammV2CreateMetadata().accountsStrict({ virtualPool: pool, config: new PublicKey(coin.chain.config), migrationMetadata: meta, payer: ownerPk, systemProgram: SystemProgram.programId, eventAuthority: S.deriveDbcEventAuthority(), program: S.DYNAMIC_BONDING_CURVE_PROGRAM_ID }).transaction();
      const handed = await hand('graduate', tx, { payer: owner, what: 'the graduation', data: { coin: coin.id, pool: coin.chain.pool, step: 'record' } });
      return { done: false, step: 'record', txId: handed.id, transaction: handed.transaction, expiresAt: handed.expiresAt, networkFee: handed.networkFee };
    }
  }
  /** Write down that a coin graduated: its pool, when, (when THUS sent it) the transaction, and the locked positions of the creator and
   *  the platform, so that their fees can be read later without searching for them again. */
  async function graduated(id, landed) {
    const coin = store.get(id); if (!coin?.chain || coin.chain.graduatedAt) return coin;
    const config = await configOf(coin.chain.config); const address = dammOf(coin, config);
    const stamped = store.updateChain(id, { dammPool: b58(address), graduatedAt: new Date().toISOString(), ...(landed ? { graduationSignature: landed.signature } : {}) });
    for (const owner of new Set([coin.creator, cfg.feeWallet])) { try { const found = (await cp.getUserPositionByPool(address, new PublicKey(owner)))[0]; if (found) store.updateChain(id, { positions: { ...(store.get(id)?.chain.positions || {}), [owner]: { position: b58(found.position), nftAccount: b58(found.positionNftAccount) } } }); } catch { /* found later, when that wallet opens the coin */ } }
    return stamped;
  }

  /** What waits for the platform's fee wallet, coin by coin: on the curves' pools, of the raises, and in its locked positions. Kept ten
   *  seconds; a position that has not been found yet shows as unknown (null) until the fee wallet opens that coin. */
  let waiting = { at: 0, v: null };
  async function feesOverview() {
    if (waiting.v && Date.now() - waiting.at < 10_000) return waiting.v;
    const p = await progress(); const coins = store.all().filter(c => c.chain); const inPool = new Map();
    const grads = coins.filter(c => c.chain.dammPool && c.chain.positions?.[cfg.feeWallet]);
    for (let i = 0; i < grads.length; i += 50) {
      const part = grads.slice(i, i + 50);
      let positions = [], pools = []; try { [positions, pools] = await Promise.all([cp.getMultiplePositions(part.map(c => new PublicKey(c.chain.positions[cfg.feeWallet].position))), cp.getMultiplePools(part.map(c => new PublicKey(c.chain.dammPool)))]); } catch { /* one of them could not be read: these stay unknown this time */ }
      part.forEach((c, k) => { try { if (positions[k] && pools[k]) inPool.set(c.id, big(getUnClaimLpFee(pools[k], positions[k]).feeTokenB)); } catch { /* unknown stays unknown */ } });
    }
    const rows = coins.map(c => { const s = p[c.id]; const curve = BigInt(s?.platform || '0'), raise = BigInt(s?.raise || '0'); const pool = inPool.has(c.id) ? inPool.get(c.id) : (s?.phase === 'graduated' ? null : 0n);
      return { id: c.id, name: c.name, ticker: c.ticker, image: c.image || '', phase: s?.phase || 'curve', curve: curve.toString(), raise: raise.toString(), pool: pool === null ? null : pool.toString(), total: (curve + raise + (pool || 0n)).toString() }; })
      .filter(r => r.total !== '0' || r.pool === null).sort((a, b) => (BigInt(b.total) > BigInt(a.total) ? 1 : BigInt(b.total) < BigInt(a.total) ? -1 : 0));
    const v = { feeWallet: cfg.feeWallet, at: new Date().toISOString(), total: rows.reduce((a, r) => a + BigInt(r.total), 0n).toString(), coins: rows.slice(0, 200) }; waiting = { at: Date.now(), v }; return v;
  }

  /* ------------------------------------------------------------ is the pool still what the plan says */
  const checks = new Map();
  /** Read a coin's config and mint again and set them next to its plan. Kept half a minute. */
  async function onchain(key) {
    const coin = coinOf(key); const hit = checks.get(coin.id); if (hit && Date.now() - hit.at < 30_000) return hit.v;
    const [config, mintInfo, vp] = await Promise.all([client.state.getPoolConfig(new PublicKey(coin.chain.config)), conn.getAccountInfo(new PublicKey(coin.chain.mint), 'confirmed'), client.state.getPool(new PublicKey(coin.chain.pool))]);
    const mint = mintInfo ? unpackMint(new PublicKey(coin.chain.mint), mintInfo, mintInfo.owner) : null; const ps = vp?.poolState;
    const row = (id, words, want, got) => ({ id, words, want: String(want), got: String(got), ok: String(want) === String(got) });
    const rows = [row('pool-creator', "The wallet the pool pays the creator's side to", coin.creator, b58(ps?.creator)), row('pool-coin', "The pool's coin", coin.chain.mint, b58(ps?.baseMint)), row('pool-config', "The pool's config", coin.chain.config, b58(ps?.config)),
      ...compareConfig(config, coin.plan, { feeWallet: coin.chain.feeWallet }), ...compareMint(mint, coin.plan)];
    const v = { id: coin.id, at: new Date().toISOString(), verified: rows.every(r => r.ok), rows }; checks.set(coin.id, { at: Date.now(), v }); return v;
  }

  return { forget: pool => { forget(pool); overview.at = 0; waiting.at = 0; }, graduated, api: { state, progress, quote, prepareTrade, prepareClaim, prepareGraduate, walletView, onchain, feesOverview, claimableOf: async (key, owner) => { const c = await claimable(coinOf(key), wallet(owner)); return { role: c.role, curve: c.curve, raise: c.raise, pool: c.pool }; } } };
}

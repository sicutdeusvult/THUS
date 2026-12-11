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
/** A field of a pool as text, whatever shape the SDK hands it in (a number, a big number, raw bytes): only for telling "it changed". */
const markOf = v => { try { return v === null || v === undefined ? '' : Array.isArray(v) || v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v.toString(); } catch { return ''; } };

export function openMarket({ conn, client, cp, cfg, store, hand, fail, log, clockMs = 400, stateMs = 2500 }) {
  const states = new Map(); const configs = new Map(); const clock = { at: 0, slot: 0, time: 0 };
  const coinOf = key => { const c = store.find(String(key || '')); if (!c || !c.chain) throw fail('no such coin on chain', 404); return c; };
  const wallet = (v, what = 'the wallet') => { const s = String(v || '').trim(); if (!isWallet(s)) throw fail(`${what} is not a Solana address`); return s; };
  const amountOf = v => { const s = String(v ?? '').trim(); if (!/^\d{1,19}$/.test(s) || /^0+$/.test(s)) throw fail('the amount must be a whole number of raw units, more than zero'); return BigInt(s); };
  const slippageOf = v => { const n = v === undefined || v === '' || v === null ? 300 : Number(v); if (!Number.isInteger(n) || n < 1 || n > 5000) throw fail('slippage is 1 to 5000 basis points'); return n; };
  /** The least a trade is to give, where the request names it (what the page showed under "at the least"): raw units, or null. */
  const leastOf = v => { if (v === undefined || v === null || v === '') return null; const s = String(v).trim(); if (!/^\d{1,20}$/.test(s) || BigInt(s) > 18446744073709551615n) throw fail('the least to receive must be a whole number of raw units'); return BigInt(s); };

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

  /** Read a coin's pool. `fresh` skips the few seconds a reading is kept. Whoever asks for a pool while a reading of it is on its
   *  way waits for that one: a hundred quotes of one coin in one moment are one question to the chain, not a hundred. A fresh
   *  reading is always its own, asked after the request came. */
  const onTheWay = new Map(); const turns = new Map(); /* a pool's turn changes when it is known to have moved (forget): a reading from before is not kept */
  function read(coin, { fresh = false } = {}) {
    const pool = coin.chain.pool; const hit = states.get(pool); if (!fresh && hit && Date.now() - hit.at < stateMs) return Promise.resolve(hit.v);
    if (fresh) return readNow(coin);
    let going = onTheWay.get(pool); if (!going) { going = readNow(coin).finally(() => { if (onTheWay.get(pool) === going) onTheWay.delete(pool); }); onTheWay.set(pool, going); }
    return going;
  }
  async function readNow(coin) {
    const turn = turns.get(coin.chain.pool) || 0;
    const [vp, config, t] = await Promise.all([client.state.getPool(new PublicKey(coin.chain.pool)), configOf(coin.chain.config), now()]);
    if (!vp) throw fail('the pool cannot be read', 502);
    const ps = vp.poolState; const migrated = Number(ps.isMigrated) !== 0; const reserve = big(ps.quoteReserve), threshold = big(config.migrationQuoteThreshold);
    const complete = Number(ps.migrationProgress) >= 1 || reserve >= threshold; const phase = migrated ? 'graduated' : complete ? 'complete' : 'curve';
    let damm = null; if (migrated) { const address = dammOf(coin, config); const st = await cp.fetchPoolState(address); damm = { address, st }; }
    const v = { vp, ps, config, t, phase, reserve, threshold, damm }; if ((turns.get(coin.chain.pool) || 0) === turn) states.set(coin.chain.pool, { at: Date.now(), v });
    if (migrated && !coin.chain.graduatedAt) graduated(coin.id, null).catch(e => log(`[thus] graduation of ${coin.ticker} is not recorded yet: ${String(e?.message || e).slice(0, 120)}`));
    return v;
  }
  const forget = pool => { if (!pool) return; states.delete(pool); onTheWay.delete(pool); turns.set(pool, (turns.get(pool) || 0) + 1); };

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

  /** Where each listed coin is, read a hundred pools a call and kept ten seconds: { id: { phase, progress, cap, mark, ... } }. `cap` is
   *  the whole supply at the pool's price, in lamports; `mark` changes whenever the pool has traded, which is how the tape (tape.mjs)
   *  knows which pools to ask the chain about. A graduated coin's price is its DAMM v2 pool's, read in the same pass.
   *  `wait` is how long the caller will wait for a fresh reading, in milliseconds. The list of coins waits a moment and then shows the
   *  last reading (or none): a chain that is slow or out of reach must not keep the list from showing. Without `wait` the reading is
   *  awaited and a failure is the caller's to hear of (the fee wallet's page: its numbers have to be the chain's). */
  let overview = { at: 0, v: {}, n: 0 }; let reading = null; const listed = () => store.all().reduce((n, c) => n + (c.chain ? 1 : 0), 0);
  const readAll = () => (reading ||= (async () => {
    const coins = store.all().filter(c => c.chain); const out = {}; const moved = []; const n = listed(); /* how many coins there were when this reading began */
    for (let i = 0; i < coins.length; i += 100) {
      const part = coins.slice(i, i + 100); const pools = await client.state.program.account.virtualPool.fetchMultiple(part.map(c => new PublicKey(c.chain.pool)));
      part.forEach((c, k) => { const ps = pools[k]?.poolState; if (!ps) return; try { const threshold = BigInt(c.chain.threshold || '0'); const reserve = big(ps.quoteReserve); const migrated = Number(ps.isMigrated) !== 0;
        out[c.id] = { phase: migrated ? 'graduated' : Number(ps.migrationProgress) >= 1 ? 'complete' : 'curve', progress: threshold > 0n ? Math.min(1, Number(reserve * 10000n / threshold) / 10000) : 0, platform: big(ps.partnerQuoteFee).toString(), creator: big(ps.creatorQuoteFee).toString(),
          raise: migrated && c.plan.raiseFee > 0 && (Number(ps.migrationFeeWithdrawStatus) & PARTNER_WITHDREW) === 0 ? String(raiseFeeOf(Number(threshold), c.plan.raiseFee)) : '0',
          cap: capOf(big(ps.sqrtPrice), c.plan.supplyRaw).toString(), capAt: Date.now(), mark: `${big(ps.sqrtPrice)}:${reserve}:${big(ps.metrics.totalTradingQuoteFee)}`, vaults: [b58(ps.baseVault), b58(ps.quoteVault)] };
        if (migrated) moved.push(c); } catch { /* not a pool this SDK reads: left out */ } });
    }
    /* a graduated coin trades in its DAMM v2 pool: its price and its mark are that pool's. One whose graduation has not been written
       down yet (it was graduated elsewhere, a moment ago) is written down now and shows its pool's price from the next reading on. */
    const known = coins.filter(c => c.chain.dammPool);
    for (const c of moved) if (out[c.id]) delete out[c.id].cap; // the curve price is not the graduated market price
    for (const c of moved) if (!c.chain.dammPool) graduated(c.id, null).catch(e => log(`[thus] graduation of ${c.ticker} is not recorded yet: ${String(e?.message || e).slice(0, 120)}`));
    for (let i = 0; i < known.length; i += 100) {
      const part = known.slice(i, i + 100); let pools = []; try { pools = await cp.getMultiplePools(part.map(c => new PublicKey(c.chain.dammPool))); } catch { /* these keep the curve's last price this time */ }
      part.forEach((c, k) => { const st = pools[k]; if (!st) return; try { out[c.id] = { ...out[c.id], phase: 'graduated', progress: 1, cap: capOf(big(st.sqrtPrice), c.plan.supplyRaw).toString(), capAt: Date.now(), dammMark: `${big(st.sqrtPrice)}:${markOf(st.feeAPerLiquidity)}:${markOf(st.feeBPerLiquidity)}`, dammVaults: [b58(st.tokenAVault), b58(st.tokenBVault)] }; } catch { /* left as it was */ } });
    }
    overview = { at: Date.now(), v: out, n }; return out;
  })().finally(() => { reading = null; }));
  async function progress({ wait = null, fresh: anew = false } = {}) {
    /* a reading is kept ten seconds, unless a coin was listed since: a coin that has just launched is in the next answer */
    if (!anew && Date.now() - overview.at < 10_000 && overview.n === listed()) return overview.v;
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
      /* this SDK takes the slippage in basis points, like the curve's */
      let q; try { q = cp.getQuote({ inAmount: amountIn, inputTokenMint: sell ? new PublicKey(coin.chain.mint) : NATIVE_MINT, slippage: slippageBps, poolState: st, currentTime: bySlot ? r.t.time : Math.max(r.t.time, opened), currentSlot: bySlot ? Math.max(r.t.slot, opened) : r.t.slot, tokenADecimal: 6, tokenBDecimal: 9 }); }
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
  /** Build a trade for a wallet to sign. The trade is built from a quote asked now, not from the one the page showed a moment ago.
   *  A request that names what the page showed as the least (`minOut`) is held to it: the trade gives no less than that, and no
   *  less than this quote's own least where the pool has since moved the trader's way. Once the pool has moved past it, nothing is
   *  built (409, with the new quote), so nobody signs for less than they were shown. */
  async function prepareTrade(body) {
    const coin = coinOf(body?.coin); const owner = wallet(body?.owner); const side = sideOf(body?.side); const amount = amountOf(body?.amount); const slippageBps = slippageOf(body?.slippageBps); const least = leastOf(body?.minOut);
    const have = await holdings(coin, owner); const ownerPk = new PublicKey(owner); const sell = side === 'sell';
    if (sell && have.tokens < amount) throw fail(`the wallet holds ${(Number(have.tokens) / 1e6).toLocaleString('en-US')} ${coin.ticker}, less than it wants to sell`, 402);
    const { r, q, hasReferral } = await quoteOf(coin, { side, amount, slippageBps }, { fresh: true });
    if (least !== null) {
      const shown = v => (sell ? `${(Number(v) / LAMPORTS).toFixed(6)} SOL` : `${(Number(v) / 1e6).toLocaleString('en-US')} ${coin.ticker}`);
      if (BigInt(q.out) < least) throw fail(`the price moved since the quote: this trade would now give about ${shown(q.out)}, less than the ${shown(least)} the quote named as the least. Nothing was built: look at the new quote.`, 409, { quote: q });
      if (least > BigInt(q.minOut)) q.minOut = least.toString();
    }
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
  const SIDES = ['creator', 'platform'];
  /** The sides a wallet is paid as for a coin: the creator's, the platform's, or both when the fee wallet launched the coin itself. */
  const sidesOf = (coin, owner) => SIDES.filter(s => owner === (s === 'creator' ? coin.creator : cfg.feeWallet));
  /** The part of a graduated pool's locked liquidity a side holds, in percent. A side with none holds no position. */
  const lockedOf = (coin, side) => Number(side === 'creator' ? coin.plan.creatorLockedLp : coin.plan.platformLockedLp) || 0;
  /** The sides whose locked positions a wallet holds in a coin's graduated pool, the larger first. The pool splits its liquidity the way
   *  the fees are split, so of two positions in one wallet the larger is the side with the larger part. */
  const holdersOf = (coin, owner) => sidesOf(coin, owner).filter(s => lockedOf(coin, s) > 0).sort((x, y) => lockedOf(coin, y) - lockedOf(coin, x));
  /** What is kept of a wallet's positions with a coin: one position, or the two of a wallet that is paid as both sides. */
  const keptOf = (coin, owner) => { const k = coin.chain.positions?.[owner]; return !k ? [] : Array.isArray(k) ? k : [k]; };
  /** The positions a graduation locked, the larger first: what a wallet may have added to the pool by itself since is not one of them. */
  const lockedFirst = list => { const locked = list.filter(f => big(f.positionState.permanentLockedLiquidity) > 0n).sort((x, y) => (big(y.positionState.permanentLockedLiquidity) > big(x.positionState.permanentLockedLiquidity) ? 1 : -1)); return locked.length ? locked : list; };
  /** The locked positions a wallet holds in a graduated coin's pool, each with the side it is held as: found once, then kept with the coin.
   *  One position is kept as it always was; two are kept as a list that names the side of each. */
  async function positionsOf(coin, r, owner) {
    const sides = holdersOf(coin, owner); if (!sides.length) return [];
    const kept = keptOf(coin, owner);
    if (kept.length === sides.length && (sides.length === 1 || kept.every((k, i) => k.side === sides[i]))) {
      const states = await Promise.all(kept.map(k => cp.fetchPositionState(new PublicKey(k.position)).catch(() => null)));
      if (states.every(Boolean)) return kept.map((k, i) => ({ side: sides[i], position: new PublicKey(k.position), positionNftAccount: new PublicKey(k.nftAccount), positionState: states[i] }));
    }
    const found = lockedFirst(await cp.getUserPositionByPool(r.damm.address, new PublicKey(owner))).slice(0, sides.length);
    if (found.length === sides.length) {
      const list = found.map((f, i) => ({ position: b58(f.position), nftAccount: b58(f.positionNftAccount), ...(sides.length > 1 ? { side: sides[i] } : {}) }));
      store.updateChain(coin.id, { positions: { ...(store.get(coin.id)?.chain.positions || {}), [owner]: sides.length === 1 ? list[0] : list } });
    }
    return found.map((f, i) => ({ side: sides[i], position: f.position, positionNftAccount: f.positionNftAccount, positionState: f.positionState }));
  }
  /** What a wallet can claim of a coin right now, place by place and in the order it is claimed: each side's fees on the curve's pool,
   *  the platform's part of the raise (once, after graduation), and the fees of each locked position in the graduated pool. A wallet is
   *  the creator, the platform's fee wallet, or both; `only` keeps one side of a wallet that is both. Amounts are lamports. */
  async function claimable(coin, owner, { fresh, only } = {}) {
    const all = sidesOf(coin, owner); const sides = only ? all.filter(s => s === only) : all;
    if (!sides.length) return { role: all[0] || '', sides: all, places: [], curve: 0n, raise: 0n, pool: 0n, r: null };
    const r = await read(coin, { fresh }); const { ps } = r; const places = [];
    for (const as of sides) { const amount = big(as === 'creator' ? ps.creatorQuoteFee : ps.partnerQuoteFee); if (amount > 0n) places.push({ what: 'curve', as, amount }); }
    if (r.phase === 'graduated') {
      if (sides.includes('platform') && coin.plan.raiseFee > 0 && (Number(ps.migrationFeeWithdrawStatus) & PARTNER_WITHDREW) === 0) { const amount = BigInt(raiseFeeOf(Number(r.threshold), coin.plan.raiseFee)); if (amount > 0n) places.push({ what: 'raise', as: 'platform', amount }); }
      for (const p of await positionsOf(coin, r, owner).catch(() => [])) { if (!sides.includes(p.side)) continue; const amount = big(getUnClaimLpFee(r.damm.st, p.positionState).feeTokenB); if (amount > 0n) places.push({ what: 'pool', as: p.side, amount, position: p }); }
    }
    const sum = what => places.reduce((a, p) => (p.what === what ? a + p.amount : a), 0n);
    return { role: all[0], sides: all, places, curve: sum('curve'), raise: sum('raise'), pool: sum('pool'), r };
  }
  const sideName = v => { if (v === undefined || v === null || v === '') return ''; const s = String(v).trim(); if (!SIDES.includes(s)) throw fail('a claim is for one side: creator or platform'); return s; };
  /** Build the next claim for a wallet to sign: one transaction for each place fees wait in. `more` says how many are left after it.
   *  `as` asks for one side alone: the platform's fees page claims the platform's side and leaves a creator's where it is. */
  async function prepareClaim(body) {
    const coin = coinOf(body?.coin); const owner = wallet(body?.owner); const only = sideName(body?.as); const mine = sidesOf(coin, owner);
    if (!mine.length) throw fail("this wallet is neither the coin's creator nor the platform's fee wallet: it has nothing to claim here", 403);
    if (only && !mine.includes(only)) throw fail(only === 'platform' ? "this wallet is not the platform's fee wallet: the platform's side is not its to claim" : "this wallet did not launch this coin: the creator's side is not its to claim", 403);
    const c = await claimable(coin, owner, { fresh: true, only });
    if (!c.places.length) throw fail('there is nothing to claim yet', 409);
    const ownerPk = new PublicKey(owner); const pool = new PublicKey(coin.chain.pool); const { what, as, amount, position } = c.places[0]; let tx;
    if (what === 'curve') { const p = { payer: ownerPk, pool, maxBaseAmount: new BN(0), maxQuoteAmount: U64_MAX }; tx = as === 'creator' ? await client.creator.claimCreatorTradingFee({ ...p, creator: ownerPk }) : await client.partner.claimPartnerTradingFee({ ...p, feeClaimer: ownerPk }); }
    else if (what === 'raise') tx = await client.partner.partnerWithdrawMigrationFee({ pool, sender: ownerPk });
    else { const st = c.r.damm.st; tx = await cp.claimPositionFee({ owner: ownerPk, position: position.position, pool: c.r.damm.address, positionNftAccount: position.positionNftAccount, tokenAMint: st.tokenAMint, tokenBMint: st.tokenBMint, tokenAVault: st.tokenAVault, tokenBVault: st.tokenBVault, tokenAProgram: TOKEN_PROGRAM_ID, tokenBProgram: TOKEN_PROGRAM_ID }); }
    /* The pool pays fees in SOL only, and all the same wants to be shown an account of the claimer's for the coin: Meteora's SDK opens one,
       at 0.002 SOL of rent. A wallet that holds none of the coin gets that rent back in the same transaction: the empty account is closed again. */
    if (what !== 'raise' && (await holdings(coin, owner)).tokens === 0n) tx.add(createCloseAccountInstruction(getAssociatedTokenAddressSync(new PublicKey(coin.chain.mint), ownerPk, true), ownerPk, ownerPk));
    const handed = await hand('claim', tx, { payer: owner, what: 'this claim', data: { coin: coin.id, pool: coin.chain.pool, what, as } });
    return { txId: handed.id, transaction: handed.transaction, expiresAt: handed.expiresAt, networkFee: handed.networkFee, what, as, amount: amount.toString(), more: c.places.length - 1, role: c.role };
  }

  /** A wallet next to a coin: what it holds, and what it can claim when it is the creator's, the platform's or both: in all, and the
   *  claim that comes first. */
  async function walletView(key, ownerRaw) {
    const coin = coinOf(key); const owner = wallet(ownerRaw); const [have, c] = await Promise.all([holdings(coin, owner), claimable(coin, owner)]); const next = c.places[0];
    return { owner, lamports: have.lamports.toString(), tokens: have.tokens.toString(), role: c.role, sides: c.sides, claimable: c.role ? { curve: c.curve.toString(), raise: c.raise.toString(), pool: c.pool.toString(), total: (c.curve + c.raise + c.pool).toString() } : null,
      next: next ? { what: next.what, as: next.as, amount: next.amount.toString() } : null, claims: c.places.length };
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
    for (const owner of new Set([coin.creator, cfg.feeWallet])) { try { await positionsOf(store.get(id), { damm: { address } }, owner); } catch { /* found later, when that wallet opens the coin */ } }
    return stamped;
  }

  /** What waits for the platform's fee wallet, coin by coin: on the curves' pools, of the raises, and in its locked positions. Kept ten
   *  seconds; a position that has not been found yet shows as unknown (null) until the fee wallet opens that coin. */
  let waiting = { at: 0, v: null };
  async function feesOverview() {
    if (waiting.v && Date.now() - waiting.at < 10_000) return waiting.v;
    const p = await progress(); const coins = store.all().filter(c => c.chain); const inPool = new Map();
    const holds = c => holdersOf(c, cfg.feeWallet).includes('platform'); /* a platform whose part of the liquidity is nothing holds no position */
    const kept = c => { const sides = holdersOf(c, cfg.feeWallet); const list = keptOf(c, cfg.feeWallet); return holds(c) && list.length === sides.length ? list[sides.indexOf('platform')] : null; };
    const grads = coins.filter(c => c.chain.dammPool && kept(c));
    for (let i = 0; i < grads.length; i += 50) {
      const part = grads.slice(i, i + 50);
      let positions = [], pools = []; try { [positions, pools] = await Promise.all([cp.getMultiplePositions(part.map(c => new PublicKey(kept(c).position))), cp.getMultiplePools(part.map(c => new PublicKey(c.chain.dammPool)))]); } catch { /* one of them could not be read: these stay unknown this time */ }
      part.forEach((c, k) => { try { if (positions[k] && pools[k]) inPool.set(c.id, big(getUnClaimLpFee(pools[k], positions[k]).feeTokenB)); } catch { /* unknown stays unknown */ } });
    }
    const rows = coins.map(c => { const s = p[c.id]; const curve = BigInt(s?.platform || '0'), raise = BigInt(s?.raise || '0'); const pool = inPool.has(c.id) ? inPool.get(c.id) : (s?.phase === 'graduated' && holds(c) ? null : 0n);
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

#!/usr/bin/env node
// Random tests against Meteora's own programs: coins launched with random numbers off the menu, traded at random, every number
// compared three ways.
//
//   npm run fuzz                             30 seconds of it, on every core but one
//   npm run fuzz -- --seconds 600 --jobs 2   ten minutes, in two processes
//   npm run fuzz -- --trades 500 --seed x    exactly 500 trades from the seed "x": the same run every time
//
// A run starts a local chain with Meteora's builds (tests/helpers/bank.mjs: the ones the release pins, or a cluster's own when
// THUS_SVM_FIXTURES names a folder read off it), puts THUS's own engine on it, and launches coins the way the site does: a random tax
// and Shield off the menu, on a site with a random creator's side, raise fee and curve. Each coin is then traded: buys and sells of
// random sizes from one lamport up, in the creation block, a block later, around every minute of its Shield and long after. Some coins
// are taken through graduation and traded in the pool they graduate into.
//
// What is compared, to the lamport, for every trade:
//
//   the chain     what Meteora's program did: the event it emits for the swap, and the counters of its pool before and after
//   the model     what the Lean definitions say: `thus-model` (lean/Model.lean), compiled from the files the theorems are about
//   the SDK       what Meteora's own SDK quoted before the trade, which is what the site showed the trader
//
// and for every launch the pool's config against the plan, and for every graduation what the platform takes, what Meteora's program
// keeps and what the graduated pool holds. One number that is not the same is a difference: the run says which, and ends with 1.
//
// It is testing. It shows that the program did what the model says on the trades it tried, on the builds it ran. It proves nothing
// about a trade it did not try or a build it did not run.
import fs from 'node:fs';
import os from 'node:os';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PublicKey } from '@solana/web3.js';
import { CpAmm } from '@meteora-ag/cp-amm-sdk';
import bs58 from 'bs58';
import { world, sign, big, menu, skip as noChain } from '../tests/helpers/chain.mjs';
import { askModel, findModel } from './lib/model.mjs';

/** A stream of numbers from 0 up to 1 that is the same for the same seed (mulberry32). No float remainder is taken anywhere here:
 *  after a program has run in this process, V8's can be wrong once (tests/helpers/bank.mjs, scrub). */
export function rng(seed) {
  let a = createHash('sha256').update(String(seed)).digest().readUInt32LE(0) || 1;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const below = (rnd, n) => Math.min(n - 1, Math.floor(rnd() * n));
const pick = (rnd, list) => list[below(rnd, list.length)];
/** A whole number of lamports between lo and hi, as likely to be small as large (even over the logarithm). */
const between = (rnd, lo, hi) => BigInt(Math.max(lo, Math.min(hi, Math.floor(Math.exp(Math.log(lo) + rnd() * (Math.log(hi) - Math.log(lo)))))));

const EVENT = 'e445a52e51cb9a1d'; /* how an Anchor program marks an event it emits through itself */
/** The event Meteora's curve program emitted for a swap, from the transaction as the local chain kept it. */
function swapEvent(B, coder, signature) {
  const h = B.history.get(signature); if (!h) return null;
  for (const group of h.inner) for (const ix of group.instructions) {
    const data = Buffer.from(bs58.decode(ix.data)); if (data.length < 16 || data.subarray(0, 8).toString('hex') !== EVENT) continue;
    let ev = null; try { ev = coder.events.decode(data.subarray(8).toString('base64')); } catch { continue; }
    if (ev?.name === 'evtSwap2') return ev.data;
  }
  return null;
}
/** What a token account holds, read off the local chain. */
const held = (B, address) => { const a = B.acct(String(address)); return a ? Buffer.from(a.data[0], 'base64').readBigUInt64LE(64) : 0n; };
const text = v => (typeof v === 'bigint' ? v.toString() : String(v));

/** The sites a run stands in for: the creator's side, the raise fee, the curve. The live site's own numbers come up most. */
const SIDES = [8000, 8000, 8000, 8000, 6500, 5000, 10000, 0, 9900, 100, 2500];
const RAISES = [0, 0, 50, 50, 10, 25, 1, 49];
const CURVES = [[50, 450], [50, 450], [50, 450], [30, 300], [80, 900], [20, 120], [5, 60]];

/** Run random launches and trades until `seconds` have passed or `maxTrades` are made. Answers the tally: { launches, trades,
 *  graduations, refused, compared, differences, first, reasons, seconds }. `tamper` (tests only) may change a line of the model's
 *  answer before it is compared. */
export async function runFuzz({ seed = 'thus', seconds = 30, maxTrades = Infinity, gradChance = 0.15, launchesPerWorld = 5, modelFile, tamper = null, onProgress = null } = {}) {
  const rnd = rng(seed); const started = Date.now(); const deadline = started + seconds * 1000;
  const tally = { seed: String(seed), launches: 0, trades: 0, graduations: 0, refused: 0, compared: 0, differences: 0, first: null, reasons: {}, seconds: 0 };
  const more = () => Date.now() < deadline && tally.trades < maxTrades;
  /* a difference: counted, and the first one kept whole, in short words and numbers as text, for the run's report */
  const brief = v => (v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).slice(0, 12).map(([k, x]) => [k, brief(x)])) : typeof v === 'bigint' ? v.toString() : typeof v === 'string' ? v.replace(/[<>]/g, ' ').slice(0, 200) : v);
  const differ = first => { tally.differences++; if (!tally.first) tally.first = brief(first); };
  let serial = 0;

  while (more()) {
    const creatorSide = pick(rnd, SIDES), raise = pick(rnd, RAISES), [open, grad] = pick(rnd, CURVES), cashback = rnd() < 0.85;
    const w = await world({ env: { THUS_CREATOR_SIDE_BPS: String(creatorSide), THUS_RAISE_FEE_PCT: String(raise), THUS_OPEN_CAP_SOL: String(open), THUS_GRAD_CAP_SOL: String(grad), THUS_CASHBACK: cashback ? '1' : '0' } });
    const coder = w.chain.client.pool.program.coder; const cp = new CpAmm(w.B.connection); const site = { creatorSide, raise, open, grad, cashback };
    try {
      for (let k = 0; k < launchesPerWorld && more(); k++) {
        const cases = []; /* one line for the model each, and what its answer is held to */
        const tax = pick(rnd, menu.taxMenu), shield = pick(rnd, menu.shieldMenu); const coinOf = { tax, shield, ...site };
        /** Hold two numbers to each other: `what` says what they are, `a` is the chain's or the SDK's, `b` the model's. */
        const same = (what, a, b, where) => { tally.compared++; if (text(a) !== text(b)) differ({ what, got: text(a), model: text(b), coin: coinOf, ...where }); };
        const refused = e => { const code = Number(e?.statusCode) || 0; const why = String(e?.message || e).replace(/\d[\d.,]*/g, 'N').slice(0, 70);
          if ([400, 402, 409, 422].includes(code)) { tally.refused++; tally.reasons[why] = (tally.reasons[why] || 0) + 1; return true; }
          differ({ what: 'a trade failed in a way the site has no words for', got: String(e?.message || e).slice(0, 200), model: 'a trade or a refusal in words', coin: coinOf }); return false; };

        const { coin } = await w.launch({ name: `Random ${++serial}`, ticker: `R${serial.toString(36).toUpperCase()}`, tax, shield });
        tally.launches++; const t0 = { slot: w.B.slot(), time: w.B.time() }; const plan = coin.plan; const pool = new PublicKey(coin.chain.pool);
        /* the launch: the pool's first moment is the launch's, its config on chain is the plan row by row, and the plan is what the model program gives too */
        same("the pool's first moment", coin.chain.activationPoint, plan.slotClock ? t0.slot : t0.time, { line: 'launch' });
        const onchain = await w.chain.onchain(coin.id); tally.compared += Math.max(0, onchain.rows.length - 1);
        same("the pool on chain, row by row, against the plan", onchain.verified ? 'the plan' : `not the plan: ${onchain.rows.filter(r => !r.ok).map(r => r.id).join(', ')}`, 'the plan', { line: 'launch' });
        cases.push({ line: `plan ${tax} ${shield} ${creatorSide} ${plan.openCap} ${plan.gradCap} ${plan.raiseFee}`, check(a, line) {
          const names = ['valid', 'onchain', 'linear', 'cliff', 'periods', 'frequency', 'reduction', 'slotClock', 'creatorFeePct', 'creatorLockedLp', 'platformLockedLp', 'graduatedFee', 'openCap', 'gradCap', 'raiseFee', 'supplyRaw'];
          const want = [1, 1, ...names.slice(2).map(n => (typeof plan[n] === 'boolean' ? (plan[n] ? 1 : 0) : plan[n]))];
          names.forEach((n, i) => same(`the plan's ${n}, by the kernel program`, want[i], a[i], { line })); } });

        /* the local chain's faucet holds about a million SOL: a trader gets what a long run of trades needs, and no more */
        const raises = Number(coin.chain.threshold); const traders = [w.wallet(3000), w.wallet(3000), w.wallet(3000)].map(kp => ({ kp, coins: 0n })); let phase = 'curve'; let dammPool = null;
        const step = () => { /* how far the clock moves before the next trade */
          const r = rnd();
          if (r < 0.22) return; if (r < 0.47) return void w.B.nextSlot(1); if (r < 0.62) return void w.B.nextSlot(2 + below(rnd, 29)); if (r < 0.74) return void w.B.nextSlot(140 + below(rnd, 21));
          if (r < 0.9) { /* to the edge of a minute of the schedule: a second before it, on it, a second after */
            const target = t0.time + (1 + below(rnd, plan.periods + 2)) * 60 + below(rnd, 3) - 1;
            if (w.B.time() >= target) return void w.B.nextSlot(1);
            const far = Math.floor((target - w.B.time()) * 2.5) - 3; if (far > 0) w.B.nextSlot(far); for (let i = 0; i < 64 && w.B.time() < target; i++) w.B.nextSlot(1); return;
          }
          w.B.nextSlot(60 + below(rnd, 4000));
        };
        /* sizes go by what the curve sets out to raise: most buys are a small part of it, some a large one, some a lamport or a few */
        const buySize = () => { const r = rnd(); return r < 0.1 ? between(rnd, 1, 2000) : r < 0.72 ? between(rnd, 100_000, raises / 60) : r < 0.9 ? between(rnd, raises / 60, raises / 5) : pick(rnd, [100_000_000n, 1_000_000_000n, 1n, 999_999_999n, 1_000_000_007n]); };

        /** One trade on the curve. Answers 'complete' when it was the buy that completed the curve. */
        async function onCurve(who, side, amount) {
          const blocks = w.B.slot() - t0.slot, secs = w.B.time() - t0.time; let before, r, after;
          try { before = await w.counters(coin); r = await w.trade(coin, who.kp, side, amount, 5000); after = await w.counters(coin); } catch (e) { refused(e); return ''; }
          tally.trades++; const ev = swapEvent(w.B, coder, r.signature); const q = r.quote;
          if (!ev) { differ({ what: "the swap's own event", got: 'none in the transaction', model: 'one', coin: coinOf }); return q.completes ? 'complete' : ''; }
          const t = big(ev.swapResult.tradingFee), p = big(ev.swapResult.protocolFee), rf = big(ev.swapResult.referralFee), fees = t + p + rf;
          const out = big(ev.swapResult.outputAmount), taken = big(ev.swapResult.includedFeeInputAmount), afterFee = big(ev.swapResult.excludedFeeInputAmount);
          const base = side === 'buy' ? taken : out + fees; /* what the fee is charged on: the SOL a buy brings, the SOL a sell gets before the fee */
          if (side === 'buy') who.coins += out; else who.coins -= taken;
          cases.push({ line: `trade ${tax} ${shield} ${creatorSide} ${blocks} ${secs} ${base} ${ev.hasReferral ? 1 : 0}`, check(a, line) {
            const [period, numerator, fee, trading, protocol, referral, creator, platform] = a.map(BigInt); const at = { line, side, blocks, seconds: secs };
            /* the chain: the program's own event */
            same('the fee the pool charged', fees, fee, at); same("the creator's and the platform's part of the fee", t, trading, at); same("Meteora's part of the fee", p, protocol, at); same('the referral part of the fee', rf, referral, at);
            /* the chain: the pool's counters, before and after */
            same('what the pool counted as trading fee', after.trading - before.trading, trading, at); same("what the pool counted as Meteora's", after.protocol - before.protocol, protocol, at);
            same('what the pool set aside for the creator', after.creator - before.creator, creator, at); same('what the pool set aside for the platform', after.platform - before.platform, platform, at);
            /* the SDK: what was quoted, and what the site showed */
            same("the fee Meteora's SDK quoted", big(q.fee.total), fee, at); same("the trading fee Meteora's SDK quoted", big(q.fee.trading), trading, at); same("Meteora's part as its SDK quoted it", big(q.fee.protocol), protocol, at); same("the referral part Meteora's SDK quoted", big(q.fee.referral), referral, at);
            same('the fee the site showed, as a numerator', BigInt(q.numerator), numerator, at); same('whether the site said the schedule had settled', q.settled, period >= BigInt(plan.periods), at);
            /* and that it adds up */
            if (side === 'buy') { same('what reached the curve of a buy', after.reserve - before.reserve, base - fee, at); same('what the program says reached the curve', afterFee, base - fee, at); same("the coins Meteora's SDK quoted", big(q.out), out, at); same('the SOL the site said the buy would take', big(q.used), taken, at); }
            else { same('what left the curve for a sell', before.reserve - after.reserve, base, at); same("the SOL Meteora's SDK quoted for a sell", big(q.out), out, at); }
          } });
          return q.completes ? 'complete' : '';
        }
        /** Graduate the coin, and hold the raise to the model. */
        async function graduate() {
          w.B.nextSlot(2); const anyone = w.wallet(5);
          for (let i = 0; i < 8; i++) { const g = await w.chain.prepareGraduate({ coin: coin.id, owner: anyone.publicKey.toBase58() }); if (g.done) break; await w.chain.submit(g.txId, sign(g.transaction, anyone)); w.B.nextSlot(2); }
          const kept = w.store.get(coin.id).chain; if (!kept.dammPool) { differ({ what: 'the coin after graduation', got: 'no graduated pool', model: 'a graduated pool', coin: coinOf }); return false; }
          dammPool = new PublicKey(kept.dammPool); tally.graduations++;
          const view = await w.chain.walletView(coin.id, w.fee.publicKey.toBase58()); const vp = (await w.chain.client.state.getPool(pool)).poolState; const st = await cp.fetchPoolState(dammPool);
          cases.push({ line: `raise ${coin.chain.threshold} ${plan.raiseFee}`, check(a, line) {
            const [, raiseFee, meteora, locked] = a.map(BigInt); const at = { line };
            /* what the curve's own vault still holds, less the fees nobody has claimed yet, what was raised past the threshold and Meteora's part: the platform's part of the raise */
            const left = held(w.B, vp.quoteVault) - (big(vp.creatorQuoteFee) + big(vp.partnerQuoteFee) + big(vp.protocolQuoteFee)) - (big(vp.quoteReserve) - BigInt(coin.chain.threshold)) - big(vp.protocolMigrationQuoteFeeAmount);
            same("what the curve's vault holds for the platform of the raise", left, raiseFee, at); same('what the site says waits for the platform of the raise', big(view.claimable.raise), raiseFee, at);
            same("what Meteora's program keeps of the SOL that graduates", big(vp.protocolMigrationQuoteFeeAmount), meteora, at); same('the SOL in the graduated pool', big(st.tokenBAmount), locked, at);
            same('whether all the liquidity but one unit is locked for good', big(st.liquidity) - big(st.permanentLockLiquidity) <= 1n, true, at);
          } });
          return true;
        }
        /** One trade in the graduated pool. */
        async function inPool(who, side, amount) {
          let s0, v0, r, s1, v1;
          try { s0 = await cp.fetchPoolState(dammPool); v0 = held(w.B, s0.tokenBVault); r = await w.trade(coin, who.kp, side, amount, 5000); s1 = await cp.fetchPoolState(dammPool); v1 = held(w.B, s1.tokenBVault); } catch (e) { refused(e); return; }
          tally.trades++; const q = r.quote; const lp = big(s1.metrics.totalLpBFee) - big(s0.metrics.totalLpBFee), pr = big(s1.metrics.totalProtocolBFee) - big(s0.metrics.totalProtocolBFee), fees = lp + pr;
          const base = side === 'buy' ? v1 - v0 : v0 - v1 + fees; if (side === 'buy') who.coins += big(q.out); else who.coins -= amount;
          cases.push({ line: `pool ${tax} ${base}`, check(a, line) {
            const [numerator, fee, trading, protocol] = a.map(BigInt); const at = { line, side, pool: 'graduated' };
            same('the fee the graduated pool charged', fees, fee, at); same("the liquidity's part of it", lp, trading, at); same("Meteora's part of it", pr, protocol, at);
            same("the fee Meteora's SDK quoted in the graduated pool", big(q.fee.total), fee, at); same('the fee the site showed, as a numerator', BigInt(q.numerator), numerator, at);
            if (side === 'buy') same('the SOL the site said the buy would take', big(q.used), base, at); else same("the SOL Meteora's SDK quoted for a sell", big(q.out), v0 - v1, at);
          } });
        }

        const trades = 12 + below(rnd, 44);
        for (let i = 0; i < trades && more() && phase === 'curve'; i++) {
          step(); const who = pick(rnd, traders); const sell = who.coins > 0n && rnd() < 0.35;
          const amount = sell ? (rnd() < 0.2 ? who.coins : who.coins * BigInt(1 + below(rnd, 1000)) / 1000n) : buySize(); if (amount <= 0n) continue;
          if (await onCurve(who, sell ? 'sell' : 'buy', amount) === 'complete') phase = 'complete';
        }
        if (phase === 'curve' && more() && rnd() < gradChance) { step(); const whale = { kp: w.wallet(raises / 1e9 * 2 + 20), coins: 0n }; traders.push(whale); if (await onCurve(whale, 'buy', BigInt(raises) * 2n) === 'complete') phase = 'complete'; }
        if (phase === 'complete' && await graduate()) {
          for (let i = 0, n = 4 + below(rnd, 10); i < n && more(); i++) {
            w.B.nextSlot(1 + below(rnd, 50)); const who = pick(rnd, traders); const sell = who.coins > 0n && rnd() < 0.4;
            const amount = sell ? who.coins * BigInt(1 + below(rnd, 400)) / 1000n : buySize(); if (amount > 0n) await inPool(who, sell ? 'sell' : 'buy', amount);
          }
        }

        /* the model's answers, all of this coin's at once */
        let answers; try { answers = await askModel(modelFile, cases.map(c => c.line)); } catch (e) { differ({ what: 'the model program', got: String(e?.message || e).slice(0, 200), model: 'an answer for every line', coin: coinOf }); continue; }
        cases.forEach((c, i) => { let a = answers[i]; if (tamper) a = tamper(c.line, a, i); if (/^err\b/.test(a) || !/^\d+( \d+)*$/.test(a)) { tally.compared++; differ({ what: "the model program's answer", got: a.slice(0, 120), model: 'numbers', line: c.line, coin: coinOf }); return; } c.check(a.split(' '), c.line); });
        if (onProgress) onProgress(tally);
      }
    } finally { try { fs.rmSync(w.dir, { recursive: true, force: true }); } catch { /* a folder under the system's temporary folder */ } }
  }
  tally.seconds = Math.round((Date.now() - started) / 1000); tally.reasons = Object.fromEntries(Object.entries(tally.reasons).sort((x, y) => y[1] - x[1]).slice(0, 6));
  return tally;
}

/** Add the tallies of several processes into one. */
export function addTallies(list) {
  const sum = { seed: list.map(t => t.seed).join(','), launches: 0, trades: 0, graduations: 0, refused: 0, compared: 0, differences: 0, first: null, reasons: {}, seconds: 0 };
  for (const t of list) { for (const k of ['launches', 'trades', 'graduations', 'refused', 'compared', 'differences']) sum[k] += t[k]; sum.first ||= t.first; sum.seconds = Math.max(sum.seconds, t.seconds); for (const [k, v] of Object.entries(t.reasons || {})) sum.reasons[k] = (sum.reasons[k] || 0) + v; }
  return sum;
}

/** Why the random tests cannot run here, or '': they need the local chain (npm run chain:fixture), the kernel program and the model program. */
export async function fuzzMissing() {
  if (noChain) return String(noChain);
  return (await findModel()) ? '' : 'no model program for this platform (lean/bin): run npm run lean:build';
}

/** The same run in `jobs` processes, each with its own seed, added up. */
export function runJobs({ seed, seconds, maxTrades, jobs, onProgress = null }) {
  const file = fileURLToPath(import.meta.url); const live = new Array(jobs).fill(null);
  return Promise.all(Array.from({ length: jobs }, (_, i) => new Promise((resolve, reject) => {
    const child = fork(file, ['--child'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }); let done = false;
    child.on('message', m => { if (m?.progress) { live[i] = m.progress; if (onProgress) onProgress(addTallies(live.filter(Boolean))); } if (m?.result) { done = true; resolve(m.result); } if (m?.error) { done = true; reject(new Error(m.error)); } });
    child.on('exit', code => { if (!done) reject(new Error(`a process of the random tests ended with ${code} and no result`)); });
    child.send({ seed: jobs > 1 ? `${seed}/${i + 1}` : seed, seconds, maxTrades: Number.isFinite(maxTrades) ? Math.ceil(maxTrades / jobs) : null });
  }))).then(addTallies);
}

const here = process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1]);
if (here && process.argv.includes('--child')) {
  process.on('message', async m => {
    try { const model = await findModel(); let last = 0;
      const result = await runFuzz({ seed: m.seed, seconds: m.seconds, maxTrades: m.maxTrades ?? Infinity, modelFile: model.file, onProgress: t => { if (Date.now() - last > 2000) { last = Date.now(); process.send({ progress: { ...t, first: null } }); } } });
      process.send({ result }, () => process.exit(0));
    } catch (e) { process.send({ error: String(e?.stack || e).slice(0, 600) }, () => process.exit(1)); }
  });
} else if (here) {
  const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback; };
  const why = await fuzzMissing(); if (why) { console.error(`fuzz: cannot run here: ${why}`); process.exit(2); }
  const trades = arg('trades', ''); const maxTrades = /^\d+$/.test(trades) ? Number(trades) : Infinity; const seconds = Number(arg('seconds', Number.isFinite(maxTrades) ? 86_400 : 30));
  const jobs = Math.max(1, Math.min(16, Number(arg('jobs', Math.max(1, os.availableParallelism() - 1))) || 1)); const seed = arg('seed', new Date().toISOString().slice(0, 10)); const quiet = process.argv.includes('--quiet');
  if (!(seconds > 0)) { console.error('fuzz: --seconds takes a number of seconds'); process.exit(2); }
  const model = await findModel(); const n = v => v.toLocaleString('en-US'); let said = 0;
  if (!quiet) console.log(`fuzz: seed ${seed}, ${Number.isFinite(maxTrades) ? `${n(maxTrades)} trades` : `${seconds} s`}, ${jobs} process${jobs === 1 ? '' : 'es'}; the model program ${model.version}, built with Lean ${model.lean}`);
  const t = await runJobs({ seed, seconds, maxTrades, jobs, onProgress: quiet ? null : p => { if (Date.now() - said > 5000) { said = Date.now(); console.log(`fuzz: ${n(p.trades)} trades on ${n(p.launches)} launches so far, ${n(p.compared)} numbers compared, ${n(p.differences)} differences`); } } });
  const out = arg('json', ''); if (out) fs.writeFileSync(out, JSON.stringify(t, null, 2) + '\n');
  console.log(`fuzz: ${n(t.trades)} random trades on ${n(t.launches)} random launches (${n(t.graduations)} taken through graduation, ${n(t.refused)} trades the pool turned away) in ${t.seconds} s. ${n(t.compared)} numbers compared: ${t.differences === 0 ? 'no difference.' : `${n(t.differences)} DIFFERENCES.`}`);
  if (!quiet && Object.keys(t.reasons).length) console.log(`fuzz: turned away, in the site's words: ${Object.entries(t.reasons).map(([k, v]) => `${v}× "${k}"`).join('; ')}`);
  if (t.differences) { console.log(`fuzz: the first difference:\n${JSON.stringify(t.first, null, 2)}`); process.exit(1); }
  process.exit(0);
}

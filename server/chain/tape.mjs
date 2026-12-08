// The tape: every trade of every coin, read from the chain, and who holds each coin.
//
// A pool changes with every trade. THUS reads all its pools in one call (market.mjs `progress`), and for each pool that moved it asks
// the chain which transactions touched it since the last one it has. Each is read once, and the swap in it is taken from the
// program's own event: who traded, how much SOL, how many coins, and the price it left. Nothing here is counted from what this site
// sent. A trade made through any site or bot is on the tape, and a trade made here is on it only once the chain shows it.
//
// No pool keeps another waiting. A pass gives each pool a share, and a transaction the endpoint will not hand out holds back only
// its own pool: after three passes it is passed over, the tape goes on, keeps its signature and asks for it again later. What stands
// in the way at any moment is said by `status` (GET /api/tape). Transactions are asked for in the plainest way a node serves them
// (txread.mjs), whatever format they were sent in.
//
// What is kept is small: three files a coin under <data>/tape, named by the coin's mint. One says where its tape stands, one holds
// its last THUS_TAPE_KEEP trades (a quarter more at the most), one its largest THUS_TAPE_HOLDERS holders. Volume, the change over a
// day, the candles of a chart and the line on a card are worked out from that when they are asked for.
import fs from 'node:fs';
import path from 'node:path';
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { DBC_PROGRAM, DAMM_V2_PROGRAM } from './builds.mjs';
import { flat, makeReader, endpointTrouble } from './txread.mjs';

const EVENT = 'e445a52e51cb9a1d'; /* the eight bytes an Anchor program puts in front of an event it emits by calling itself */
/* Meteora's curve program says one swap in several events, an older shape beside a newer one. The first of these that a transaction
   carries is the one read, so a swap is never counted twice. */
const CURVE_SWAPS = ['evtSwap2', 'evtSwap2WithTransferHook', 'evtSwap3', 'evtSwap3WithTransferHook', 'evtSwap'];
export const STEPS = [60, 300, 900, 3600, 14400, 86400];
const DAY = 86400;
const big = v => BigInt(v?.toString?.() ?? v ?? 0);
const within = (v, lo, hi, fallback) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : fallback; };
/** The whole supply at a pool's price, in lamports: price = (√P / 2^64)², in lamports a raw unit. */
export const capOf = (sqrtPrice, supplyRaw) => (BigInt(sqrtPrice) * BigInt(sqrtPrice) * BigInt(supplyRaw)) >> 128n;

/** The events an Anchor program emitted in a transaction, decoded: [{ program, name, data }]. `coders` is { <program id>: coder }.
 *  `tx` is a node's answer to getTransaction in either encoding, or the one shape txread.mjs makes of it. */
export function eventsIn(tx, coders) {
  const out = [];
  for (const ix of flat(tx)?.inner || []) {
    const coder = coders[ix.program]; if (!coder) continue;
    let data; try { data = Buffer.from(bs58.decode(ix.data)); } catch { continue; }
    if (data.length < 16 || data.subarray(0, 8).toString('hex') !== EVENT) continue;
    try { const ev = coder.events.decode(data.subarray(8).toString('base64')); if (ev) out.push({ program: ix.program, name: ev.name, data: ev.data }); } catch { /* an event this SDK does not know: not a swap it can read */ }
  }
  return out;
}

/** One swap on the curve, as its event says it. A buy pays SOL (the fee in it) and gets coins; a sell gives coins and gets SOL (the fee already off). */
function curveSwap(name, d) {
  const buy = Number(d.tradeDirection) === 1; const r = d.swapResult; let amountIn, amountOut, fees, sqrt;
  if (name.startsWith('evtSwap2')) { amountIn = r.includedFeeInputAmount; amountOut = r.outputAmount; fees = r; sqrt = r.nextSqrtPrice; }
  else if (name.startsWith('evtSwap3')) { amountIn = d.excludedTransferFeeAmountIn; amountOut = d.excludedTransferFeeAmountOut; fees = d; sqrt = d.nextSqrtPrice; }
  else { amountIn = d.amountIn ?? r.actualInputAmount; amountOut = r.outputAmount; fees = r; sqrt = r.nextSqrtPrice; }
  return { buy, sol: buy ? big(amountIn) : big(amountOut), units: buy ? big(amountOut) : big(amountIn), fee: big(fees.tradingFee) + big(fees.protocolFee) + big(fees.referralFee), sqrt: big(sqrt) };
}
/** One swap in a graduated pool. The coin is the pool's token A and SOL its token B, so A to B is a sell. The fee is counted where the
 *  pool takes it in SOL, which is how THUS's pools are set up. */
function poolSwap(d) {
  const buy = Number(d.tradeDirection) === 1; const r = d.swapResult;
  const fee = Number(d.collectFeeMode) === 1 ? big(r.claimingFee ?? r.lpFee) + big(r.protocolFee) + big(r.compoundingFee ?? r.partnerFee) + big(r.referralFee) : 0n;
  return { buy, sol: buy ? big(r.includedFeeInputAmount) : big(r.outputAmount), units: buy ? big(r.outputAmount) : big(r.includedFeeInputAmount), fee, sqrt: big(r.nextSqrtPrice) };
}
/** What a pool's two vaults gained and lost in a transaction: the way to read a swap whose event this SDK does not know. Coins out and
 *  SOL in is a buy, the other way round a sell, anything else is not a swap. */
function byVaults(f, vaults) {
  if (!vaults?.[0] || !vaults?.[1]) return null; const at = [f.keys.indexOf(vaults[0]), f.keys.indexOf(vaults[1])]; if (at[0] < 0 || at[1] < 0) return null;
  const held = (balances, i) => { const e = balances.find(x => Number(x?.accountIndex) === i); return e ? BigInt(e.uiTokenAmount?.amount ?? 0) : 0n; };
  const coins = held(f.post, at[0]) - held(f.pre, at[0]); const sol = held(f.post, at[1]) - held(f.pre, at[1]);
  if (coins < 0n && sol > 0n) return { buy: true, sol, units: -coins }; if (coins > 0n && sol < 0n) return { buy: false, sol: -sol, units: coins };
  return null;
}

/** The swaps of one transaction in one coin's pool, in the order they happened. `on` is 'curve' or 'pool', `address` the pool's own,
 *  `vaults` its two token accounts (coin, SOL) when they are known. Amounts are whole lamports and raw units. It answers for any
 *  transaction a node hands out: one it cannot make a trade of has none. */
export function swapsIn(tx, { coders, on, address, vaults = null, supplyRaw }) {
  const f = flat(tx); if (!f || f.failed) return [];
  /* The wallet's address as one plain string. A base58 text is put together a letter at a time, and kept that way it takes ten
     times the room: twenty thousand trades of a coin are held in memory. */
  const by = Buffer.from(f.payer, 'latin1').toString('latin1'); const sig = f.signature; const t = f.blockTime; const slot = f.slot;
  let swaps = [];
  /* The program's own event first. Where it is not there or cannot be read (a build of the program newer than this SDK), what the
     pool's two vaults gained and lost says the trade, without its fee. */
  try {
    const mine = eventsIn(f, coders).filter(e => e.program === (on === 'curve' ? DBC_PROGRAM : DAMM_V2_PROGRAM) && String(e.data?.pool) === address);
    if (on === 'curve') { const name = CURVE_SWAPS.find(n => mine.some(e => e.name === n)); if (name) swaps = mine.filter(e => e.name === name).map(e => curveSwap(e.name, e.data)); }
    else swaps = mine.filter(e => e.name === 'evtSwap2').map(e => poolSwap(e.data));
    swaps = swaps.filter(s => s.sol > 0n && s.units > 0n);
  } catch { swaps = []; }
  let approx = false;
  if (!swaps.length) { let v = null; try { v = byVaults(f, vaults); } catch { v = null; } if (v) { swaps = [{ ...v, fee: 0n, sqrt: 0n }]; approx = true; } }
  return swaps.filter(s => s.sol > 0n && s.units > 0n).map((s, n) => ({ t, slot, buy: s.buy, sol: Number(s.sol), units: Number(s.units), fee: Number(s.fee),
    /* the supply at the price the trade left. Where only the vaults could be read, at the price the trade itself was made at */
    cap: (s.sqrt > 0n ? capOf(s.sqrt, supplyRaw) : s.sol * BigInt(supplyRaw) / s.units).toString(), by, sig, n, on, ...(approx ? { approx: true } : {}) }));
}

const pack = x => [x.t, x.slot, x.buy ? 1 : 0, x.sol, x.units, x.cap, x.fee, x.by, x.sig, x.n, x.on === 'pool' ? 1 : 0, x.approx ? 1 : 0];
const unpack = a => ({ t: a[0], slot: a[1], buy: a[2] === 1, sol: a[3], units: a[4], cap: String(a[5]), fee: a[6], by: a[7], sig: a[8], n: a[9], on: a[10] === 1 ? 'pool' : 'curve', ...(a[11] ? { approx: true } : {}) });
const SOL = 1e9;
const solOfCap = cap => Number(BigInt(cap)) / SOL;

/** Candles from trades in time order. Each is [start, open, high, low, close, volume, trades]: the four prices are the whole supply in
 *  SOL, the volume is SOL. A candle opens where the one before it closed (the first, where the coin opened), and a stretch with no
 *  trade has no candle. */
export function candlesOf(trades, { step, limit = 300, open = 0 }) {
  const out = []; let last = open; let cur = null;
  for (const x of trades) {
    const start = Math.floor(x.t / step) * step; const price = solOfCap(x.cap);
    if (!cur || cur[0] !== start) { cur = [start, last, last, last, last, 0, 0]; out.push(cur); }
    cur[2] = Math.max(cur[2], price); cur[3] = Math.min(cur[3], price); cur[4] = price; cur[5] += x.sol; cur[6] += 1; last = price;
  }
  /* the volume was added up in whole lamports and is said in SOL */
  return out.slice(-limit).map(c => [c[0], c[1], c[2], c[3], c[4], c[5] / SOL, c[6]]);
}

/** `scrub` takes anything of the endpoint's address out of a text before it is logged or shown: the engine hands it in. */
export function openTape({ conn, client, cp, cfg, store, dataDir, env = process.env, log = console.log, now = Date.now, overview, poolAuthorities = {}, perPass = 240, scrub = t => t }) {
  const enabled = !/^(0|false|off|no)$/i.test(String(env.THUS_TAPE ?? '1').trim());
  const everyMs = within(env.THUS_TAPE_SECONDS, 5, 900, 15) * 1000; const keep = within(env.THUS_TAPE_KEEP, 10, 200_000, 20_000); const reach = within(env.THUS_TAPE_BACKFILL, 10, 100_000, 5000);
  const rps = within(env.THUS_TAPE_RPS, 1, 1000, 5); const kept = within(env.THUS_TAPE_HOLDERS, 20, 20_000, 1000);
  const dir = path.join(dataDir, 'tape'); if (enabled) fs.mkdirSync(dir, { recursive: true });
  const coders = { [DBC_PROGRAM]: client.state.program.coder, [DAMM_V2_PROGRAM]: cp._program.coder };
  const tapes = new Map(); let asked = 0; let ran = 0; let running = false; let timer = null; const noted = new Map();
  const note = (key, text) => { if (now() - (noted.get(key) || 0) < 600_000) return; noted.set(key, now()); log(text); };
  const reader = enabled ? makeReader(conn) : null;
  /** A text of what went wrong, fit to be logged and to be shown to anybody: one line, no address in it, not long. */
  const clean = text => String(scrub(String(text ?? ''))).replace(/https?:\/\/\S+/gi, '(an address)').replace(/\s+/g, ' ').trim().slice(0, 200);
  /* Three files a coin. <mint>.json says where its tape stands: the last transaction read of its curve and of its pool, and how many
     hold it. <mint>.trades holds its trades, a line each, and is only ever added to: a trade costs one short line written, however
     long the tape is. It is written afresh when the oldest trades are dropped, and when a line in it turned out to be broken.
     <mint>.holders is the list of its holders as last counted, written when they are counted. */
  const fileOf = mint => path.join(dir, `${mint}.json`); const logOf = mint => path.join(dir, `${mint}.trades`); const peopleOf = mint => path.join(dir, `${mint}.holders`);
  const blank = () => ({ last: '', slot: 0, mark: '', full: true, synced: false, from: 0 });
  const keyOfTrade = x => `${x.sig}:${x.n}:${x.on}`; const lineOf = x => JSON.stringify(pack(x));
  /* what the tape knows of the endpoint: the last transaction it handed out (asked for again when it hands out none, to tell an
     endpoint that serves no transactions from a transaction it will not serve), and what is wrong with it as a whole, if anything */
  let passNo = 0; let handed = 0; let strikes = []; let goodAt = 0; let goodSig = ''; let down = null; let downSince = 0; let lostPass = -1; let deafSince = 0; let hurry = false;

  /** A coin's holders as they were last counted: from their own file, or from what a tape before this one kept beside the trades. */
  function peopleFrom(mint, summary) {
    try {
      if (fs.existsSync(peopleOf(mint))) {
        const p = JSON.parse(fs.readFileSync(peopleOf(mint), 'utf8'));
        if (p?.mint === mint && Array.isArray(p.rows) && Number.isFinite(Number(p.at))) { const rows = p.rows.filter(r => Array.isArray(r) && typeof r[0] === 'string').map(r => [r[0], String(r[1])]); return { at: Number(p.at), count: Number(p.count) || 0, listed: Number(p.listed) || rows.length, ...(p.more ? { more: true } : {}), rows }; }
      }
    } catch { /* counted again */ }
    if (!summary || !Number.isFinite(Number(summary.at))) return null;
    const top = Array.isArray(summary.top) ? summary.top.filter(r => r && typeof r.owner === 'string').map(r => [r.owner, String(r.amount)]) : [];
    /* a count without its list (or with the twenty that 0.5.0 kept) is shown, and the holders are counted again at the first chance */
    return { at: Number(summary.at), count: Number(summary.count) || 0, listed: top.length, ...(summary.more ? { more: true } : {}), rows: top, again: true };
  }

  /** A coin's tape, read from its files the first time it is asked for. */
  function load(coin) {
    const mint = coin.chain.mint; const hit = tapes.get(mint); if (hit) return hit;
    /* a tape that starts from nothing writes its file of trades afresh: lines left behind by a tape before it would be read as its own */
    let tp = { v: 2, mint, curve: blank(), pool: blank(), trades: [], holders: null, changedAt: 0, dirty: false, fresh: [], rewrite: true, people: false, q: {}, problem: {}, served: {} };
    try {
      if (enabled && fs.existsSync(fileOf(mint))) {
        const d = JSON.parse(fs.readFileSync(fileOf(mint), 'utf8'));
        if (d?.v === 2 && d.mint === mint) {
          const trades = []; const had = new Set(); let broken = false;
          for (const line of fs.existsSync(logOf(mint)) ? fs.readFileSync(logOf(mint), 'utf8').split('\n') : []) {
            if (!line) continue; let x = null; try { const row = JSON.parse(line); if (Array.isArray(row) && row.length >= 11) x = unpack(row); } catch { x = null; }
            /* a line cut short when the server stopped in the middle of writing it, or one written twice: left out, and the file is written afresh */
            if (!x || had.has(keyOfTrade(x))) { broken = true; continue; } had.add(keyOfTrade(x)); trades.push(x);
          }
          trades.sort((x, y) => x.slot - y.slot);
          tp = { ...tp, curve: { ...blank(), ...d.curve }, pool: { ...blank(), ...d.pool }, trades, holders: peopleFrom(mint, d.holders), changedAt: Number(d.changedAt) || 0, rewrite: broken };
        }
      }
    } catch (e) { tp.rewrite = true; note(`read:${mint}`, `[thus] the tape of ${coin.ticker} could not be read and is started again: ${String(e?.message || e).slice(0, 120)}`); }
    if (tp.trades.length > keep * 1.25) { tp.trades = tp.trades.slice(-keep); tp.curve.full = false; tp.rewrite = true; }
    if (!goodSig && tp.trades.length) goodSig = tp.trades[tp.trades.length - 1].sig;
    tp.seen = new Set(tp.trades.slice(-4000).map(keyOfTrade)); tapes.set(mint, tp); return tp;
  }
  function save(tp) {
    if (!enabled || (!tp.dirty && !tp.fresh.length && !tp.rewrite && !tp.people)) return;
    try {
      /* the trades first, then where the tape stands: a server that stops in between reads those transactions again and finds it has them */
      if (tp.rewrite) { const tmp = `${logOf(tp.mint)}.${process.pid}.tmp`; fs.writeFileSync(tmp, tp.trades.map(lineOf).join('\n') + (tp.trades.length ? '\n' : '')); fs.renameSync(tmp, logOf(tp.mint)); }
      else if (tp.fresh.length) fs.appendFileSync(logOf(tp.mint), tp.fresh.map(lineOf).join('\n') + '\n');
      tp.fresh = []; tp.rewrite = false;
      const h = tp.holders;
      if (tp.people && h) { const tmp = `${peopleOf(tp.mint)}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ v: 1, mint: tp.mint, at: h.at, count: h.count, listed: h.listed, ...(h.more ? { more: true } : {}), rows: h.rows }) + '\n'); fs.renameSync(tmp, peopleOf(tp.mint)); }
      tp.people = false;
      const file = fileOf(tp.mint); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ v: 2, mint: tp.mint, curve: tp.curve, pool: tp.pool, changedAt: tp.changedAt, holders: h ? { at: h.at, count: h.count, ...(h.more ? { more: true } : {}) } : null }) + '\n'); fs.renameSync(tmp, file); tp.dirty = false;
    } catch (e) { note(`write:${tp.mint}`, `[thus] a tape could not be written: ${String(e?.message || e).slice(0, 120)}`); }
  }

  /* The tape's own calls are spaced out, so that it never takes more of the endpoint than THUS_TAPE_RPS calls a second: the same
     endpoint quotes and sends the trades people make. */
  const gap = 1000 / rps; let free = 0;
  const pace = async () => { if (gap < 2) return; const t = Date.now(); const at = Math.max(t, free); free = at + gap; if (at > t) await new Promise(r => { setTimeout(r, at - t); }); };

  /** The signatures that touched an address since `last`, oldest first. No more than the newest `reach` are taken at once, and `full`
   *  says whether those were all there are. */
  async function signaturesSince(address, last) {
    const all = []; let before = ''; let ended = false;
    for (;;) {
      await pace(); const page = await reader.signatures(address, { limit: 1000, before, until: last });
      all.push(...page); if (page.length < 1000) { ended = true; break; } if (all.length >= reach) break; before = page[page.length - 1].signature;
    }
    return { list: all.slice(0, reach).reverse(), full: ended && all.length <= reach };
  }
  const trouble = e => { down = { text: clean(e?.message || e), at: now() }; if (!downSince) downSince = now(); lostPass = passNo; };
  const lost = () => lostPass === passNo;
  /* In the order the chain made them: a curve's trades all come before its graduated pool's, whichever was read first here. The oldest
     trades are dropped a quarter of the tape at a time, so that the file is written afresh once in a long while and not with every trade. */
  const order = tp => { tp.trades.sort((a, b) => a.slot - b.slot); if (tp.trades.length > keep * 1.25) { tp.trades = tp.trades.slice(-keep); tp.curve.full = false; tp.rewrite = true; tp.seen = new Set(tp.trades.slice(-4000).map(keyOfTrade)); } };
  /** The trades of one transaction that was handed out, put on the tape. `d` is the pool it was read for, `s` its entry in the list
   *  of signatures. Answers how many trades were new. */
  function take(d, tx, s) {
    const { coin, tp, on } = d; let found = []; let added = 0;
    try { found = swapsIn(tx, { coders, on, address: d.address, vaults: d.vaults, supplyRaw: coin.plan.supplyRaw }); }
    catch (e) { note(`swap:${tp.mint}`, `[thus] a transaction of ${coin.ticker} was handed out and no trade could be made of it (${s.sig}): ${clean(e?.message || e)}`); }
    for (const x of found) {
      /* the block's own time; where a node gives none, the time the transaction was read */
      if (!x.t) x.t = s.t || Math.floor(now() / 1000); if (!x.sig) x.sig = s.sig; const key = keyOfTrade(x); if (tp.seen.has(key)) continue;
      tp.seen.add(key); tp.trades.push(x); tp.fresh.push(x); added++; tp.changedAt = now(); if (!tp[on].from) tp[on].from = x.t;
    }
    return added;
  }
  /** Bring one side of a coin's tape (its curve, or its graduated pool) up to the chain, reading no more than `budget` transactions.
   *  Answers { whole, read, stuck, lost }. `whole`: everything new was read. `stuck`: a transaction would not be read, so this pool
   *  waits for the next pass and the others go on. `lost`: the endpoint itself is in trouble, and the pass ends. What is left is read
   *  on a later pass from where this one stopped: the list of what is still to be read is kept between passes. */
  async function sync(d, budget) {
    const { tp, on, address, mark } = d; const side = tp[on]; let read = 0; let added = 0; let whole = false; let stuck = false;
    try {
      for (;;) {
        let q = tp.q[on];
        if (!q || !q.list.length) {
          /* Everything that was listed has been read. A list made in this pass was made after the pools were looked at, so whatever
             moved this pool is in it. A list from an earlier pass is not the last word, and the chain is asked once more. */
          if (q && q.pass === passNo) { whole = true; break; }
          const first = !side.last; const { list, full } = await signaturesSince(address, side.last);
          /* Whether the tape reaches back to the pool's first transaction: said of the first reading, and taken back by a later one
             that found more new transactions than one reading takes (the server was away for a long time). */
          if (first || !full) side.full = full;
          q = tp.q[on] = { pass: passNo, list: list.map(s => ({ sig: String(s.signature), slot: Number(s.slot) || 0, t: Number(s.blockTime) || 0, bad: s.err !== null && s.err !== undefined })) };
          if (!q.list.length) { whole = true; break; }
        }
        const s = q.list[0];
        /* An endpoint that hands back transactions from before the last one read (it did not stop at the one it was told to stop at)
           is not followed there: a side is read forwards only. */
        if (side.slot && s.slot < side.slot) { q.list.shift(); continue; }
        /* a transaction that failed on the chain traded nothing, and is not asked for */
        if (!s.bad) {
          if (read >= budget) break;
          await pace(); read++; let tx;
          try { tx = await reader.read(s.sig); }
          catch (e) { if (endpointTrouble(e)) trouble(e); else { stuck = true; strikes.push({ d, sig: s.sig, text: clean(e?.message || e) }); } break; }
          if (!tx || tx.bare) { stuck = true; strikes.push({ d, sig: s.sig, text: tx ? 'the endpoint hands it out without what it did' : 'the endpoint lists it and does not hand it out' }); break; }
          handed++; goodAt = now(); goodSig = s.sig; added += take(d, tx, s);
        }
        q.list.shift(); if (side.miss) delete side.miss; side.last = s.sig; side.slot = Math.max(side.slot || 0, s.slot); side.read = (side.read || 0) + 1; tp.dirty = true;
      }
    } catch (e) {
      /* the list of signatures itself could not be had */
      if (endpointTrouble(e)) trouble(e); else { stuck = true; tp.problem[on] = { text: clean(e?.message || e), at: now() }; }
    }
    if (whole) { side.synced = true; side.mark = mark; tp.dirty = true; delete tp.problem[on]; }
    if (added) order(tp);
    return { whole, read, stuck, lost: lost() };
  }
  /** What to make of the transactions that would not be read in this pass. One that the endpoint will not hand out on three passes,
   *  while it does hand out others, is passed over: the tape goes on from behind it, keeps its signature, and asks for it again
   *  later (`mend`). While the endpoint hands out nothing at all, nothing is passed over: that is the endpoint's trouble and not the
   *  transaction's, and a tape that passed everything over would look whole and be empty. Answers the pools that can go on. */
  const HOLES = 100; const STUCK_AT_MOST = 12;
  async function settle() {
    const struck = strikes; strikes = []; if (!struck.length) { deafSince = 0; return []; }
    let works = handed > 0;
    if (!works && goodSig) { try { await pace(); const tx = await reader.read(goodSig); works = Boolean(tx && !tx.bare); } catch { works = false; } }
    const freed = [];
    for (const m of struck) {
      const { coin, tp, on } = m.d; const side = tp[on]; tp.problem[on] = { signature: m.sig, text: m.text, at: now() };
      if (!works) continue;
      const n = side.miss?.sig === m.sig ? side.miss.n + 1 : 1; side.miss = { sig: m.sig, n }; tp.dirty = true;
      if (n >= 3) {
        const q = tp.q[on]; const s = q?.list[0]?.sig === m.sig ? q.list.shift() : null; if (!s) delete tp.q[on];
        side.holes = [...(side.holes || []), { sig: m.sig, slot: s?.slot || 0, at: now(), n: 0 }];
        /* more of them than are kept: the oldest is let go for good, and the tape says of itself that it is not whole */
        if (side.holes.length > HOLES) { side.holes = side.holes.slice(-HOLES); side.full = false; }
        delete side.miss; side.last = m.sig; if (s) side.slot = Math.max(side.slot || 0, s.slot); side.read = (side.read || 0) + 1; freed.push(m.d);
        log(`[thus] a transaction of ${coin.ticker} could not be read on three passes (${m.sig}: ${m.text}). The tape goes on without it and asks for it again later.`);
      }
      save(tp);
    }
    if (works) deafSince = 0;
    else { if (!deafSince) deafSince = now(); if (now() - deafSince >= 60_000) note('deaf', `[thus] the endpoint is not handing out transactions (${struck[0].text}): no trade can be read from it until it does`); }
    return freed;
  }
  /** Ask again for some of the transactions that were passed over: after ten minutes, then twenty, forty, and so on up to six hours.
   *  One that is handed out now is put on the tape where it belongs. `all` asks for every one of them, whenever it was last asked for. */
  async function mend(o, budget, all) {
    let tried = 0;
    for (const coin of store.all()) {
      if (!coin.chain) continue; const s = o[coin.id]; if (!s) continue; const tp = load(coin);
      for (const on of ['curve', 'pool']) {
        const side = tp[on]; if (!side.holes?.length) continue; const d = { coin, tp, on, address: on === 'curve' ? coin.chain.pool : coin.chain.dammPool, vaults: on === 'curve' ? s.vaults : s.dammVaults };
        for (const h of [...side.holes]) {
          if (tried >= budget) { save(tp); return tried; }
          if (!all && now() - (h.at || 0) < Math.min(6 * 3600_000, 600_000 * 2 ** Math.min(h.n || 0, 10))) continue;
          tried++; h.at = now(); h.n = (h.n || 0) + 1; tp.dirty = true; let tx = null;
          try { await pace(); tx = await reader.read(h.sig); } catch (e) { if (endpointTrouble(e)) { trouble(e); save(tp); return tried; } }
          if (!tx || tx.bare) continue;
          handed++; goodAt = now(); goodSig = h.sig; side.holes = side.holes.filter(x => x.sig !== h.sig); if (!side.holes.length) delete side.holes;
          if (take(d, tx, { sig: h.sig, slot: tx.slot || h.slot, t: tx.blockTime })) order(tp);
          log(`[thus] a transaction of ${coin.ticker} that was passed over has now been read (${h.sig})`);
        }
        save(tp);
      }
    }
    return tried;
  }

  /* ------------------------------------------------------------ who holds a coin */
  const authorities = { curve: poolAuthorities.curve || '', pool: poolAuthorities.pool || '' };
  /** Every wallet that holds a coin, read in one search: how many there are, and the largest THUS_TAPE_HOLDERS of them with what each
   *  holds. The curve's own unsold coins and the graduated pool's are in the list, named as what they are, and are not counted as holders. */
  let searchRefused = 0;
  /** Owner and amount of a token account, from its whole data or from the 40 bytes of it that were asked for. */
  const held = (data, byOwner) => { const d = Buffer.from(data); const at = d.length >= 72 ? 32 : 0; if (d.length < at + 40) return; const amount = d.readBigUInt64LE(at + 32); if (amount <= 0n) return; const owner = new PublicKey(d.subarray(at, at + 32)).toBase58(); byOwner.set(owner, (byOwner.get(owner) || 0n) + amount); };
  async function readHolders(coin) {
    const byOwner = new Map(); let whole = true;
    try {
      if (now() - searchRefused < 3600_000) throw new Error('the search was refused within the hour');
      const list = await conn.getProgramAccounts(TOKEN_PROGRAM_ID, { commitment: 'confirmed', filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: coin.chain.mint } }], dataSlice: { offset: 32, length: 40 } });
      for (const a of list) held(a.account.data, byOwner);
    } catch (e) {
      /* Some endpoints do not serve a search over the token program. Every node serves a coin's twenty largest accounts: with those
         the largest holders are known, and how many there are is known only when there are fewer than twenty. */
      if (now() - searchRefused >= 3600_000) { searchRefused = now(); note('search', `[thus] this endpoint does not search the token program (${clean(e?.message || e).slice(0, 90)}): holders are read as each coin's twenty largest accounts`); }
      const largest = (await conn.getTokenLargestAccounts(new PublicKey(coin.chain.mint), 'confirmed')).value || []; whole = largest.length < 20;
      const infos = await conn.getMultipleAccountsInfo(largest.map(v => v.address), 'confirmed'); for (const info of infos) if (info?.data) held(info.data, byOwner);
    }
    const rows = [...byOwner].sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0));
    /* `more` says the count is of the largest accounts only: there are at least that many holders. `listed` is how many accounts
       hold the coin, the curve's and the pool's among them; `rows` are the largest of those, each [wallet, raw units]. */
    return { at: now(), count: rows.filter(([owner]) => owner !== authorities.curve && owner !== authorities.pool).length, listed: rows.length, ...(whole ? {} : { more: true }), rows: rows.slice(0, kept).map(([owner, amount]) => [owner, amount.toString()]) };
  }
  const holding = new Map();
  /** A coin's holders. Read again when its tape has moved since the last reading and that reading is a minute old; `wait` false
   *  answers with what is kept and reads again in the background. */
  async function holders(coin, { wait = true } = {}) {
    const tp = load(coin); const h = tp.holders; const stale = !h || h.again || (tp.changedAt > h.at && now() - h.at > 60_000) || now() - h.at > 3600_000;
    if (!stale) return h;
    const fresh = holding.get(tp.mint) || readHolders(coin).then(v => { tp.holders = v; tp.dirty = true; tp.people = true; save(tp); return v; }).finally(() => holding.delete(tp.mint)); holding.set(tp.mint, fresh);
    /* A reading that fails is said in the log once a while. The reading before it, if there is one, is still the answer. */
    const said = fresh.catch(e => { note(`holders:${tp.mint}`, `[thus] the holders of ${coin.ticker} could not be read: ${clean(e?.message || e)}`); throw e; });
    if (!wait) { said.catch(() => undefined); return h; }
    try { return await said; } catch (e) { if (h) return h; throw e; }
  }
  /** A page of a coin's holders, the largest first: `limit` of them from `offset` on. Each row says its place in the list, the wallet,
   *  what it holds, that as a share of the supply, and what the wallet is where it is known (the curve, the pool, the creator, the
   *  platform). `top` is the first twenty whatever page was asked for. */
  async function holdersPage(coin, { limit = 20, offset = 0, wait = true } = {}) {
    const h = await holders(coin, { wait }); if (!h) return null; const n = within(limit, 1, 200, 20); const from = Math.min(within(offset, 0, 1_000_000, 0), Math.max(0, h.rows.length - 1));
    const supply = BigInt(coin.plan.supplyRaw); const share = amount => Number(BigInt(amount) * 1_000_000n / supply) / 1_000_000;
    const what = owner => (owner === authorities.curve ? 'curve' : owner === authorities.pool ? 'pool' : owner === coin.creator && owner === cfg.feeWallet ? 'creator and platform' : owner === coin.creator ? 'creator' : owner === cfg.feeWallet ? 'platform' : '');
    const rowsOf = (a, b) => h.rows.slice(a, b).map(([owner, amount], i) => ({ rank: a + i + 1, owner, amount, share: share(amount), what: what(owner) }));
    /* `total` is how many rows there are to page through; `listed` how many accounts hold the coin, which is more where only the largest are kept */
    return { at: h.at, count: h.count, ...(h.more ? { more: true } : {}), listed: h.listed, total: h.rows.length, offset: from, limit: n, holders: rowsOf(from, from + n), top: rowsOf(0, 20), now: now() };
  }

  /* ------------------------------------------------------------ one pass over every coin */
  /** Read what moved. A pass reads at most `perPass` transactions and the holders of a few coins. `force` reads the pools afresh,
   *  takes everything there is, and asks again for every transaction that was passed over. */
  let fresh = false; let current = null;
  /* one pass at a time: a pass asked for while one runs is not made, and one that is forced waits for the running one and then runs */
  const pass = (o = {}) => { if (!enabled) return Promise.resolve({ ran: false }); if (current) return o.force ? current.then(() => pass(o)) : Promise.resolve({ ran: false }); current = onePass(o).finally(() => { current = null; }); return current; };
  async function onePass({ force = false } = {}) {
    running = true; ran = now(); passNo++; handed = 0; strikes = []; let synced = 0, read = 0, people = 0; const anew = force || fresh; fresh = false;
    try {
      const o = await overview({ fresh: anew }); const due = [];
      for (const coin of store.all()) {
        if (!coin.chain) continue; const s = o[coin.id]; if (!s) continue; const tp = load(coin); let cap = 0n; try { cap = BigInt(s.cap || 0); } catch { cap = 0n; }
        if (!tp.curve.synced || (s.mark && s.mark !== tp.curve.mark)) due.push({ coin, tp, on: 'curve', address: coin.chain.pool, mark: s.mark, vaults: s.vaults, live: tp.curve.synced, cap });
        if (coin.chain.dammPool && s.dammMark && (!tp.pool.synced || s.dammMark !== tp.pool.mark)) due.push({ coin, tp, on: 'pool', address: coin.chain.dammPool, mark: s.dammMark, vaults: s.dammVaults, live: tp.pool.synced, cap });
      }
      /* No pool keeps the others waiting. A pass goes round in turns.
         The first turn gives every pool a small slice: the pools that were read whole and have just traded first (each is a
         transaction or two, and it is the trade somebody is waiting to see), then the pools whose history is still being read, the
         one that waited longest for a turn first. So a coin with a short history is read within a pass or two however many long
         ones there are, and no pool is passed by twice in a row.
         What is left of the pass after that goes round again to the pools that have more, the largest market first, as the front
         page lists them. A pool that cannot go on is left for the next pass. A dozen pools in a row that could not go on, with
         nothing handed out in the whole pass, is an endpoint that serves no transactions just now: it is left alone until the next. */
      const larger = (a, b) => (a.cap < b.cap ? 1 : a.cap > b.cap ? -1 : 0); const waited = d => d.tp.served[d.on] || 0;
      let waiting = [...due.filter(d => d.live).sort(larger), ...due.filter(d => !d.live).sort((a, b) => waited(a) - waited(b) || larger(a, b))];
      let budget = force ? Infinity : perPass; let stuckInARow = 0; const slice = Math.max(1, Math.min(8, Math.ceil(perPass / 30)));
      const turn = async (d, share) => { d.tp.served[d.on] = passNo; const r = await sync(d, share); budget -= r.read; read += r.read; if (r.whole) synced++; save(d.tp); return r; };
      const deaf = () => stuckInARow >= STUCK_AT_MOST && handed === 0;
      for (let round = 0; waiting.length && budget > 0 && !lost() && !deaf(); round++) {
        const share = force ? Infinity : round === 0 ? slice : Math.max(1, Math.ceil(budget / Math.min(waiting.length, 4))); const more = [];
        for (const d of waiting) {
          if (budget <= 0) break;
          const r = await turn(d, Math.min(budget, share)); if (r.lost) break;
          if (r.stuck) { stuckInARow++; if (deaf()) break; continue; }
          stuckInARow = 0; if (!r.whole && r.read) more.push(d);
        }
        waiting = more.sort((a, b) => Number(b.live) - Number(a.live) || larger(a, b));
      }
      if (!lost()) {
        /* a transaction passed over just now no longer stands in its pool's way: that pool is read on in this same pass */
        for (const d of await settle()) { if (budget <= 0 || lost()) break; await turn(d, budget); }
        strikes = []; /* what reading on ran into is found again by the next pass */
      }
      if (!lost() && budget > 0) await mend(o, force ? 1000 : Math.min(2, budget), force);
      /* holders: the coins never counted first, then those whose tape moved since they were counted five minutes ago or longer */
      if (!lost()) {
        const all = store.all().filter(c => c.chain).map(c => ({ c, tp: load(c) }));
        /* whichever was asked about longest ago comes first: a coin whose holders cannot be counted does not keep the others waiting */
        const turns = list => list.sort((a, b) => (a.tp.counted || 0) - (b.tp.counted || 0));
        const never = turns(all.filter(({ tp }) => !tp.holders || tp.holders.again)); const moved = turns(all.filter(({ tp }) => tp.holders && !tp.holders.again && tp.changedAt > tp.holders.at && now() - tp.holders.at > 300_000));
        for (const { c, tp } of [...never.slice(0, force ? 1000 : 4), ...moved.slice(0, force ? 1000 : 2)]) { tp.counted = passNo; try { await pace(); await holders(c); people++; } catch { /* said in the log by the reading itself */ } }
      }
      if (!lost()) { down = null; downSince = 0; } else if (now() - downSince >= 60_000) note('down', `[thus] the tape cannot read from the endpoint (${down.text}): it tries again on every pass`);
      /* while a history is still being read, and is being read, the tape keeps its pace whether or not anybody is looking */
      hurry = !lost() && read > 0 && due.some(d => !d.tp[d.on].synced);
      return { ran: true, due: due.length, synced, read, holders: people };
    } catch (e) { trouble(e); note('pass', `[thus] the tape could not be brought up to date: ${clean(e?.message || e)}`); return { ran: false, problem: clean(e?.message || e) }; }
    finally { running = false; }
  }
  /* A pass every few seconds while someone is looking at the markets or a history is being read, and every five minutes otherwise. */
  const tick = () => { const idle = now() - asked > 600_000; if (idle && !hurry && now() - ran < 300_000) return; pass().catch(() => undefined); };
  const start = () => { if (!enabled || timer) return; timer = setInterval(tick, everyMs); timer.unref?.(); pass().catch(() => undefined); };
  const stop = () => { if (timer) clearInterval(timer); timer = null; if (nudged) clearTimeout(nudged); nudged = null; for (const tp of tapes.values()) save(tp); };
  const touch = () => { asked = now(); };

  /* ------------------------------------------------------------ what the pages ask for */
  const openCap = coin => BigInt(Math.round(Number(coin.plan.openCap) || 0));
  /** Whether a coin's history has been read: its curve's, and its graduated pool's once it has one. Until then its day is not known. */
  const readOf = (coin, tp) => tp.curve.synced && (!coin.chain.dammPool || tp.pool.synced);
  /** How far the reading of a coin's history is: transactions gone through, and how many are listed and still to be read (null
   *  until the chain has been asked for the list). */
  const progressOf = (coin, tp) => { let done = 0; let left = 0; let known = true; for (const on of coin.chain.dammPool ? ['curve', 'pool'] : ['curve']) { const s = tp[on]; done += s.read || 0; if (s.synced) continue; const q = tp.q[on]; if (q) left += q.list.length; else known = false; } return { done, left: known ? left : null }; };
  /** How many transactions of a coin were passed over and are still asked for: their trades, if they made any, are not on the tape. */
  const missingOf = tp => (tp.curve.holes?.length || 0) + (tp.pool.holes?.length || 0);
  /** A coin over the last day: its volume, its trades, how far its market cap moved, and the line of it for a card. `capNow` is the
   *  pool's own price right now where it is known. A coin younger than a day is measured from where it opened. */
  function stats(coin, capNow = null, points = 32) {
    const tp = load(coin); const t1 = Math.floor(now() / 1000); const t0 = t1 - DAY; const all = tp.trades;
    /* worked out once for a tape as it stands, and again when it moves, the pool's price moves or half a minute has gone */
    const isRead = readOf(coin, tp); const going = isRead ? null : progressOf(coin, tp);
    const memo = `${all.length}:${tp.changedAt}:${capNow ?? ''}:${points}:${Math.floor(t1 / 30)}:${tp.holders?.at ?? 0}:${going ? `${going.done}:${going.left}` : ''}`; if (tp.memo?.key === memo) return tp.memo.value;
    let i = all.length; let volume = 0; let count = 0; while (i > 0 && all[i - 1].t > t0) { i--; volume += all[i].sol; count++; }
    const before = i > 0 ? all[i - 1] : null; const born = Math.floor(new Date(coin.createdAt).getTime() / 1000) || t0;
    const ref = before ? BigInt(before.cap) : openCap(coin); const since = before ? 'day' : 'launch';
    const last = all.length ? all[all.length - 1] : null; const cap = capNow !== null && capNow !== undefined ? BigInt(capNow) : last ? BigInt(last.cap) : openCap(coin);
    const change = ref > 0n ? Number((cap - ref) * 1_000_000n / ref) / 1_000_000 : null;
    /* the line: where the window starts (a day ago, or where the coin opened), then the market cap at the end of each of `points` equal
       stretches of the window, carried on through stretches with no trade, and at its end the price now */
    const from = before ? t0 : Math.min(born, all[i]?.t ?? t1); const width = Math.max(1, t1 - from) / points; const spark = [solOfCap(ref)]; let k = i; let level = solOfCap(ref);
    for (let p = 1; p <= points; p++) { const end = from + p * width; while (k < all.length && all[k].t <= end) { level = solOfCap(all[k].cap); k++; } spark.push(level); }
    spark[spark.length - 1] = solOfCap(cap);
    const value = { cap: cap.toString(), change, since, volume: String(volume), trades: count, lastTrade: last ? last.t : null, holders: tp.holders ? tp.holders.count : null, ...(tp.holders?.more ? { holdersMore: true } : {}), spark, synced: isRead, ...(going ? { read: going } : {}) };
    tp.memo = { key: memo, value }; return value;
  }
  /** A coin's trades, newest first: `limit` of them, `offset` trades down from the newest (a page of a list), or, with `before`, the
   *  ones older than the trade with that `key` (a list that grows downwards). `now` is this server's clock, in seconds: a page says
   *  "five minutes ago" by it, and not by the clock of whoever is looking. */
  function trades(coin, { limit = 50, before = '', offset = 0 } = {}) {
    const tp = load(coin); const all = tp.trades; const n = within(limit, 1, 200, 50); let end = Math.max(0, all.length - within(offset, 0, 10_000_000, 0));
    if (before) { const at = all.findLastIndex(x => `${x.sig}:${x.n}` === before); if (at >= 0) end = at; }
    const start = Math.max(0, end - n); const part = all.slice(start, end).reverse(); const isRead = readOf(coin, tp); const missing = missingOf(tp);
    return { trades: part.map(x => ({ key: `${x.sig}:${x.n}`, t: x.t, slot: x.slot, side: x.buy ? 'buy' : 'sell', sol: String(x.sol), units: String(x.units), cap: x.cap, fee: String(x.fee), by: x.by, signature: x.sig, on: x.on, ...(x.approx ? { approx: true } : {}) })),
      more: start > 0, total: all.length, offset: all.length - end, limit: n, since: all.length ? all[0].t : null, whole: tp.curve.full && tp.pool.full, synced: isRead, ...(isRead ? {} : { read: progressOf(coin, tp) }), ...(missing ? { missing } : {}), now: Math.floor(now() / 1000) };
  }
  function candles(coin, { step = 300, limit = 300 } = {}) {
    const tp = load(coin); const s = STEPS.includes(Number(step)) ? Number(step) : 300; const isRead = readOf(coin, tp); const missing = missingOf(tp);
    return { step: s, open: solOfCap(openCap(coin)), candles: candlesOf(tp.trades, { step: s, limit: within(limit, 1, 1000, 300), open: solOfCap(openCap(coin)) }), since: tp.trades.length ? tp.trades[0].t : null, whole: tp.curve.full && tp.pool.full, synced: isRead, ...(isRead ? {} : { read: progressOf(coin, tp) }), ...(missing ? { missing } : {}), now: Math.floor(now() / 1000) };
  }
  /** Where the tape stands. `detail` adds every coin: how far each side of it is read, what it waits for, what was passed over, and
   *  the words of whatever stood in the way last. Nothing in it is secret: signatures are the chain's, and no address of the endpoint
   *  is in any text. */
  const iso = t => (t ? new Date(t).toISOString() : null);
  function status({ detail = false } = {}) {
    const all = [...tapes.values()]; const sideOf = (tp, on) => { const s = tp[on]; const q = tp.q[on]; const p = tp.problem[on];
      return { synced: Boolean(s.synced), read: s.read || 0, left: s.synced ? 0 : q ? q.list.length : null, full: Boolean(s.full), last: s.last || null, slot: s.slot || 0,
        ...(s.miss ? { waitingFor: { signature: s.miss.sig, passes: s.miss.n } } : {}), ...(s.holes?.length ? { passedOver: s.holes.map(h => h.sig) } : {}), ...(p ? { problem: { ...p, at: iso(p.at) } } : {}) }; };
    const out = { enabled, everySeconds: everyMs / 1000, callsASecond: rps, reach, keep, holdersKept: kept, coins: tapes.size, trades: all.reduce((a, tp) => a + tp.trades.length, 0), running, lastPass: iso(ran), passes: passNo,
      reading: all.filter(tp => !tp.curve.synced).length, passedOver: all.reduce((a, tp) => a + missingOf(tp), 0), lastHandedOut: iso(goodAt), transactionVersion: reader ? reader.version() : null, endpoint: down ? { trouble: down.text, since: iso(downSince), at: iso(down.at) } : { trouble: null } };
    if (!detail) return out;
    const pools = store.all().filter(c => c.chain).map(c => { const tp = load(c); return { id: c.id, ticker: c.ticker, mint: c.chain.mint, trades: tp.trades.length, curve: sideOf(tp, 'curve'), ...(c.chain.dammPool ? { pool: sideOf(tp, 'pool') } : {}), holders: tp.holders ? { count: tp.holders.count, listed: tp.holders.listed, at: iso(tp.holders.at), ...(tp.holders.again ? { again: true } : {}) } : null }; });
    /* the coins there is something to say about come first (still being read, waiting for a transaction, one passed over, a problem),
       the rest as the list has them, the newest first. Three hundred at the most: `poolsLeftOut` says how many more there are. */
    const quiet = x => (!x || (x.synced && !x.waitingFor && !x.passedOver && !x.problem)); const settled = p => (quiet(p.curve) && quiet(p.pool) ? 1 : 0);
    pools.sort((a, b) => settled(a) - settled(b));
    return { ...out, now: iso(now()), pools: pools.slice(0, 300), ...(pools.length > 300 ? { poolsLeftOut: pools.length - 300 } : {}) };
  }
  /** Read the pools again soon: a trade this site sent has landed. Only a tape that was started does, and one reading is waited for at a time. */
  let nudged = null;
  const nudge = () => { if (!timer || nudged) return; asked = now(); nudged = setTimeout(() => { nudged = null; fresh = true; pass().catch(() => undefined); }, 1200); nudged.unref?.(); };

  return { enabled, pass, start, stop, touch, nudge, stats, trades, candles, holders, holdersPage, status, now, _tapes: tapes };
}

// The tape: every trade of every coin, read from the chain, and who holds each coin.
//
// A pool changes with every trade. THUS reads all its pools in one call (market.mjs `progress`), and for each pool that moved it asks
// the chain which transactions touched it since the last one it has. Each is read once, and the swap in it is taken from the
// program's own event: who traded, how much SOL, how many coins, and the price it left. Nothing here is counted from what this site
// sent. A trade made through any site or bot is on the tape, and a trade made here is on it only once the chain shows it.
//
// What is kept is small: two files a coin under <data>/tape, named by the coin's mint, with its last THUS_TAPE_KEEP trades (a quarter
// more at the most). Volume, the change over a day, the candles of a chart and the line on a card are worked out from that when they
// are asked for.
import fs from 'node:fs';
import path from 'node:path';
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { DBC_PROGRAM, DAMM_V2_PROGRAM } from './builds.mjs';

const EVENT = 'e445a52e51cb9a1d'; /* the eight bytes an Anchor program puts in front of an event it emits by calling itself */
/* Meteora's curve program says one swap in several events, an older shape beside a newer one. The first of these that a transaction
   carries is the one read, so a swap is never counted twice. */
const CURVE_SWAPS = ['evtSwap2', 'evtSwap2WithTransferHook', 'evtSwap3', 'evtSwap3WithTransferHook', 'evtSwap'];
export const STEPS = [60, 300, 900, 3600, 14400, 86400];
const DAY = 86400;
const big = v => BigInt(v?.toString?.() ?? v ?? 0);
const keyOf = k => (typeof k === 'string' ? k : k?.pubkey !== undefined ? String(k.pubkey) : String(k ?? ''));
const within = (v, lo, hi, fallback) => { if (v === null || v === undefined || String(v).trim() === '') return fallback; const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : fallback; };
/** The whole supply at a pool's price, in lamports: price = (√P / 2^64)², in lamports a raw unit. */
export const capOf = (sqrtPrice, supplyRaw) => (BigInt(sqrtPrice) * BigInt(sqrtPrice) * BigInt(supplyRaw)) >> 128n;

/** The events an Anchor program emitted in a transaction, decoded: [{ program, name, data }]. `coders` is { <program id>: coder }. */
export function eventsIn(tx, coders) {
  const out = [];
  for (const group of tx?.meta?.innerInstructions || []) for (const ix of group.instructions || []) {
    const program = String(ix.programId || ''); const coder = coders[program]; if (!coder || typeof ix.data !== 'string') continue;
    let data; try { data = Buffer.from(bs58.decode(ix.data)); } catch { continue; }
    if (data.length < 16 || data.subarray(0, 8).toString('hex') !== EVENT) continue;
    try { const ev = coder.events.decode(data.subarray(8).toString('base64')); if (ev) out.push({ program, name: ev.name, data: ev.data }); } catch { /* an event this SDK does not know: not a swap it can read */ }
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
function byVaults(tx, vaults) {
  if (!vaults?.[0] || !vaults?.[1]) return null; const keys = (tx.transaction?.message?.accountKeys || []).map(keyOf);
  const at = [keys.indexOf(vaults[0]), keys.indexOf(vaults[1])]; if (at[0] < 0 || at[1] < 0) return null;
  const held = (list, i) => { const e = (list || []).find(x => x.accountIndex === i); return e ? BigInt(e.uiTokenAmount?.amount ?? 0) : 0n; };
  const coins = held(tx.meta.postTokenBalances, at[0]) - held(tx.meta.preTokenBalances, at[0]); const sol = held(tx.meta.postTokenBalances, at[1]) - held(tx.meta.preTokenBalances, at[1]);
  if (coins < 0n && sol > 0n) return { buy: true, sol, units: -coins }; if (coins > 0n && sol < 0n) return { buy: false, sol: -sol, units: coins };
  return null;
}

/** The swaps of one transaction in one coin's pool, in the order they happened. `on` is 'curve' or 'pool', `address` the pool's own,
 *  `vaults` its two token accounts (coin, SOL) when they are known. Amounts are whole lamports and raw units. */
export function swapsIn(tx, { coders, on, address, vaults = null, supplyRaw }) {
  if (!tx || tx.meta?.err) return [];
  /* The wallet's address as one plain string. A base58 text is put together a letter at a time, and kept that way it takes ten
     times the room: twenty thousand trades of a coin are held in memory. */
  const by = Buffer.from(keyOf(tx.transaction?.message?.accountKeys?.[0]), 'latin1').toString('latin1'); const sig = String(tx.transaction?.signatures?.[0] || ''); const t = Number(tx.blockTime) || 0; const slot = Number(tx.slot) || 0;
  const mine = eventsIn(tx, coders).filter(e => e.program === (on === 'curve' ? DBC_PROGRAM : DAMM_V2_PROGRAM) && String(e.data?.pool) === address);
  let swaps = [];
  try {
    if (on === 'curve') { const name = CURVE_SWAPS.find(n => mine.some(e => e.name === n)); if (name) swaps = mine.filter(e => e.name === name).map(e => curveSwap(e.name, e.data)); }
    else swaps = mine.filter(e => e.name === 'evtSwap2').map(e => poolSwap(e.data));
  } catch { /* a newer event layout: try the vaults instead */ }
  swaps = swaps.filter(s => s.sol > 0n && s.units > 0n);
  let approx = false;
  if (!swaps.length) { const v = byVaults(tx, vaults); if (v) { swaps = [{ ...v, fee: 0n, sqrt: 0n }]; approx = true; } }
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

export function historyFailure(method, e) {
  const text = String(e?.message || e || '');
  const code = Number.isInteger(e?.code) ? e.code : null;
  const status = Number.isInteger(e?.httpStatus) ? e.httpStatus : Number(text.match(/(?:answered|HTTP|status(?: code)?)\s+(\d{3})\b/i)?.[1] || text.match(/refused the key \((\d{3})\)/)?.[1] || 0) || null;
  const reason = code === -32015 ? 'unsupported transaction version' : code === -32601 || /\b(?:getTransaction|getSignaturesForAddress) is not available on this plan\b/i.test(text) ? 'method unavailable' : code === -32602 ? 'invalid RPC parameters' : code === -32005 ? 'node unhealthy' : status === 429 || /rate limit|too many requests/i.test(text) ? 'rate limited' : status === 401 || status === 403 ? 'authentication or permission denied' : status ? 'HTTP error' : /did not answer|timed? out|timeout|abort/i.test(text) ? 'RPC timeout' : /not answering|could not be reached|no RPC node answered|fetch failed/i.test(text) ? 'RPC unavailable or cooling down' : /invalid history RPC response|unexpected token|JSON parse/i.test(text) ? 'invalid RPC response' : code !== null ? 'JSON-RPC error' : 'read or decoding error';
  return { method, reason, ...(code !== null ? { code } : {}), ...(status !== null ? { status } : {}) };
}

// Provider-wide failures stop history requests for this pass; a transaction-specific or pool-specific error must not starve other pools.
const historyEndpointDown = failure => !!failure && (
  ['method unavailable', 'node unhealthy', 'rate limited', 'authentication or permission denied', 'RPC timeout', 'RPC unavailable or cooling down'].includes(failure.reason)
  || (failure.status >= 500 && failure.status < 600)
);

export function openTape({ conn, historyConn = conn, client, cp, cfg, store, dataDir, env = process.env, log = console.log, now = Date.now, overview, poolAuthorities = {}, perPass = 240 }) {
  const enabled = !/^(0|false|off|no)$/i.test(String(env.THUS_TAPE ?? '1').trim());
  const everyMs = within(env.THUS_TAPE_SECONDS, 5, 900, 15) * 1000; const keep = within(env.THUS_TAPE_KEEP, 10, 200_000, 20_000); const reach = within(env.THUS_TAPE_BACKFILL, 10, 100_000, 5000);
  const rps = within(env.THUS_TAPE_RPS, 1, 1000, 5);
  const dir = path.join(dataDir, 'tape'); if (enabled) fs.mkdirSync(dir, { recursive: true });
  const coders = { [DBC_PROGRAM]: client.state.program.coder, [DAMM_V2_PROGRAM]: cp._program.coder };
  const priority = new Map(); const attempts = new Map(); const problems = new Map(); const holderAttempts = new Map(); const holderProblems = new Map();
  const retryMs = Math.max(everyMs, 15_000);
  const problemOf = coin => [problems.get(`${coin.chain.mint}:curve`), problems.get(`${coin.chain.mint}:pool`)].find(Boolean);
  const priorityOf = coin => priority.get(coin.id) ?? 0;
  const tapes = new Map(); let asked = 0; let ran = 0; let running = false; let timer = null; const noted = new Map();
  const note = (key, text) => { if (noted.has(key) && now() - noted.get(key) < 600_000) return; noted.set(key, now()); log(text); };
  /* Two files a coin. <mint>.json says where its tape stands: the last transaction read of its curve and of its pool, and its
     holders. <mint>.trades holds its trades, a line each, and is only ever added to: a trade costs one short line written, however
     long the tape is. It is written afresh when the oldest trades are dropped, and when a line in it turned out to be broken. */
  const fileOf = mint => path.join(dir, `${mint}.json`); const logOf = mint => path.join(dir, `${mint}.trades`);
  const blank = () => ({ last: '', slot: 0, mark: '', full: true, synced: false, from: 0 });
  const keyOfTrade = x => `${x.sig}:${x.n}:${x.on}`; const publicKeyOfTrade = x => `${x.sig}:${x.n}${x.on === 'pool' ? ':pool' : ''}`; const lineOf = x => JSON.stringify(pack(x));

  /** A coin's tape, read from its files the first time it is asked for. */
  function load(coin) {
    const mint = coin.chain.mint; const hit = tapes.get(mint); if (hit) return hit;
    /* a tape that starts from nothing writes its file of trades afresh: lines left behind by a tape before it would be read as its own */
    let tp = { v: 2, mint, curve: blank(), pool: blank(), trades: [], holders: null, changedAt: 0, dirty: false, fresh: [], rewrite: true };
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
          tp = { ...tp, curve: { ...blank(), ...d.curve }, pool: { ...blank(), ...d.pool }, trades, holders: d.holders || null, changedAt: Number(d.changedAt) || 0, rewrite: broken };
        }
      }
    } catch (e) { tp.rewrite = true; note(`read:${mint}`, `[thus] the tape of ${coin.ticker} could not be read and is started again: ${String(e?.message || e).slice(0, 120)}`); }
    if (tp.trades.length > keep * 1.25) { tp.trades = tp.trades.slice(-keep); tp.curve.full = false; tp.rewrite = true; }
    tp.seen = new Set(tp.trades.map(keyOfTrade)); tapes.set(mint, tp); return tp;
  }
  function save(tp) {
    if (!enabled || (!tp.dirty && !tp.fresh.length && !tp.rewrite)) return;
    try {
      /* the trades first, then where the tape stands: a server that stops in between reads those transactions again and finds it has them */
      if (tp.rewrite) { const tmp = `${logOf(tp.mint)}.${process.pid}.tmp`; fs.writeFileSync(tmp, tp.trades.map(lineOf).join('\n') + (tp.trades.length ? '\n' : '')); fs.renameSync(tmp, logOf(tp.mint)); }
      else if (tp.fresh.length) fs.appendFileSync(logOf(tp.mint), tp.fresh.map(lineOf).join('\n') + '\n');
      tp.fresh = []; tp.rewrite = false;
      const file = fileOf(tp.mint); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ v: 2, mint: tp.mint, curve: tp.curve, pool: tp.pool, changedAt: tp.changedAt, holders: tp.holders }) + '\n'); fs.renameSync(tmp, file); tp.dirty = false;
    } catch (e) { note(`write:${tp.mint}`, `[thus] a tape could not be written: ${String(e?.message || e).slice(0, 120)}`); }
  }

  /* The tape's own calls are spaced out, so that it never takes more of the endpoint than THUS_TAPE_RPS calls a second: the same
     endpoint quotes and sends the trades people make. */
  const gap = 1000 / rps; let free = 0;
  const pace = async () => { if (gap < 2) return; const t = Date.now(); const at = Math.max(t, free); free = at + gap; if (at > t) await new Promise(r => { setTimeout(r, at - t); }); };

  /** The signatures that touched an address since `last`, oldest first. No more than the newest `reach` are taken at once, and `full`
   *  says whether those were all there are. */
  async function signaturesSince(address, last) {
    const pk = new PublicKey(address); const list = []; let before = ''; let ended = false;
    for (;;) {
      const size = Math.min(1000, reach - list.length + 1);
      await pace(); const page = await historyConn.getSignaturesForAddress(pk, { limit: size, ...(before ? { before } : {}), ...(last ? { until: last } : {}) }, 'confirmed');
      list.push(...page); if (page.length < size) { ended = true; break; } if (list.length > reach) break; const next = page[page.length - 1].signature; if (next === before) break; before = next;
    }
    return { list: list.slice(0, reach).reverse(), full: ended && list.length <= reach };
  }
  /** Bring one side of a coin's tape (its curve, or its graduated pool) up to the chain, reading no more than `budget` transactions.
   *  Answers { whole, read }: whether everything new was read, and how many transactions were asked for. What is left (more than the
   *  budget, or a transaction the endpoint does not hand out yet) is read on the next pass, from where this one stopped. */
  async function sync(coin, tp, on, address, mark, vaults, budget) {
    const side = tp[on]; if (vaults?.every(Boolean)) side.vaults = vaults; const first = !side.last;
    let listing; try { listing = await signaturesSince(address, side.last); } catch (e) { side.synced = false; tp.dirty = true; return { whole: false, read: 0, failed: true, failure: historyFailure('getSignaturesForAddress', e) }; }
    const { list, full } = listing;
    /* Whether the tape reaches back to the pool's first transaction: said of the first reading, and taken back by a later one that
       found more new transactions than one reading takes (the server was away for a long time). */
    if (first || !full) side.full = full;
    let read = 0; let whole = true; let added = 0; let failed = false; let failure;
    for (const s of list) {
      /* An endpoint that hands back transactions from before the last one read (it did not stop at the one it was told to stop at) is
         not followed there: a side is read forwards only. */
      if (s.signature === side.last || (side.slot && Number(s.slot) < side.slot)) continue;
      if (!s.err) {
        if (read >= budget) { whole = false; break; }
        await pace(); let tx; try { tx = await historyConn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }); } catch (e) { tx = undefined; failure = historyFailure('getTransaction', e); } read++;
        if (tx === undefined) { whole = false; failed = true; break; } /* the endpoint did not answer: from this one again on the next pass */
        if (!tx) {
          /* The node lists this transaction and does not hand it out. A moment after it landed that is usual, so it is asked for
             again on the next two passes. After that it is passed over, and the tape says of itself that it is not whole. */
          const times = side.miss?.sig === s.signature ? side.miss.n + 1 : 1;
          if (times < 3) { side.miss = { sig: s.signature, n: times }; tp.dirty = true; whole = false; break; }
          side.full = false; note(`miss:${tp.mint}`, `[thus] a transaction of ${coin.ticker} is listed by the endpoint and not handed out (${s.signature.slice(0, 12)}): the tape goes on without it`);
        } else for (const x of swapsIn(tx, { coders, on, address, vaults: vaults?.every(Boolean) ? vaults : side.vaults, supplyRaw: coin.plan.supplyRaw })) {
          /* the block's own time; where a node gives none, the time the transaction was read */
          if (!x.t) x.t = Number(s.blockTime) || Math.floor(now() / 1000); const key = keyOfTrade(x); if (tp.seen.has(key)) continue;
          tp.seen.add(key); tp.trades.push(x); tp.fresh.push(x); added++; tp.changedAt = now(); if (!side.from) side.from = x.t;
        }
      }
      delete side.miss; side.last = s.signature; side.slot = Math.max(side.slot || 0, Number(s.slot) || 0); tp.dirty = true;
    }
    side.synced = whole; if (whole) side.mark = mark; tp.dirty = true;
    /* in the order the chain made them: a curve's trades all come before its graduated pool's, whichever was read first here */
    if (added) tp.trades.sort((a, b) => a.slot - b.slot);
    /* the oldest trades are dropped a quarter of the tape at a time, so that the file is written afresh once in a long while and not with every trade */
    if (tp.trades.length > keep * 1.25) { tp.trades = tp.trades.slice(-keep); tp.curve.full = false; tp.rewrite = true; tp.seen = new Set(tp.trades.map(keyOfTrade)); }
    return { whole, read, failed, failure };
  }

  /* ------------------------------------------------------------ who holds a coin */
  const authorities = { curve: poolAuthorities.curve || '', pool: poolAuthorities.pool || '' };
  /** Every wallet that holds a coin, read in one search: how many there are, and the largest twenty. The curve's own unsold coins and
   *  the graduated pool's are named as what they are and are not counted as holders. */
  let searchRefusedUntil = 0;
  /** Owner and amount of a token account, from its whole data or from the 40 bytes of it that were asked for. */
  const held = (data, byOwner) => { const d = Buffer.from(data); const at = d.length >= 72 ? 32 : 0; if (d.length < at + 40) return; const amount = d.readBigUInt64LE(at + 32); if (amount <= 0n) return; const owner = new PublicKey(d.subarray(at, at + 32)).toBase58(); byOwner.set(owner, (byOwner.get(owner) || 0n) + amount); };
  async function readHolders(coin) {
    const byOwner = new Map(); let whole = true;
    try {
      if (now() < searchRefusedUntil) throw new Error('token-account search is cooling down');
      await pace(); const list = await conn.getProgramAccounts(TOKEN_PROGRAM_ID, { commitment: 'confirmed', filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: coin.chain.mint } }], dataSlice: { offset: 32, length: 40 } });
      for (const a of list) held(a.account.data, byOwner);
    } catch (e) {
      /* Some endpoints do not serve a search over the token program. Every node serves a coin's twenty largest accounts: with those
         the largest holders are known, and how many there are is known only when there are fewer than twenty. */
      if (now() >= searchRefusedUntil) { searchRefusedUntil = now() + (/not available|not supported|disabled|excluded|not enabled|not allowed|method not found/i.test(String(e?.message || e)) ? 3600_000 : 30_000); note('search', '[thus] this endpoint does not search the token program right now: holders are read from the largest token accounts'); }
      await pace(); const largest = (await conn.getTokenLargestAccounts(new PublicKey(coin.chain.mint), 'confirmed')).value || []; whole = largest.length < 20;
      if (largest.length) { await pace(); const infos = await conn.getMultipleAccountsInfo(largest.map(v => v.address), 'confirmed'); for (const info of infos) { if (info?.data) held(info.data, byOwner); else whole = false; } }
    }
    const what = owner => (owner === authorities.curve ? 'curve' : owner === authorities.pool ? 'pool' : owner === coin.creator && owner === cfg.feeWallet ? 'creator and platform' : owner === coin.creator ? 'creator' : owner === cfg.feeWallet ? 'platform' : '');
    const rows = [...byOwner].map(([owner, amount]) => ({ owner, amount, what: what(owner) })).sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : a.owner.localeCompare(b.owner)));
    const supply = BigInt(coin.plan.supplyRaw); const share = amount => Number(amount * 1_000_000n / supply) / 1_000_000;
    /* `more` says the count is of the largest accounts only: there are at least that many holders */
    return { at: now(), count: rows.filter(r => r.what !== 'curve' && r.what !== 'pool').length, ...(whole ? {} : { more: true }), listed: rows.length, top: rows.map(r => ({ owner: r.owner, amount: r.amount.toString(), share: share(r.amount), what: r.what })) };
  }
  const holding = new Map();
  /** A coin's holders. Read again when its tape has moved since the last reading and that reading is a minute old; `wait` false
   *  answers with what is kept and reads again in the background. */
  async function holders(coin, { wait = true } = {}) {
    const tp = load(coin); const h = tp.holders; const stale = !h || h.listed === undefined || (tp.changedAt > h.at && now() - h.at > 60_000) || now() - h.at > 3600_000;
    if (!stale) return h;
    if (!wait && holding.size >= 4 && !holding.has(tp.mint)) return h;
    if (!holding.has(tp.mint) && holderProblems.has(tp.mint) && now() - (holderAttempts.get(tp.mint) ?? 0) < retryMs && !wait) return h;
    const fresh = holding.get(tp.mint) || readHolders(coin).then(v => { holderProblems.delete(tp.mint); tp.holders = v; tp.dirty = true; save(tp); return v; }).catch(e => { holderProblems.set(tp.mint, true); holderAttempts.set(tp.mint, now()); throw e; }).finally(() => holding.delete(tp.mint)); holding.set(tp.mint, fresh);
    /* A reading that fails is said in the log once a while. The reading before it, if there is one, is still the answer. */
    const said = fresh.catch(e => { note(`holders:${tp.mint}`, `[thus] the holders of ${coin.ticker} could not be read; check RPC token-account support`); throw e; });
    if (!wait) { said.catch(() => undefined); return h; }
    try { return await said; } catch (e) { if (h) return h; throw e; }
  }

  /* ------------------------------------------------------------ one pass over every coin */
  /** Read what moved. A pass reads at most `perPass` transactions, the pools that just traded first, and the holders of two coins
   *  whose tape moved. `force` reads the pools afresh and takes everything there is. */
  let fresh = false; let current = null;
  /* one pass at a time: a pass asked for while one runs is not made, and one that is forced waits for the running one and then runs */
  const pass = (o = {}) => { if (!enabled) return Promise.resolve({ ran: false }); if (current) return o.force ? current.then(() => pass(o)) : Promise.resolve({ ran: false }); current = onePass(o).finally(() => { current = null; }); return current; };
  let holderPass = null;
  const kickHolders = () => { if (!holderPass) holderPass = refreshHolders().catch(() => 0).finally(() => { holderPass = null; }); };
  const needsHolders = tp => !tp.holders || tp.holders.listed === undefined || (tp.changedAt > tp.holders.at && now() - tp.holders.at > 300_000) || now() - tp.holders.at > 3600_000;
  async function refreshHolders(force = false) {
    const stale = store.all().filter(c => c.chain).map(c => ({ c, tp: load(c) })).filter(({ tp }) => needsHolders(tp) && (force || !holderProblems.has(tp.mint) || now() - (holderAttempts.get(tp.mint) ?? 0) >= retryMs));
    stale.sort((a, b) => (holderAttempts.get(a.tp.mint) ?? -1) - (holderAttempts.get(b.tp.mint) ?? -1) || priorityOf(b.c) - priorityOf(a.c));
    let people = 0;
    for (const { c, tp } of stale.slice(0, force ? 1000 : 4)) {
      holderAttempts.set(tp.mint, now());
      try { await holders(c); people++; } catch { /* independently retried */ }
    }
    return people;
  }
  function recordFailure(d, failure) {
    const info = { coin: d.coin.id, side: d.on, ...failure }; problems.set(d.key, info);
    const detail = `${failure.method}: ${failure.reason}${failure.code !== undefined ? ` (RPC ${failure.code})` : ''}${failure.status !== undefined ? ` (HTTP ${failure.status})` : ''}`;
    note(`sync:${d.key}:${detail}`, `[thus] transaction history of ${d.coin.ticker} (${d.on}) unavailable; ${detail}; retrying`);
  }
  async function onePass({ force = false } = {}) {
    running = true; ran = now(); let synced = 0, read = 0, people = 0; const anew = force || fresh; fresh = false;
    // Holder reads run independently of a lengthy or broken trade backfill.
    if (!force) kickHolders();
    try {
      let o = {}; try { o = await overview({ fresh: anew, ...(force ? {} : { wait: 1500 }) }); } catch { note('overview', '[thus] pool overview is unavailable; reading histories directly'); }
      const due = [];
      for (const coin of store.all()) {
        if (!coin.chain) continue; const s = o[coin.id] || {}; const tp = load(coin);
        const add = (on, address, mark, vaults) => {
          if (!address) return; const side = tp[on]; const key = `${tp.mint}:${on}`; const last = attempts.get(key);
          if (!force && problems.has(key) && last !== undefined && now() - last < retryMs) return;
          // Marks are an optimization, not a prerequisite: closed/missing curve accounts and unavailable overview must not block tape reads.
          if (!side.synced || (mark && mark !== side.mark) || (!force && (last === undefined || now() - last >= 120_000))) due.push({ coin, tp, on, address, mark: mark || side.mark, vaults, key, last: last ?? -1 });
        };
        add('curve', coin.chain.pool, s.mark, s.vaults);
        add('pool', coin.chain.dammPool, s.dammMark, s.dammVaults);
      }
      // Least recently attempted first; recently viewed coins break ties. One hot or broken coin cannot monopolize the pass.
      due.sort((a, b) => a.last - b.last || priorityOf(b.coin) - priorityOf(a.coin));
      let budget = force ? Infinity : perPass;
      for (const d of (force ? due : due.slice(0, 24))) {
        if (budget <= 0) break;
        attempts.set(d.key, now()); let endpointDown = false;
        try {
          const r = await sync(d.coin, d.tp, d.on, d.address, d.mark, d.vaults, force ? budget : Math.min(budget, 24));
          budget -= r.read; read += r.read; if (r.whole) synced++;
          if (r.failed) { const failure = r.failure || historyFailure('getTransaction', null); recordFailure(d, failure); endpointDown = historyEndpointDown(failure); } else problems.delete(d.key);
        } catch (e) { d.tp[d.on].synced = false; d.tp.dirty = true; recordFailure(d, historyFailure('history processing', e)); }
        save(d.tp);
        if (endpointDown) break; // Leave unattempted histories for the next pass; holders have their own refresh.
      }
      if (force) { if (holderPass) await holderPass; people = await refreshHolders(true); }
      return { ran: true, due: due.length, synced, read, holders: people };
    } catch (e) { note('pass', '[thus] the tape could not be brought up to date; retrying'); return { ran: false, problem: 'Tape refresh failed' }; }
    finally { running = false; }
  }
  /* A pass every few seconds while someone is looking at the markets, and every five minutes when nobody has for ten. */
  const tick = () => { const idle = now() - asked > 600_000; if (idle && now() - ran < 300_000) return; kickHolders(); pass().catch(() => undefined); };
  const start = () => { if (!enabled || timer) return; timer = setInterval(tick, everyMs); timer.unref?.(); pass().catch(() => undefined); };
  const stop = () => { if (timer) clearInterval(timer); timer = null; if (nudged) clearTimeout(nudged); nudged = null; for (const tp of tapes.values()) save(tp); };
  const touch = (coin) => { asked = now(); if (coin?.id) priority.set(coin.id, asked); if (timer && !running && now() - ran >= 1000) pass().catch(() => undefined); };

  /* ------------------------------------------------------------ what the pages ask for */
  const openCap = coin => BigInt(Math.round(Number(coin.plan.openCap) || 0));
  /** Whether a coin's history has been read: its curve's, and its graduated pool's once it has one. Until then its day is not known. */
  const readOf = (coin, tp) => tp.curve.synced && (coin.chain.dammPool ? tp.pool.synced : !coin.chain.graduatedAt);
  /** A coin over the last day: its volume, its trades, how far its market cap moved, and the line of it for a card. `capNow` is the
   *  pool's own price right now where it is known. A coin younger than a day is measured from where it opened. */
  function stats(coin, capNow = null, points = 32) {
    const tp = load(coin); const t1 = Math.floor(now() / 1000); const t0 = t1 - DAY; const all = tp.trades;
    /* worked out once for a tape as it stands, and again when it moves, the pool's price moves or half a minute has gone */
    const memo = `${all.length}:${tp.changedAt}:${capNow ?? ''}:${points}:${Math.floor(t1 / 30)}:${tp.holders?.at ?? 0}:${readOf(coin, tp)}:${tp.curve.full}:${tp.pool.full}:${Boolean(problemOf(coin))}:${holderProblems.has(tp.mint)}`; if (tp.memo?.key === memo) return tp.memo.value;
    let i = all.length; let volume = 0n; let count = 0; while (i > 0 && all[i - 1].t > t0) { i--; volume += BigInt(all[i].sol); count++; }
    const before = i > 0 ? all[i - 1] : null; const born = Math.floor(new Date(coin.createdAt).getTime() / 1000) || t0;
    const ref = before ? BigInt(before.cap) : openCap(coin); const since = before ? 'day' : 'launch';
    const last = all.length ? all[all.length - 1] : null; const cap = capNow !== null && capNow !== undefined ? BigInt(capNow) : last ? BigInt(last.cap) : openCap(coin);
    const change = ref > 0n ? Number((cap - ref) * 1_000_000n / ref) / 1_000_000 : null;
    /* the line: where the window starts (a day ago, or where the coin opened), then the market cap at the end of each of `points` equal
       stretches of the window, carried on through stretches with no trade, and at its end the price now */
    const from = before ? t0 : Math.min(born, all[i]?.t ?? t1); const width = Math.max(1, t1 - from) / points; const spark = [solOfCap(ref)]; let k = i; let level = solOfCap(ref);
    for (let p = 1; p <= points; p++) { const end = from + p * width; while (k < all.length && all[k].t <= end) { level = solOfCap(all[k].cap); k++; } spark.push(level); }
    spark[spark.length - 1] = solOfCap(cap);
    const value = { cap: cap.toString(), change, since, volume: String(volume), trades: count, lastTrade: last ? last.t : null, holders: tp.holders ? tp.holders.count : null, ...(tp.holders?.more ? { holdersMore: true } : {}), spark, synced: readOf(coin, tp), ...(problemOf(coin) ? { historyError: true } : {}), ...(holderProblems.has(tp.mint) ? { holdersError: true } : {}), ...(!(tp.curve.full && tp.pool.full) ? { partial: true } : {}) };
    tp.memo = { key: memo, value }; return value;
  }
  /** A coin's trades, newest first. `before` is the `key` of the last one already shown. `now` is this server's clock, in seconds: a
   *  page says "five minutes ago" by it, and not by the clock of whoever is looking. */
  function trades(coin, { limit = 50, before = '', offset = 0 } = {}) {
    const tp = load(coin); const all = tp.trades; const n = within(limit, 1, 200, 50); let end = Math.max(0, all.length - within(offset, 0, all.length, 0));
    if (before) { const at = all.findLastIndex(x => publicKeyOfTrade(x) === before); end = at >= 0 ? at : 0; }
    const part = all.slice(Math.max(0, end - n), end).reverse();
    return { trades: part.map(x => ({ key: publicKeyOfTrade(x), t: x.t, slot: x.slot, side: x.buy ? 'buy' : 'sell', sol: String(x.sol), units: String(x.units), cap: x.cap, fee: String(x.fee), by: x.by, signature: x.sig, on: x.on, ...(x.approx ? { approx: true } : {}) })),
      more: end - n > 0, total: all.length, since: all.length ? all[0].t : null, whole: tp.curve.full && tp.pool.full, synced: readOf(coin, tp), ...(problemOf(coin) ? { historyError: true } : {}), now: Math.floor(now() / 1000) };
  }
  function candles(coin, { step = 300, limit = 300 } = {}) {
    const tp = load(coin); const s = STEPS.includes(Number(step)) ? Number(step) : 300;
    return { step: s, open: solOfCap(openCap(coin)), candles: candlesOf(tp.trades, { step: s, limit: within(limit, 1, 1000, 300), open: solOfCap(openCap(coin)) }), since: tp.trades.length ? tp.trades[0].t : null, whole: tp.curve.full && tp.pool.full, synced: readOf(coin, tp), ...(problemOf(coin) ? { historyError: true } : {}), now: Math.floor(now() / 1000) };
  }
  const status = () => ({ enabled, historyErrors: problems.size, historyFailures: [...problems.values()].slice(0, 100), holderErrors: holderProblems.size, everySeconds: everyMs / 1000, callsASecond: rps, reach, keep, coins: tapes.size, trades: [...tapes.values()].reduce((a, tp) => a + tp.trades.length, 0), running, lastPass: ran ? new Date(ran).toISOString() : null });
  /** Read the pools again soon: a trade this site sent has landed. Only a tape that was started does, and one reading is waited for at a time. */
  let nudged = null;
  const nudge = () => { if (!timer || nudged) return; asked = now(); nudged = setTimeout(() => { nudged = null; fresh = true; pass().catch(() => undefined); }, 1200); nudged.unref?.(); };

  async function holderPage(coin, { limit = 20, offset = 0 } = {}) {
    const h = await holders(coin, { wait: false }); const tp = load(coin); const n = within(limit, 1, 200, 20); const at = within(offset, 0, Number.MAX_SAFE_INTEGER, 0);
    if (!h) return { at: 0, count: null, top: [], total: 0, offset: at, pending: true, ...(holderProblems.has(tp.mint) ? { holdersError: true } : {}) };
    return { at: h.at, count: h.count, ...(h.more ? { more: true } : {}), top: h.top.slice(at, at + n), total: h.top.length, offset: at, ...(h.listed === undefined ? { pending: true } : {}), ...(holderProblems.has(tp.mint) ? { holdersError: true } : {}) };
  }
  return { enabled, pass, start, stop, touch, nudge, stats, trades, candles, holders, holderPage, status, now, _tapes: tapes };
}

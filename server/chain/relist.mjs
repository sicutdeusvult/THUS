// THUS on chain: the list of coins, read back from the chain.
//
// The list is a file on this server's disk. A coin is not: it is a mint and a pool on Solana, and the pool was made from one of this
// server's pool configs. So a list that was lost (a disk that did not survive a deploy) can be written again from the chain alone:
//
//   1. The configs. Every pool config of Meteora's curve program whose fee claimer is THUS_FEE_WALLET is read, and taken into the list
//      of configs only when it is exactly the plan Lean's kernel prints for one tax and one Shield of the menu with this server's
//      numbers: the same check `adopt` makes. A config that is not that is tried once more with the numbers it holds itself (the
//      creator's side, the raise fee, where its curve opens and graduates): a site whose numbers were changed has coins from before,
//      and their configs are exactly what the kernel prints for the numbers of that time. A config of another site that pays the same
//      wallet is no plan of the kernel's for any numbers, differs in some row, and is left out.
//   2. The pools. Every pool made from one of those configs.
//   3. The coin. Its name and ticker are read from its record on chain, its tax and Shield are the config's, and the launch they state
//      is checked by the kernel like any launch. Then its pool, its config and its mint are set next to the plan row by row, exactly
//      as when a launch lands. What is listed is what the chain holds, checked against what Lean says it must be.
//
// What only the lost file knew is read from where the coin's record on chain points: its metadata file gives the description, the
// links, the picture and the address the coin's page had. That file is on IPFS when the server pins, and on this server's disk when it
// does not. A file that is gone leaves those words empty, and the coin is listed all the same: its page is found by its mint.
//
// Nothing is signed, sent or spent. Nothing in the list is changed or removed: coins that are not in it are added. It runs when the
// server starts and every six hours, in the background, over a connection of its own with a long timeout, so that a slow answer to
// these searches never makes the site's own calls wait.
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { NATIVE_MINT, unpackMint } from '@solana/spl-token';
import * as S from '@meteora-ag/dynamic-bonding-curve-sdk';
import { compareConfig, DBC_PROGRAM, QUOTE_MINT } from './params.mjs';
import { MAX_IMAGE, certificateHash } from './meta.mjs';

const METAPLEX = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
const b58 = v => (v && typeof v.toBase58 === 'function' ? v.toBase58() : String(v || ''));
const clean = (s, max) => [...String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, max).join('');
const linkOf = v => { const s = String(v ?? '').trim(); return s.length <= 200 && /^https:\/\/[^\s"'<>\\]+$/.test(s) ? s : ''; };
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
/** Without the kernel nothing is read back at all: a coin is listed only as a launch Lean's kernel checked. */
const noKernel = () => Object.assign(fail('the Lean kernel is not running on this server, so nothing can be read back', 503), { kernel: true });
const ID_LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
/** Where a file on IPFS is asked for, in order. Only a content id is ever put behind these. */
const IPFS_GATEWAYS = ['https://gateway.pinata.cloud/ipfs/', 'https://ipfs.io/ipfs/', 'https://dweb.link/ipfs/'];
export const RELIST_EVERY = 6 * 3600_000;

/** Where a mint's record (its name, ticker and the address of its metadata file) is kept on chain. */
export const recordAddress = mint => PublicKey.findProgramAddressSync([Buffer.from('metadata'), METAPLEX.toBuffer(), new PublicKey(mint).toBuffer()], METAPLEX)[0];

/** A coin's record on chain, from the bytes of its account: { mint, name, symbol, uri }, or null when the bytes are not one. It is
 *  Metaplex's layout: a kind (4), the update authority, the mint, then three texts, each a length and its bytes. */
export function tokenRecord(data) {
  try {
    if (!data || data.length < 77 || data[0] !== 4) return null;
    let at = 65; const text = most => { const n = data.readUInt32LE(at); at += 4; if (n > most || at + n > data.length) throw new Error('not a record'); const s = data.subarray(at, at + n).toString('utf8'); at += n; return s.replace(/\0+$/, '').trim(); };
    const mint = new PublicKey(data.subarray(33, 65)).toBase58(); const name = text(64), symbol = text(32), uri = text(256);
    return { mint, name, symbol, uri };
  } catch { return null; }
}

/** The address a coin's page gets when the one it had cannot be read back: its ticker and six characters that depend on its mint
 *  alone, so that reading the list back twice gives the same page. `n` is for the rare case that it is taken. */
export const steadyId = (ticker, mint, n = 0) => `${String(ticker).toLowerCase()}-${[...createHash('sha256').update(`${mint}:${n}`).digest().subarray(0, 6)].map(b => ID_LETTERS[b % ID_LETTERS.length]).join('')}`;

/** The numbers a server chose, read off a config it made: the creator's side, the raise fee, and the two market caps its curve was
 *  built from, in lamports. They are a guess until the plan Lean's kernel prints for them is the config, row for row. */
export function numbersOf(onChain) {
  try {
    const cap = sqrt => Number(S.getPriceFromSqrtPrice(sqrt, 6, 9).mul(1_000_000_000).mul(1_000_000_000).toDecimalPlaces(0).toFixed());
    const n = { creatorSide: Number(onChain.creatorTradingFeePercentage) * 100, raiseFee: Number(onChain.migrationFeePercentage), openCap: cap(onChain.sqrtStartPrice), gradCap: cap(onChain.migrationSqrtPrice) };
    return Object.values(n).every(v => Number.isSafeInteger(v) && v >= 0) ? n : null;
  } catch { return null; }
}

/** The round amounts a market cap read off a config may have been set as: a server's numbers are amounts of SOL with a few decimals,
 *  and the price a config holds was moved by a hair to fit the program's own check of the supply. Roundest first, the reading itself last. */
export const roundCaps = v => { const out = []; for (const grid of [1e9, 1e8, 1e7, 1e6, 1e5, 1e4, 1e3, 1]) { const r = Math.round(v / grid) * grid; if (r > 0 && Math.abs(r - v) <= v * 1e-6 && !out.includes(r)) out.push(r); } return out; };

/** At most `max` bytes from an address, or null: an answer that is not 200, too long, or too slow gives nothing. */
async function fetchBytes(fetchImpl, url, { max, ms = 15_000 }) {
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), ms);
  try {
    const res = await fetchImpl(url, { signal: ac.signal, redirect: 'follow' }); if (!res.ok) return null;
    if (Number(res.headers?.get?.('content-length') || 0) > max) return null;
    if (!res.body?.getReader) { const all = Buffer.from(await res.arrayBuffer()); return all.length <= max ? all : null; }
    const reader = res.body.getReader(); const parts = []; let size = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > max) { ac.abort(); return null; } parts.push(Buffer.from(value)); }
    return Buffer.concat(parts);
  } catch { return null; } finally { clearTimeout(timer); }
}

/**
 * `scan` is the connection and the Meteora client the searches go over ({ conn, client }); `registry` is the engine's list of
 * configs ({ all, has, add }); `rowsOf` sets a pool next to a plan; `inFlight` says whether a launch of this mint is being listed
 * right now by the launch itself.
 */
export function openRelist({ scan, cfg, menu, store, media, checkLaunch, checkWith, leanCheck = null, env = process.env, registry, planKey, rowsOf, inFlight = () => false, fetchImpl = fetch, log = console.log, wait = ms => new Promise(r => setTimeout(r, ms)), pauseMs = 200 }) {
  const { conn, client } = scan; const feeWalletPk = new PublicKey(cfg.feeWallet);
  const report = { running: false, runs: 0, startedAt: null, finishedAt: null, configs: { known: 0, found: 0, other: 0 }, pools: 0, listed: [], already: 0, mended: 0, left: [], problem: null };
  const view = () => ({ ...report, configs: { ...report.configs }, listed: report.listed.slice(-200), left: report.left.slice(-200) });

  /* ------------------------------------------------------------ what Lean's kernel says a config must be, for each set of numbers */
  /* asked of the kernel once for each tax and Shield that is needed, and kept: this server's numbers do not change while it runs */
  const plans = new Map();
  async function menuPlan(tax, shield) {
    const key = `${tax}/${shield}`; if (plans.has(key)) return plans.get(key);
    const r = await checkLaunch({ name: 'Pool Config', ticker: 'CONFIG', tax, shield, guard: 0, shares: [1], amount: 1_000_000_000 });
    if (r.ok && (r.backend !== 'lean' || r.chain !== true || r.onchain !== true)) throw noKernel();
    const plan = r.ok ? { tax, shield, plan: r.plan, creatorSide: r.launch.creatorSide } : null; /* null: numbers this server cannot launch with, so no coin of its own has them */
    plans.set(key, plan); return plan;
  }

  const isPlanOf = (onChain, plan) => compareConfig(onChain, plan, { feeWallet: cfg.feeWallet }).every(r => r.ok);
  const byKernel = r => { if (r.ok && (r.backend !== 'lean' || r.chain !== true || r.onchain !== true)) throw noKernel(); return r.ok; };
  /** The plan a config on chain is, to the row: { tax, shield, plan, numbers } or null. `numbers` is null when they are this server's
   *  own, and else the numbers the config was made with, which every coin made from it is then checked with. `known` is what the list
   *  of configs says of it, when it is in the list. */
  async function planOf(onChain, listed = null) {
    if (!onChain) return null; const known = listed && Number.isInteger(listed.tax) && Number.isInteger(listed.shield) ? listed : null; /* an entry that does not say its numbers is read like a config that is not in the list */
    /* a coin's tax is its graduated pool's fee, so a config says which tax it is for; its Shield is found by trying the menu's */
    const fee = Number(onChain.migratedPoolFeeBps); const taxes = known ? [known.tax] : menu.taxMenu.includes(fee) ? [fee] : menu.taxMenu; const shields = known ? [known.shield] : menu.shieldMenu;
    if (!known?.numbers) for (const t of taxes) for (const shield of shields) { const mine = await menuPlan(t, shield); if (mine && isPlanOf(onChain, mine.plan)) return { tax: t, shield, plan: mine.plan, numbers: null, creatorSide: mine.creatorSide }; }
    const read = known?.numbers || numbersOf(onChain); if (!read) return null;
    const guesses = known?.numbers ? [read] : roundCaps(read.openCap).flatMap(openCap => roundCaps(read.gradCap).map(gradCap => ({ ...read, openCap, gradCap })));
    for (const numbers of guesses) for (const t of taxes) for (const shield of shields) {
      let r; try { r = await checkWith({ name: 'Pool Config', ticker: 'CONFIG', tax: t, shield, guard: 0, shares: [1], amount: 1_000_000_000 }, numbers); } catch { continue; }
      let same = false; try { same = byKernel(r) && isPlanOf(onChain, r.plan); } catch (e) { if (e.kernel) throw e; }
      if (same) return { tax: t, shield, plan: r.plan, numbers, creatorSide: r.launch.creatorSide };
    }
    return null;
  }

  /** Twice more when the chain does not answer: these searches are the heaviest thing this server asks, and a node may say "not now". */
  async function asking(what, run) {
    let last; for (let i = 0; i < 3; i++) { try { return await run(); } catch (e) { last = e; await wait(pauseMs * 10 * (i + 1)); } }
    throw Object.assign(new Error(`${what}: ${String(last?.message || last).slice(0, 160)}`), { statusCode: 503 });
  }

  /* ------------------------------------------------------------ 1. the configs */
  const notOurs = new Set(); /* configs that pay the fee wallet and are no plan: looked at once, not again at every reading */
  async function findConfigs() {
    let fresh = 0;
    const found = await asking('the pool configs that pay the fee wallet could not be searched for', () => client.state.getPoolConfigsByOwner(feeWalletPk));
    for (const { publicKey, account } of found) {
      const config = b58(publicKey); if (registry.has(config)) continue;
      if (notOurs.has(config)) { report.configs.other++; continue; }
      const hit = await planOf(account);
      if (!hit) { notOurs.add(config); report.configs.other++; fresh++; continue; }
      take(config, hit);
      report.configs.found++; log(`[thus] the config ${config} was found on chain by the fee wallet and taken into the list (tax ${hit.tax}, Shield ${hit.shield}${hit.numbers ? `, made with other numbers than this server has now: a creator's side of ${hit.numbers.creatorSide / 100}%, a curve from ${hit.numbers.openCap / 1e9} to ${hit.numbers.gradCap / 1e9} SOL, a raise fee of ${hit.numbers.raiseFee}%` : ''}): it is exactly what its plan says`);
    }
    if (fresh) log(`[thus] ${report.configs.other} pool config${report.configs.other === 1 ? '' : 's'} on chain pay${report.configs.other === 1 ? 's' : ''} the fee wallet and ${report.configs.other === 1 ? 'is' : 'are'} no plan of Lean's kernel: left out, with the coins made from ${report.configs.other === 1 ? 'it' : 'them'}`);
  }

  /* ------------------------------------------------------------ 3. one coin */
  /** The metadata file a coin's record points at: { json, lost } where `lost` says a file this server wrote is not on its disk. */
  async function metadataOf(uri) {
    const parse = bytes => { try { const j = JSON.parse(bytes.toString('utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; } };
    const own = String(uri).match(/^https?:\/\/[^/\s]+\/api\/meta\/([0-9a-f]{40})\.json$/);
    if (own) { const bytes = media.readMetadata(own[1]); return bytes ? { json: parse(bytes), lost: false } : { json: null, lost: true }; }
    const ipfs = String(uri).match(/^ipfs:\/\/([A-Za-z0-9]{40,100})$/);
    if (ipfs) { for (const gate of IPFS_GATEWAYS) { const bytes = await fetchBytes(fetchImpl, `${gate}${ipfs[1]}`, { max: 65_536, ms: 8000 }); const json = bytes && parse(bytes); if (json) return { json, lost: false }; } return { json: null, lost: true }; }
    return { json: null, lost: false }; /* an address THUS does not write: nothing is fetched from it */
  }
  /** The picture a metadata file names, as this site serves it: '/media/<name>' when it is on the disk (or could be fetched again from IPFS), else ''. */
  async function pictureOf(image) {
    const own = String(image || '').match(/^https?:\/\/[^/\s]+\/media\/([0-9a-f]{64}\.(?:png|jpg|gif|webp))$/);
    if (own) return media.hasImage(own[1]) ? `/media/${own[1]}` : '';
    const ipfs = String(image || '').match(/^ipfs:\/\/([A-Za-z0-9]{40,100})$/);
    if (ipfs) { for (const gate of IPFS_GATEWAYS) { const bytes = await fetchBytes(fetchImpl, `${gate}${ipfs[1]}`, { max: MAX_IMAGE, ms: 20_000 }); if (!bytes) continue; try { return (await media.saveImage(bytes, { keep: true })).local; /* the picture of a coin that is on chain: not an upload that gives way to others */ } catch { return ''; } } }
    return '';
  }
  /** When the coin was made: the first transaction that touched its record on chain, which is its launch. */
  async function madeAt(mint, activationPoint, slotClock) {
    try {
      const list = await conn.getSignaturesForAddress(recordAddress(mint), { limit: 25 }, 'confirmed'); const first = list.filter(s => !s.err).pop();
      if (first) { const time = first.blockTime || await conn.getBlockTime(first.slot).catch(() => null); return { signature: first.signature, slot: Number(first.slot), at: time ? new Date(time * 1000).toISOString() : null }; }
    } catch { /* a node that keeps no history: the pool's own start is used */ }
    if (slotClock) { const time = await conn.getBlockTime(activationPoint).catch(() => null); return { signature: '', slot: activationPoint, at: time ? new Date(time * 1000).toISOString() : null }; }
    return { signature: '', slot: 0, at: activationPoint > 1_500_000_000 ? new Date(activationPoint * 1000).toISOString() : null };
  }

  /** Read one pool back and list its coin. Answers the coin, or throws the reason it is left out. */
  async function listPool({ pool, ps, entry, onChain, numbers = null }) {
    const mint = b58(ps.baseMint), creator = b58(ps.creator), config = b58(ps.config);
    const already = store.find(mint); if (already) return { coin: already, added: false };
    if (inFlight(mint)) throw fail('its launch is being listed right now', 409);
    const [mintInfo, recordInfo] = await conn.getMultipleAccountsInfo([new PublicKey(mint), recordAddress(mint)], 'confirmed');
    const record = tokenRecord(recordInfo?.data); if (!record || record.mint !== mint) throw fail('its record on chain cannot be read', 422);
    const stated = { name: record.name, ticker: record.symbol, tax: entry.tax, shield: entry.shield, guard: 0, shares: [1], amount: 1_000_000_000 };
    const result = await (numbers ? checkWith(stated, numbers) : checkLaunch(stated));
    if (result.backend !== 'none' && (result.backend !== 'lean' || result.chain !== true)) throw noKernel();
    if (!result.ok || result.onchain !== true) throw fail(`its name or ticker is not one this site writes ("${clean(record.name, 32)}", "${clean(record.symbol, 12)}")`, 422);
    const plan = result.plan; const mintState = mintInfo ? unpackMint(new PublicKey(mint), mintInfo, mintInfo.owner) : null;
    const rows = rowsOf({ creator, mint, config }, ps, onChain, mintState, plan); const verified = rows.every(r => r.ok);
    const meta = await metadataOf(record.uri); const j = meta.json || {};
    const image = meta.json ? await pictureOf(j.image) : '';
    const activationPoint = Number(ps.activationPoint.toString()); const made = await madeAt(mint, activationPoint, plan.slotClock);
    let lean = null; if (cfg.leanCheck && leanCheck) { try { lean = await leanCheck(result.certificate, { env }); } catch { lean = null; } }
    /* the address its page had, when its metadata file still says it and nothing else has it; else one that depends on the mint alone */
    const page = String(j.external_url || '').match(/\/coin\/([a-z0-9-]{3,40})$/)?.[1]; let id = page && page.startsWith(`${result.launch.ticker.toLowerCase()}-`) && !store.get(page) ? page : '';
    for (let n = 0; !id; n++) { const candidate = steadyId(result.launch.ticker, mint, n); if (!store.get(candidate)) id = candidate; }
    const missing = [...(meta.lost ? ['its metadata file'] : []), ...(meta.json && j.image && !image ? ['its picture'] : [])];
    /* the SHA-256 its metadata file carries for its certificate, set next to the certificate the kernel program writes from its numbers
       today. Nothing is fetched from where the file says a copy is: what this site serves is what its own kernel wrote. */
    const pinnedCert = pinOf(j, result.certificate);
    const coin = store.add({
      id, name: result.launch.name, ticker: result.launch.ticker, description: clean(j.description, 500), creator, createdAt: made.at || new Date().toISOString(), mode: cfg.mode,
      launch: result.launch, wallets: [creator], plan, preview: result.preview, certificate: result.certificate,
      kernel: { backend: result.backend, name: result.kernel.name, version: result.kernel.version, lean: result.kernel.lean, sha256: result.kernelSha256 || null }, lean,
      image, links: { website: linkOf(j.website), x: linkOf(j.twitter), telegram: linkOf(j.telegram) },
      chain: { cluster: cfg.mode, program: DBC_PROGRAM, quote: QUOTE_MINT, mint, pool, config, newConfig: false, via: 'chain', uri: record.uri, imageUri: typeof j.image === 'string' ? j.image.slice(0, 300) : '', feeWallet: cfg.feeWallet,
        signature: made.signature, slot: made.slot, activationPoint, slotClock: plan.slotClock, threshold: onChain.migrationQuoteThreshold.toString(), verified, rows, ...(pinnedCert ? { certificate: pinnedCert } : {}) },
      readBack: { at: new Date().toISOString(), missing },
    });
    log(`[thus] ${coin.ticker} (${mint}) was read back from the chain and is listed${verified ? '' : `; its pool is NOT what the plan says: ${rows.filter(r => !r.ok).map(r => r.id).join(', ')}`}${missing.length ? `; ${missing.join(' and ')} could not be read` : ''}`);
    return { coin, added: true };
  }

  /* ------------------------------------------------------------ 2. the pools, config by config */
  async function findPools() {
    const troubles = [];
    for (const entry of registry.all()) {
      try {
        const configPk = new PublicKey(entry.config);
        const onChain = await asking(`the config ${entry.config} could not be read`, () => client.state.getPoolConfig(configPk));
        const hit = await planOf(onChain, entry); if (!hit) continue; /* not what the list says of it: its coins are not listed as if it were */
        const pools = await asking(`the pools of the config ${entry.config} could not be searched for`, () => client.state.getPoolsByConfig(configPk));
        for (const { publicKey, account } of pools) {
          const ps = account?.poolState; if (!ps || b58(ps.config) !== entry.config) continue; report.pools++;
          const mint = b58(ps.baseMint); if (store.find(mint)) { report.already++; continue; }
          try { const { coin, added } = await listPool({ pool: b58(publicKey), ps, entry, onChain, numbers: hit.numbers }); if (added) report.listed.push({ id: coin.id, ticker: coin.ticker, mint }); else report.already++; }
          catch (e) { if (e.kernel) throw e; if (e.statusCode === 503) { troubles.push(String(e.message)); continue; } report.left.push({ mint, pool: b58(publicKey), why: String(e?.message || e).slice(0, 160) }); }
        }
      } catch (e) { if (e.kernel) throw e; troubles.push(String(e?.message || e)); /* this config's pools are asked for again at the next reading; the others are read now */ }
      await wait(pauseMs);
    }
    if (troubles.length) throw fail(`${troubles.length} of the searches did not get an answer (${troubles[0].slice(0, 140)})`, 503);
  }

  /** What a metadata file says of the coin's certificate: { sha256, uri, held } or null when it names no SHA-256 (a coin from before
   *  version 0.4, or a file THUS did not write). `held` is whether `certificate`, the text this site serves, is the text that was pinned. */
  function pinOf(j, certificate) {
    const hash = String(j?.extensions?.thus?.certificateSha256 || ''); if (!/^[0-9a-f]{64}$/.test(hash)) return null; const uri = String(j?.extensions?.thus?.certificateUri || '').slice(0, 300);
    return { sha256: hash, uri: /^(ipfs:\/\/[A-Za-z0-9]{40,100}|https:\/\/[^\s"'<>]+)$/.test(uri) ? uri : '', held: certificateHash(certificate) === hash };
  }

  /** Coins that were read back without their words or their picture: asked for again at every reading, and filled in once they can be read. */
  async function mend() {
    for (const coin of store.all()) {
      if (!coin.readBack?.missing?.length || !coin.chain || coin.chain.cluster !== cfg.mode) continue;
      try {
        const meta = await metadataOf(coin.chain.uri); if (!meta.json) continue; const j = meta.json;
        const image = coin.image || await pictureOf(j.image); const missing = j.image && !image ? ['its picture'] : [];
        if (missing.length === coin.readBack.missing.length && coin.readBack.missing.every(m => missing.includes(m))) continue;
        store.mend(coin.id, { description: coin.description || clean(j.description, 500), image, links: { website: coin.links?.website || linkOf(j.website), x: coin.links?.x || linkOf(j.twitter), telegram: coin.links?.telegram || linkOf(j.telegram) }, missing });
        const pin = coin.chain.certificate ? null : pinOf(j, coin.certificate); if (pin) store.updateChain(coin.id, { certificate: pin });
        report.mended++; log(`[thus] ${coin.ticker} (${coin.chain.mint}): ${missing.length ? 'its words could be read again' : 'its words and its picture could be read again'}`);
      } catch { /* asked again at the next reading */ }
    }
  }

  let running = null;
  /** Read the whole list back. One run at a time: asking while one runs waits for that one. Never throws: what went wrong is in the report. */
  function run() {
    if (running) return running;
    running = (async () => {
      Object.assign(report, { running: true, startedAt: new Date().toISOString(), configs: { known: registry.all().length, found: 0, other: 0 }, pools: 0, listed: [], already: 0, mended: 0, left: [], problem: null });
      try {
        await findConfigs(); await findPools(); await mend();
        /* a reading that found everything in its place says nothing */
        if (report.configs.found || report.listed.length || report.left.length) log(`[thus] the list was read back from the chain: ${report.configs.known + report.configs.found} config${report.configs.known + report.configs.found === 1 ? '' : 's'}${report.configs.found ? ` (${report.configs.found} found by the fee wallet)` : ''}, ${report.pools} pool${report.pools === 1 ? '' : 's'}, ${report.listed.length} coin${report.listed.length === 1 ? '' : 's'} listed again, ${report.already} in the list already${report.left.length ? `, ${report.left.length} left out` : ''}`);
      } catch (e) { report.problem = String(e?.message || e).slice(0, 240); log(`[thus] the list could not be read back from the chain yet: ${report.problem}`); }
      report.running = false; report.finishedAt = new Date().toISOString(); report.runs++; return view();
    })().finally(() => { running = null; });
    return running;
  }

  const take = (config, hit) => {
    if (registry.has(config)) return;
    registry.add({ key: planKey(hit.plan), config, cluster: cfg.mode, createdAt: new Date().toISOString(), adopted: true, readBack: true, tax: hit.tax, shield: hit.shield, creatorSide: hit.creatorSide, ...(hit.numbers ? { numbers: hit.numbers } : {}) });
  };
  /** The config a coin's pool was made from, learned from the coin's own launch: the transaction that made its record on chain names
   *  the config among its accounts. For a coin whose config this server does not know yet. A config found this way is taken into
   *  the list like any other: only when it pays the fee wallet and is, to the row, a plan of Lean's kernel. */
  async function configOfLaunch(mintPk) {
    const first = (await conn.getSignaturesForAddress(recordAddress(mintPk), { limit: 25 }, 'confirmed')).filter(x => !x.err).pop(); if (!first) return null;
    const tx = await conn.getParsedTransaction(first.signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
    const keys = (tx?.transaction?.message?.accountKeys || []).map(k => b58(k?.pubkey ?? k)).slice(0, 100); if (!keys.length) return null;
    const infos = await conn.getMultipleAccountsInfo(keys.map(k => new PublicKey(k)), 'confirmed');
    for (let i = 0; i < infos.length; i++) {
      if (!infos[i] || b58(infos[i].owner) !== DBC_PROGRAM) continue;
      const onChain = await client.state.getPoolConfig(new PublicKey(keys[i])).catch(() => null); if (!onChain?.feeClaimer || b58(onChain.feeClaimer) !== cfg.feeWallet) continue;
      const hit = await planOf(onChain); if (!hit) continue;
      if (!registry.has(keys[i])) { take(keys[i], hit); log(`[thus] the config ${keys[i]} was learned from the launch of ${mintPk.toBase58()} and taken into the list (tax ${hit.tax}, Shield ${hit.shield}): it is exactly what its plan says`); }
      return { entry: registry.all().find(e => e.config === keys[i]), onChain, hit };
    }
    return null;
  }

  /** One coin by its mint, without searching the chain. Its pool's address follows from the mint and a config, so each config this
   *  server knows is tried; when none of them is it, the coin's own launch says which config it was made from. For a coin that is
   *  on chain and not in the list, when its creator comes looking for it, and for a node that does not answer searches. */
  async function one(mintText) {
    let mintPk; try { mintPk = new PublicKey(String(mintText || '').trim()); } catch { throw fail("name the coin: its mint's address"); }
    const mint = mintPk.toBase58(); const had = store.find(mint); if (had) return { coin: had, added: false };
    const entries = registry.all();
    const addresses = entries.map(e => S.deriveDbcPoolAddress(NATIVE_MINT, mintPk, new PublicKey(e.config)));
    for (let at = 0; at < addresses.length; at += 100) {
      const infos = await conn.getMultipleAccountsInfo(addresses.slice(at, at + 100), 'confirmed');
      for (let i = 0; i < infos.length; i++) {
        if (!infos[i] || b58(infos[i].owner) !== DBC_PROGRAM) continue; const entry = entries[at + i]; const address = addresses[at + i];
        const [vp, onChain] = await Promise.all([client.state.getPool(address), client.state.getPoolConfig(new PublicKey(entry.config))]);
        const ps = vp?.poolState; if (!ps || b58(ps.baseMint) !== mint) continue; const hit = await planOf(onChain, entry); if (!hit) continue;
        return listPool({ pool: b58(address), ps, entry, onChain, numbers: hit.numbers });
      }
    }
    const learned = await configOfLaunch(mintPk).catch(e => { if (e.kernel) throw e; return null; });
    if (learned?.entry) {
      const address = S.deriveDbcPoolAddress(NATIVE_MINT, mintPk, new PublicKey(learned.entry.config)); const ps = (await client.state.getPool(address).catch(() => null))?.poolState;
      if (ps && b58(ps.baseMint) === mint) return listPool({ pool: b58(address), ps, entry: learned.entry, onChain: learned.onChain, numbers: learned.hit.numbers });
    }
    throw fail("no pool made from this site's pool configs holds that coin", 404);
  }

  return { run, one, report: view, due: () => !report.running && (!report.finishedAt || (report.problem ? Date.now() - Date.parse(report.finishedAt) > 300_000 : Date.now() - Date.parse(report.finishedAt) > RELIST_EVERY)) };
}

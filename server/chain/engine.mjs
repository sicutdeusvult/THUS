// THUS on chain: a launch that Lean has checked, written into a pool of Meteora's Dynamic Bonding Curve program.
//
// The path is Meteora's usual one (a config, a pool, a curve that graduates into a locked DAMM v2 pool), with three differences:
//
//   1. Nothing is built before the Lean kernel has checked the launch (`chain 1`), and what is built is built from the plan the kernel
//      printed, not from the request. A launch the kernel did not check is refused: there is no mirror on this path.
//   2. The server holds no wallet. The creator pays for and signs the launch; a pool config that does not exist yet is created inside the
//      creator's own launch transaction. The only keys made here are the addresses of the new accounts (the coin's mint, a new config):
//      they are made for one launch, sign that one transaction and are dropped. They never own anything.
//   3. Who is paid is written into the pool. The creator's side of every fee is the pool's own `creatorTradingFeePercentage`; the creator
//      claims it from the pool with their wallet, and the platform's side goes to THUS_FEE_WALLET the same way. No keeper moves money.
//
// After a launch lands, its pool and its config are read back from the chain and set next to the plan field by field
// (params.mjs compareConfig). A coin is called proven only when Lean checked its launch AND every row agrees.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { Keypair, PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
import { NATIVE_MINT, unpackMint } from '@solana/spl-token';
import * as S from '@meteora-ag/dynamic-bonding-curve-sdk';
import { CpAmm, derivePoolAuthority } from '@meteora-ag/cp-amm-sdk';
import { makeRpc, rpcUrls, clusterOf, rpcDown } from './rpc.mjs';
import { configParams, configKey, compareConfig, compareMint, dammConfigOf, DBC_PROGRAM, QUOTE_MINT, LAMPORTS } from './params.mjs';
import { builtInstructions, readTransaction, notTheBuilt, fullySigned, simulate, withBudget, sendAndConfirm, signedBytes, forWallet, customError } from './tx.mjs';
import { openMedia, MEDIA_MAX, certificateHash, linksOf } from './meta.mjs';
import { proofsViewCached } from '../proofs.mjs';
import { openMarket } from './market.mjs';
import { openRelist } from './relist.mjs';
import { openWatch } from './watch.mjs';
import { openTape } from './tape.mjs';
import { DAMM_V2_PROGRAM } from './builds.mjs';
import { isWallet, newId } from '../store.mjs';

const fail = (message, statusCode = 400, extra = {}) => Object.assign(new Error(message), { statusCode, ...extra });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b58 = v => (v && typeof v.toBase58 === 'function' ? v.toBase58() : String(v || ''));
const clean = (s, max) => [...String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, max).join('');
export { DAMM_V2_PROGRAM };
/** Whether a string is the address of a wallet: 32 bytes of base58 that are a point on the curve (a program's own account is not). */
export const isWalletAddress = s => { if (!isWallet(s)) return false; try { return PublicKey.isOnCurve(new PublicKey(s).toBytes()); } catch { return false; } };

/** How this server is set up for the chain, read from the environment. `mode` is 'preview' when it is not. Every problem is said in words;
 *  a server with a problem does not start in chain mode. */
export function chainConfig(env = process.env, menu) {
  const raw = String(env.THUS_CHAIN || '').trim().toLowerCase(); const mode = ['', 'preview', 'off', '0', 'false'].includes(raw) ? 'preview' : raw; const problems = [];
  if (mode === 'preview') return { mode, problems };
  if (!['mainnet', 'devnet'].includes(mode)) problems.push(`THUS_CHAIN is "${raw}": it is mainnet, devnet or preview`);
  if (!rpcUrls(env).length) problems.push('SOLANA_RPC_URL is not set: THUS needs an RPC endpoint of the cluster it launches on');
  const feeWallet = String(env.THUS_FEE_WALLET || '').trim();
  if (!feeWallet) problems.push("THUS_FEE_WALLET is not set: it is the wallet that claims the platform's side of the fees (its address only, never its key)");
  else if (!isWalletAddress(feeWallet)) problems.push('THUS_FEE_WALLET is not the address of a wallet');
  const publicUrl = String(env.THUS_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(publicUrl);
  if (!publicUrl) problems.push("THUS_PUBLIC_URL is not set: it is this site's own address, which a coin's record on chain points at");
  else if (!/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(publicUrl) && !(local && mode !== 'mainnet')) problems.push('THUS_PUBLIC_URL must be an https address without a path, like https://thus.example');
  else if (publicUrl.length > 64) problems.push('THUS_PUBLIC_URL is longer than 64 characters: a launch would not fit in one transaction');
  const sol = (key, fallback) => { const v = env[key] === undefined || String(env[key]).trim() === '' ? fallback : Number(env[key]); const l = Math.round(v * LAMPORTS); if (!Number.isFinite(v) || !(l > 0) || l >= 1e15) { problems.push(`${key} is not an amount of SOL`); return 0; } return l; };
  const openCap = sol('THUS_OPEN_CAP_SOL', (menu?.openCapDefault ?? 50_000_000_000) / LAMPORTS), gradCap = sol('THUS_GRAD_CAP_SOL', (menu?.gradCapDefault ?? 450_000_000_000) / LAMPORTS);
  if (openCap && gradCap && !(openCap < gradCap)) problems.push('THUS_GRAD_CAP_SOL must be more than THUS_OPEN_CAP_SOL: a coin graduates above where it opens');
  const whole = (key, fallback, lo, hi) => { const v = env[key] === undefined || String(env[key]).trim() === '' ? fallback : Number(env[key]); if (!Number.isInteger(v) || v < lo || v > hi) { problems.push(`${key} must be a whole number from ${lo} to ${hi}`); return fallback; } return v; };
  const raiseFee = whole('THUS_RAISE_FEE_PCT', 0, 0, menu?.maxRaiseFee ?? 50);
  const creatorSideBps = whole('THUS_CREATOR_SIDE_BPS', menu?.creatorSideDefault ?? 8000, 0, 10000);
  if (creatorSideBps % 100 !== 0) problems.push("THUS_CREATOR_SIDE_BPS must be a whole percent (a multiple of 100) on chain: the pool holds the creator's side in percent");
  const priorityFee = whole('THUS_PRIORITY_FEE_MICROLAMPORTS', 100_000, 0, 50_000_000);
  const mediaMaxMb = whole('THUS_MEDIA_MAX_MB', MEDIA_MAX / 1024 ** 2, 1, 1_000_000);
  const platformMint = String(env.THUS_PLATFORM_MINT || '').trim(); if (platformMint && !isWallet(platformMint)) problems.push("THUS_PLATFORM_MINT is not an address: it is the mint of the platform's own coin, or it is left out");
  return { mode, problems, feeWallet, publicUrl, openCap, gradCap, raiseFee, creatorSideBps, priorityFee, mediaMax: mediaMaxMb * 1024 ** 2, cashback: !/^(0|false|off|no)$/i.test(String(env.THUS_CASHBACK ?? '1').trim()),
    leanCheck: /^(1|true|yes|on)$/i.test(String(env.THUS_LEAN_CHECK || '').trim()), pinataJwt: String(env.PINATA_JWT || '').trim(), timeoutMs: Math.max(2000, Number(env.SOLANA_RPC_TIMEOUT_MS) || 10_000),
    /* the list is read back from the chain when the server starts and every six hours, unless this says not to */
    readBack: !/^(0|false|off|no)$/i.test(String(env.THUS_READ_BACK ?? '1').trim()), platformMint };
}

const explorer = cluster => (kind, value) => `https://solscan.io/${kind}/${value}${cluster === 'devnet' ? '?cluster=devnet' : ''}`;

/** The pool program's own name for one of its errors, and what it means for the person in front of the page. */
function explainer(client) {
  const idl = new Map((client.state.program.idl.errors || []).map(e => [e.code, e.msg || e.name]));
  const WORDS = {
    6002: 'the price moved further than the slippage you allow. Quote again.', 6005: 'the amount is zero', 6012: 'the curve does not hold that much',
    6013: 'the curve is complete: this coin is graduating, and trading goes on in its pool once it has', 6014: 'the curve is not complete yet', 6020: 'the pool program refuses this curve for the supply',
    6033: 'the curve does not sell that much before it graduates', 6040: 'the raise fee was already withdrawn',
  };
  return (sim, what) => {
    const text = `${JSON.stringify(sim.error ?? '')} ${(sim.logs || []).join(' ')}`; const code = sim.code ?? customError(text);
    if (/InsufficientFundsForFee|InsufficientFundsForRent|AccountNotFound|insufficient lamports|insufficient funds/i.test(text) || code === 1) return fail(`the wallet does not hold enough for ${what}`, 402, { code });
    if (code === 101) return fail("this cluster's pool program does not know that instruction", 502, { code });
    if (code !== null && WORDS[code]) return fail(WORDS[code], 409, { code });
    return fail(`the chain would refuse ${what}${code !== null ? `: ${idl.get(code) || `program error ${code}`}` : `: ${text.slice(0, 160)}`}`, 409, { code });
  };
}

/** Start the engine. Answers null in preview mode. `connection` is the chain (tests hand in their own); `check` and `leanCheck` are the
 *  kernel's (server/kernel.mjs); `store` is the list of launches. */
export async function createChain({ env = process.env, menu, dataDir, store, check, leanCheck = null, connection = null, fetchImpl = fetch, log = console.log, wait = sleep, pollMs = 1500, clockMs = 400, stateMs = 2500, testedBuilds = () => [], now = Date.now, tape: tapeOptions = {} } = {}) {
  const cfg = chainConfig(env, menu); if (cfg.mode === 'preview') return null;
  if (cfg.problems.length) throw new Error(`THUS cannot go on chain as it is set up:\n${cfg.problems.map(p => `  - ${p}`).join('\n')}`);
  const rpc = connection ? { connection, hosts: ['handed in'], stats: () => [] } : makeRpc({ urls: rpcUrls(env), timeoutMs: cfg.timeoutMs, fetchImpl });
  const conn = rpc.connection; const client = new S.DynamicBondingCurveClient(conn, 'confirmed'); const cp = new CpAmm(conn);
  const pictureOf = v => String(v || '').match(/([0-9a-f]{64}\.(?:png|jpg|gif|webp))$/)?.[1];
  const media = openMedia({ dir: dataDir, publicUrl: cfg.publicUrl, pinataJwt: cfg.pinataJwt, fetchImpl, maxTotalBytes: cfg.mediaMax, log, kept: () => store.all().map(c => pictureOf(c.image)),
    keptUris: () => store.all().flatMap(c => [c.chain?.uri, c.chain?.imageUri, c.chain?.certificate?.uri]) });
  const explain = explainer(client); const link = explorer(cfg.mode); const feeWalletPk = new PublicKey(cfg.feeWallet);
  /* which builds of Meteora's programs the chain holds, and whether the tests have run against them (watch.mjs) */
  const watch = openWatch({ conn, dataDir, env, tested: testedBuilds, log });

  /* ------------------------------------------------------------ is the chain there, and is it the right one */
  const status = { ready: false, problem: 'the chain has not been asked yet', checkedAt: 0, cluster: null };
  async function look() {
    try {
      const cluster = await clusterOf(conn); status.cluster = cluster;
      if (cluster !== cfg.mode) throw new Error(`THUS_CHAIN says ${cfg.mode} and the RPC endpoint is on ${cluster}`);
      const [dbc, damm, dammCfg] = await conn.getMultipleAccountsInfo([new PublicKey(DBC_PROGRAM), new PublicKey(DAMM_V2_PROGRAM), dammConfigOf(S.MigrationFeeOption.Customizable)]);
      if (!dbc?.executable) throw new Error("Meteora's Dynamic Bonding Curve program is not on this cluster");
      if (!damm?.executable) throw new Error("Meteora's DAMM v2 program is not on this cluster");
      if (!dammCfg) throw new Error('the DAMM v2 config a curve graduates under is not on this cluster');
      status.ready = true; status.problem = null;
    } catch (e) { status.ready = false; status.problem = String(e?.message || e).slice(0, 200); }
    status.checkedAt = Date.now(); return status;
  }
  const ready = async () => { if (!status.ready && Date.now() - status.checkedAt > 15_000) await look(); if (!status.ready) throw fail(`the chain cannot be used right now: ${status.problem}`, 503); };

  /* ------------------------------------------------------------ the configs THUS has made, one for each set of numbers */
  const registryFile = path.join(dataDir, 'configs.json'); let registry = [];
  if (fs.existsSync(registryFile)) { try { const d = JSON.parse(fs.readFileSync(registryFile, 'utf8')); if (Array.isArray(d.configs)) registry = d.configs; } catch { throw new Error(`${registryFile} cannot be read: move it aside or mend it`); } }
  const writeJson = (file, data) => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data) + '\n'); fs.renameSync(tmp, file); };
  const saveRegistry = () => writeJson(registryFile, { version: 1, configs: registry });
  const planKey = plan => configKey(plan, { cluster: cfg.mode, feeWallet: cfg.feeWallet });
  /** The config already on chain for a plan, if THUS made one and the chain still holds it exactly as the plan says. */
  async function knownConfig(plan) {
    const hit = registry.find(c => c.key === planKey(plan)); if (!hit) return null;
    const onChain = await client.state.getPoolConfig(new PublicKey(hit.config)).catch(() => null);
    if (onChain && compareConfig(onChain, plan, { feeWallet: cfg.feeWallet }).every(r => r.ok)) return hit.config;
    if (onChain === null) return null; /* not readable now: make a new one rather than trust the list */
    registry = registry.filter(c => c !== hit); saveRegistry(); log(`[thus] the config ${hit.config} is not what its plan says any more: dropped from the list`); return null;
  }

  /* ------------------------------------------------------------ what is waiting for a wallet */
  const pending = new Map(); const done = new Map(); const pendingFile = path.join(dataDir, 'pending.json');
  /* A launch and a new config are written down while they wait (never the keys that sign for their new accounts): what was sent and not
     heard of again is looked up on chain after a restart. Trades and claims are not: nothing has to be remembered about them. */
  const kept = kind => kind === 'launch' || kind === 'config';
  const persist = () => { try { writeJson(pendingFile, { version: 1, launches: [...pending.values()].filter(p => kept(p.kind)).map(({ signers: _s, running: _r, ...rest }) => rest) }); } catch (e) { log(`[thus] what is waiting could not be written: ${e.message}`); } };
  if (fs.existsSync(pendingFile)) { try { for (const p of JSON.parse(fs.readFileSync(pendingFile, 'utf8')).launches || []) if (p?.id && kept(p.kind)) pending.set(p.id, { ...p, signers: [] }); } catch { /* a broken file of things that were only waiting: start without them */ } }
  /* What nobody came back for is forgotten five minutes after it expired. What was sent is kept until `reconcile` has settled it (a launch,
     a config), or for ten minutes (a trade, a claim: there is nothing to list, and after that it cannot land any more). */
  const sweep = () => {
    const now = Date.now();
    for (const [id, p] of pending) { if (p.running) continue; if (!p.signature ? p.expiresAt + 300_000 < now : !kept(p.kind) && (p.sentAt || p.expiresAt) + 600_000 < now) pending.delete(id); }
    for (const [id, d] of done) if (d.at + 600_000 < now) done.delete(id);
  };

  /** Simulate a transaction this server built, give it its compute budget and its blockhash, and keep what the wallet must send back. */
  async function hand(kind, tx, { payer, signers = [], data = {}, what, accounts = [] }) {
    const bh = await conn.getLatestBlockhash('confirmed'); tx.feePayer = new PublicKey(payer); tx.recentBlockhash = bh.blockhash;
    const sim = await simulate(conn, tx, { accounts }); if (!sim.ok) throw explain(sim, what);
    withBudget(tx, { units: sim.units, microLamports: cfg.priorityFee });
    const transaction = forWallet(tx, { payer, blockhash: bh.blockhash }); /* unsigned: the wallet signs first, the address keys sign what it returns (see send) */
    const limit = tx.instructions.find(ix => ix.programId.toBase58() === 'ComputeBudget111111111111111111111111111111' && ix.data[0] === 2)?.data.readUInt32LE(1) || sim.units;
    const networkFee = 5000 * (1 + signers.length) + Math.ceil(limit * cfg.priorityFee / 1_000_000);
    const id = randomBytes(12).toString('hex'); sweep();
    if (pending.size > 5000) throw fail('too much is waiting to be signed: try again in a minute', 503);
    pending.set(id, { id, kind, payer, built: builtInstructions(tx), signers, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight, expiresAt: Date.now() + 120_000, data });
    if (kept(kind)) persist();
    return { id, transaction, expiresAt: new Date(Date.now() + 120_000).toISOString(), networkFee, sim };
  }

  const market = openMarket({ conn, client, cp, cfg, store, hand, fail, log, clockMs, stateMs });
  /* every trade of every coin, read from the chain, and who holds each coin (tape.mjs) */
  // Historical calls can be slow or rate-limited independently of account reads and sends.
  // Use the same configured cluster endpoints but independent retry/cooldown state.
  const archive = connection ? null : makeRpc({ urls: rpcUrls(env), timeoutMs: Math.max(cfg.timeoutMs, 30_000), fetchImpl });
  const tape = openTape({ ...tapeOptions, conn, historyConn: archive?.history || conn, client, cp, cfg, store, dataDir, env, log, now, overview: opts => market.api.progress(opts), poolAuthorities: { curve: S.deriveDbcPoolAuthority().toBase58(), pool: derivePoolAuthority().toBase58() } });
  /** The platform's own coin: the one THUS_PLATFORM_MINT names, else the coin called THUS that the platform's fee wallet launched itself. */
  const platformMint = () => cfg.platformMint || store.all().filter(c => c.chain && c.mode === cfg.mode && c.creator === cfg.feeWallet && c.ticker === 'THUS').sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[0]?.chain.mint || '';

  /* ------------------------------------------------------------ a launch */
  /** Check a launch as one that goes on chain. Everything the server decides (the creator's side, the curve, the raise fee) is put in
   *  here, so that the kernel checks the launch that will be written and not the one that was asked for. */
  const specOf = spec => ({ ...spec, creatorSide: cfg.creatorSideBps, openCap: cfg.openCap, gradCap: cfg.gradCap, raiseFee: cfg.raiseFee, chain: true });
  const checkLaunch = spec => check(specOf(spec), { menu, env });

  /* What is kept for a launch before it is on chain (meta.mjs calls it a hold) is bounded for each visitor and in all, since building
     a launch asks for no signature. A visitor is known here by a number made from their address, new at every start: the address
     itself is not written down. */
  const WAITING_EACH = 3, WAITING_ALL = 256; const building = new Set(); const begun = new Set(); const salt = randomBytes(16);
  const visitor = from => (from ? createHash('sha256').update(salt).update(String(from)).digest('hex').slice(0, 16) : '');
  const drop = p => { pending.delete(p.id); media.release(p.data?.hold).catch(() => undefined); };
  /** Make room for one more launch of this visitor. Their oldest launch that was built and never signed gives way to it: nothing of
   *  that one can be on chain, since the keys of its new accounts never signed. A launch that was sent is not given up like that
   *  (the chain says what became of it: `settle`), so a visitor with three of those waits. */
  function makeWay(by) {
    if (by) {
      let mine = media.holds().filter(h => h.by === by); let gave = false;
      const idle = [...pending.values()].filter(p => p.kind === 'launch' && !p.signature && !p.running && mine.some(h => h.id === p.data?.hold && !h.sent)).sort((a, b) => a.expiresAt - b.expiresAt);
      while (mine.length >= WAITING_EACH && idle.length) { const p = idle.shift(); drop(p); gave = true; mine = mine.filter(h => h.id !== p.data.hold); }
      if (gave) persist();
      if (mine.length >= WAITING_EACH) throw fail(`${WAITING_EACH} launches from this connection are under way already: sign one, or try again in a few minutes`, 429);
    }
    if (media.holds().length >= WAITING_ALL) throw fail('too many launches are waiting to be signed: try again in a few minutes', 503);
  }

  /** Build a launch for the creator to sign. `spec` is the cleaned launch; `body` the rest of the request (the creator, the picture, the
   *  words); `from` is whose request it is, as the rate limits know them (none for the server's own tools). */
  async function prepareLaunch(spec, body, { from = '' } = {}) {
    await ready();
    if (watch.view().hold) { const p = watch.notice().programs[0]; throw fail(`${p.name} was deployed anew${p.slot ? ` at slot ${p.slot}` : ''}, and THUS's tests have not run against that build yet: launches wait until they have`, 503); }
    const creator = String(body?.creator || '').trim(); if (!isWalletAddress(creator)) throw fail('connect the wallet that launches the coin');
    const result = await checkLaunch(spec);
    if (!result.ok) throw fail('the launch is not stated well', 422, { check: result });
    if (result.backend !== 'lean' || result.chain !== true || result.onchain !== true) throw fail('the Lean kernel is not running on this server, so nothing can be launched', 503);
    let lean = null;
    if (cfg.leanCheck && leanCheck) { lean = await leanCheck(result.certificate, { env }); if (!lean.checked) throw fail(`Lean did not accept the certificate: ${lean.reason}`, 422); }
    const plan = result.plan; const { params, moved } = configParams(plan);
    const imageId = String(body?.image || '').trim(); if (!media.hasImage(imageId)) throw fail('a coin on chain needs a picture: upload one first');
    const description = clean(body?.description, 500); const links = { website: body?.links?.website, x: body?.links?.x, telegram: body?.links?.telegram }; linksOf(links); /* a link that is none is refused here, before anything is kept */
    /* Nobody has signed anything yet, so nothing is kept for good yet: what is written or pinned from here on waits with this hold
       (meta.mjs), and is taken away again unless the launch lands. The picture gives way to no other upload meanwhile. */
    const by = visitor(from); makeWay(by);
    const mintKp = Keypair.generate(); const hold = media.begin({ image: imageId, mint: mintKp.publicKey.toBase58(), by }); building.add(hold); begun.add(hold);
    try {
    /* a wallet that plainly cannot pay is told so before anything is written or pinned for its launch */
    const creatorPk = new PublicKey(creator); const before = await conn.getBalance(creatorPk, 'confirmed');
    if (before < 20_000_000) throw fail(`the wallet holds ${(before / LAMPORTS).toFixed(4)} SOL, and a launch needs about 0.04 SOL for the accounts it creates and the network fee`, 402);
    const id = newId(result.launch.ticker); const image = await media.imageFor(imageId, { hold }); if (!image) throw fail('a coin on chain needs a picture: upload one first');
    /* the certificate is kept by the SHA-256 of its text, and that number goes into the metadata file the record on chain will name: from
       then on nobody can hand out another certificate for this coin */
    const pin = await media.saveCertificate(result.certificate, result.launch.ticker, { hold });
    const meta = await media.saveMetadata({ name: result.launch.name, symbol: result.launch.ticker, description, image: image.uri, imageId, links, page: `${cfg.publicUrl}/coin/${id}`, certificate: `${cfg.publicUrl}/api/coins/${id}/certificate.lean`,
      certificateSha256: pin.sha256, certificateUri: pin.uri, toolchain: proofsViewCached().checked?.toolchain || '', hold });
    const existing = await knownConfig(plan); const configKp = existing ? null : Keypair.generate();
    const configPk = existing ? new PublicKey(existing) : configKp.publicKey; const pool = S.deriveDbcPoolAddress(NATIVE_MINT, mintKp.publicKey, configPk);
    const poolParam = { baseMint: mintKp.publicKey, name: result.launch.name, symbol: result.launch.ticker, uri: meta.uri, poolCreator: creatorPk };
    const configPart = { payer: creatorPk, config: configPk, feeClaimer: feeWalletPk, leftoverReceiver: feeWalletPk, quoteMint: NATIVE_MINT, ...params };
    const build = async via => {
      if (existing) return client.creator.createPool({ ...poolParam, payer: creatorPk, config: configPk });
      if (via === 'config2') return client.partner.createConfigAndPool({ ...configPart, transferFeeParameters: null, preCreatePoolParam: poolParam });
      /* a cluster whose program does not know create_config2 yet: the older instruction and the same pool, still in one transaction */
      const a = await client.partner.createConfig(configPart); const b = await client.partner.buildCreatePoolTx({ ...poolParam, config: configPk, payer: creatorPk }, params.tokenType, NATIVE_MINT); return new Transaction().add(a, b);
    };
    const signers = existing ? [mintKp] : [mintKp, configKp];
    const draft = { id, creator, mint: mintKp.publicKey.toBase58(), pool: pool.toBase58(), config: configPk.toBase58(), newConfig: !existing, uri: meta.uri, image: image.local, imageUri: image.uri, description, links: meta.json, check: result, lean, moved: moved.toString(),
      pin: { sha256: pin.sha256, uri: pin.uri }, hold };
    const tryHand = via => build(via).then(tx => hand('launch', tx, { payer: creator, signers, what: 'this launch', accounts: [creator], data: { ...draft, via: existing ? 'pool' : via } }));
    let handed;
    try { handed = await tryHand('config2'); }
    catch (e) { if (existing || e.code !== 101) { if (e.statusCode === 402) throw fail(`the wallet holds ${(before / LAMPORTS).toFixed(4)} SOL, and a launch needs about ${existing ? '0.03' : '0.04'} SOL for the accounts it creates and the network fee`, 402); throw e; } handed = await tryHand('config'); }
    const after = handed.sim.accounts?.[0]?.lamports; const rent = Number.isFinite(after) && before > after ? before - after : 0;
    return { launchId: handed.id, transaction: handed.transaction, expiresAt: handed.expiresAt, id, mint: draft.mint, pool: draft.pool, config: draft.config, newConfig: draft.newConfig,
      cost: { rent, networkFee: handed.networkFee, total: rent + handed.networkFee }, balance: before, check: result };
    } catch (e) { if (![...pending.values()].some(p => p.data?.hold === hold)) media.release(hold).catch(() => undefined); /* nothing was handed to a wallet: no transaction can exist */ throw e; } finally { building.delete(hold); }
  }

  /* ------------------------------------------------------------ a config on its own */
  /** Build the pool config for one tax and one Shield, for whoever pays for it (the operator, usually: npm run configs:create). With its
   *  config on chain, a launch with those numbers creates the coin and its pool and nothing else: a smaller transaction with two
   *  signers, and the same cost for every creator. Without it, the first launch with those numbers creates the config as well. */
  async function prepareConfig(body) {
    await ready();
    const owner = String(body?.owner || '').trim(); if (!isWalletAddress(owner)) throw fail('name the wallet that pays for the config');
    const tax = Number(body?.tax), shield = Number(body?.shield ?? 0); if (!Number.isInteger(tax) || !Number.isInteger(shield)) throw fail('a config is for one tax and one Shield, both whole numbers');
    const result = await checkLaunch({ name: 'Pool Config', ticker: 'CONFIG', tax, shield, guard: 0, shares: [1], amount: 1_000_000_000 });
    if (!result.ok) throw fail('no coin can be launched with these numbers', 422, { check: result });
    if (result.backend !== 'lean' || result.chain !== true || result.onchain !== true) throw fail('the Lean kernel is not running on this server, so nothing can be built', 503);
    const plan = result.plan; const existing = await knownConfig(plan); if (existing) return { done: true, config: existing, tax, shield };
    const { params } = configParams(plan); const ownerPk = new PublicKey(owner); const configKp = Keypair.generate(); const config = configKp.publicKey.toBase58();
    const part = { payer: ownerPk, config: configKp.publicKey, feeClaimer: feeWalletPk, leftoverReceiver: feeWalletPk, quoteMint: NATIVE_MINT, ...params };
    const before = await conn.getBalance(ownerPk, 'confirmed'); const data = { config, plan, tax, shield, creatorSide: result.launch.creatorSide };
    const tryHand = via => (via === 'config2' ? client.partner.createConfig2({ ...part, transferFeeParameters: null }) : client.partner.createConfig(part))
      .then(tx => hand('config', tx, { payer: owner, signers: [configKp], what: 'this config', accounts: [owner], data: { ...data, via } }));
    let handed;
    try { handed = await tryHand('config2'); }
    catch (e) { if (e.code !== 101) { if (e.statusCode === 402) throw fail(`the wallet holds ${(before / LAMPORTS).toFixed(4)} SOL, and a config needs about 0.01 SOL for its account and the network fee`, 402); throw e; } handed = await tryHand('config'); }
    const after = handed.sim.accounts?.[0]?.lamports; const rent = Number.isFinite(after) && before > after ? before - after : 0;
    return { txId: handed.id, transaction: handed.transaction, expiresAt: handed.expiresAt, config, tax, shield, cost: { rent, networkFee: handed.networkFee, total: rent + handed.networkFee } };
  }
  /** Take in a config that is on chain already and was made elsewhere: through another THUS server with the same numbers (a server on
   *  the operator's own machine, before this one was deployed), or by this one before its list was lost. Nothing about it is trusted.
   *  It is read from the chain and set next to the plan Lean's kernel prints for its tax and Shield with THIS server's numbers, row by
   *  row, and only a config that is exactly that plan is taken into the list. Nothing is signed, sent or spent, so anyone may ask:
   *  a config that passes is, by what it holds, the one this server would have made itself. */
  async function adoptConfig(body) {
    await ready();
    const address = String(body?.config || '').trim(); let key; try { key = new PublicKey(address); } catch { throw fail('name the config: its address on chain'); }
    const tax = Number(body?.tax), shield = Number(body?.shield ?? 0); if (!Number.isInteger(tax) || !Number.isInteger(shield)) throw fail('a config is for one tax and one Shield, both whole numbers');
    const result = await checkLaunch({ name: 'Pool Config', ticker: 'CONFIG', tax, shield, guard: 0, shares: [1], amount: 1_000_000_000 });
    if (!result.ok) throw fail('no coin can be launched with these numbers', 422, { check: result });
    if (result.backend !== 'lean' || result.chain !== true || result.onchain !== true) throw fail('the Lean kernel is not running on this server, so nothing can be taken in', 503);
    const plan = result.plan; const config = key.toBase58(); const existing = await knownConfig(plan); if (existing) return { done: true, config: existing, tax, shield, same: existing === config };
    let onChain; try { onChain = await client.state.getPoolConfig(key); } catch (e) { if (rpcDown(e)) throw e; onChain = null; }
    if (!onChain) throw fail(`no pool config of Meteora's curve program is at ${config} on ${cfg.mode}`, 404);
    const off = compareConfig(onChain, plan, { feeWallet: cfg.feeWallet }).filter(r => !r.ok);
    if (off.length) throw fail(`that config is not what this server's numbers give for a tax of ${tax / 100}% ${shield ? `with a ${shield} minute Shield` : 'with Block 0 alone'}: ${off.length} of its rows differ`, 409, { rows: off.map(({ id, words, want, got }) => ({ id, words, want, got })) });
    registry.push({ key: planKey(plan), config, cluster: cfg.mode, createdAt: new Date().toISOString(), adopted: true, tax, shield, creatorSide: result.launch.creatorSide }); saveRegistry();
    log(`[thus] the config ${config} was taken into the list (tax ${tax}, Shield ${shield}): it is on chain exactly as its plan says`);
    return { adopted: true, config, tax, shield };
  }

  /** A config that landed: read it back, set it next to its plan, and only then take it into the list launches are built from. */
  async function registerConfig(p, landed) {
    const d = p.data; let onChain = null; for (let i = 0; i < 8 && !onChain; i++) { onChain = await client.state.getPoolConfig(new PublicKey(d.config)).catch(() => null); if (!onChain) await wait(pollMs); }
    if (!onChain) throw new Error('the config cannot be read yet');
    const rows = compareConfig(onChain, d.plan, { feeWallet: cfg.feeWallet }); const verified = rows.every(r => r.ok);
    if (verified && !registry.some(c => c.config === d.config)) { registry.push({ key: planKey(d.plan), config: d.config, cluster: cfg.mode, createdAt: new Date().toISOString(), signature: landed.signature, tax: d.tax, shield: d.shield, creatorSide: d.creatorSide }); saveRegistry(); }
    if (!verified) log(`[thus] the config ${d.config} is on chain and is NOT what its plan says: ${rows.filter(r => !r.ok).map(r => r.id).join(', ')}. It is not used.`);
    return { config: d.config, tax: d.tax, shield: d.shield, verified };
  }

  /** A pool, its config and its mint as the chain holds them, set next to what was meant (`d`: the creator, the mint, the config) and
   *  to the plan, row by row. A launch that lands and a coin that is read back from the chain are checked by these same rows. */
  const rowsOf = (d, ps, onChain, mint, plan) => {
    const row = (id, words, want, got) => ({ id, words, want: String(want), got: String(got), ok: String(want) === String(got) });
    return [row('pool-creator', "The wallet the pool pays the creator's side to", d.creator, b58(ps.creator)), row('pool-coin', "The pool's coin", d.mint, b58(ps.baseMint)), row('pool-config', "The pool's config", d.config, b58(ps.config)),
      ...compareConfig(onChain, plan, { feeWallet: cfg.feeWallet }), ...compareMint(mint, plan)];
  };

  /** A launch that landed: read its pool back, set it next to the plan, and list it. */
  async function listLaunch(p, landed) {
    const d = p.data; const already = store.find(d.mint); if (already) return already;
    let vp = null; for (let i = 0; i < 8 && !vp; i++) { vp = await client.state.getPool(new PublicKey(d.pool)).catch(() => null); if (!vp) await wait(pollMs); }
    if (!vp) throw new Error('the pool cannot be read yet');
    const ps = vp.poolState; const onChain = await client.state.getPoolConfig(ps.config);
    const mintInfo = await conn.getAccountInfo(new PublicKey(d.mint), 'confirmed'); const mint = mintInfo ? unpackMint(new PublicKey(d.mint), mintInfo, mintInfo.owner) : null;
    const plan = d.check.plan; const rows = rowsOf(d, ps, onChain, mint, plan);
    const verified = rows.every(r => r.ok);
    const coin = store.add({
      id: d.id, name: d.check.launch.name, ticker: d.check.launch.ticker, description: d.description, creator: d.creator, createdAt: new Date().toISOString(), mode: cfg.mode,
      launch: d.check.launch, wallets: [d.creator], plan, preview: d.check.preview, certificate: d.check.certificate,
      kernel: { backend: d.check.backend, name: d.check.kernel.name, version: d.check.kernel.version, lean: d.check.kernel.lean, sha256: d.check.kernelSha256 || null }, lean: d.lean || null,
      image: d.image, links: { website: d.links?.website || '', x: d.links?.twitter || '', telegram: d.links?.telegram || '' },
      chain: { cluster: cfg.mode, program: DBC_PROGRAM, quote: QUOTE_MINT, mint: d.mint, pool: d.pool, config: d.config, newConfig: Boolean(d.newConfig), via: d.via, uri: d.uri, imageUri: d.imageUri, feeWallet: cfg.feeWallet,
        signature: landed.signature, slot: landed.slot, activationPoint: Number(ps.activationPoint.toString()), slotClock: plan.slotClock, threshold: onChain.migrationQuoteThreshold.toString(), verified, rows,
        /* the certificate's SHA-256 as the metadata file carries it, and whether the certificate kept here is that text */
        ...(d.pin ? { certificate: { sha256: d.pin.sha256, uri: d.pin.uri, held: certificateHash(d.check.certificate) === d.pin.sha256 } } : {}) },
    });
    if (verified && !registry.some(c => c.config === d.config)) { registry.push({ key: planKey(plan), config: d.config, cluster: cfg.mode, createdAt: new Date().toISOString(), signature: landed.signature, tax: d.check.launch.tax, shield: d.check.launch.shield, creatorSide: d.check.launch.creatorSide }); saveRegistry(); }
    if (!verified) log(`[thus] ${coin.ticker} (${d.mint}) is on chain and its pool is NOT what the plan says: ${rows.filter(r => !r.ok).map(r => r.id).join(', ')}`);
    return coin;
  }

  /* ------------------------------------------------------------ what a wallet signed, sent */
  async function send(p, signedBase64) {
    const bytes0 = signedBytes(signedBase64); const signed0 = readTransaction(bytes0);
    const why = notTheBuilt(signed0, p.built, p.payer); if (why) throw fail(`that is not the transaction THUS built: ${why}`, 400);
    /* the wallet signed first; the address keys (a new coin's mint, a new config) now sign what the wallet returned, which is the built
       transaction and at most the wallet's own guard or budget instructions beside it. The keys live in memory only: after a restart
       they are gone, and a transaction that needs them has to be built again. */
    const lost = signed0.signers.length > 1 && !p.signers?.length;
    if (lost) throw fail('this has to be prepared again: the server restarted since it was built, and nothing was sent', 409);
    let bytes = bytes0;
    if (p.signers?.length) {
      const v = VersionedTransaction.deserialize(bytes0);
      /* from here on a transaction with every signature exists: what is kept for this launch is not given up again before the chain
         has said that it did not land, and that is written down before the keys sign */
      if (p.kind === 'launch' && p.data?.hold) { try { media.sent(p.data.hold); } catch { throw fail('the server could not write down that this launch is being sent, so it was not sent: try again in a moment', 503); } }
      try { v.sign(p.signers); } catch { throw fail('that is not the transaction THUS built: an account that has to sign it is not asked to', 400); }
      bytes = Buffer.from(v.serialize());
    }
    const signed = readTransaction(bytes); if (!fullySigned(signed)) throw fail('the wallet did not sign the transaction', 400);
    /* a wallet that put a newer blockhash in: how long the transaction can still land is then not known here, and time alone decides when to stop looking for it */
    p.signature = signed.signature; p.sentAt = Date.now(); if (signed.blockhash !== p.blockhash) p.lastValidBlockHeight = 0; if (kept(p.kind)) persist();
    try { return await sendAndConfirm(conn, bytes, { signature: signed.signature, lastValidBlockHeight: p.lastValidBlockHeight, pollMs, wait }); }
    catch (e) {
      if (e.landed === false) { delete p.signature; if (kept(p.kind)) persist(); const sim = { error: e.message, code: e.code ?? null, logs: e.logs || [] }; throw e.code !== null && e.code !== undefined ? explain(sim, 'this transaction') : fail(e.message, 409); }
      throw fail(e.message, 504, { signature: signed.signature, landed: null });
    }
  }
  const finish = async (p, landed) => {
    if (p.kind === 'launch') {
      /* the coin is on chain from here on, whatever happens next: what it was built with is its own for good. If its pool cannot be read back at once, it is listed by `reconcile` as soon as it can. */
      media.keep(p.data.hold); let coin = null; try { coin = await listLaunch(p, landed); } catch (e) { log(`[thus] ${p.data.check.launch.ticker} landed (${landed.signature}) and is not listed yet: ${String(e?.message || e).slice(0, 120)}`); }
      if (!coin) return { kind: p.kind, signature: landed.signature, slot: landed.slot, coin: null, mint: p.data.mint, pool: p.data.pool, explorer: link('tx', landed.signature) };
      pending.delete(p.id); persist(); return { kind: p.kind, signature: landed.signature, slot: landed.slot, coin, explorer: link('tx', landed.signature) };
    }
    if (p.kind === 'config') {
      /* like a launch: it is on chain whatever happens next, and `reconcile` takes it into the list if it cannot be read back at once */
      let made = null; try { made = await registerConfig(p, landed); } catch (e) { log(`[thus] a config landed (${landed.signature}) and is not in the list yet: ${String(e?.message || e).slice(0, 120)}`); }
      if (made) { pending.delete(p.id); persist(); }
      return { kind: p.kind, signature: landed.signature, slot: landed.slot, config: p.data.config, tax: p.data.tax, shield: p.data.shield, verified: made ? made.verified : null, explorer: link('tx', landed.signature) };
    }
    pending.delete(p.id); market.forget(p.data?.pool); if (p.kind === 'graduate' && p.data?.step === 'migrate') await market.graduated(p.data.coin, landed).catch(e => log(`[thus] graduation of ${p.data.coin} is not recorded yet: ${e.message}`));
    if (p.kind === 'trade' || p.kind === 'graduate') tape.nudge(); /* the tape reads it from the chain, like any other trade */
    return { kind: p.kind, signature: landed.signature, slot: landed.slot, ...(p.data?.step ? { step: p.data.step } : {}), explorer: link('tx', landed.signature) };
  };
  /** Send what the wallet signed for a prepared transaction, and answer when the chain has said what became of it. Asking twice for the
   *  same one is safe: the second call waits for the first, or is given its answer. */
  async function submit(id, signedBase64) {
    const key = String(id || ''); const was = done.get(key); if (was) return was.result;
    const p = pending.get(key); if (!p) throw fail('this transaction has expired or is not known: prepare it again', 410);
    if (!p.running) p.running = (async () => { const landed = await send(p, signedBase64); const result = await finish(p, landed); if ((p.kind !== 'launch' || result.coin) && (p.kind !== 'config' || result.verified !== null)) done.set(key, { at: Date.now(), result }); return result; })().finally(() => { p.running = null; });
    return p.running;
  }
  /** What became of a launch that was handed to a wallet: 'waiting', 'sent' (on its way or landed and not listed yet) or 'listed'. */
  function launchStatus(id) {
    const key = String(id || ''); const was = done.get(key); if (was?.result?.coin) return { status: 'listed', coin: was.result.coin };
    const p = pending.get(key); if (!p || p.kind !== 'launch') { return { status: 'unknown' }; }
    const coin = store.find(p.data.mint); if (coin) return { status: 'listed', coin };
    return { status: p.signature ? 'sent' : 'waiting', signature: p.signature || null, mint: p.data.mint, pool: p.data.pool };
  }
  /** Launches and configs that were sent and whose answer was lost (a timeout, a restart): ask the chain, and take in what landed. */
  async function reconcile() {
    for (const p of [...pending.values()]) {
      if (!kept(p.kind) || !p.signature || p.running) continue;
      try {
        const st = (await conn.getSignatureStatuses([p.signature], { searchTransactionHistory: true })).value[0];
        if (st && !st.err && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
          const landed = { signature: p.signature, slot: Number(st.slot) };
          if (p.kind === 'launch') { media.keep(p.data.hold); const coin = await listLaunch(p, landed); done.set(p.id, { at: Date.now(), result: { kind: 'launch', ...landed, coin } }); log(`[thus] ${coin.ticker} landed and is listed (${p.signature})`); }
          else { const made = await registerConfig(p, landed); done.set(p.id, { at: Date.now(), result: { kind: 'config', ...landed, ...made } }); log(`[thus] the config ${made.config} landed and is ${made.verified ? 'in the list' : 'not what its plan says'} (${p.signature})`); }
          pending.delete(p.id); persist(); continue;
        }
        if (st?.err) { pending.delete(p.id); persist(); continue; }
        /* not on chain: given up on once it cannot land any more (its blockhash is long too old, or, where that is not known, ten minutes have gone by) */
        const over = p.lastValidBlockHeight ? (await conn.getBlockHeight('confirmed')) > p.lastValidBlockHeight + 300 : Date.now() - (p.sentAt || p.expiresAt) > 600_000;
        if (over) { pending.delete(p.id); persist(); }
      } catch (e) { log(`[thus] what was sent could not be looked up yet: ${String(e?.message || e).slice(0, 120)}`); }
    }
    sweep();
  }
  /* ------------------------------------------------------------ what a launch kept, once it waits for nothing any more */
  /** How many blocks the chain must be past the first look before a launch that was sent is taken to be over. A blockhash is good for 150. */
  const QUARANTINE = 600;
  /** How long a hold this process did not begin itself is left alone (it was on the disk at the start). A launch can be signed for
   *  seven minutes after it was built, and only the process that built it knows whether it still waits: so nothing of such a launch
   *  is touched before that time is well over, whoever else may be running on the same folder. */
  const NOT_OURS = 15 * 60_000;
  /** What is kept for the launches that are neither being built nor waiting for a wallet nor on their way: given up, or made the
   *  coin's. A launch its coin's keys never signed for cannot be on chain, and what it kept is given up at once. One that was signed
   *  and sent is the chain's to say. It is over once the chain is 600 blocks past the first look taken after it was dropped: whatever
   *  blockhash it carried is long too old by then. A reading taken at or after that very point then settles it: with the mint on
   *  chain the launch landed and everything stays, without it the launch never happened. Nothing is given up on an older answer. */
  async function settle() {
    /* what was kept is removed from the disk here and now; taking its pins off IPFS goes on by itself and keeps nothing waiting */
    const gone = id => { media.release(id).catch(() => undefined); };
    const there = new Set(media.holds().map(h => h.id)); for (const id of begun) if (!there.has(id)) begun.delete(id);
    const waiting = new Set([...pending.values()].map(p => p.data?.hold).filter(Boolean)); let tip = null;
    for (const h of media.holds()) {
      if (building.has(h.id) || waiting.has(h.id) || (!begun.has(h.id) && Date.now() - h.at < NOT_OURS)) continue;
      try {
        if (!h.sent) { gone(h.id); continue; }
        if (!status.ready) continue;
        let mint; try { mint = new PublicKey(h.mint); } catch { media.keep(h.id); log('[thus] a launch that was sent names no mint that could be asked after: what it was built with is kept'); continue; }
        tip ||= await conn.getEpochInfo('confirmed'); if (!Number.isFinite(tip?.blockHeight) || !Number.isFinite(tip?.absoluteSlot)) throw new Error('the RPC node does not say how far the chain is');
        if (!h.seen) { media.observe(h.id, tip.blockHeight); continue; }
        if (tip.blockHeight < h.seen + QUARANTINE) continue;
        const read = await conn.getAccountInfoAndContext(mint, { commitment: 'confirmed', minContextSlot: tip.absoluteSlot });
        if (!(read?.context?.slot >= tip.absoluteSlot)) continue;
        if (read.value) { media.keep(h.id); log(`[thus] ${h.mint} is on chain: what its launch was built with is kept`); } else gone(h.id);
      } catch (e) { const text = String(e?.message || e); if (!/minimum context slot/i.test(text)) log(`[thus] what a launch kept could not be settled yet: ${text.slice(0, 120)}`); /* a node that is a moment behind: asked again at the next pass */ }
    }
    media.flush().catch(() => undefined);
  }

  /* ------------------------------------------------------------ the list, read back from the chain (relist.mjs) */
  /* Its searches go over a connection of their own with a long timeout: an answer that takes a minute must not make the site's own
     endpoint rest, which is what a slow answer does on the connection every page uses. */
  const scan = connection ? { conn, client } : (() => { const c = makeRpc({ urls: rpcUrls(env), timeoutMs: Math.max(cfg.timeoutMs, 120_000), fetchImpl }).connection; return { conn: c, client: new S.DynamicBondingCurveClient(c, 'confirmed') }; })();
  const relist = openRelist({ scan, cfg, menu, store, media, checkLaunch, leanCheck, env, planKey, rowsOf, fetchImpl, log, wait,
    /* a launch checked with the numbers a config of an earlier time holds, instead of this server's own */
    checkWith: (spec, numbers) => check({ ...spec, creatorSide: numbers.creatorSide, openCap: numbers.openCap, gradCap: numbers.gradCap, raiseFee: numbers.raiseFee, chain: true }, { menu, env }),
    registry: { all: () => registry.filter(c => c.cluster === cfg.mode), has: config => registry.some(c => c.config === config), add: entry => { registry.push(entry); saveRegistry(); } },
    inFlight: mint => [...pending.values()].some(p => p.kind === 'launch' && p.signature && p.data?.mint === mint) });
  const readBack = () => { if (cfg.readBack && status.ready && relist.due()) relist.run().catch(() => undefined); };

  let timer = null;
  /** Pictures that were uploaded and never launched with are removed after six hours. Nothing a launch was built with is touched. */
  let swept = 0;
  const tidy = () => {
    if (Date.now() - swept < 3600_000) return; swept = Date.now();
    try { const keep = new Set([...store.all().map(c => pictureOf(c.image)), ...[...pending.values()].map(p => pictureOf(p.data?.image))].filter(Boolean)); const r = media.sweep({ keep }); if (r.removed) log(`[thus] ${r.removed} picture${r.removed === 1 ? '' : 's'} nobody launched with removed (${Math.round(r.bytes / 1024)} KB)`); }
    catch (e) { log(`[thus] unused pictures could not be removed: ${String(e?.message || e).slice(0, 120)}`); }
  };
  /* every 20 seconds: a chain that could not be used is looked at again, what was sent and not heard of is asked after, and what a
     launch that never happened had kept is given up */
  const tick = async () => { tidy(); sweep(); if (!status.ready) await look(); if (status.cluster === cfg.mode) tape.start(); else tape.stop(); if (status.ready) await reconcile(); await settle(); readBack(); };
  /* the list is read back from the chain when the server starts and every six hours, in the background: the site answers meanwhile */
  const start = async () => { tidy(); await look(); if (status.cluster === cfg.mode) tape.start(); await reconcile().catch(() => undefined); await settle().catch(() => undefined); readBack(); timer = setInterval(() => { tick().catch(() => undefined); }, 20_000); timer.unref?.();
    /* the builds on chain are looked at in the background too: a megabyte or two a program, once, and 45 bytes every few minutes after */
    if (watch.cfg.enabled) { watch.look().catch(() => undefined); watch.start(); } return status; };
  const stop = () => { if (timer) clearInterval(timer); timer = null; watch.stop(); tape.stop(); };

  /** What the site is told about the chain. */
  const info = () => ({ cluster: cfg.mode, ready: status.ready, problem: status.problem, program: DBC_PROGRAM, quote: 'SOL', feeWallet: cfg.feeWallet, publicUrl: cfg.publicUrl, openCap: cfg.openCap, gradCap: cfg.gradCap, raiseFee: cfg.raiseFee,
    creatorSideBps: cfg.creatorSideBps, cashback: cfg.cashback, pinned: media.pinned, leanCheck: cfg.leanCheck, watch: watch.notice(), platformMint: platformMint(), tape: tape.enabled, explorer: { tx: link('tx', ''), account: link('account', ''), token: link('token', ''), suffix: cfg.mode === 'devnet' ? '?cluster=devnet' : '' } });
  /** The configs THUS has made on this cluster, for whoever indexes its launches. */
  const configs = () => registry.filter(c => c.cluster === cfg.mode).map(({ key: _k, ...rest }) => rest);

  return { cfg, conn, client, media, watch, tape, platformMint, status, look, ready, start, stop, info, configs, specOf, checkLaunch, prepareLaunch, prepareConfig, adoptConfig, submit, launchStatus, reconcile, settle, relist, rpcStats: rpc.stats, historyRpcStats: archive?.stats || (() => []), rpcHosts: rpc.hosts, ...market.api, _pending: pending };
}

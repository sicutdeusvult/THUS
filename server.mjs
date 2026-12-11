#!/usr/bin/env node
// THUS · the server.
//
// One process: the API under /api and the built site (dist/) for everything else.
//
//   GET  /api/farm/status                  finalized Farm V2 observation only, no wallet or deposit operations
//   GET  /api/health                       is it up
//   GET  /api/client                       only with THUS_CLIENT_ECHO=1: the caller's own address as the rate limits read it, to check THUS_TRUSTED_PROXY_IPS
//   GET  /api/config                       the mode, the menus as the Lean files state them, which kernel answers, the links
//   POST /api/check                        a launch, checked: stated well or not, its plan, what a trade pays, its certificate
//   GET  /api/coins                        the launches: on chain the largest market cap first (?q= searches name, ticker and address, ?sort=cap|new|volume|trades|holders, ?phase=curve|graduated)
//   GET  /api/coins/<id>                   one launch with everything that was checked
//   GET  /api/coins/<id>/certificate.lean  its certificate, a Lean file anyone can hand to Lean
//   GET  /api/proofs                       the modules, their theorems and the promises, with what Lean said of each
//   GET  /api/proofs/source?file=          one Lean source
//   GET  /api/nightly                      what the nightly random tests last reported (server/nightly.mjs)
//   POST /api/nightly                      a night's record, from the job that holds THUS_NIGHTLY_TOKEN
//
// THUS_CHAIN decides what a launch is.
//
//   preview (the default)   a launch is checked for real and listed, and nothing is sent to a chain:
//   POST /api/coins                        a launch: checked, and listed only if the check passes
//
//   mainnet or devnet       a launch is a coin on Solana, in a pool of Meteora's Dynamic Bonding Curve program (server/chain/):
//   POST /api/upload/image                 a coin's picture, as the bytes of the file
//   POST /api/launch/prepare               a launch, checked by Lean and built as a transaction for the creator's wallet to sign
//   GET  /api/launch/<id>                  what became of it
//   GET  /api/coins/<id>/state             the pool right now: the curve, the fee this block pays, what waits to be claimed
//   GET  /api/coins/<id>/onchain           the pool's config and the coin's mint, read again and set next to Lean's plan
//   GET  /api/coins/<id>/wallet?owner=     what a wallet holds of it and can claim
//   GET  /api/coins/<id>/trades            its trades as the chain shows them, newest first (?limit=, ?before=)
//   GET  /api/coins/<id>/candles           its market cap in candles (?step= 60, 300, 900, 3600, 14400 or 86400 seconds)
//   GET  /api/coins/<id>/holders           how many wallets hold it, and the largest twenty
//   POST /api/trade/quote                  what a buy or a sell would give
//   POST /api/trade/prepare                a trade, built for a wallet to sign (`minOut` holds it to the least a quote named)
//   POST /api/claim/prepare                the next claim of a creator or of the platform's fee wallet (`as` asks for one side of a wallet that is both)
//   POST /api/graduate/prepare             the next step of a graduation, for any wallet
//   POST /api/config/prepare               the pool config of one tax and one Shield, for whoever pays for it beforehand
//   POST /api/config/adopt                 take in a config that is on chain already, if it is exactly what this server's numbers give
//   GET  /api/relist                       what the last reading of the list back from the chain found
//   POST /api/relist                       list one coin that is on chain and not in the list, by its mint
//   POST /api/tx/submit                    what the wallet signed, sent and confirmed. Only a transaction this server built is sent.
//   GET  /api/fees                         what waits for the platform's fee wallet, coin by coin
//   GET  /api/configs                      the pool configs THUS has made (for indexers)
//   GET  /api/programs                     the builds of Meteora's programs on chain, and whether THUS's tests have run against them
//   GET  /api/meta/<id>.json, /media/<id>  a coin's metadata file and picture, when this server is what its record on chain points at
//   GET  /api/certificates/<sha256>.lean   a certificate this server keeps, by the SHA-256 of its text
//
// The server holds no private key in either mode.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { json, send, fail, bodyAdmission, clientResolver, network, isInside, rateLimiter, apiCapacity, serveSite } from './server/http.mjs';
import { ROOT, readMenu, cleanSpec, check, kernelStatus, leanCheck, platformDir } from './server/kernel.mjs';
import { proofsViewCached, proofSource } from './server/proofs.mjs';
import { leanLabel, leanName } from './src/lib/toolchain.mjs';
import { openStore, isWallet, newId, row } from './server/store.mjs';
import { createChain, chainConfig } from './server/chain/engine.mjs';
import { MAX_IMAGE } from './server/chain/meta.mjs';
import { makeRpc, rpcDown, rpcUrls } from './server/chain/rpc.mjs';
import { openNightly } from './server/nightly.mjs';
import { openUsd } from './server/usd.mjs';
import { evidenceOf, FOUNDATION } from './server/engine-view.mjs';
import { makeReceipt } from './server/evidence-receipt.mjs';
import { createFarmService } from './server/chain/farm-service.mjs';
import { FARM_WALLET_RELEASED } from './src/lib/farm-position.mjs';
import { farmReader } from './server/chain/farm-status.mjs';
import { openGuard, emptyGuard } from './server/chain/guard.mjs';
import { RELEASE, LEAN_PIN, PACKED_LAKE, assertRelease, lakeIsPinned } from './server/release.mjs';
import fs from 'node:fs';

const truthy = v => /^(1|true|yes|on)$/i.test(String(v || '').trim());
const link = v => { const s = String(v || '').trim(); return /^https:\/\/[^\s"'<>]+$/.test(s) ? s : ''; };

export function readConfig(env = process.env, menu = readMenu()) {
  const sideText = String(env.THUS_CREATOR_SIDE_BPS ?? '').trim(); const side = sideText === '' ? NaN : Number(sideText); /* a setting left empty is a setting not made */
  const creatorSideBps = Number.isInteger(side) && side >= 0 && side <= 10000 ? side : menu.creatorSideDefault;
  return {
    port: Number(env.PORT || 8788), dataDir: String(env.THUS_DATA_DIR || '').trim() || path.join(ROOT, 'data'), siteDir: path.join(ROOT, 'dist'),
    samples: truthy(env.THUS_SAMPLES), requireKernel: truthy(env.THUS_REQUIRE_KERNEL), leanCheck: truthy(env.THUS_LEAN_CHECK), creatorSideBps,
    links: { x: link(env.THUS_LINK_X), github: link(env.THUS_LINK_GITHUB), telegram: link(env.THUS_LINK_TELEGRAM) },
  };
}

/** The sample launches a demo shows: real checks of made-up coins, marked as samples and never written to the list. */
export const SAMPLE_SPECS = [
  { name: 'Sample Coin', ticker: 'SMPL', tax: 100, shield: 20, guard: 200, shares: [8000, 2000], description: 'A sample launch with a Shield, a Guard and two wallets.' },
  { name: 'Example Cat', ticker: 'EXCT', tax: 200, shield: 0, guard: 100, shares: [1], description: 'A sample launch with Block 0 alone and a 1% Guard.' },
  { name: 'Demo Dog', ticker: 'DEMO', tax: 300, shield: 30, guard: 0, shares: [5, 3, 2], description: 'A sample launch with a 30 minute Shield and three wallets.' },
  { name: 'Mock Owl', ticker: 'MOWL', tax: 50, shield: 10, guard: 500, shares: [1, 1], description: 'A sample launch at a 0.5% tax, split evenly.' },
];

const clean = (s, max) => [...String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, max).join('');
const OPEN = { 'Access-Control-Allow-Origin': '*' }; /* a coin's metadata and picture are read by wallets and explorers from their own pages */

/** `chainOptions` is for tests: a connection to hand the chain engine instead of the one the environment names. With `waitForChain`
 *  false the app is handed back before the chain has answered (`started` is the promise of its first look): the process listens at
 *  once, so that an RPC endpoint that is slow or down never keeps the site itself from coming up. */
export async function createApp({ env = process.env, store = null, chainOptions = {}, waitForChain = true } = {}) {
  const menu = readMenu(); const config = readConfig(env, menu); const coins = store || openStore({ dir: config.dataDir });
  const nightly = openNightly({ dataDir: config.dataDir, env }); const usd = openUsd({ env, dataDir: config.dataDir, fetchImpl: chainOptions.fetchImpl || fetch });
  const chain = await createChain({ env, menu, dataDir: config.dataDir, store: coins, check, leanCheck, testedBuilds: () => nightly.testedBuilds(), ...chainOptions });
  const started = chain ? chain.start().catch(e => { console.error(`[thus] the chain could not be looked at: ${String(e?.message || e).slice(0, 200)}`); return chain.status; }) : null; if (chain && waitForChain) await started;
  const mode = chain ? chain.cfg.mode : 'preview'; const creatorSideBps = chain ? chain.cfg.creatorSideBps : config.creatorSideBps;
  const farm = chain && mode === 'mainnet' ? farmReader(chain.conn) : null;
  const participant = FARM_WALLET_RELEASED && farm ? createFarmService({
    conn: makeRpc({ urls: rpcUrls(env), timeoutMs: chain.cfg.timeoutMs, sendOnce: true }).connection,
  }) : null;
  const guard = chain ? openGuard({ conn: chain.conn, cluster: mode, dataDir: config.dataDir, listCoins: coins.all, env }) : null;
  let rpcNoted = 0;
  const addressOf = clientResolver(env.THUS_TRUSTED_PROXY_IPS);
  const clientOf = req => network(addressOf(req)); /* whom the limits count a request under */
  /* Whose uploads and waiting launches are bounded as one visitor's. An address from inside (an unlisted proxy in front, or this
     machine) is not one visitor but everybody: nothing is counted as theirs, and only the bounds for all hold. */
  const visitorOf = req => { const address = addressOf(req); return isInside(address) ? '' : network(address); };
  const admit = apiCapacity();
  const receive = bodyAdmission(admit);
  const limit = (max, windowMs = 60_000) => rateLimiter({ max, windowMs });
  const limits = { check: limit(90), launch: limit(8), upload: limit(12), quote: limit(240), prepare: limit(60), submit: limit(60), read: limit(600), coinList: limit(600), nightly: limit(12, 3_600_000) };
  const within = (name, req, words) => { if (!limits[name](clientOf(req))) throw fail(`too many ${words}, wait a minute`, 429); };
  const checked = body => (chain ? chain.checkLaunch(cleanSpec(body, menu)) : check({ ...cleanSpec(body, menu), creatorSide: config.creatorSideBps }, { menu, env }));
  const coinOf = (result, { description = '', creator = '', wallets = [], sample = false, createdAt = new Date().toISOString(), lean = null } = {}) => ({
    id: newId(result.launch.ticker), name: result.launch.name, ticker: result.launch.ticker, description, creator, createdAt, mode: 'preview', ...(sample ? { sample: true } : {}),
    launch: result.launch, wallets, plan: result.plan, preview: result.preview, certificate: result.certificate,
    kernel: { backend: result.backend, name: result.kernel.name, version: result.kernel.version, lean: result.kernel.lean, sha256: result.kernelSha256 || null }, lean,
  });
  if (config.samples && !chain) { /* samples are made-up coins: a server that launches on chain shows none */
    const list = []; let age = 0;
    for (const s of SAMPLE_SPECS) { const r = await checked(s); if (r.ok) list.push(coinOf(r, { description: s.description, wallets: s.shares.map(() => ''), sample: true, createdAt: new Date(Date.now() - (age += 47) * 60_000).toISOString() })); }
    coins.setSamples(list);
  }
  const onChain = () => { if (!chain) throw fail('this server is a preview: nothing here is on a chain', 404); return chain; };

  const routes = async (req, res, url) => {
    const p = url.pathname; const method = req.method || 'GET';
    const post = (work,limit) => receive(clientOf(req),req,p,work,limit);
    if (p === '/api/health') return json(res, 200, { ok: true, release: RELEASE, mode, ...(chain ? { chain: chain.status.ready } : {}) });
    if (p === '/api/client' && method === 'GET' && env.THUS_CLIENT_ECHO === '1') { within('read', req, 'requests'); return json(res, 200, addressOf.describe(req)); }
    if (p === '/api/prices/sol' && method === 'GET') { within('read', req, 'requests'); return json(res, 200, usd.status()); }
    if (p === '/api/markets/status' && method === 'GET') return json(res, 200, { mode, tape: chain?.tape.status() ?? null, rpc: chain ? chain.rpcStats().map(({ host: _host, ...counts }) => counts) : [], historyRpc: chain ? chain.historyRpcStats().map(({ host: _host, ...counts }) => counts) : [] });
    if (p === '/api/farm/status' && method === 'GET') {
      within('read', req, 'requests');
      const snapshot = farm && chain.status.ready ? await farm() : null;
      return snapshot ? json(res, 200, snapshot) : json(res, 503, { depositsEnabled: false, error: 'Farm status unavailable' });
    }
    const task = p.match(/^\/api\/farm\/(position|prepare|submit|receipt)$/)?.[1];
    if (participant && task && method === 'POST') {
      if (!chain.status.ready) throw fail('Farm unavailable', 503);
      if (req.headers.origin !== new URL(chain.cfg.publicUrl).origin ||
          req.headers['content-type']?.split(';')[0] !== 'application/json') throw fail('Invalid Farm request', 403);
      within(task === 'submit' ? 'submit' : 'prepare', req, 'Farm requests');
      return post(async body => {
        try {
          const result = task === 'position' ? await participant.position(body.owner, body.minSlot)
            : task === 'prepare' ? await participant.prepare(body,clientOf(req))
            : task === 'submit' ? await participant.submit(body)
            : await participant.receipt(body.signature, body.lastValidBlockHeight);
          return json(res, 200, result);
        } catch {
          // The service reports uncertain broadcasts as pending. A rejected
          // preparation must never expose RPC URLs, simulation logs or wire bytes.
          return json(res, 409, { error: 'Farm request could not be verified. Refresh the position.' });
        }
      },4096);
    }
    if (p === '/api/guard' && method === 'GET') { within('read', req, 'requests'); return json(res, 200, guard ? guard.request() : emptyGuard()); }
    if (p === '/api/engine/status' && method === 'GET') {
      within('read', req, 'requests'); const proofs = proofsViewCached();
      return json(res, 200, { schema: 1, release: RELEASE, mode, at: new Date().toISOString(), kernel: kernelStatus({ env }), proofs: { checked: proofs.checked, counts: proofs.counts, problem: proofs.problem }, chain: chain ? { ready: chain.status.ready, programs: chain.info().watch?.state ?? 'unread', tape: chain.tape.status() } : null, usd: usd.status(), foundation: FOUNDATION });
    }
    const inspect = p.match(/^\/api\/engine\/(inspect|receipt)\/([A-Za-z0-9-]{3,44})$/);
    if (inspect && method === 'GET') {
      within('read', req, 'requests'); const key = inspect[2]; const coin = coins.get(key) || (isWallet(key) ? coins.find(key) : null);
      if (!coin) throw fail('no such THUS launch', 404);
      let observed = null, unavailable = false;
      if (chain && coin.chain) { try { observed = await chain.onchain(coin.id); } catch { unavailable = true; } }
      const evidence = evidenceOf(coin, observed, { unavailable });
      if (inspect[1] === 'receipt') return json(res, 200, makeReceipt(evidence, coin.certificate, { release: RELEASE, toolchain: LEAN_PIN.toolchain, commit: LEAN_PIN.commit }), { 'Content-Disposition': 'attachment; filename="thus-evidence.json"' });
      return json(res, 200, evidence);
    }
    if (p === '/api/config' && method === 'GET') {
      const proofs = proofsViewCached();
      return json(res, 200, { name: 'THUS', mode, menu, creatorSideBps, kernel: kernelStatus({ env }), leanCheck: config.leanCheck,
        proofs: { checked: proofs.checked, problem: proofs.problem, counts: proofs.counts }, links: config.links, samples: config.samples && !chain, chain: chain ? chain.info() : null, usd: chain ? usd.view() : null });
    }
    if (p === '/api/check' && method === 'POST') { within('check', req, 'checks'); return await post(async body => json(res, 200, await checked(body))); }
    if (p === '/api/coins' && method === 'GET') {
      within('coinList', req, 'coin-list requests');
      if (!chain) return json(res, 200, coins.list({ q: url.searchParams.get('q') || '', limit: url.searchParams.get('limit') || 60, offset: url.searchParams.get('offset') || 0 }));
      /* On chain: every coin with where its pool stands and what its tape says of the last day, the largest market cap first. The
         list never waits long for the chain: it shows the last reading. */
      chain.tape.touch(); const q = String(url.searchParams.get('q') || '').trim(); const needle = q.toLowerCase(); const sort = String(url.searchParams.get('sort') || 'cap'); const phase = String(url.searchParams.get('phase') || '');
      const limit = Math.max(1, Math.min(200, Math.trunc(Number(url.searchParams.get('limit'))) || 100)); const offset = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Number(url.searchParams.get('offset'))) || 0)); const now = await chain.progress({ wait: 1200 }).catch(() => ({})); const platform = chain.platformMint();
      const taped = chain.tape.enabled;
      const registry = coins.all(); const poolMatch = new Set(registry.filter(c => c.chain?.pool === q || c.chain?.dammPool === q).map(c => c.id));
      const all = registry.map(c => { const r = row(c); if (!c.chain) return r; const s = now[c.id]; const here = { ...r, ...(s ? { phase: s.phase, progress: s.progress } : {}), pinned: Boolean(c.chain.certificate?.held), ...(c.chain.mint === platform ? { platform: true } : {}) };
        /* with the tape switched off a coin still has its pool's own price, and nothing is said of its day */
        if (!taped) return s?.cap ? { ...here, cap: s.cap, ...(Date.now() - (s.capAt ?? 0) > 30_000 ? { capEstimated: true } : {}) } : here; const m = chain.tape.stats(c, s?.cap ?? null);
        /* a coin whose trades are still being read from the chain says so: its day is not known until they are */
        return { ...here, cap: m.cap, change: m.change, since: m.since, volume: m.volume, trades: m.trades, lastTrade: m.lastTrade, holders: m.holders, ...(m.holdersMore ? { holdersMore: true } : {}), spark: m.spark, ...(m.synced ? {} : { reading: true }), ...(m.partial ? { partial: true } : {}), ...(m.historyError ? { historyError: true } : {}), ...(m.holdersError ? { holdersError: true } : {}), ...(!s?.cap || Date.now() - (s.capAt ?? 0) > 30_000 ? { capEstimated: true } : {}) }; });
      const big = v => { try { return BigInt(v ?? 0); } catch { return 0n; } }; const by = { cap: c => big(c.cap), volume: c => big(c.volume), trades: c => BigInt(c.trades || 0), holders: c => BigInt(c.holders || 0) }[sort];
      const newest = (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id.localeCompare(b.id));
      const day = Date.now() - 86_400_000; const onChain = all.filter(c => c.mint);
      const stats = { ...(onChain.some(c => c.reading || c.partial) ? { reading: true } : {}), coins: onChain.length, graduated: onChain.filter(c => c.phase === 'graduated' || c.graduated).length, launched: onChain.filter(c => new Date(c.createdAt).getTime() > day).length, ...(taped ? { volume: onChain.reduce((a, c) => a + big(c.volume), 0n).toString(), trades: onChain.reduce((a, c) => a + (c.trades || 0), 0) } : {}) };
      const rows = all.filter(c => (!needle || c.name.toLowerCase().includes(needle) || c.ticker.toLowerCase().includes(needle) || c.id === q || c.mint === q || poolMatch.has(c.id)) && (phase === 'graduated' ? c.phase === 'graduated' || c.graduated : phase === 'curve' ? c.mint && c.phase !== 'graduated' && !c.graduated : true))
        .sort((a, b) => { if (!by) return newest(a, b); const x = by(a), y = by(b); return x > y ? -1 : x < y ? 1 : newest(a, b); });
      return json(res, 200, { total: rows.length, coins: rows.slice(offset, offset + limit), sort: by ? sort : 'new', stats, usd: usd.view() });
    }
    if (p === '/api/coins' && method === 'POST') {
      if (chain) throw fail('this server launches on chain: a launch is prepared, signed in the wallet and sent (POST /api/launch/prepare)', 409);
      within('launch', req, 'launches');
      return post(async body => {
        const result = await checked(body);
        if (!result.ok) return json(res, 422, { error: 'the launch is not stated well', check: result });
        if (config.requireKernel && result.backend !== 'lean') throw fail('the Lean kernel is not running on this server, so nothing can be launched', 503);
        const given = Array.isArray(body.shares) ? body.shares : []; const wallets = result.launch.shares.map((_, i) => String((typeof given[i] === 'object' && given[i] !== null ? given[i].wallet : '') || '').trim());
        for (const w of wallets) if (w && !isWallet(w)) throw fail(`${w.slice(0, 12)} is not a Solana address`);
        const named = wallets.filter(Boolean); if (new Set(named).size !== named.length) throw fail('a wallet is on the list twice');
        const creator = String(body.creator || '').trim(); if (creator && !isWallet(creator)) throw fail('the creator is not a Solana address');
        const lean = config.leanCheck ? await leanCheck(result.certificate, { env }) : null;
        if (lean && !lean.checked && config.requireKernel) throw fail(`Lean did not accept the certificate: ${lean.reason}`, 422);
        return json(res, 201, coins.add(coinOf(result, { description: clean(body.description, 280), creator, wallets, lean })));
      });
    }
    /* by its id, or by its mint or its pool: a coin that was read back from the chain may have a new id, and its mint never changes */
    const m = p.match(/^\/api\/coins\/([A-Za-z0-9-]{3,44})(\/certificate\.lean|\/state|\/onchain|\/wallet|\/trades|\/candles|\/holders)?$/);
    if (m && method === 'GET') {
      const coin = coins.get(m[1]) || (isWallet(m[1]) ? coins.find(m[1]) : null); if (!coin) throw fail('no such launch', 404);
      if (m[2] === '/certificate.lean') return send(res, 200, coin.certificate, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${coin.ticker}.lean"`, 'Cache-Control': 'no-store', ...OPEN });
      if (m[2]) { within('read', req, 'requests'); const c = onChain();
        if (m[2] === '/state') { c.tape.touch(coin); const s = await c.state(coin.id); if (!c.tape.enabled) return json(res, 200, { ...s, usd: usd.view() }); const t = c.tape.stats(coin, s.marketCap, 2); return json(res, 200, { ...s, change: t.change, since: t.since, volume: t.volume, trades: t.trades, holders: t.holders, ...(t.holdersMore ? { holdersMore: true } : {}), ...(t.synced ? {} : { reading: true }), ...(t.partial ? { partial: true } : {}), ...(t.historyError ? { historyError: true } : {}), ...(t.holdersError ? { holdersError: true } : {}), usd: usd.view() }); }
        if ((m[2] === '/trades' || m[2] === '/candles' || m[2] === '/holders') && !c.tape.enabled) throw fail('this server does not read trades from the chain (THUS_TAPE is 0)', 404);
        if (m[2] === '/trades') { c.tape.touch(coin); if (!coin.chain) throw fail('no such coin on chain', 404); return json(res, 200, c.tape.trades(coin, { limit: url.searchParams.get('limit') || 50, before: url.searchParams.get('before') || '', offset: url.searchParams.get('offset') || 0 })); }
        if (m[2] === '/candles') { c.tape.touch(coin); if (!coin.chain) throw fail('no such coin on chain', 404); return json(res, 200, c.tape.candles(coin, { step: url.searchParams.get('step') || 300, limit: url.searchParams.get('limit') || 300 })); }
        if (m[2] === '/holders') { c.tape.touch(coin); if (!coin.chain) throw fail('no such coin on chain', 404); const paged = url.searchParams.has('offset') || url.searchParams.has('limit'); const h = paged ? await c.tape.holderPage(coin, { limit: url.searchParams.get('limit') || 20, offset: url.searchParams.get('offset') || 0 }) : await c.tape.holders(coin).catch(() => { throw fail('the holders could not be read just now; check the RPC provider', 502); }); return json(res, 200, { ...h, ...(!paged ? { top: h.top.slice(0, 20) } : {}), now: c.tape.now() }); }
        if (m[2] === '/onchain') return json(res, 200, await c.onchain(coin.id));
        return json(res, 200, await c.walletView(coin.id, url.searchParams.get('owner') || '')); }
      return json(res, 200, coin);
    }
    if (p === '/api/proofs' && method === 'GET') return json(res, 200, proofsViewCached());
    if (p === '/api/proofs/source' && method === 'GET') { const s = proofSource(url.searchParams.get('file') || ''); if (!s) throw fail('no such file', 404); return json(res, 200, s); }
    /* the nightly random tests: read by anyone, written only by the job that holds the token. A server that launches nothing on chain keeps none. */
    if (p === '/api/nightly' && method === 'GET') return json(res, 200, chain ? nightly.view() : { enabled: false, latest: null, nights: [] });
    if (p === '/api/nightly' && method === 'POST') {
      if (!chain || !nightly.enabled) throw fail('no such route', 404);
      if (!nightly.allowed(req.headers.authorization)) throw fail('the token is not the one this server holds', 401);
      within('nightly', req, 'records');
      return post(body => json(res, 201, { kept: nightly.add(body).at }));
    }

    /* ------------------------------------------------------------ on chain */
    if (p === '/api/upload/image' && method === 'POST') { const c = onChain(); within('upload', req, 'uploads'); return post(async bytes => { const saved = await c.media.saveImage(bytes, { holder: visitorOf(req) }); return json(res, 201, { id: saved.id, url: saved.local }); },MAX_IMAGE); }
    if (p === '/api/launch/prepare' && method === 'POST') {
      const c = onChain(); within('launch', req, 'launches'); return post(async body => {
        try { return json(res, 200, await c.prepareLaunch(cleanSpec(body, menu), body, { from: visitorOf(req) })); } catch (e) { if (e.statusCode === 422 && e.check) return json(res, 422, { error: e.message, check: e.check }); throw e; }
      });
    }
    const lm = p.match(/^\/api\/launch\/([0-9a-f]{24})$/); if (lm && method === 'GET') { within('read', req, 'requests'); return json(res, 200, onChain().launchStatus(lm[1])); }
    if (p === '/api/trade/quote' && method === 'POST') { const c = onChain(); within('quote', req, 'quotes'); return await post(async body => json(res, 200, await c.quote(body))); }
    if (p === '/api/trade/prepare' && method === 'POST') {
      const c = onChain(); within('prepare', req, 'requests'); return await post(async body => {
        try { return json(res, 200, await c.prepareTrade(body)); } catch (e) { if (e.statusCode === 409 && e.quote) return json(res, 409, { error: e.message, quote: e.quote }); throw e; } /* the pool moved past what the page showed: said with the new quote */
      });
    }
    if (p === '/api/claim/prepare' && method === 'POST') { const c = onChain(); within('prepare', req, 'requests'); return await post(async body => json(res, 200, await c.prepareClaim(body))); }
    if (p === '/api/graduate/prepare' && method === 'POST') { const c = onChain(); within('prepare', req, 'requests'); return await post(async body => json(res, 200, await c.prepareGraduate(body))); }
    if (p === '/api/config/prepare' && method === 'POST') { const c = onChain(); within('prepare', req, 'requests'); try { return await post(async body => json(res, 200, await c.prepareConfig(body))); } catch (e) { if (e.statusCode === 422 && e.check) return json(res, 422, { error: e.message, check: e.check }); throw e; } }
    if (p === '/api/config/adopt' && method === 'POST') { const c = onChain(); within('prepare', req, 'requests'); try { return await post(async body => json(res, 200, await c.adoptConfig(body))); } catch (e) { if (e.statusCode === 409 && e.rows) return json(res, 409, { error: e.message, rows: e.rows }); if (e.statusCode === 422 && e.check) return json(res, 422, { error: e.message, check: e.check }); throw e; } }
    if (p === '/api/tx/submit' && method === 'POST') {
      const c = onChain(); within('submit', req, 'requests'); return post(async body => {
        try { const r = await c.submit(body.id, body.signedTransaction); return json(res, r.kind === 'launch' && r.coin ? 201 : 200, r); }
        catch (e) { if (e.statusCode === 504 && e.signature) return json(res, 504, { error: e.message, signature: e.signature, landed: null }); throw e; }
      });
    }
    /* the list, read back from the chain (server/chain/relist.mjs): what the last reading found, and one coin by its mint for whoever
       looks for a coin that is on chain and not in the list. Nothing is signed, sent or spent. The whole reading is not started from
       here: it runs when the server starts and every six hours. */
    if (p === '/api/relist' && method === 'GET') { within('read', req, 'requests'); return json(res, 200, onChain().relist.report()); }
    if (p === '/api/relist' && method === 'POST') {
      const c = onChain(); within('prepare', req, 'requests'); return post(async body => {
        if (!body.mint) throw fail("name the coin to look for: its mint's address");
        await c.ready(); const r = await c.relist.one(body.mint); return json(res, r.added ? 201 : 200, { added: r.added, coin: r.coin });
      });
    }
    if (p === '/api/fees' && method === 'GET') { within('read', req, 'requests'); return json(res, 200, await onChain().feesOverview()); }
    if (p === '/api/configs' && method === 'GET') return json(res, 200, { cluster: mode, program: onChain().info().program, feeWallet: chain.cfg.feeWallet, configs: chain.configs() });
    if (p === '/api/programs' && method === 'GET') { within('read', req, 'requests'); return json(res, 200, onChain().watch.view()); }
    const mm = p.match(/^\/api\/meta\/([0-9a-f]{40})\.json$/);
    if (mm && method === 'GET') { const bytes = onChain().media.readMetadata(mm[1]); if (!bytes) throw fail('no such file', 404); return send(res, 200, bytes, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable', ...OPEN }); }
    const cm = p.match(/^\/api\/certificates\/([0-9a-f]{64})\.lean$/);
    if (cm && method === 'GET') { const bytes = onChain().media.readCertificate(cm[1]); if (!bytes) throw fail('no such file', 404); return send(res, 200, bytes, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable', ...OPEN }); }
    throw fail('no such route', 404);
  };

  const server = http.createServer(async (req, res) => {
    let url; try { url = new URL(req.url || '/', 'http://localhost'); } catch { return send(res, 400, 'Bad request\n', { 'Content-Type': 'text/plain; charset=utf-8' }); }
    try {
      if (url.pathname.startsWith('/api/')) {
        if (req.method === 'POST') return await routes(req,res,url);
        return await admit(req.method, url.pathname, () => routes(req,res,url));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed\n', { 'Content-Type': 'text/plain; charset=utf-8' });
      const pic = chain && url.pathname.match(/^\/media\/([0-9a-f]{64}\.(?:png|jpg|gif|webp))$/);
      if (pic) { const image = chain.media.readImage(pic[1]); if (!image) return send(res, 404, 'Not found\n', { 'Content-Type': 'text/plain; charset=utf-8' }); return send(res, 200, req.method === 'HEAD' ? '' : image.bytes, { 'Content-Type': image.mime, 'Cache-Control': 'public, max-age=31536000, immutable', ...OPEN }); }
      return serveSite(req, res, config.siteDir, url.pathname);
    } catch (e) {
      /* an RPC endpoint that cannot be used is not a fault of this server: it is said in words (503), and noted in the log once a while, by host only */
      if (rpcDown(e)) { if (Date.now() - rpcNoted > 30_000) { rpcNoted = Date.now(); console.error(`[thus] the chain cannot be reached: ${String(e?.message || e).match(/the RPC node .*|no RPC node answered/)?.[0].slice(0, 160)}`); } if (!res.headersSent) json(res, 503, { error: 'the chain cannot be reached right now: try again in a moment' }); return; }
      const status = Number(e?.statusCode) || 500; if (status >= 500 && status !== 503 && status !== 504) console.error(`[thus] ${req.method} ${url.pathname}: ${e?.stack || e}`);
      if (!res.headersSent) json(res, status, { error: status >= 500 && !e?.statusCode ? 'something went wrong on the server' : String(e?.message || e) }, status === 413 || !req.complete ? { Connection: 'close' } : {});
    }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 5000;
  server.setTimeout(120000);
  server.on('listening', () => guard?.start());
  server.on('close', () => { guard?.stop(); chain?.stop(); });
  return { server, config, coins, chain, mode, started, nightly, usd, guard };
}

/* started directly (node server.mjs), not imported. On Windows a path is the same path whatever its letters' case. */
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && samePath(path.resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* no .env file: the environment is what it is. What is set already is never replaced by the file. */ }
  // Mainnet/devnet must never serve an old kernel with a newer theorem library.
  try {
    if (['mainnet','devnet'].includes(String(process.env.THUS_CHAIN || '').trim().toLowerCase())) {
      assertRelease();
      const k = kernelStatus();
      if (k.lean !== LEAN_PIN.version || k.sha256 !== proofsViewCached().kernel[platformDir()]?.sha256) throw new Error('THUS_KERNEL override is stale or differs from the verified shipped binary; remove the override or point it at the rebuilt lean/bin/linux-x64/thus-kernel');
    }
    if (fs.existsSync(PACKED_LAKE)) process.env.LAKE = PACKED_LAKE;
    if (['mainnet','devnet'].includes(String(process.env.THUS_CHAIN || '').trim().toLowerCase()) && truthy(process.env.THUS_LEAN_CHECK)) {
      delete process.env.ELAN_TOOLCHAIN; delete process.env.LEAN_PATH;
      if (!lakeIsPinned(process.env.LAKE || 'lake')) throw new Error('THUS_LEAN_CHECK requires the pinned .2 toolchain at runtime; set LAKE to its bin/lake. Do not disable full verification to bypass this check.');
    }
  } catch (e) { console.error(String(e?.message || e)); process.exit(1); }
  let app; try { app = await createApp({ waitForChain: false }); } catch (e) { console.error(String(e?.message || e)); process.exit(1); }
  const { server, config, chain, mode } = app; const k = kernelStatus(); const proofs = proofsViewCached();
  if (chain && k.backend !== 'lean') { console.error(`THUS cannot go on chain without the Lean kernel: no kernel program runs on this machine. ${process.platform === 'linux' && process.arch === 'x64' ? 'Run: npm run lean:build' : 'The one in the package is built for Linux on x86-64, and so is THUS Lean, which builds it. Run the server there (on Windows that is WSL), where the shipped one works: README.md, "On Windows".'}`); process.exit(1); }
  server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `THUS cannot start: port ${config.port} is in use. Stop what holds it, or set PORT to another.` : `THUS cannot start: ${e.message}`); process.exit(1); });
  server.listen(config.port, () => {
    console.log(`THUS ${RELEASE} is listening on http://localhost:${config.port} (${chain ? `${mode}: launches go on chain` : 'preview: nothing is sent to a chain'})`);
    /* the chain is looked at while the server already answers: what it found is said when it is known */
    if (chain) app.started.then(() => console.log(chain.status.ready ? `chain: ${mode} through ${chain.rpcHosts.join(', ')}. Fees to ${chain.cfg.feeWallet}. Coins open at ${chain.cfg.openCap / 1e9} SOL and graduate at ${chain.cfg.gradCap / 1e9} SOL.` : `chain: NOT READY: ${chain.status.problem}. Launches are refused until it is; the server asks again by itself.`));
    if (chain) console.log(`list: ${app.coins.count()} coin${app.coins.count() === 1 ? '' : 's'}, kept in ${config.dataDir}.${String(process.env.THUS_DATA_DIR || '').trim() ? '' : ' THUS_DATA_DIR is not set, so that is a folder inside the code: on a host that makes a fresh copy of the code at every deploy (Render, Railway, Fly) it does NOT survive one. Give the host a disk and set THUS_DATA_DIR to it.'} Coins that are on chain and not in the list are read back from the chain now.`);
    if (chain) { const t = chain.tape.status(); console.log(t.enabled ? `markets: trades and holders are read from the chain, every ${t.everySeconds} s while somebody is looking and at most ${t.callsASecond} calls a second. A coin's history is read back the first time, ${t.reach} transactions a pool at the most.${app.usd.enabled ? ` Dollars: fallback order ${app.usd.source}.` : ' Dollars are switched off.'}` : 'markets: THUS_TAPE is 0, so trades and holders are not read: the pages show each pool\'s own price and no volume, trades, holders or chart.'); }
    if (chain && app.usd.enabled) void app.usd.ask();
    console.log(k.backend === 'lean' ? `kernel: the Lean program ${k.version}, built with ${leanLabel(k.lean)}` : `kernel: NOT FOUND for this platform, so the JavaScript mirror answers and says so. ${process.platform === 'linux' && process.arch === 'x64' ? 'Run: npm run lean:build' : 'The kernel program is built for Linux on x86-64 (on Windows: WSL).'}${config.requireKernel ? ' (THUS_REQUIRE_KERNEL is on: launches are refused until then)' : ''}`);
    console.log(proofs.checked ? `proofs: ${proofs.counts.proven} of ${proofs.counts.theorems} theorems proven, checked by ${leanName(proofs.checked)} on ${proofs.checked.at.slice(0, 10)}` : `proofs: ${proofs.problem}. Nothing is shown as proven.`);
  });
}
export { chainConfig, row };

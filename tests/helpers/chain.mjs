// What the chain tests share: a local bank running Meteora's own programs (bank.mjs), THUS's engine on top of it, and wallets that sign
// what the engine hands them, the way a wallet in a browser does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import { startBank, svmMissing } from './bank.mjs';
import { createChain } from '../../server/chain/engine.mjs';
import { check, readMenu, cleanSpec, findKernel } from '../../server/kernel.mjs';
import { openStore } from '../../server/store.mjs';

/** A one pixel PNG: the smallest picture a coin can have. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
export const menu = readMenu();
/** Why the chain tests cannot run here, or false: they need the local bank (npm run chain:fixture) and the Lean kernel program. */
export const skip = svmMissing() || (findKernel({ fresh: true }) ? false : 'no Lean kernel program for this platform: run npm run lean:build');
/** Sign a transaction the way a wallet does: the bytes come in as base64, the wallet adds its signature, the bytes go back. */
export const sign = (base64, ...keypairs) => { const v = VersionedTransaction.deserialize(Buffer.from(base64, 'base64')); v.sign(keypairs); return Buffer.from(v.serialize()).toString('base64'); };
export const big = v => BigInt(v?.toString?.() ?? v ?? 0);

/** What a test does to an engine, whoever made the engine: launch a coin as `creator`, fund a wallet, trade, claim. Each transaction
 *  comes from the engine unsigned, is signed here the way a wallet signs it, and goes back to the engine to be sent. */
export async function hands({ chain, B, creator }) {
  const image = (await chain.media.saveImage(PNG)).id;
  const bodyOf = (over = {}, who = creator) => ({ name: 'Night Heron', ticker: 'HERON', tax: 100, shield: 0, guard: 0, shares: [{ weight: 1 }], creator: who.publicKey.toBase58(), image, description: 'A bird that fishes at night.', ...over });
  const prepare = (over, who = creator) => { const body = bodyOf(over, who); return chain.prepareLaunch(cleanSpec(body, menu), body); };
  const launch = async (over, who = creator) => { const prep = await prepare(over, who); const res = await chain.submit(prep.launchId, sign(prep.transaction, who)); return { prep, res, coin: res.coin }; };
  const wallet = (sol = 100) => { const k = Keypair.generate(); B.fund(k.publicKey, sol); return k; };
  const trade = async (coin, who, side, amount, slippageBps) => { const p = await chain.prepareTrade({ coin: coin.id, side, amount: String(amount), owner: who.publicKey.toBase58(), slippageBps }); const r = await chain.submit(p.txId, sign(p.transaction, who)); return { ...p, ...r }; };
  const claim = async (coin, who) => { const p = await chain.prepareClaim({ coin: coin.id, owner: who.publicKey.toBase58() }); const before = B.lamports(who.publicKey.toBase58()); const r = await chain.submit(p.txId, sign(p.transaction, who)); return { ...p, ...r, gained: B.lamports(who.publicKey.toBase58()) - before }; };
  /** Buy until the curve is complete and graduate the coin, as any wallet may: the coin as the list keeps it afterwards. */
  const graduate = async coin => { const whale = wallet(1200); await trade(coin, whale, 'buy', BigInt(coin.chain.threshold) * 2n, 5000); B.nextSlot(2); const anyone = wallet(5);
    for (let i = 0; i < 8; i++) { const g = await chain.prepareGraduate({ coin: coin.id, owner: anyone.publicKey.toBase58() }); if (g.done) break; await chain.submit(g.txId, sign(g.transaction, anyone)); B.nextSlot(2); }
    return { whale }; };
  return { image, bodyOf, prepare, launch, wallet, trade, claim, graduate };
}

/** A bank, an engine on it, a fee wallet and a creator with some SOL. `engine` overrides how the engine is made (how long it keeps a reading of the clock, say). */
export async function world({ env = {}, checkFn = check, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-chain-')), B = startBank(), fee = Keypair.generate(), engine = {} } = {}) {
  const store = openStore({ dir }); const creator = Keypair.generate(); B.fund(creator.publicKey, 50); B.fund(fee.publicKey, 1); const logs = [];
  /* the tape's calls are not spaced out here: the bank is in this process and has no limit to keep under */
  const fullEnv = { THUS_CHAIN: 'mainnet', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9', THUS_TAPE_RPS: '1000', ...env };
  const chain = await createChain({ env: fullEnv, menu, dataDir: dir, store, check: checkFn, connection: B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: m => logs.push(m), ...engine });
  await chain.look(); const { image, bodyOf, prepare, launch, wallet, trade, claim, graduate } = await hands({ chain, B, creator });
  /** The pool's own counters, as whole lamports. */
  const counters = async coin => { const ps = (await chain.client.state.getPool(new PublicKey(coin.chain.pool))).poolState; return { trading: big(ps.metrics.totalTradingQuoteFee), protocol: big(ps.metrics.totalProtocolQuoteFee), creator: big(ps.creatorQuoteFee), platform: big(ps.partnerQuoteFee), reserve: big(ps.quoteReserve) }; };
  /** What one trade added to them. */
  const delta = async (coin, run) => { const a = await counters(coin); const out = await run(); const b = await counters(coin); return { out, trading: b.trading - a.trading, protocol: b.protocol - a.protocol, creator: b.creator - a.creator, platform: b.platform - a.platform, reserve: b.reserve - a.reserve }; };
  return { B, dir, store, chain, fee, creator, image, bodyOf, prepare, launch, wallet, trade, claim, graduate, counters, delta, logs, env: fullEnv };
}

/** What Lean's kernel program says a trade of `amount` pays for a launch like `over`: its `preview` (the creation block and the settled fee). */
export async function leanSays(chain, over, amount) { const r = await chain.checkLaunch({ name: 'Night Heron', ticker: 'HERON', tax: 100, shield: 0, guard: 0, shares: [1], ...over, amount: Number(amount) }); if (!r.ok || r.backend !== 'lean') throw new Error('the kernel did not check it'); return r; }

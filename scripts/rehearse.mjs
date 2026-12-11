#!/usr/bin/env node
// A rehearsal: two real launches on a running THUS server, signed with a keypair file on this machine, and what the pool then charged
// held to what Lean's kernel says. Meant for devnet, before the first launch on mainnet.
//
//   npm run rehearse -- --url http://127.0.0.1:8788 --keypair C:\keys\devnet.json --trust-local-server
//   npm run rehearse -- --url http://127.0.0.1:8788 --keypair ./devnet.json --buy 0.02 --trust-local-server
//
// What it does, each step a transaction the server builds and this script signs:
//   1. launches a coin with a 10 minute Shield and buys at once: inside the first minute the pool must charge 88%
//   2. launches a coin with Block 0 alone, waits a few seconds and buys: the pool must charge the coin's tax
//   3. sells half of what it bought, and claims the creator's side of the fees from the first pool
//
// It costs about 0.07 SOL of that cluster in rent and fees, plus the two buys. On devnet that is free SOL (https://faucet.solana.com).
// Against a server on mainnet it stops unless --mainnet is given, because there the coins and the SOL are real.
// The keypair file is read here and never sent: see scripts/lib/wallet-file.mjs for what is signed and what is refused.
import fs from 'node:fs';
import path from 'node:path';
import { args, loadKeypair, operatorSigner, thus, sol, sleep, ROOT } from './lib/wallet-file.mjs';

const opt = args(); let failed = 0;
const say = (ok, words) => { if (!ok) failed++; console.log(`${ok ? '  ok ' : '  NO '} ${words}`); };
const stop = words => { console.error(`\n${words}`); process.exit(1); };
let api, wallet; try { api = thus(opt.url); wallet = loadKeypair(opt.keypair); } catch (e) { stop(`${e.message}\n\nUsage: npm run rehearse -- --url <the THUS server> --keypair <a keypair file> [--buy 0.01] [--mainnet]`); }
const me = wallet.publicKey.toBase58(); const buyLamports = BigInt(Math.round(Number(opt.buy || 0.01) * 1e9)); if (!(buyLamports >= 1_000_000n && buyLamports <= 5_000_000_000n)) stop('--buy is an amount of SOL from 0.001 to 5');

const config = await api.config().catch(e => stop(e.message));
console.log(`THUS rehearsal on ${config.mode}, at ${api.root}\n  wallet ${me}`);
if (config.mode === 'preview') stop('This server is a preview: nothing goes on chain there. Start it with THUS_CHAIN=devnet first.');
if (config.mode === 'mainnet' && !opt.mainnet) stop('This server is on MAINNET: the coins and the SOL are real. Rehearse on devnet, or add --mainnet if you mean it.');
if (!config.chain.ready) stop(`The server cannot use its chain right now: ${config.chain.problem}`);
say(config.kernel.backend === 'lean', `the server's kernel is ${config.kernel.backend === 'lean' ? `the Lean program ${config.kernel.version}` : 'NOT the Lean program'}`);

let sign; try { sign = operatorSigner(api, wallet, opt['trust-local-server']); } catch (e) { stop(e.message); }
const submit = async (prepared, route) => api.post('/api/tx/submit', sign(prepared, route));
const picture = Buffer.from(fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'mark.png.b64'), 'utf8'), 'base64'); const image = (await api.upload('/api/upload/image', picture)).id;
const tag = Date.now().toString(36).slice(-4).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
const launch = async (over) => {
  const body = { name: `Rehearsal ${tag} ${over.shield ? 'Shield' : 'Block 0'}`, ticker: `RH${tag}${over.shield ? 'S' : 'B'}`, tax: 100, guard: 0, shares: [{ weight: 1 }], creator: me, image, description: 'A rehearsal coin. Not for sale to anyone.', ...over };
  const p = await api.post('/api/launch/prepare', body); const sent = await submit(p, '/api/launch/prepare'); let coin = sent.coin;
  for (let i = 0; !coin && i < 30; i++) { await sleep(3000); const s = await api.get(`/api/launch/${p.launchId}`); if (s.status === 'listed') coin = s.coin; }
  if (!coin) stop(`The launch landed (${sent.signature}) and the server has not listed it. Look at the server's log.`);
  say(coin.chain.verified, `${coin.ticker} launched for ${sol(p.cost.total)} SOL${p.newConfig ? ' (with a new pool config)' : ''}: its pool was read back and ${coin.chain.verified ? `all ${coin.chain.rows.length} rows are what Lean's plan says` : `is NOT what the plan says: ${coin.chain.rows.filter(r => !r.ok).map(r => r.id).join(', ')}`}`);
  console.log(`       ${sent.explorer}`); return coin;
};
/** Buy, and hold what the pool's own counters gained to what Lean's kernel says this trade pays. */
const buy = async (coin, when) => {
  const lean = (await api.post('/api/check', { name: coin.name, ticker: coin.ticker, tax: coin.launch.tax, shield: coin.launch.shield, guard: 0, shares: [{ weight: 1 }], amount: Number(buyLamports) })).preview[when];
  const before = await api.get(`/api/coins/${coin.id}/state`); const p = await api.post('/api/trade/prepare', { coin: coin.id, side: 'buy', amount: buyLamports.toString(), owner: me, slippageBps: 500 });
  const sent = await submit(p, '/api/trade/prepare'); await sleep(1500); const after = await api.get(`/api/coins/${coin.id}/state`);
  const trading = BigInt(after.fees.trading) - BigInt(before.fees.trading); const creator = BigInt(after.fees.creator) - BigInt(before.fees.creator); const platform = BigInt(after.fees.platform) - BigInt(before.fees.platform);
  const numerator = when === 'block0' ? 880_000_000 : coin.plan.schedule[coin.plan.periods];
  say(p.quote.numerator === numerator, `${coin.ticker}: the fee on a ${sol(buyLamports)} SOL buy was quoted at ${p.quote.numerator / 1e7}% (${when === 'block0' ? 'the Shield starts at 88%' : 'the tax'})`);
  say(trading === BigInt(lean.claim) && creator === BigInt(lean.creatorSide) && platform === BigInt(lean.platformSide), `${coin.ticker}: the pool kept ${sol(trading)} SOL for the creator and the platform (${sol(creator)} and ${sol(platform)}); Lean says ${sol(lean.claim)} (${sol(lean.creatorSide)} and ${sol(lean.platformSide)})`);
  console.log(`       ${sent.explorer}`); return p.quote;
};

try {
  const shielded = await launch({ shield: 10 }); await buy(shielded, 'block0');
  const plain = await launch({ shield: 0 }); await sleep(4000); const q = await buy(plain, 'settled');
  const half = (BigInt(q.out) / 2n).toString(); const s = await api.post('/api/trade/prepare', { coin: plain.id, side: 'sell', amount: half, owner: me, slippageBps: 500 }); const sold = await submit(s, '/api/trade/prepare');
  say(true, `${plain.ticker}: sold half of what was bought for ${sol(s.quote.out)} SOL`); console.log(`       ${sold.explorer}`);
  const view = await api.get(`/api/coins/${shielded.id}/wallet?owner=${me}`); const c = await api.post('/api/claim/prepare', { coin: shielded.id, owner: me }); const claimed = await submit(c, '/api/claim/prepare'); await sleep(1500);
  const left = await api.get(`/api/coins/${shielded.id}/wallet?owner=${me}`);
  say(view.role === 'creator' && c.amount === view.claimable.curve && left.claimable.curve === '0', `${shielded.ticker}: the creator's side, ${sol(c.amount)} SOL, was claimed from the pool by this wallet`); console.log(`       ${claimed.explorer}`);
  console.log(`\n${failed ? `${failed} thing${failed === 1 ? '' : 's'} did not go as Lean says. Do not go to mainnet before this is understood.` : `Everything went as Lean says. See the coins at ${api.root}/coin/${shielded.id} and ${api.root}/coin/${plain.id}`}`);
} catch (e) { console.error(`\nThe rehearsal stopped: ${e.message}`); failed++; }
process.exit(failed ? 1 : 0);

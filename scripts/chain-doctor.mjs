#!/usr/bin/env node
// Is this machine ready to launch on chain? Reads the same settings the server reads and looks at the cluster they point to.
//
//   npm run chain:doctor                      checks the settings, the kernel, the RPC endpoint and Meteora's programs on that cluster
//   npm run chain:doctor -- --payer <address> also builds two launches (Block 0 alone, and with a Shield) and has the cluster's own node
//                                             run them WITHOUT sending them, as if that wallet paid. Nothing is signed and nothing moves.
//                                             The wallet needs about 0.05 SOL on that cluster for the run to get past "cannot pay".
//                                             Without --payer the fee wallet is tried, and skipped when it holds too little.
//
// It sends nothing and holds no key. Exit code 0 when everything it could check is well, 1 otherwise.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PublicKey } from '@solana/web3.js';
import { args, loadEnv, ROOT, sol } from './lib/wallet-file.mjs';
import { chainConfig, createChain, isWalletAddress } from '../server/chain/engine.mjs';
import { configParams, DBC_PROGRAM } from '../server/chain/params.mjs';
import { makeReader } from '../server/chain/txread.mjs';
import { raiseFee as raiseFeeOf } from '../src/lib/mirror.mjs';
import { check, cleanSpec, kernelStatus, readMenu } from '../server/kernel.mjs';
import { proofsView } from '../server/proofs.mjs';
import { openStore } from '../server/store.mjs';

loadEnv(); const opt = args(); const env = process.env; const menu = readMenu(); let bad = 0;
const say = (ok, what, words) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : '  NO '} ${what.padEnd(14)} ${words}`); };
const note = (what, words) => console.log(`       ${what.padEnd(14)} ${words}`);

const cfg = chainConfig(env, menu);
console.log(`THUS chain doctor (${cfg.mode})`);
if (cfg.mode === 'preview') { console.log('  THUS_CHAIN is not set, so this server is a preview: nothing goes on chain. Set THUS_CHAIN=devnet or mainnet to go on.'); process.exit(0); }
say(cfg.problems.length === 0, 'settings', cfg.problems.length ? cfg.problems.join('\n                      ') : `fees to ${cfg.feeWallet}, creator's side ${cfg.creatorSideBps / 100}%, opens at ${cfg.openCap / 1e9} SOL, graduates at ${cfg.gradCap / 1e9} SOL, raise fee ${cfg.raiseFee}%`);
const k = kernelStatus({ env }); const haveKernel = k.backend === 'lean';
say(haveKernel, 'kernel', haveKernel ? `the Lean program ${k.version}, built with Lean ${k.lean}` : `no kernel program runs on this machine, and on chain nothing is launched without it. ${process.platform === 'win32' ? 'The one in the package is built for Linux (it is what a host like Render runs). To build it here, install Lean once (README.md, "On Windows": three lines in Command Prompt), open a new window and run: npm run lean:build' : 'Run: npm run lean:build'}`);
const proofs = proofsView(); say(Boolean(proofs.checked) && proofs.counts.proven === proofs.counts.theorems, 'proofs', proofs.checked ? `${proofs.counts.proven} of ${proofs.counts.theorems} theorems proven, ${proofs.counts.chainPromisesProven} of ${proofs.counts.chainPromises} promises of a coin on chain` : `${proofs.problem}: nothing is shown as proven`);
const dataDir = String(env.THUS_DATA_DIR || '').trim() || path.join(ROOT, 'data');
try { fs.mkdirSync(dataDir, { recursive: true }); fs.accessSync(dataDir, fs.constants.W_OK); say(true, 'data', `${dataDir} can be written. The list of coins lives here: on a host, make sure it is a disk that survives a deploy.`); } catch { say(false, 'data', `${dataDir} cannot be written.${env.THUS_DATA_DIR ? ' THUS_DATA_DIR names it: on your own machine leave that setting empty (the data folder of the project is used), and set it only on the host, to the path of its disk.' : ''}`); }
note('picture and metadata', cfg.pinataJwt ? 'pinned to IPFS through Pinata (PINATA_JWT is set)' : `kept on this server: a coin's record on chain will point at ${cfg.publicUrl || 'THUS_PUBLIC_URL'}, which then has to stay up. Set PINATA_JWT to pin them to IPFS instead.`);
if (cfg.problems.length) { console.log('\nMend the settings above first: the rest needs them.'); process.exit(1); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-doctor-')); let chain;
try { chain = await createChain({ env: { ...env, PINATA_JWT: '' } /* a dry run pins nothing */, menu, dataDir: tmp, store: openStore({ dir: tmp }), check, log: () => {} }); } catch (e) { say(false, 'chain', String(e?.message || e)); process.exit(1); }
const t0 = Date.now(); const status = await chain.look();
say(status.ready, 'cluster', status.ready ? `${status.cluster}, through ${chain.rpcHosts.join(', ')} (${Date.now() - t0} ms). Meteora's curve and pool programs and the graduation config are there.` : status.problem);
if (!status.ready) { console.log('\nThe cluster cannot be used as it is set up, so nothing further was tried.'); process.exit(1); }
try { const slot = await chain.conn.getSlot('confirmed'); const time = await chain.conn.getBlockTime(slot).catch(() => null); const lag = time ? Math.round(Date.now() / 1000 - time) : null; say(lag === null || lag < 60, 'clock', lag === null ? `slot ${slot}; the node did not give its time` : `slot ${slot}, ${lag} s behind this machine's clock`); } catch (e) { say(false, 'clock', String(e?.message || e).slice(0, 120)); }
/* What the markets need of the endpoint: the newest transactions of Meteora's curve program, asked for the way the site asks for
   a pool's (server/chain/txread.mjs). An endpoint that lists transactions and does not hand them out shows no trades and no chart. */
try {
  const reader = makeReader(chain.conn); const newest = (await reader.signatures(DBC_PROGRAM, { limit: 40 })).filter(s => !s.err).slice(0, 12); const formats = {}; const wrong = new Set(); let got = 0;
  for (const s of newest) {
    try { const tx = await reader.read(s.signature); if (!tx || tx.bare) { wrong.add('listed and not handed out'); continue; } got++; const f = tx.version === 'legacy' ? 'the first format' : `version ${tx.version}`; formats[f] = (formats[f] || 0) + 1; }
    catch (e) { wrong.add(String(e?.message || e).slice(0, 100)); }
  }
  if (!newest.length) note('markets', 'the endpoint lists no transaction of the curve program yet, so reading one could not be tried');
  else say(got === newest.length, 'markets', `the endpoint handed out ${got} of the curve program's ${newest.length} newest transactions, asked for the way the site reads trades (${Object.entries(formats).map(([f, n]) => `${n} in ${f}`).join(', ') || 'none'})${wrong.size ? `. Not read: ${[...wrong].join('; ')}` : ''}`);
} catch (e) { say(false, 'markets', `the endpoint did not list the curve program's transactions: ${String(e?.message || e).slice(0, 160)}`); }
/* the builds of the programs this cluster holds, next to the builds the tests of this release ran against (server/chain/watch.mjs) */
try {
  const v = await chain.watch.look(); let other = 0;
  for (const p of v.programs) {
    if (p.state === 'unread') { note(`build: ${p.id}`, `${p.name} could not be read: ${p.problem}`); continue; }
    if (p.state !== 'tested') other++;
    note(`build: ${p.id}`, `${p.name}: ${p.state === 'tested' ? 'the build the tests of this release ran against' : 'NOT the build the tests of this release ran against'} (code ${p.exec.slice(0, 16)}, ${p.bytes} bytes${p.slot ? `, last deployed at slot ${p.slot}` : ''}, ${p.upgradeable ? 'can still be replaced' : 'can never be replaced'})`);
  }
  if (other) note('', `To run the tests against the builds this cluster holds: npm run nightly -- --rpc <an RPC endpoint of ${cfg.mode}>. The site says which builds are tested (docs/tested.md).`);
} catch (e) { note('builds', `could not be read: ${String(e?.message || e).slice(0, 160)}`); }
/* what a curve with these numbers raises, and who then graduates the coin: Meteora's keeper runs on mainnet only, for 10 SOL or more */
if (!haveKernel) note('graduation', 'not worked out: what a curve raises is the kernel program\'s to say');
else try {
  const r = await chain.checkLaunch({ name: 'Doctor Dry Run', ticker: 'DRYRUN', tax: 100, shield: 0, guard: 0, shares: [1], amount: 1e9 });
  if (!r.ok || r.backend !== 'lean') say(false, 'plan', r.ok ? 'the kernel program did not answer, and the chain path refuses the mirror' : `the kernel refuses a plain launch with these settings: ${(r.problems || []).join('; ') || 'no reason given'}`);
  else { const raised = configParams(r.plan).threshold; const words = cfg.mode !== 'mainnet' ? "Meteora's keeper does not run on devnet: graduate a coin there with the button on its page." : raised >= 10_000_000_000n ? "Meteora's keeper graduates such a curve by itself, and anyone can from the coin's page." : "That is under the 10 SOL Meteora's keeper asks for: these coins graduate only when someone presses the button on their page. Raise THUS_GRAD_CAP_SOL if that is not what you want.";
    note('graduation', `a curve from ${sol(cfg.openCap)} to ${sol(cfg.gradCap)} SOL raises ${sol(raised)} SOL. ${words}`);
    if (cfg.raiseFee > 0) { const takes = BigInt(raiseFeeOf(Number(raised), cfg.raiseFee)); note('raise fee', `${cfg.raiseFee}%: of those ${sol(raised)} SOL the platform takes ${sol(takes)} SOL when a coin graduates, and ${sol(raised - takes)} SOL becomes its locked liquidity. Every pool config holds this number for good (THUS_RAISE_FEE_PCT, 0 if unset).`); } }
} catch (e) { say(false, 'plan', String(e?.message || e).slice(0, 200)); }
try { const lamports = await chain.conn.getBalance(new PublicKey(cfg.feeWallet), 'confirmed'); note('fee wallet', `${cfg.feeWallet} holds ${sol(lamports)} SOL${lamports < 5_000_000 ? '. It needs a little SOL (0.01 is plenty) before its first claim, for the network fee.' : ''}`); } catch { note('fee wallet', 'its balance could not be read'); }

/* the pool configs this folder knows of: with one on chain, a launch is the smaller transaction that creates the coin and its pool only */
try {
  const file = path.join(dataDir, 'configs.json'); const known = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')).configs || []).filter(c => c.cluster === cfg.mode).length : 0; const sets = menu.taxMenu.length * menu.shieldMenu.length;
  note('configs', `${dataDir} lists ${known || 'no'} pool config${known === 1 ? '' : 's'} on ${cfg.mode}, of the ${sets} sets of numbers on the menu. ${known >= sets ? 'Every launch is the small transaction.' : 'The first launch with a set that has none brings its config along (a larger transaction, and that launch pays for the config). To make them beforehand: npm run configs:create'}`);
} catch { note('configs', 'the list of pool configs in the data folder could not be read'); }

/* a launch, built for real and run by the cluster's own node without being sent */
const payer = typeof opt.payer === 'string' ? opt.payer : cfg.feeWallet;
if (opt.payer === true) note('payer', `no address came after --payer, so the fee wallet stands in for the dry launch (${cfg.feeWallet})`);
if (!haveKernel) note('dry launch', 'not tried: a launch is built from the plan the kernel program prints. Everything above this line that says ok is ready.');
else if (!isWalletAddress(payer)) say(false, 'dry launch', `${payer} is not the address of a wallet`);
else {
  const lamports = await chain.conn.getBalance(new PublicKey(payer), 'confirmed').catch(() => 0);
  if (lamports < 45_000_000) note('dry launch', `skipped: ${payer} holds ${sol(lamports)} SOL, and the run needs a wallet with about 0.05 SOL to get past "cannot pay". Try: npm run chain:doctor -- --payer <a funded address>`);
  else {
    const image = (await chain.media.saveImage(Buffer.from(fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'mark.png.b64'), 'utf8'), 'base64'))).id;
    for (const [words, over] of [['Block 0 alone', { shield: 0 }], ['with a 20 minute Shield', { shield: 20 }]]) {
      const body = { name: 'Doctor Dry Run', ticker: 'DRYRUN', tax: 100, guard: 0, shares: [{ weight: 1 }], creator: payer, image, description: 'Never sent.', ...over };
      try { const p = await chain.prepareLaunch(cleanSpec(body, menu), body); const bytes = Buffer.from(p.transaction, 'base64').length;
        say(true, 'dry launch', `${words}: the cluster's pool program accepts the launch as THUS builds it (${bytes} bytes, ${p.newConfig ? 'config and pool' : 'pool'} in one transaction, about ${sol(p.cost.total)} SOL). Not sent.`); }
      catch (e) { say(false, 'dry launch', `${words}: ${String(e?.message || e).slice(0, 300)}`); }
    }
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(bad ? `\n${bad} thing${bad === 1 ? '' : 's'} to mend before launching.` : '\nReady. Rehearse on devnet first (npm run rehearse), then the same on mainnet.');
process.exit(bad ? 1 : 0);

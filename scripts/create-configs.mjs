#!/usr/bin/env node
// Make the pool configs beforehand: one for each tax and Shield on the menu, with this server's own numbers (the creator's side, the
// curve, the raise fee).
//
//   npm run configs:create -- --url https://your-site --payer <address> --dry              lists what is missing and what it would cost
//   npm run configs:create -- --url http://127.0.0.1:8788 --keypair C:\keys\payer.json --trust-local-server
//   npm run configs:create -- --url http://127.0.0.1:8788 --keypair ./payer.json --tax 100,200 --shield 0 --trust-local-server
//   npm run configs:create -- --url https://your-site --adopt data/configs.json            hands a server the configs another one made
//
// --adopt is for configs that exist on chain and that the server at --url does not know: ones made through a server on your own machine
// before the site was deployed, or a list saved before a disk was lost. The file is the configs.json of the data folder they were made
// in. Nothing is signed, sent or spent, and no wallet is needed: the server reads each config from the chain and takes in only those
// that are exactly what its own numbers give.
//
// Why: a launch whose config is on chain already creates the coin and its pool and nothing else. That is a smaller transaction with two
// signers instead of three, which leaves a wallet room for its own guard instructions, and it costs every creator the same. Without
// this, the first launch with a set of numbers creates the config as well and pays for it.
//
// Each config costs about 0.006 SOL of rent on mainnet (as its own node said in December 2026), so all forty on the menu cost about a
// quarter of a SOL. --dry says what they cost today. Any wallet can pay: a config belongs
// to nobody, and names this server's fee wallet as the one that claims the platform's side. Against a server on mainnet the script
// stops unless --mainnet is given, because there the SOL is real. Changing THUS_CREATOR_SIDE_BPS, the caps or the raise fee later makes
// new sets of numbers: run it again then.
//
// The keypair stays local. Automatic signing is restricted to a trusted numeric-loopback service explicitly selected with
// --trust-local-server. Remote dry runs and config adoption do not sign.
import fs from 'node:fs';
import path from 'node:path';
import { args, loadKeypair, operatorSigner, thus, sol, sleep } from './lib/wallet-file.mjs';

const opt = args(); const stop = words => { console.error(words); process.exit(1); };
const usage = 'Usage: npm run configs:create -- --url <the THUS server> --keypair <a keypair file> [--tax 100,200] [--shield 0,10] [--mainnet]\n       npm run configs:create -- --url <the THUS server> --payer <an address> --dry\n       npm run configs:create -- --url <the THUS server> --adopt <the configs.json they are listed in>';
const adopting = opt.adopt !== undefined; let api, wallet = null, me = '';
try { api = thus(opt.url); if (adopting) { if (typeof opt.adopt !== 'string') throw new Error('name the list to take in: --adopt <the configs.json of the data folder the configs were made in>'); } else if (opt.dry && typeof opt.payer === 'string') me = opt.payer; else { wallet = loadKeypair(opt.keypair); me = wallet.publicKey.toBase58(); } } catch (e) { stop(`${e.message}\n\n${usage}`); }
const config = await api.config().catch(e => stop(e.message));
if (config.mode === 'preview') stop('This server is a preview: nothing goes on chain there, and it needs no pool config.');
if (config.mode === 'mainnet' && !adopting && !opt.dry && !opt.mainnet) stop('This server is on MAINNET: the SOL is real. Look first with --dry, then add --mainnet if you mean it.');
/* the server takes so many requests a minute from one address: when it says so, wait and ask again */
const asking = async (route, body) => { for (let i = 0; ; i++) { try { return await api.post(route, body); } catch (e) { if (e.status !== 429 || i >= 5) throw e; if (!i) console.log('      (the server asks for a pause: waiting a moment)'); await sleep(Number(process.env.THUS_PAUSE_MS) || 15_000); } } };
const numbers = () => { const c = config.chain; const side = c.creatorSideBps / 100; return `the creator gets ${side}% of the fees after Meteora's fifth and the platform ${100 - side}%, a curve opens at ${sol(c.openCap)} SOL and graduates at ${sol(c.gradCap)} SOL, and the platform takes ${c.raiseFee}% of what a curve raised${c.raiseFee > 0 ? ' when a coin graduates (the rest becomes locked liquidity)' : ''}`; };
const named = (tax, shield) => `tax ${String(tax / 100).padStart(4)}%  ${shield ? `${String(shield).padStart(2)} min Shield` : 'Block 0 alone'}`;

if (adopting) {
  let all; try { const d = JSON.parse(fs.readFileSync(path.resolve(opt.adopt), 'utf8')); all = Array.isArray(d) ? d : d?.configs; if (!Array.isArray(all)) throw new Error('there is no list of configs in it'); } catch (e) { stop(`${opt.adopt} cannot be read as a list of configs (${String(e.message).slice(0, 120)}). It is the configs.json in the data folder of the server that made them.`); }
  const mine = all.filter(c => c && typeof c.config === 'string' && Number.isInteger(c.tax) && Number.isInteger(c.shield) && (!c.cluster || c.cluster === config.mode));
  console.log(`THUS pool configs on ${config.mode}, at ${api.root}\n  handing it the ${mine.length} config${mine.length === 1 ? '' : 's'} listed in ${opt.adopt}${all.length !== mine.length ? ` (${all.length - mine.length} more in that file are for another cluster, or are not configs)` : ''}.\n  Nothing is signed, sent or spent: the server reads each one from the chain and takes in only what is exactly what its own numbers give.\n  This server's numbers: ${numbers()}.\n`);
  let taken = 0, there = 0, failed = 0, halted = '';
  for (const c of mine) {
    try { const r = await asking('/api/config/adopt', { config: c.config, tax: c.tax, shield: c.shield });
      if (r.adopted) { taken++; console.log(`  ok  ${named(c.tax, c.shield)}  taken in        ${r.config}`); }
      else { there++; console.log(`  ok  ${named(c.tax, c.shield)}  there already   ${r.config}${r.same ? '' : `  (the server uses this one for these numbers, not ${c.config})`}`); } }
    catch (e) { failed++; const rows = e.body?.rows || []; console.log(`  NO  ${named(c.tax, c.shield)}  ${e.message}${rows.length ? `\n        ${rows.slice(0, 3).map(r => `${r.words}: this server says ${r.want}, the config holds ${r.got}`).join('\n        ')}${rows.length > 3 ? `\n        and ${rows.length - 3} more` : ''}` : ''}`);
      if (e.status === 503) { halted = 'the server cannot use its chain right now'; break; } }
  }
  console.log(`\n${taken} taken in, ${there} there already.${failed ? `${halted ? ` Stopped there: ${halted}.` : ''} ${failed} not taken in (see above). A config that differs was made with other numbers than this server has: compare THUS_FEE_WALLET, THUS_CREATOR_SIDE_BPS, THUS_OPEN_CAP_SOL, THUS_GRAD_CAP_SOL and THUS_RAISE_FEE_PCT with the server that made it.` : ''}`);
  process.exit(failed ? 1 : 0);
}

const list = (v, menu, what) => { if (v === undefined || v === true) return menu; const out = String(v).split(',').map(x => Number(x.trim())); for (const n of out) if (!menu.includes(n)) stop(`${n} is not a ${what} on this server's menu (${menu.join(', ')})`); return out; };
const taxes = list(opt.tax, config.menu.taxMenu, 'tax'), shields = list(opt.shield, config.menu.shieldMenu, 'Shield');
let sign; if (!opt.dry) { try { sign = operatorSigner(api, wallet, opt['trust-local-server']); } catch (e) { stop(e.message); } }
console.log(`THUS pool configs on ${config.mode}, at ${api.root}\n  paid by ${me}${opt.dry ? ' (a dry run: nothing is signed or sent)' : ''}`);
/* what goes into every one of them, and cannot be changed in a config once it is made */
console.log(`  with this server's numbers: ${numbers()}.\n  A config holds these for good. To change one, change the server's settings first: THUS_CREATOR_SIDE_BPS, THUS_OPEN_CAP_SOL, THUS_GRAD_CAP_SOL, THUS_RAISE_FEE_PCT.\n`);

let made = 0, there = 0, missing = 0, failed = 0, spent = 0n, halted = '';
all: for (const tax of taxes) for (const shield of shields) {
  const words = named(tax, shield);
  let p; try { p = await asking('/api/config/prepare', { tax, shield, owner: me }); }
  catch (e) { failed++; console.log(`  NO  ${words}  ${e.message}`); if (e.status === 402 || e.status === 503) { halted = e.status === 503 ? 'the server cannot use its chain' : opt.dry ? 'a dry run still needs a payer address that holds a little SOL (the node runs each transaction as if that address paid, and takes nothing)' : 'the wallet cannot pay for more'; break all; } continue; }
  if (p.done) { there++; console.log(`  ok  ${words}  there already   ${p.config}`); continue; }
  if (opt.dry) { missing++; spent += BigInt(p.cost.total); console.log(`      ${words}  missing: about ${sol(p.cost.total)} SOL`); continue; }
  try { const sent = await api.post('/api/tx/submit', sign(p, '/api/config/prepare'));
    if (sent.verified === false) { failed++; console.log(`  NO  ${words}  ${sent.config} is on chain and is not what its plan says: it is not used (${sent.signature})`); continue; }
    made++; spent += BigInt(p.cost.total); console.log(`  ok  ${words}  made            ${sent.config}  ${sent.signature}`); }
  catch (e) { failed++; console.log(`  NO  ${words}  ${e.message}`); }
}
const trouble = failed ? `${halted ? ` Stopped there: ${halted}.` : ''} ${failed} did not go through (see above).` : '';
console.log(opt.dry
  ? `\n${there} there already, ${missing} missing${missing ? `: making them costs about ${sol(spent)} SOL` : ''}.${trouble}`
  : `\n${made} made for about ${sol(spent)} SOL, ${there} there already.${trouble}`);
if (!opt.dry && made && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(api.root)) console.log(`\nThey are on ${config.mode} for good, and this server on your own machine has them in its list: configs.json in its data folder. A server elsewhere does not know them yet. Once it runs, hand it the list (nothing is signed or spent):\n  node scripts/create-configs.mjs --url https://<your site> --adopt data/configs.json`);
process.exit(failed ? 1 : 0);

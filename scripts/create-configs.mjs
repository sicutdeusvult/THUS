#!/usr/bin/env node
// Make the pool configs beforehand: one for each tax and Shield on the menu, with this server's own numbers (the creator's side, the
// curve, the raise fee).
//
//   npm run configs:create -- --url https://your-site --payer <address> --dry              lists what is missing and what it would cost
//   npm run configs:create -- --url https://your-site --keypair C:\keys\payer.json          makes every missing one
//   npm run configs:create -- --url https://your-site --keypair ./payer.json --tax 100,200 --shield 0     only these
//
// Why: a launch whose config is on chain already creates the coin and its pool and nothing else. That is a smaller transaction with two
// signers instead of three, which leaves a wallet room for its own guard instructions, and it costs every creator the same. Without
// this, the first launch with a set of numbers creates the config as well and pays about 0.008 SOL more.
//
// Each config costs about 0.008 SOL of rent, so all forty on the menu cost about a third of a SOL. Any wallet can pay: a config belongs
// to nobody, and names this server's fee wallet as the one that claims the platform's side. Against a server on mainnet the script
// stops unless --mainnet is given, because there the SOL is real. Changing THUS_CREATOR_SIDE_BPS, the caps or the raise fee later makes
// new sets of numbers: run it again then.
//
// The keypair file is read here and never sent: before signing, each transaction is read, and it is signed only when this keypair pays
// for it and every instruction belongs to Meteora's curve program or the compute budget (scripts/lib/wallet-file.mjs).
import { args, loadKeypair, signBuilt, thus, sol, sleep, CONFIG_PROGRAMS } from './lib/wallet-file.mjs';

const opt = args(); const stop = words => { console.error(words); process.exit(1); };
const usage = 'Usage: npm run configs:create -- --url <the THUS server> --keypair <a keypair file> [--tax 100,200] [--shield 0,10] [--mainnet]\n       npm run configs:create -- --url <the THUS server> --payer <an address> --dry';
let api, wallet = null, me;
try { api = thus(opt.url); if (opt.dry && typeof opt.payer === 'string') me = opt.payer; else { wallet = loadKeypair(opt.keypair); me = wallet.publicKey.toBase58(); } } catch (e) { stop(`${e.message}\n\n${usage}`); }
const config = await api.get('/api/config').catch(e => stop(e.message));
if (config.mode === 'preview') stop('This server is a preview: nothing goes on chain there, and it needs no pool config.');
if (config.mode === 'mainnet' && !opt.dry && !opt.mainnet) stop('This server is on MAINNET: the SOL is real. Look first with --dry, then add --mainnet if you mean it.');
const list = (v, menu, what) => { if (v === undefined || v === true) return menu; const out = String(v).split(',').map(x => Number(x.trim())); for (const n of out) if (!menu.includes(n)) stop(`${n} is not a ${what} on this server's menu (${menu.join(', ')})`); return out; };
const taxes = list(opt.tax, config.menu.taxMenu, 'tax'), shields = list(opt.shield, config.menu.shieldMenu, 'Shield');
console.log(`THUS pool configs on ${config.mode}, at ${api.root}\n  paid by ${me}${opt.dry ? ' (a dry run: nothing is signed or sent)' : ''}`);

let made = 0, there = 0, missing = 0, failed = 0, spent = 0n, halted = '';
all: for (const tax of taxes) for (const shield of shields) {
  const words = `tax ${String(tax / 100).padStart(4)}%  ${shield ? `${String(shield).padStart(2)} min Shield` : 'Block 0 alone'}`;
  /* the server takes so many requests a minute from one address: when it says so, wait and ask again */
  const ask = async () => { for (let i = 0; ; i++) { try { return await api.post('/api/config/prepare', { tax, shield, owner: me }); } catch (e) { if (e.status !== 429 || i >= 5) throw e; if (!i) console.log('      (the server asks for a pause: waiting a moment)'); await sleep(Number(process.env.THUS_PAUSE_MS) || 15_000); } } };
  let p; try { p = await ask(); }
  catch (e) { failed++; console.log(`  NO  ${words}  ${e.message}`); if (e.status === 402 || e.status === 503) { halted = e.status === 402 ? 'the wallet cannot pay for more' : 'the server cannot use its chain'; break all; } continue; }
  if (p.done) { there++; console.log(`  ok  ${words}  there already   ${p.config}`); continue; }
  if (opt.dry) { missing++; spent += BigInt(p.cost.total); console.log(`      ${words}  missing: about ${sol(p.cost.total)} SOL`); continue; }
  try { const sent = await api.post('/api/tx/submit', { id: p.txId, signedTransaction: signBuilt(p.transaction, wallet, CONFIG_PROGRAMS) });
    if (sent.verified === false) { failed++; console.log(`  NO  ${words}  ${sent.config} is on chain and is not what its plan says: it is not used (${sent.signature})`); continue; }
    made++; spent += BigInt(p.cost.total); console.log(`  ok  ${words}  made            ${sent.config}  ${sent.signature}`); }
  catch (e) { failed++; console.log(`  NO  ${words}  ${e.message}`); }
}
const trouble = failed ? `${halted ? ` Stopped there: ${halted}.` : ''} ${failed} did not go through (see above).` : '';
console.log(opt.dry
  ? `\n${there} there already, ${missing} missing${missing ? `: making them costs about ${sol(spent)} SOL` : ''}.${trouble}`
  : `\n${made} made for about ${sol(spent)} SOL, ${there} there already.${trouble}`);
process.exit(failed ? 1 : 0);

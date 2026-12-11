#!/usr/bin/env node
// Claim everything that waits for the platform's fee wallet, coin by coin, from a terminal.
//
//   npm run fees:claim -- --url http://127.0.0.1:8788 --keypair C:\keys\fee-wallet.json --trust-local-server
//   npm run fees:claim -- --url https://your-site --keypair ./fee-wallet.json --dry      only lists what waits
//
// The site's page /fees does the same with a wallet in the browser, one click a claim. This is for many coins at once. It claims the
// platform's side only: a coin the fee wallet launched itself keeps its creator's side for that coin's page. Run it on your own
// machine: the keypair file is read here and never sent anywhere, and the THUS server never holds it. Each claim is a transaction the
// server builds. Signing requires an operator-controlled numeric-loopback service and --trust-local-server. Remote URLs may be used
// with --dry, never automatic signing. The local service is a trust boundary, not a transaction-intent proof.
import { args, loadKeypair, operatorSigner, thus, sol } from './lib/wallet-file.mjs';

const opt = args(); const stop = words => { console.error(words); process.exit(1); };
let api, wallet; try { api = thus(opt.url); wallet = loadKeypair(opt.keypair); } catch (e) { stop(`${e.message}\n\nUsage: npm run fees:claim -- --url <the THUS server> --keypair <the fee wallet's keypair file> [--dry]`); }
const me = wallet.publicKey.toBase58(); const fees = await api.get('/api/fees').catch(e => stop(e.message));
if (fees.feeWallet !== me) stop(`That keypair is ${me}, and this server's fee wallet is ${fees.feeWallet}. Only the fee wallet can claim the platform's side.`);
console.log(`${sol(fees.total)} SOL waits for ${me} in ${fees.coins.length} coin${fees.coins.length === 1 ? '' : 's'}${fees.coins.some(c => c.pool === null) ? ' (a locked position or more has not been read yet: it is found when its coin is claimed)' : ''}.`);
if (opt.dry) { for (const c of fees.coins) console.log(`  ${c.ticker.padEnd(10)} ${sol(c.total).padStart(14)} SOL  ${c.phase}`); process.exit(0); }
let sign; try { sign = operatorSigner(api, wallet, opt['trust-local-server']); } catch (e) { stop(e.message); }
let total = 0n, done = 0, failed = 0;
for (const c of fees.coins) {
  for (let round = 0; round < 4; round++) { /* at most the curve, the raise and the position, one transaction each */
    let p; try { p = await api.post('/api/claim/prepare', { coin: c.id, owner: me, as: 'platform' }); } catch (e) { if (e.status !== 409) { failed++; console.log(`  ${c.ticker}: ${e.message}`); } break; }
    try { const sent = await api.post('/api/tx/submit', sign(p, '/api/claim/prepare')); total += BigInt(p.amount); done++; console.log(`  ${c.ticker.padEnd(10)} ${sol(p.amount).padStart(14)} SOL  ${p.what.padEnd(6)} ${sent.signature}`); }
    catch (e) { failed++; console.log(`  ${c.ticker}: ${e.message}`); break; }
    if (!p.more) break;
  }
}
console.log(`${done} claim${done === 1 ? '' : 's'}, ${sol(total)} SOL${failed ? `; ${failed} did not go through (see above)` : ''}.`);
process.exit(failed ? 1 : 0);

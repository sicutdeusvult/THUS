#!/usr/bin/env node
// Network-facing THUS CLI. Native `thus` remains the Lean toolchain's local proof checker.
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { checkReceipt, MAX_RECEIPT_FILE_BYTES } from '../server/evidence-receipt.mjs';
const HELP = `THUS CLI — read-only network tools and local certificate digest

Usage: thusctl [--url https://your-thus-host] <command> [arguments]
Set THUS_URL to avoid passing --url (default http://127.0.0.1:8788).
JSON output except help and certificate. No keys or signing required.

  status                        Engine, kernel, proof and indexer status
  guard                         Read-only finalized program and mint observations
  price                         SOL/USD feed and provider cooldowns
  markets [sort] [page] [q]     cap|volume|trades|holders|new; 24 per page
  inspect <id|mint|pool>        Proof / certificate / chain evidence
  verify <id|mint|pool>         Same evidence; nonzero if incomplete or different
  receipt <id|mint|pool>        Download unsigned evidence receipt as JSON
  receipt-check <file> [hash]  Offline receipt integrity (not proof verification)
  trades <id|mint|pool> [page]  Indexed swaps (20 per page; moving offsets)
  holders <id|mint|pool> [page] Holder balances (20 per page)
  candles <id|mint|pool> [step] Market-cap candles in SOL (60,300,900,3600,14400,86400)
  quote <id|mint|pool> <buy|sell> <rawAmount> [slippageBps]
                                Quote only, in raw input units (lamports or token units)
  proofs                        Proof manifest and theorem catalog
  certificate <id|mint|pool>    Print the certificate source; inspect before running Lean
  hash <file.lean> [sha256]     Compute local SHA-256; optional expected digest

Native verification (install the THUS Lean distribution separately):
  thus identity; thus audit Thus; thus check certificate.lean
`;
const key = s => { if (!/^[A-Za-z0-9-]{3,44}$/.test(s || '')) throw new Error('expected a launch id, mint or pool'); return encodeURIComponent(s); };
const int = (s, min, max, name) => { if (!/^\d+$/.test(s || '') || !Number.isSafeInteger(Number(s)) || Number(s) < min || Number(s) > max) throw new Error(`${name} must be ${min}–${max}`); return Number(s); };
function baseOf(raw) { const u = new URL(raw); if (u.username || u.password || u.search || u.hash || !['https:', 'http:'].includes(u.protocol) || (u.protocol === 'http:' && !['127.0.0.1','localhost','[::1]'].includes(u.hostname))) throw new Error('use an HTTPS site URL (HTTP allowed only on localhost), without credentials, query or fragment'); return u.origin; }
export async function runCli(input, { env = process.env, fetchImpl = fetch, write = s => process.stdout.write(s) } = {}) {
  const args = [...input]; let base = env.THUS_URL || 'http://127.0.0.1:8788';
  if (args[0] === '--url') { args.shift(); base = args.shift() || ''; }
  const [cmd = 'help', a, b, c, d, ...extra] = args;
  if (['help','--help','-h'].includes(cmd)) { write(HELP); return 0; }
  const counts = { status:[0,0], guard:[0,0], price:[0,0], markets:[0,3], inspect:[1,1], verify:[1,1], trades:[1,2], holders:[1,2], candles:[1,2], quote:[3,4], proofs:[0,0], certificate:[1,1], receipt:[1,1], 'receipt-check':[1,2], hash:[1,2] };
  if (!Object.hasOwn(counts, cmd)) throw new Error(`unknown command: ${cmd}`);
  if (extra.length || args.length-1 < counts[cmd][0] || args.length-1 > counts[cmd][1]) throw new Error(`invalid arguments for ${cmd}; see thusctl help`);
  const out = value => write(JSON.stringify(value, null, 2) + '\n');
  if (cmd === 'hash') {
    if (b && !/^[a-f0-9]{64}$/i.test(b)) throw new Error('expected a 64-digit SHA-256 digest');
    const sha256 = createHash('sha256').update(await readFile(a)).digest('hex'); const matches = b ? sha256 === b.toLowerCase() : null;
    out({ sha256, matches }); return matches === false ? 1 : 0;
  }
  if (cmd === 'receipt-check') {
    const bytes = await readFile(a);
    if (bytes.length > MAX_RECEIPT_FILE_BYTES) throw new Error('receipt exceeds size limit');
    const result = checkReceipt(JSON.parse(bytes.toString('utf8')), b ? b.toLowerCase() : null);
    out(result); return result.ok ? 0 : 1;
  }
  const origin = baseOf(base);
  async function get(path, { body, text = false } = {}) {
    const r = await fetchImpl(origin + path, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: text ? 'text/plain' : 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(45_000), redirect: 'error' });
    if (!r.ok) throw new Error(`THUS API answered HTTP ${r.status}`);
    if (text) { if (!r.headers.get('content-type')?.startsWith('text/plain')) throw new Error('expected certificate text'); return r.text(); }
    if (!r.headers.get('content-type')?.includes('json')) throw new Error('expected THUS JSON response'); return r.json();
  }
  const coinPath = () => `/api/coins/${key(a)}`;
  let result;
  switch (cmd) {
    case 'status': result = await get('/api/engine/status'); break;
    case 'guard': result = await get('/api/guard'); break;
    case 'price': result = await get('/api/prices/sol'); break;
    case 'proofs': result = await get('/api/proofs'); break;
    case 'receipt': result = await get(`/api/engine/receipt/${key(a)}`); if (!checkReceipt(result).ok) throw new Error('server returned an inconsistent receipt'); break;
    case 'markets': {
      const sort = a || 'cap'; if (!['cap','volume','trades','holders','new'].includes(sort)) throw new Error('invalid market sort');
      const page = b ? int(b,1,100000,'page') : 1; const query = new URLSearchParams({ sort, limit:'24', offset:String((page-1)*24), q:c || '' }); result = await get(`/api/coins?${query}`); break;
    }
    case 'inspect': case 'verify': {
      result = await get(`/api/engine/inspect/${key(a)}`); out(result);
      if (cmd === 'inspect') return 0;
      if (result?.certificate?.state === 'differs-from-record' || result?.chain?.state === 'differs') return 1;
      // A launch-model check is not a certificate proof. Require all three observations for exit 0.
      return result?.proof?.state === 'certificate-reported-checked' && result?.certificate?.state === 'matches-record' && result?.chain?.state === 'matches' ? 0 : 2;
    }
    case 'trades': case 'holders': { const page = b ? int(b,1,100000,'page') : 1; result = await get(`${coinPath()}/${cmd}?limit=20&offset=${(page-1)*20}`); break; }
    case 'candles': { const step = b || '900'; if (!['60','300','900','3600','14400','86400'].includes(step)) throw new Error('invalid candle step'); result = await get(`${coinPath()}/candles?step=${step}&limit=300`); break; }
    case 'quote': { key(a); if (!['buy','sell'].includes(b) || !/^\d{1,19}$/.test(c || '') || BigInt(c) <= 0n || BigInt(c) > 18446744073709551615n) throw new Error('expected buy/sell and positive raw amount of 1–19 digits'); const slippageBps = d === undefined ? 300 : int(d,1,5000,'slippage bps'); result = await get('/api/trade/quote',{body:{coin:a,side:b,amount:c,slippageBps}}); break; }
    case 'certificate': write(await get(`${coinPath()}/certificate.lean`, {text:true})); return 0;
    default: throw new Error('unhandled command');
  }
  out(result); return 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { process.exitCode = await runCli(process.argv.slice(2)); } catch (e) { console.error(`thusctl: ${e instanceof Error ? e.message : 'request failed'}`); process.exitCode = 2; }
}

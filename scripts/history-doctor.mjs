// Read-only live RPC diagnostic. Run on Render: node scripts/history-doctor.mjs THUS
// Never prints endpoint URLs, API keys, raw provider error messages or wallet credentials.
import fs from 'node:fs';
import path from 'node:path';
import { historyFailure } from '../server/chain/tape.mjs';
const selector = String(process.argv[2] || 'THUS');
const dataDir = process.env.THUS_DATA_DIR || '/data';
const urls = [...new Set([process.env.SOLANA_RPC_URL || '', ...(process.env.SOLANA_RPC_URLS || '').split(/[\s,]+/)].map(s => s.trim()).filter(s => /^https?:\/\//i.test(s)))];
if (!urls.length) { console.error('No HTTP(S) SOLANA_RPC_URL configured. Use Helius RPC, not LaserStream gRPC.'); process.exit(1); }
let coin;
try { coin = JSON.parse(fs.readFileSync(path.join(dataDir, 'coins.json'), 'utf8')).coins.find(c => c.chain && [c.id, c.ticker, c.chain.mint].some(v => v === selector)); } catch { console.error('Could not read the launch registry in THUS_DATA_DIR.'); process.exit(1); }
if (!coin) { console.error('Coin not found. Pass its exact ticker, id or mint.'); process.exit(1); }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let id = 0;
async function call(url, method, params) {
  const start = Date.now(); const requestId = ++id;
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }), signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { httpStatus: response.status });
    const body = await response.json();
    if (body?.error) throw Object.assign(new Error('JSON-RPC error'), { code: Number.isInteger(body.error.code) ? body.error.code : null });
    if (body?.id !== requestId || !Object.hasOwn(body, 'result')) throw new Error('invalid history RPC response');
    return { ok: true, elapsedMs: Date.now() - start, value: body.result };
  } catch (e) { return { ok: false, elapsedMs: Date.now() - start, ...historyFailure(method, e) }; }
  finally { await pause(500); }
}
function show(label, result, summary) {
  const { value, ...safe } = result;
  console.log(JSON.stringify({ check: label, ...safe, ...(result.ok ? summary(value) : {}) }));
}
console.log(`Read-only history checks for ${coin.id}. Endpoints: ${urls.length}.`);
for (const [i, url] of urls.entries()) {
  let host; try { host = new URL(url).hostname; } catch { host = 'invalid'; }
  console.log(`Endpoint ${i + 1}: ${host}`);
  const genesis = await call(url, 'getGenesisHash', []); show('genesis', genesis, v => ({ mainnet: v === '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' }));
  for (const [side, address] of [['curve', coin.chain.pool], ['graduated', coin.chain.dammPool]]) {
    if (!address) continue;
    const list = await call(url, 'getSignaturesForAddress', [address, { limit: 10, commitment: 'confirmed' }]);
    show(`${side} signatures`, list, v => ({ count: Array.isArray(v) ? v.length : null }));
    if (!list.ok || !Array.isArray(list.value)) continue;
    const sig = list.value.find(x => x && !x.err && typeof x.signature === 'string')?.signature;
    if (!sig) continue;
    for (const version of [0, 1]) {
      const tx = await call(url, 'getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: version }]);
      show(`${side} transaction maxVersion=${version}`, tx, v => ({ found: Boolean(v), version: v?.version ?? null, metadata: Boolean(v?.meta) }));
    }
  }
}

// The way to Solana: one RPC endpoint or several, tried in order of health.
//
//   SOLANA_RPC_URL=https://…          the endpoint (keep its key out of the repository: it is only ever read from the environment)
//   SOLANA_RPC_URLS=https://…,https://…   more of them, used when the first answers 429, a gateway error, or not at all
//   SOLANA_RPC_TIMEOUT_MS=10000       a call that takes longer moves to the next endpoint
//
// An endpoint that fails rests and the call moves on: briefly after an answer that says "not now" (a 429, a gateway error), longer after
// no answer at all. While every endpoint rests for more than a moment, a call is refused at once instead of waiting: a site whose RPC
// endpoint is down then says so in milliseconds, and one call every few seconds finds out whether it is back. web3.js' own retry loop
// stays off, so this is the only backoff. Nothing here logs a URL: an endpoint is named by its host, since the rest is usually a key.
import { Connection } from '@solana/web3.js';

/** What a node of each cluster answers to getGenesisHash. */
export const GENESIS = { mainnet: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', testnet: '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY' };
export const clusterOfGenesis = hash => Object.entries(GENESIS).find(([, h]) => h === hash)?.[0] || 'unknown';

const hostOf = u => { try { return new URL(u).host; } catch { return 'rpc'; } };
/** `text` with nothing of an endpoint's address in it but its host: the whole address becomes "the endpoint", and what is left of
 *  its key anywhere else (a query, a long step of its path, a password) becomes "(hidden)". For a message that leaves the machine. */
export function withoutEndpoint(text, url) {
  let s = String(text ?? ''); const whole = new Set(); const parts = new Set(); const u0 = String(url || '').trim(); if (u0.length >= 8) whole.add(u0);
  try {
    const u = new URL(u0); whole.add(u.href); if (u.search.length > 4) parts.add(u.search); if (u.search.length > 5) parts.add(u.search.slice(1));
    for (const v of u.searchParams.values()) if (v.length >= 8) parts.add(v);
    for (const step of u.pathname.split('/')) if (step.length >= 12) parts.add(step);
    if (u.password.length >= 4) parts.add(u.password); if (u.username.length >= 8) parts.add(u.username);
  } catch { /* not an address: only the text as it was given is taken out */ }
  const longestFirst = set => [...set].sort((a, b) => b.length - a.length);
  for (const p of longestFirst(whole)) s = s.split(p).join('the endpoint');
  for (const p of longestFirst(parts)) s = s.split(p).join('(hidden)');
  return s;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** The longest a call waits for a resting endpoint to wake, in milliseconds. A longer rest is not waited out: the call is refused. */
const WAIT_AT_MOST = 2000;
/** Whether an error, however it was wrapped on the way up, says that no RPC endpoint could be used. */
export const rpcDown = e => /the RPC node \S+ (could not be reached|did not answer|is not answering|answered \d+|refused the key)|no RPC node answered/.test(String(e?.message || e || ''));

/** The endpoints the environment names, in order, each once. */
export function rpcUrls(env = process.env) {
  const all = [String(env.SOLANA_RPC_URL || ''), ...String(env.SOLANA_RPC_URLS || '').split(/[\s,]+/)].map(s => s.trim()).filter(s => /^https?:\/\/[^\s]+$/i.test(s));
  return [...new Set(all)];
}

/** A web3.js Connection over the endpoints, with failover. `fetchImpl` is the network (tests hand in their own). */
export function makeRpc({ urls, timeoutMs = 10_000, fetchImpl = fetch, sendOnce = false } = {}) {
  if (!urls?.length) throw new Error('SOLANA_RPC_URL is not set');
  const eps = urls.map(url => ({ url, host: hostOf(url), coolUntil: 0, fails: 0, calls: 0, errors: 0, limited: 0 }));
  /* how long an endpoint rests grows with each failure in a row, up to `most` */
  const cool = (e, most, step = 1500) => { e.fails++; e.coolUntil = Date.now() + Math.min(most, step * e.fails); };
  /* the first endpoint that is not resting; when all rest, the one that wakes soonest */
  const pick = now => eps.find(e => e.coolUntil <= now) || [...eps].sort((a, b) => a.coolUntil - b.coolUntil)[0];
  async function rpcFetch(_url, init) {
    let method = ''; try { method = JSON.parse(String(init?.body || '')).method || ''; } catch { /* batch or unknown request */ }
    const historyRead = ['getTransaction', 'getSignaturesForAddress', 'getProgramAccounts', 'getTokenLargestAccounts'].includes(method);
    const triedForMethod = new Set(); let methodResponse;
    // A Farm submission has its own signed receipt reconciliation. Keep normal
    // failover for reads and for clients that did not opt into single delivery.
    const once = sendOnce && method === 'sendTransaction';
    let last; const tries = once ? 1 : Math.max(3, eps.length * 2);
    for (let attempt = 0; attempt < tries; attempt++) {
      const choices = historyRead ? eps.filter(e => !triedForMethod.has(e)) : eps;
      if (!choices.length) break;
      const e = historyRead ? (choices.find(e => e.coolUntil <= Date.now()) || [...choices].sort((a,b) => a.coolUntil - b.coolUntil)[0]) : pick(Date.now()); const rest = e.coolUntil - Date.now();
      /* all of them rest: a short rest is waited out, a long one is not */
      if (rest > 0) { if (rest > WAIT_AT_MOST) { last ||= new Error(`the RPC node ${e.host} is not answering`); break; } await sleep(rest); }
      const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const res = await fetchImpl(e.url, { ...init, ...(once ? { redirect:'error' } : {}), signal: ac.signal }); e.calls++;
        if ([429, 500, 502, 503, 504].includes(res.status)) { e.limited++; cool(e, 15_000); last = new Error(`the RPC node ${e.host} answered ${res.status}`); continue; }
        if (historyRead && res.status === 403) { e.errors++; if (eps.length === 1) return res; triedForMethod.add(e); methodResponse = res; continue; }
        if (res.status === 401 || res.status === 403) { e.errors++; cool(e, 60_000); last = new Error(`the RPC node ${e.host} refused the key (${res.status})`); continue; }
        // Some Solana providers refuse history/indexed methods in JSON-RPC errors despite HTTP 200.
        // Try another configured provider for these read-only methods, without cooling healthy quote/send endpoints.
        if (historyRead && res.ok && eps.length > 1) {
          let body; try { body = await res.clone().json(); } catch { /* let web3 report malformed data */ }
          if (body?.error || (method === 'getTransaction' && body?.result === null)) {
            e.errors++; triedForMethod.add(e); methodResponse = res; continue;
          }
        }
        e.fails = 0; return res;
      } catch (err) {
        e.errors++; const silent = err?.name === 'AbortError'; /* it took the whole timeout and said nothing: it rests longer than one that refused at once */
        cool(e, silent ? 30_000 : 15_000, silent ? 5000 : 1500); last = new Error(silent ? `the RPC node ${e.host} did not answer in ${timeoutMs} ms` : `the RPC node ${e.host} could not be reached`);
      } finally { clearTimeout(timer); }
    }
    if (methodResponse) return methodResponse;
    throw Object.assign(last || new Error('no RPC node answered'), { statusCode: 503 });
  }
  // The tape needs JSON-parsed data, not a deserialized transaction object. Bypass the old SDK's response schema for archival reads only.
  let requestId = 0;
  async function rawRead(method, params) {
    if (!['getSignaturesForAddress', 'getTransaction'].includes(method)) throw new Error('unsupported history method');
    const id = ++requestId;
    const res = await rpcFetch(eps[0].url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    if (!res.ok) throw Object.assign(new Error(`history HTTP ${res.status}`), { httpStatus: res.status });
    const body = await res.json();
    if (body?.error) throw Object.assign(new Error('history JSON-RPC error'), { code: Number.isInteger(body.error.code) ? body.error.code : null });
    if (!body || body.id !== id || !Object.hasOwn(body, 'result')) throw new Error('invalid history RPC response');
    return body.result;
  }
  const history = {
    async getSignaturesForAddress(pk, opts, commitment = 'confirmed') {
      const rows = await rawRead('getSignaturesForAddress', [String(pk), { ...opts, commitment }]);
      if (!Array.isArray(rows) || rows.some(r => !r || typeof r.signature !== 'string' || !Number.isSafeInteger(r.slot))) throw new Error('invalid history RPC response');
      return rows;
    },
    async getParsedTransaction(signature, opts = {}) {
      const tx = await rawRead('getTransaction', [signature, { ...opts, encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
      if (tx === null) return null;
      if (!tx || !Number.isSafeInteger(tx.slot) || !Array.isArray(tx.transaction?.message?.accountKeys) || !Array.isArray(tx.transaction?.signatures) || tx.transaction.signatures[0] !== signature) throw new Error('invalid history RPC response');
      // A missing execution record cannot be decoded into a verified swap.
      return tx.meta ? tx : null;
    }
  };
  const connection = new Connection(eps[0].url, { commitment: 'confirmed', fetch: rpcFetch, disableRetryOnRateLimit: true });
  return { connection, history, hosts: eps.map(e => e.host), stats: () => eps.map(e => ({ host: e.host, calls: e.calls, errors: e.errors, limited: e.limited, resting: e.coolUntil > Date.now() })) };
}

/** Which cluster a connection is on, by its genesis hash. */
export async function clusterOf(connection) { return clusterOfGenesis(await connection.getGenesisHash()); }

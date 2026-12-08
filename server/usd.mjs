// USD is a display-only estimate. No launch, quote, trade or proof depends on this feed.
import fs from 'node:fs';
import path from 'node:path';
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const JUP = `https://api.jup.ag/price/v3?ids=${SOL_MINT}`;
const COINBASE = 'https://api.exchange.coinbase.com/products/SOL-USD/ticker';
const KRAKEN = 'https://api.kraken.com/0/public/Ticker?pair=SOLUSD';
const validPrice = p => typeof p === 'number' && Number.isFinite(p) && p > 0.01 && p < 1_000_000;
const off = v => /^(0|false|off|no)$/i.test(String(v ?? '').trim());
export const USD_MAX_AGE = 600_000;
export function openUsd({ env = process.env, fetchImpl = fetch, log = console.log, now = Date.now, everyMs = 60_000, dataDir = null } = {}) {
  const enabled = !off(env.THUS_USD); const custom = String(env.THUS_USD_URL || '').trim();
  const providers = [];
  const add = (url, kind) => { try { const u = new URL(url); if (u.protocol !== 'https:' || u.username || u.password) return; if (providers.some(p => p.url === u.href)) return;
    providers.push({ url: u.href, host: u.host, kind, failures: 0, retryAt: 0, lastError: null, lastSuccess: null, attempted: false }); } catch { /* invalid configuration, never request it */ } };
  // Old Lite URLs have been retired: migrate the known Jupiter price endpoint, not arbitrary URLs.
  let primary = custom || JUP;
  try { const old = new URL(primary); if (old.protocol === 'https:' && old.host === 'lite-api.jup.ag' && /^\/price\/v[23]\/?$/.test(old.pathname)) primary = JUP; } catch { /* handled by add */ }
  add(primary, 'jupiter');
  if (!off(env.THUS_USD_FALLBACK)) { add(COINBASE, 'coinbase'); add(KRAKEN, 'kraken'); }
  const apiKey = String(env.THUS_JUPITER_API_KEY || '').trim();
  const file = dataDir ? path.join(dataDir, 'sol-usd-v1.json') : null;
  let last = null, asking = null, tried = -Infinity, noted = -Infinity;
  const fresh = () => last && now() >= Date.parse(last.at) && now() - Date.parse(last.at) < USD_MAX_AGE ? last : null;
  if (file && enabled) { try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); if (validPrice(saved.sol) && providers.some(p => p.host === saved.source) && Number.isFinite(Date.parse(saved.at))) { last = { sol: saved.sol, at: saved.at, source: saved.source }; last = fresh(); } } catch { /* cache is optional */ } }
  const persist = () => { if (!file) return; const tmp = `${file}.${process.pid}.tmp`; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(last), { mode: 0o600 }); fs.renameSync(tmp, file); } catch { try { fs.unlinkSync(tmp); } catch { /* optional cache */ } } };
  const retryDelay = (r, p) => {
    const h = r?.headers?.get('retry-after'); const secs = h !== null && h !== undefined && h !== '' ? Number(h) : NaN;
    const after = Number.isFinite(secs) ? secs * 1000 : h ? Date.parse(h) - now() : 0;
    const reset = Number(r?.headers?.get('x-ratelimit-reset') || 0) * 1000 - now();
    const base = r?.status === 429 ? 60_000 : 20_000;
    const backoff = Math.min(900_000, base * 2 ** Math.min(6, p.failures - 1));
    return Math.max(backoff, Number.isFinite(after) ? after : 0, Number.isFinite(reset) ? reset : 0);
  };
  const parse = (j, kind) => {
    if (kind === 'coinbase') { const t = Date.parse(j?.time); if (!Number.isFinite(t) || now() - t >= USD_MAX_AGE || t > now() + 60_000) return NaN; return Number(j.price); }
    if (kind === 'kraken') { if (!Array.isArray(j?.error) || j.error.length) return NaN; const keys = Object.keys(j?.result || {}); if (keys.length !== 1 || !['SOLUSD', 'SOLZUSD', 'XSOLZUSD'].includes(keys[0])) return NaN; return Number(j.result[keys[0]]?.c?.[0]); }
    return Number(j?.[SOL_MINT]?.usdPrice ?? j?.data?.[SOL_MINT]?.price ?? NaN);
  };
  const ask = () => {
    if (!enabled || !providers.length) return Promise.resolve(null);
    if (asking) return asking;
    if ((fresh() && now() - Date.parse(last.at) < everyMs) || now() - tried < 20_000) return Promise.resolve(fresh());
    if (!providers.some(p => p.retryAt <= now())) return Promise.resolve(fresh());
    tried = now();
    asking = (async () => {
      for (const p of providers) {
        if (p.retryAt > now()) continue;
        let response; let reason = 'network failure or timeout'; p.attempted = true;
        try {
          const headers = { accept: 'application/json' };
          if (apiKey && new URL(p.url).origin === 'https://api.jup.ag') headers['x-api-key'] = apiKey;
          response = await fetchImpl(p.url, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
          if (!response.ok) { reason = `HTTP ${response.status}`; throw new Error(reason); }
          reason = 'invalid or expired price'; const price = parse(await response.json(), p.kind);
          if (!validPrice(price)) throw new Error(reason);
          // Coinbase gives exchange trade time; other providers give a reading time, not an asserted trade timestamp.
          last = { sol: price, at: new Date(now()).toISOString(), source: p.host };
          p.failures = 0; p.retryAt = 0; p.lastError = null; p.lastSuccess = last.at; persist();
          return last;
        } catch { p.failures++; p.lastError = reason; p.retryAt = now() + Math.min(86_400_000, retryDelay(response, p)); }
      }
      if (now() - noted >= 900_000) { noted = now(); log(`[thus] SOL/USD providers unavailable; ${fresh() ? 'using a recent cached estimate' : 'showing SOL alone'} (${providers.map(p => `${p.host}: ${p.lastError || 'cooldown'}`).join('; ')})`); }
      return fresh();
    })().finally(() => { asking = null; });
    return asking;
  };
  function view() { if (!enabled || !providers.length) return null; if (!fresh() || now() - Date.parse(last.at) >= everyMs) void ask(); return fresh(); }
  function status() { const price = view(); return { enabled: enabled && providers.length > 0, state: !enabled || !providers.length ? 'off' : price ? (now() - Date.parse(price.at) >= everyMs ? 'cached' : 'available') : asking ? 'refreshing' : 'unavailable', price, maxAgeSeconds: USD_MAX_AGE / 1000, providers: providers.map(p => ({ host: p.host, failures: p.failures, lastError: p.lastError, lastSuccess: p.lastSuccess, retryAt: p.retryAt ? new Date(p.retryAt).toISOString() : null })) }; }
  return { enabled: enabled && providers.length > 0, source: providers[0]?.host || '', view, ask, status };
}

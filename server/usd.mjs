// USD is a display-only estimate. No launch, quote, trade or proof depends on this feed.
import fs from 'node:fs';
import path from 'node:path';
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const URLS = Object.freeze({
  coinbase: 'https://api.exchange.coinbase.com/products/SOL-USD/ticker',
  kraken: 'https://api.kraken.com/0/public/Ticker?pair=SOLUSD',
  bitstamp: 'https://www.bitstamp.net/api/v2/ticker/solusd/',
  jupiter: `https://api.jup.ag/price/v3?ids=${SOL_MINT}`,
});
const DEFAULT_ORDER = ['coinbase', 'kraken', 'bitstamp', 'jupiter'];
const validPrice = p => typeof p === 'number' && Number.isFinite(p) && p > 0.01 && p < 1_000_000;
const numeric = p => typeof p === 'number' ? p : typeof p === 'string' && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(p.trim()) ? Number(p) : NaN;
const off = v => /^(0|false|off|no)$/i.test(String(v ?? '').trim());
export const USD_MAX_AGE = 600_000;
export const USD_REVISION = '0.6.1';
export function openUsd({ env = process.env, fetchImpl = fetch, log = console.log, now = Date.now, everyMs = 60_000, dataDir = null } = {}) {
  const enabled = !off(env.THUS_USD), fallback = !off(env.THUS_USD_FALLBACK);
  const custom = String(env.THUS_USD_URL || '').trim();
  const providers = [];
  const add = (url, kind) => { try { const u = new URL(url); if (u.protocol !== 'https:' || u.username || u.password) return; if (providers.some(p => p.url === u.href)) return;
    providers.push({ url: u.href, host: u.host, kind, failures: 0, retryAt: 0, lastError: null, lastSuccess: null, attempted: false }); } catch { /* invalid configuration, never request it */ } };
  const requested = String(env.THUS_USD_PROVIDER_ORDER || '').trim().toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
  const badOrder = requested.some(p=>!Object.hasOwn(URLS,p));
  // Without an explicit legacy/custom override, avoid using Jupiter for a public SOL/USD estimate unless exchanges fail.
  const order = requested.length && !badOrder ? [...new Set(requested)] : DEFAULT_ORDER;
  if (custom) {
    let primary = custom;
    try { const old = new URL(primary); if (old.protocol === 'https:' && old.host === 'lite-api.jup.ag' && /^\/price\/v[23]\/?$/.test(old.pathname)) primary = URLS.jupiter; } catch { /* handled by add */ }
    add(primary, 'jupiter');
  }
  for (const kind of order) { if (!fallback && providers.length) break; add(URLS[kind], kind); }
  const apiKey = String(env.THUS_JUPITER_API_KEY || '').trim();
  const file = dataDir ? path.join(dataDir, 'sol-usd-v2.json') : null;
  let last = null, asking = null, tried = -Infinity, noted = -Infinity, active = null;
  const fresh = () => last && now() >= Date.parse(last.at) && now() - Date.parse(last.at) < USD_MAX_AGE ? last : null;
  if (file && enabled) { try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); if (validPrice(saved.sol) && providers.some(p => p.host === saved.source) && Number.isFinite(Date.parse(saved.at)) && Number.isFinite(Date.parse(saved.observedAt)) && Date.parse(saved.observedAt) <= now()) { last = { sol: saved.sol, at: saved.at, source: saved.source, observedAt: saved.observedAt }; last = fresh(); } } catch { /* cache is optional */ } }
  const persist = () => { if (!file) return; const tmp = `${file}.${process.pid}.tmp`; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(last), { mode: 0o600 }); fs.renameSync(tmp, file); } catch { try { fs.unlinkSync(tmp); } catch { /* optional cache */ } } };
  const retryDelay = (r, p) => {
    const h = r?.headers?.get('retry-after'); const secs = h !== null && h !== undefined && h !== '' ? Number(h) : NaN;
    const after = Number.isFinite(secs) ? secs * 1000 : h ? Date.parse(h) - now() : 0;
    const reset = Number(r?.headers?.get('x-ratelimit-reset') || 0) * 1000 - now();
    const base = r?.status === 429 ? 60_000 : [401,403].includes(r?.status) ? 300_000 : 20_000;
    const backoff = Math.min(900_000, base * 2 ** Math.min(6, p.failures - 1));
    return Math.max(backoff, Number.isFinite(after) ? after : 0, Number.isFinite(reset) ? reset : 0);
  };
  const parse = (j, kind) => {
    let sol, at = now();
    if (kind === 'coinbase') { sol = numeric(j?.price); at = Date.parse(j?.time); }
    else if (kind === 'bitstamp') { sol = numeric(j?.last); at = numeric(j?.timestamp) * 1000; if (j?.pair && j.pair !== 'SOL/USD' || j?.market_type && j.market_type !== 'SPOT') return null; }
    else if (kind === 'kraken') { if (!Array.isArray(j?.error) || j.error.length) return null; const keys = Object.keys(j?.result || {}); if (keys.length !== 1 || !['SOLUSD', 'SOLZUSD', 'XSOLZUSD'].includes(keys[0])) return null; sol = numeric(j.result[keys[0]]?.c?.[0]); }
    else { sol = numeric(j?.[SOL_MINT]?.usdPrice ?? j?.data?.[SOL_MINT]?.price); }
    if (!validPrice(sol) || !Number.isFinite(at) || now() - at >= USD_MAX_AGE || at > now() + 60_000) return null;
    // Never extend a dated quote's lifetime just by fetching the same old trade again.
    return { sol, at: new Date(Math.min(at, now())).toISOString() };
  };
  const ask = () => {
    if (!enabled || !providers.length) return Promise.resolve(null);
    if (asking) return asking;
    if ((fresh() && now() - Date.parse(last.observedAt) < everyMs) || now() - tried < 20_000) return Promise.resolve(fresh());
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
          if (!price) throw new Error(reason);
          last = { ...price, source: p.host, observedAt: new Date(now()).toISOString() };
          p.failures = 0; p.retryAt = 0; p.lastError = null; p.lastSuccess = last.observedAt; persist();
          if (active !== p.host) { active = p.host; log(`[thus] SOL/USD active: ${p.host}`); }
          return last;
        } catch { p.failures++; p.lastError = reason; p.retryAt = now() + Math.min(86_400_000, retryDelay(response, p)); }
      }
      active = null;
      if (now() - noted >= 900_000) { noted = now(); log(`[thus] SOL/USD providers unavailable; ${fresh() ? 'using a recent cached estimate' : 'showing SOL alone'} (${providers.map(p => `${p.host}: ${p.lastError || 'cooldown'}`).join('; ')})`); }
      return fresh();
    })().finally(() => { asking = null; });
    return asking;
  };
  function view() { if (!enabled || !providers.length) return null; if (!fresh() || now() - Date.parse(last.observedAt) >= everyMs) void ask(); return fresh(); }
  function status() { const price = view(); return { revision: USD_REVISION, enabled: enabled && providers.length > 0, fallback, configurationWarning: badOrder ? 'Unknown provider name; using default order' : null, state: !enabled || !providers.length ? 'off' : price ? (now() - Date.parse(price.observedAt) >= everyMs ? 'cached' : 'available') : asking ? 'refreshing' : 'unavailable', price, maxAgeSeconds: USD_MAX_AGE / 1000, providers: providers.map(p => ({ kind:p.kind, host: p.host, failures: p.failures, lastError: p.lastError, lastSuccess: p.lastSuccess, retryAt: p.retryAt ? new Date(p.retryAt).toISOString() : null })) }; }
  return { enabled: enabled && providers.length > 0, source: providers.map(p=>p.host).join(' → '), view, ask, status };
}

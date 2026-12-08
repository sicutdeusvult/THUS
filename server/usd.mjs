// The price of SOL in dollars, for the "about $" a page shows beside an amount of SOL.
//
// Everything THUS counts is counted in lamports, read from the chain. Dollars are a reading aid: an amount of SOL times one price, heard
// from one source, at most once a minute and only while somebody is looking. The page says where the price is from. When the source
// does not answer, the pages show SOL alone: a price older than ten minutes is not shown as today's.
const SOL_MINT = 'So11111111111111111111111111111111111111112';

export function openUsd({ env = process.env, fetchImpl = fetch, log = console.log, now = Date.now, everyMs = 60_000 } = {}) {
  const enabled = !/^(0|false|off|no)$/i.test(String(env.THUS_USD ?? '1').trim());
  const url = String(env.THUS_USD_URL || `https://lite-api.jup.ag/price/v3?ids=${SOL_MINT}`).trim();
  let host = ''; try { host = new URL(url).host; } catch { host = ''; }
  let last = null; let asking = null; let tried = 0; let noted = 0;
  /** Ask the source once. The answer is Jupiter's price API: { <mint>: { usdPrice } } (an older shape: { data: { <mint>: { price } } }). */
  const ask = () => (asking ||= (async () => {
    tried = now();
    try {
      const r = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) }); if (!r.ok) throw new Error(`the price source answered ${r.status}`);
      const j = await r.json(); const p = Number(j?.[SOL_MINT]?.usdPrice ?? j?.data?.[SOL_MINT]?.price ?? 0); if (!(p > 0.01 && p < 1_000_000)) throw new Error('the price source gave no price');
      last = { sol: p, at: new Date(now()).toISOString(), source: host };
    } catch (e) { if (now() - noted > 900_000) { noted = now(); log(`[thus] the price of SOL in dollars could not be read, so pages show SOL alone: ${String(e?.message || e).slice(0, 120)}`); } }
    return last;
  })().finally(() => { asking = null; }));
  /** The last price heard, or null. Never waited for: when it is a minute old it is asked for again behind the answer. */
  function view() {
    if (!enabled || !host) return null; const age = last ? now() - Date.parse(last.at) : Infinity;
    if (age > everyMs && now() - tried > 20_000) ask().catch(() => undefined);
    return last && age < 600_000 ? last : null;
  }
  return { enabled: enabled && Boolean(host), source: host, view, ask };
}

// The pool program's own check of a coin's supply, in BigInt, so that a pool config is fitted to it BEFORE anyone is asked to sign.
//
// When a config is created, Meteora's Dynamic Bonding Curve program works out again, from the graduation threshold, the opening price
// and the curve, how much of the coin the curve sells before graduation (and that amount with a 25% buffer, capped by what the curve can
// ever sell), and how much the graduated pool needs. It then asks
//
//   sold + graduated pool            <= the supply after graduation
//   the supply after graduation      <= the supply before it
//   sold with buffer + graduated pool <= the supply before graduation
//
// and refuses the config (error 6020, InvalidTokenSupply) otherwise. Meteora's SDK sizes a curve so that its own version of that sum is
// EXACTLY the supply, and its version differs from the program's in one rounding: the program rounds UP what the graduated pool receives
// of a raise after the platform's part (threshold × (100 − raise fee) / 100) where the SDK rounds down. With a raise fee on, a threshold
// that is not a multiple of 100 is therefore a few raw units over the supply on chain. `fitCurveToProgram` raises the threshold by the
// fewest lamports that make the program's own sum fit: a higher graduation price needs a hair less of the coin in the graduated pool.
// Without a raise fee the SDK's own numbers pass as they are, which is what every default THUS launch uses.
//
// Each function mirrors the Rust of the same name in the program (curve.rs, state/config.rs, migration_handler/concentrated_liquidity.rs),
// rounding included. Pure: no network. This is arithmetic about Meteora's program, not one of THUS's theorems: tests/chain-engine.test.mjs
// holds it to the program itself.
export const MIN_SQRT_PRICE = 4295048016n;
export const MAX_SQRT_PRICE = 79226673521066979257578248091n;
const Q128 = 1n << 128n; const SWAP_BUFFER_PERCENTAGE = 25n;
const big = v => (typeof v === 'bigint' ? v : BigInt(typeof v === 'object' && v !== null && typeof v.toString === 'function' ? v.toString(10) : String(v)));
const divCeil = (a, b) => { const q = a / b; return q * b === a ? q : q + 1n; };

/** Δbase = L (√P_upper − √P_lower) / (√P_upper √P_lower) */
export function deltaAmountBase(lower, upper, liquidity, roundUp) { const num = liquidity * (upper - lower); const den = lower * upper; return roundUp ? divCeil(num, den) : num / den; }
/** Δquote = L (√P_upper − √P_lower) */
export function deltaAmountQuote(lower, upper, liquidity, roundUp) { const prod = liquidity * (upper - lower); return roundUp ? divCeil(prod, Q128) : prod >> 128n; }
/** √P' = √P + Δquote / L (quote in, rounded down) */
export const nextSqrtPriceFromQuoteIn = (sqrtPrice, liquidity, amount) => sqrtPrice + ((amount << 128n) / liquidity);

/** get_migration_threshold_price: the √price at which the curve has raised `threshold`. */
export function migrationThresholdPrice(threshold, sqrtStart, curve) {
  let next = sqrtStart; const total = deltaAmountQuote(next, curve[0].sqrtPrice, curve[0].liquidity, true);
  if (total > threshold) return nextSqrtPriceFromQuoteIn(next, curve[0].liquidity, threshold);
  let left = threshold - total; next = curve[0].sqrtPrice;
  for (let i = 1; i < curve.length; i++) { const max = deltaAmountQuote(next, curve[i].sqrtPrice, curve[i].liquidity, true); if (max > left) { next = nextSqrtPriceFromQuoteIn(next, curve[i].liquidity, left); left = 0n; break; } left -= max; next = curve[i].sqrtPrice; }
  if (left !== 0n) throw new Error('the curve cannot raise the graduation threshold');
  return next;
}
/** get_base_token_for_swap: what the curve sells from its opening price up to the graduation price, each segment rounded up. */
export function baseTokenForSwap(sqrtStart, sqrtMigration, curve) {
  let total = 0n;
  for (let i = 0; i < curve.length; i++) { const lower = i === 0 ? sqrtStart : curve[i - 1].sqrtPrice; if (curve[i].sqrtPrice > sqrtMigration) { total += deltaAmountBase(lower, sqrtMigration, curve[i].liquidity, true); break; } total += deltaAmountBase(lower, curve[i].sqrtPrice, curve[i].liquidity, true); }
  return total;
}
/** get_migration_quote_amount: what the graduated pool receives of a raise once the platform's part is off, rounded UP. This is
 *  Thus.Graduation.poolPart: the same division, with the same rounding. */
export const migrationQuoteAmount = (threshold, feePct) => divCeil(threshold * BigInt(100 - Number(feePct || 0)), 100n);
/** The graduated pool's side: L = Δquote << 128 / (√P_grad − √P_min), then base = L (√P_max − √P_grad) / (√P_max √P_grad), rounded up. */
export function migrationBaseAmount(quoteAmount, sqrtMigration) { const liquidity = (quoteAmount << 128n) / (sqrtMigration - MIN_SQRT_PRICE); return deltaAmountBase(sqrtMigration, MAX_SQRT_PRICE, liquidity, true); }
export function swapAmountWithBuffer(swapBase, sqrtStart, curve) { const buffered = swapBase * SWAP_BUFFER_PERCENTAGE / 100n + swapBase; const max = baseTokenForSwap(sqrtStart, MAX_SQRT_PRICE, curve); return buffered < max ? buffered : max; }
const normCurve = curve => (curve || []).map(p => ({ sqrtPrice: big(p.sqrtPrice), liquidity: big(p.liquidity) })).filter(p => p.liquidity > 0n);

/** The program's verdict on a config's supply, from the SDK's config parameters. `excess` is how many raw units the program's sum is over
 *  the supply (0 when it fits). */
export function programSupplyCheck(cfg) {
  const threshold = big(cfg.migrationQuoteThreshold), sqrtStart = big(cfg.sqrtStartPrice), curve = normCurve(cfg.curve); const feePct = Number(cfg.migrationFee?.feePercentage || 0);
  const pre = big(cfg.tokenSupply?.preMigrationTokenSupply ?? 0), post = big(cfg.tokenSupply?.postMigrationTokenSupply ?? 0);
  const sqrtMigration = migrationThresholdPrice(threshold, sqrtStart, curve); if (sqrtMigration >= MAX_SQRT_PRICE) throw new Error('the graduation price is at the top of the curve');
  const swapBase = baseTokenForSwap(sqrtStart, sqrtMigration, curve); const quoteAmount = migrationQuoteAmount(threshold, feePct); const migBase = migrationBaseAmount(quoteAmount, sqrtMigration);
  const buffer = swapAmountWithBuffer(swapBase, sqrtStart, curve); const withBuffer = buffer + migBase, noBuffer = swapBase + migBase;
  const ok = pre > 0n && noBuffer <= post && post <= pre && withBuffer <= pre;
  const excess = [withBuffer - pre, noBuffer - post].reduce((a, b) => (b > a ? b : a), 0n);
  return { ok, excess, threshold, sqrtMigration, swapBase, buffer, migrationQuote: quoteAmount, migrationBase: migBase, withBuffer, noBuffer, pre, post };
}

/** Raise the graduation threshold by the fewest lamports that make the program's sum fit the supply. Answers { params, check, moved }:
 *  `params` is a copy of the SDK's parameters with the fitted threshold (the same BN class as the input), `moved` how many lamports it went
 *  up (0 when the SDK's own numbers already pass). Throws when nothing within `maxSteps` fits. */
export function fitCurveToProgram(cfg, { maxSteps = 1000 } = {}) {
  const first = programSupplyCheck(cfg); if (first.ok) return { params: cfg, check: first, moved: 0n };
  for (let d = 1n; d <= BigInt(maxSteps); d++) {
    const threshold = first.threshold + d; const check = programSupplyCheck({ ...cfg, migrationQuoteThreshold: threshold }); if (!check.ok) continue;
    const BNc = cfg.migrationQuoteThreshold?.constructor; const fitted = typeof cfg.migrationQuoteThreshold === 'bigint' ? threshold : new BNc(threshold.toString(10));
    return { params: { ...cfg, migrationQuoteThreshold: fitted }, check, moved: d };
  }
  throw new Error(`the curve does not fit the pool program's supply check (${first.excess} raw units over the supply, and nothing within ${maxSteps} lamports of the threshold fits)`);
}

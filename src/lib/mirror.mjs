// The mirror: the launch arithmetic of lean/Thus, written again in JavaScript.
//
// It is NOT the check. The check is the kernel program compiled from the Lean files (lean/Main.lean). The mirror exists for two reasons:
// the page can show a launch's numbers while the form is being typed, and a machine without the kernel binary (a Windows laptop before
// `npm run lean:build`) can still run the site. Whatever it answers is labelled as the mirror's, and tests/kernel.test.mjs holds it to the
// kernel on every menu choice, so the two cannot drift apart unnoticed.
//
// Everything is BigInt inside and a plain number outside: no value here passes 2^53.

const big = v => BigInt(v);
const num = v => Number(v);

/** f(0) + … + f(n-1). */
const sumTo = (f, n) => { let t = 0n; for (let i = 0; i < n; i++) t += f(i); return t; };

/** Thus.lastTakesRest: every entry but the last gets ⌊t·s(i)/d⌋ and the last takes what is left of t. Division by zero is zero, as in Lean. */
export function lastTakesRest(t, d, s, n) {
  const floor = i => (d === 0n ? 0n : t * s(i) / d);
  return i => { if (i + 1 !== n) return floor(i); const front = sumTo(floor, i); return t > front ? t - front : 0n; };
}

/** Thus.Shares.normalized: the shares, in basis points, a list of weights comes to. */
export function normalized(weights) {
  const w = weights.map(big); const n = w.length; const total = sumTo(i => w[i], n);
  const f = lastTakesRest(10000n, total, i => w[i], n); return w.map((_, i) => num(f(i)));
}

/** Thus.Shares.payout: what each wallet is paid out of `amount`, by shares in basis points. */
export function payout(amount, shares) {
  const b = shares.map(big); const f = lastTakesRest(big(amount), 10000n, i => b[i], b.length); return b.map((_, i) => num(f(i)));
}

/** Thus.Fee.ofNumerator: the fee on `amount` when the schedule holds `numerator` (a basis point is 100000), rounded up. */
export const feeOfNumerator = (amount, numerator) => num((big(amount) * big(numerator) + 999999999n) / 1000000000n);

const ONE64 = 1n << 64n;
/** Thus.Schedule.powQ64: a fixed-point power by squaring, every product cut back to 64 fractional bits. The loop of Meteora's program. */
function powQ64(base, exp) {
  let squared = base, result = ONE64, remaining = big(exp);
  for (let fuel = 0; fuel < 64 && remaining !== 0n; fuel++) { if (remaining % 2n === 1n) result = result * squared / ONE64; squared = squared * squared / ONE64; remaining /= 2n; }
  return result;
}
/** Thus.Schedule.feeAt: the fee numerator of a schedule in period `p`, to the unit what the pool charges. */
export function scheduleAt({ linear, cliff, periods, reduction }, p) {
  const k = Math.min(p, periods);
  if (linear) { const off = big(reduction) * big(k); return num(big(cliff) > off ? big(cliff) - off : 0n); }
  if (k === 0) return num(big(cliff));
  const cut = big(reduction) * ONE64 / 10000n; return num(big(cliff) * powQ64(ONE64 > cut ? ONE64 - cut : 0n, k) / ONE64);
}
/** The period a schedule is in: how many whole periods have passed since the pool was activated (a slot or a second, by its clock). */
export const periodAt = (plan, activation, now) => (now > activation && plan.frequency > 0 ? Math.floor((now - activation) / plan.frequency) : 0);

/** Thus.Graduation.poolPart and raiseFee: what goes into the pool of a raise, and what the platform takes of it. */
export const poolPart = (raised, pct) => num((big(raised) * big(Math.max(0, 100 - pct)) + 99n) / 100n);
export const raiseFee = (raised, pct) => Math.max(0, raised - poolPart(raised, pct));

const isCount = v => Number.isInteger(v) && v >= 0 && v < 1e15;
const utf8 = new TextEncoder();
/** The kernel's rule for a name: 1 to 32 characters that fit in 32 bytes, none a control character, a quote or a slash. */
export const nameOk = s => { const c = [...String(s)]; return c.length >= 1 && c.length <= 32 && utf8.encode(String(s)).length <= 32 && c.every(ch => { const p = ch.codePointAt(0); return p >= 32 && p !== 127 && ch !== '"' && ch !== '\\' && ch !== '/'; }); };
/** And for a ticker: 2 to 10 capital letters and digits. */
export const tickerOk = s => /^[A-Z0-9]{2,10}$/.test(String(s));

const leanString = s => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The certificate of a launch, character for character what the kernel program writes. `chain` adds the theorems of the pool. */
export function certificate(l, chain = false) {
  return `import Thus\nopen Thus\n\n/-- ${l.name} (${l.ticker}), as stated. -/\ndef launch : Launch :=\n`
    + `  { name := ${leanString(l.name)},\n    ticker := ${leanString(l.ticker)},\n    tax := ${l.tax},\n    shield := ${l.shield},\n    guard := ${l.guard},\n`
    + `    shares := [${l.shares.join(', ')}],\n    creatorSide := ${l.creatorSide},\n    openCap := ${l.openCap},\n    gradCap := ${l.gradCap},\n    raiseFee := ${l.raiseFee} }\n\n`
    + '/-- Stated: the definition meets everything the modules\' theorems ask. -/\ntheorem stated : launch.Valid := by decide\n\n'
    + '/-- Proven, thus: every promise holds for this launch. -/\ntheorem proven : Promises launch := thus launch stated\n\n'
    + (chain
      ? '/-- Fit for the chain as it is: one wallet paid, no Guard, a creator\'s side in whole percent. -/\ntheorem onchain : launch.OnChain := by decide\n\n'
        + '/-- Thus the pool it is written into is what was stated. -/\ntheorem proven_onchain : ChainPromises launch := thus_onchain launch stated onchain\n\n'
        + '#print axioms proven\n#print axioms proven_onchain\n'
      : '#print axioms proven\n');
}

/** Thus.plan: what goes on chain for a launch. `menu` is what `thus-kernel menu` prints (lean/menu.json). */
export function plan(l, menu) {
  const shares = normalized(l.shares); const guardCap = num(big(menu.supplyRaw) * big(l.guard) / 10000n);
  const s = menu.shields.find(e => e.tax === l.tax && e.minutes === l.shield);
  const p = s
    ? { linear: false, cliff: s.cliff, periods: s.minutes, frequency: 60, reduction: s.reduction, slotClock: false }
    : { linear: true, cliff: menu.block0Bps * 100000, periods: 1, frequency: 1, reduction: Math.max(0, menu.block0Bps - l.tax) * 100000, slotClock: true };
  const pct = Math.floor(l.creatorSide / 100);
  const full = { ...p, firstSwapAtMinFee: false, guardCap, shares, creatorFeePct: pct, creatorLockedLp: pct, platformLockedLp: Math.max(0, 100 - pct), graduatedFee: l.tax, openCap: l.openCap, gradCap: l.gradCap, raiseFee: l.raiseFee, supplyRaw: menu.supplyRaw };
  return { ...full, schedule: Array.from({ length: full.periods + 1 }, (_, i) => scheduleAt(full, i)) };
}

function trade(l, shares, amount, numerator) {
  const fee = feeOfNumerator(amount, numerator); const protocol = num(big(fee) * 20n / 100n); const claim = fee - protocol;
  const creatorSide = num(big(claim) * big(l.creatorSide) / 10000n);
  return { numerator, fee, net: Math.max(0, amount - fee), protocol, referralMost: num(big(protocol) * 20n / 100n), claim, creatorSide, platformSide: Math.max(0, claim - creatorSide), payouts: payout(creatorSide, shares) };
}

const KEY = { creatorSide: 'creator_side', openCap: 'open_cap', gradCap: 'grad_cap', raiseFee: 'raise_fee' };
/** Thus.Launch.Valid, Thus.Launch.OnChain and everything `thus-kernel check` answers with them, in the same shape. `spec` holds name, ticker,
 *  tax, shield, guard, shares (a list of weights), creatorSide, openCap, gradCap, raiseFee, chain and amount; what is missing is what the kernel assumes. */
export function check(spec, menu) {
  const problems = []; const want = (key, fallback) => { const v = spec[key] === undefined ? fallback : spec[key]; if (!isCount(v)) { problems.push(`${KEY[key] || key} is not a whole number`); return fallback; } return v; };
  const tax = want('tax', 0), shield = want('shield', 0), guard = want('guard', 0);
  const given = Array.isArray(spec.shares) ? spec.shares : []; const weights = []; for (const w of given) { if (isCount(w)) weights.push(w); else problems.push('share is not a whole number'); }
  const creatorSide = want('creatorSide', menu.creatorSideDefault), openCap = want('openCap', menu.openCapDefault), gradCap = want('gradCap', menu.gradCapDefault), raise = want('raiseFee', 0);
  const chain = Boolean(spec.chain); const amount = want('amount', 1000000000);
  const name = String(spec.name ?? '').trim(), ticker = String(spec.ticker ?? '').trim();
  const l = { name, ticker, tax, shield, guard, shares: weights.length ? weights : [1], creatorSide, openCap, gradCap, raiseFee: raise };
  const count = l.shares.length;
  if (!nameOk(name)) problems.push('the name must be 1 to 32 characters that fit in 32 bytes, without quotes or slashes');
  if (!tickerOk(ticker)) problems.push('the ticker must be 2 to 10 capital letters and digits');
  if (!weights.length) problems.push('a launch needs at least one share line');
  if (chain && count !== 1) problems.push("on chain the pool pays one wallet, the creator's: state one share");
  if (chain && guard !== 0) problems.push('the Guard is a model, not a program on chain yet: launch without one');
  if (chain && creatorSide % 100 !== 0) problems.push("on chain the creator's side is a whole percent");
  const total = l.shares.reduce((a, b) => a + big(b), 0n); const shares = normalized(l.shares);
  const conditions = [
    { id: 'tax', ok: menu.taxMenu.includes(tax) }, { id: 'shield', ok: menu.shieldMenu.includes(shield) }, { id: 'guard', ok: menu.guardMenu.includes(guard) },
    { id: 'wallets', ok: count > 0 && count <= menu.maxWallets }, { id: 'weights', ok: total > 0n }, { id: 'everyone', ok: shares.every(s => s > 0) },
    { id: 'sides', ok: creatorSide <= 10000 }, { id: 'curve', ok: openCap > 0 && openCap < gradCap }, { id: 'raise', ok: raise <= menu.maxRaiseFee },
  ];
  const valid = conditions.every(c => c.ok); const onchain = count === 1 && guard === 0 && creatorSide % 100 === 0;
  const ok = valid && problems.length === 0 && (!chain || onchain);
  const out = { ok, valid, chain, onchain, kernel: { name: 'thus-mirror', version: MIRROR_VERSION, lean: null }, launch: l, problems, conditions };
  if (!ok) return out;
  const p = plan(l, menu);
  return { ...out, plan: p, preview: { amount, block0: trade(l, shares, amount, p.schedule[0]), settled: trade(l, shares, amount, p.schedule[p.periods]) }, certificate: certificate(l, chain) };
}

export const MIRROR_VERSION = '0.2.0';

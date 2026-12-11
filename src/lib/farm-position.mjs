// Whole raw units, matching Farm V2 native-policy.rs at f5aaa4d. No wallet or RPC.
// Browser and API share this build-time release switch. Only the release
// branch uses true until approved for production. The finalized deployment,
// campaign, wallet and transaction checks remain mandatory.
export const FARM_WALLET_RELEASED = true;
const UNIT = 1_000_000n;
export const DAY = 86_400;
export const TERM = 365 * DAY;
export const DELAY = 7 * DAY;
const CAP = 164_000_000n * UNIT;
const BUDGET = 60_000_000n * UNIT;

export function thus(raw) {
  const fraction = (raw % UNIT).toString().padStart(6, '0').replace(/0+$/, '');
  return (raw / UNIT).toLocaleString('en-US') + (fraction ? '.' + fraction : '') + ' THUS';
}

export function depositRaw(input) {
  if (typeof input !== 'string' || !/^[1-9][0-9]{5}(?:\.[0-9]{1,6})?$/.test(input)) return null;
  const [whole, fraction = ''] = input.split('.');
  const n = BigInt(whole) * UNIT + BigInt(fraction.padEnd(6, '0'));
  return n >= 300_000n * UNIT && n <= 500_000n * UNIT ? n : null;
}

export function readTotals(data, closed) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const raw = ['principalRaw', 'freeRaw', 'reservedRaw', 'paidRaw', 'recoveredRaw'].map(k => data[k]);
  if (!raw.every(v => typeof v === 'string' && /^(?:0|[1-9][0-9]{0,14})$/.test(v))) return null;
  const [principal, free, reserved, paid, recovered] = raw.map(BigInt);
  if (principal > CAP || free + reserved + paid + recovered !== BUDGET) return null;
  if (closed ? (principal || free || reserved || !recovered) : recovered) return null;
  return { principal, free, reserved, paid, recovered };
}

// Floor the cumulative result once. A prior claim is subtracted only after rounding.
export function reward(amount, opened, now) {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(opened) || opened < 0 ||
      opened >= TERM || now < opened || amount < 0n) throw new RangeError('Invalid reward inputs');
  return amount * BigInt(Math.min(TERM, now) - opened) / 86_400_000n;
}

export function previewPosition(input, opened, days, totals) {
  const principal = depositRaw(input);
  if (principal === null) return { error: 'Use 300000 to 500000 THUS with up to six decimal places.' };
  if (!Number.isSafeInteger(opened) || opened < 0 || opened >= TERM) return { error: 'Reward period ended.' };
  if (!Number.isInteger(days) || days < 0 || days > 365) return { error: 'Choose 0 to 365 days.' };
  const maximum = reward(principal, opened, TERM);
  if (totals && totals.principal + principal > CAP) return { error: 'This amount exceeds the remaining principal capacity.' };
  if (totals && maximum > totals.free) return { error: 'Too few uncommitted rewards to reserve this position through the end of the campaign.' };
  const request = opened + days * DAY;
  const exit = request + DELAY;
  const atRequest = reward(principal, opened, request);
  const earned = reward(principal, opened, exit);
  return { principal, maximum, request, exit, atRequest, earned, afterClaim: earned - atRequest };
}

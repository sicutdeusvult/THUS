// Numbers and dates, in words a visitor reads.

/** Basis points as a percentage: 100 is "1%", 25 is "0.25%", 8800 is "88%". */
export const pct = (bps: number) => `${trim(bps / 100, 2)}%`
/** A fee numerator (a basis point is 100000 of it) as a percentage, to the hair: 10019641 is "1.002%". */
export const pctOfNumerator = (n: number, digits = 3) => `${trim(n / 10_000_000, digits)}%`
/** A number with at most `digits` decimals and no trailing zeros. */
export function trim(v: number, digits: number) { const s = v.toFixed(digits); return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s }
/** Lamports as SOL, to the lamport: 880000000 is "0.88" and 8006856 is "0.008006856". Nothing is rounded, so amounts that add up on chain add up on the page. */
export const sol = (lamports: number, digits = 9) => trim(lamports / 1e9, digits)
/** Raw coin units (six decimals) as whole coins with separators: 20000000000000 is "20,000,000". */
export const coins = (raw: number) => Math.floor(raw / 1e6).toLocaleString('en-US')
export const count = (n: number) => n.toLocaleString('en-US')
/** An address, shortened: "7xKX…gAsU". */
export const short = (a: string, n = 4) => (a.length > 2 * n + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a)
/** How long ago, in words. */
export function ago(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'just now'; const m = Math.round(s / 60); if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60); if (h < 48) return `${h} h ago`; return `${Math.round(h / 24)} days ago`
}
export const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
/* which Lean checked the files, and the lines that check a certificate with it: read from the toolchain's name, in a file the tests read too */
export { leanVersion, leanLabel, leanName, toolchainOf, officialOf, certificateFile, checkLines } from './toolchain.mjs'
/** A tiny stable hash of a string, for things that must look the same every time (an avatar). */
export function hash(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }

/* ---------------------------------------------------------------- amounts on chain: whole units as text, so nothing is rounded on the way */
/** Whole units as text ("112500000000") written with a decimal point `decimals` places from the right, with at most `digits` decimals
 *  shown and no trailing zeros: lamports are SOL with 9, raw coin units are coins with 6. What is cut off is cut, never rounded up. */
export function units(raw: string | number | bigint, decimals: number, digits = decimals) {
  let n: bigint; try { n = BigInt(raw) } catch { return '0' }
  const neg = n < 0n; if (neg) n = -n
  const s = n.toString().padStart(decimals + 1, '0'); const whole = s.slice(0, s.length - decimals); const frac = s.slice(s.length - decimals).slice(0, digits).replace(/0+$/, '')
  return `${neg ? '-' : ''}${BigInt(whole).toLocaleString('en-US')}${frac ? `.${frac}` : ''}`
}
/** Lamports as SOL: "0.0332", to four decimals unless asked for more. An amount under a ten-thousandth shows all nine, so that it never reads as nothing. */
export const solOf = (lamports: string | number | bigint, digits = 4) => { const short = units(lamports, 9, digits); return short === '0' && String(lamports) !== '0' ? units(lamports, 9, 9) : short }
/** Raw coin units as coins: "19,457,547.14". */
export const coinsOf = (raw: string | number | bigint, digits = 2) => units(raw, 6, digits)
/** What was typed as an amount ("0.5", "1,000.25") as whole units, or null when it is not one. */
export function parseUnits(text: string, decimals: number): string | null {
  const t = text.trim().replace(/,/g, ''); if (!/^\d*\.?\d*$/.test(t) || !/\d/.test(t)) return null
  const [whole = '', frac = ''] = t.split('.'); if (frac.length > decimals) return null
  const n = BigInt((whole || '0') + frac.padEnd(decimals, '0')); return n > 0n && n < 10n ** 19n ? n.toString() : null
}
/** A fee numerator as a percentage for a headline: 880000000 is "88%", 703560000 is "70.36%", 10019638 is "1%". */
export const pctShort = (numerator: number) => `${trim(numerator / 10_000_000, numerator >= 100_000_000 ? 1 : 2)}%`
/** Seconds as "18 min", "45 s". */
export const span = (seconds: number) => (seconds >= 90 ? `${Math.round(seconds / 60)} min` : `${Math.max(0, Math.round(seconds))} s`)

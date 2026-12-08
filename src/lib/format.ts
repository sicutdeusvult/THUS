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

/* ---------------------------------------------------------------- a market: amounts for a headline, a move, dollars as a reading aid */
/** Lamports as SOL for a headline: "64.21", "312.4", "4,512", "1.2M". What is cut off is cut, never rounded up. */
export function solShort(lamports: string | number | bigint) {
  const v = Number(lamports) / 1e9
  if (v >= 100_000) return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1, roundingMode: 'trunc' } as Intl.NumberFormatOptions).format(v)
  return solOf(lamports, v >= 1000 ? 0 : v >= 100 ? 1 : 2)
}
/** How far something moved, from a fraction: 0.1243 is "12.4%" up, -0.031 is "3.1%" down. Under a twentieth of a percent it has not moved. */
export function moved(v: number | null | undefined): { text: string; dir: 'up' | 'down' | 'flat' } | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null
  const p = Math.abs(v) * 100; if (p < 0.05) return { text: '0%', dir: 'flat' }
  return { text: `${p >= 100 ? Math.round(p).toLocaleString('en-US') : trim(p, p >= 10 ? 1 : 2)}%`, dir: v > 0 ? 'up' : 'down' }
}
/** An amount of dollars as a reading aid: "$0.42", "$612", "$3.9K", "$1.2M". */
export function dollars(v: number) {
  if (!Number.isFinite(v) || v < 0) return ''
  if (v > 0 && v < 0.01) return 'under $0.01'
  if (v < 99.995) return `$${v.toFixed(2)}`
  if (v < 999.5) return `$${Math.round(v)}`
  return `$${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: v < 100_000 ? 1 : v < 1_000_000 ? 0 : 2 }).format(Math.max(1000, v))}`
}
/** Lamports in dollars, at a price of one SOL. */
export const usdOf = (lamports: string | number | bigint, price: number) => dollars(Number(lamports) / 1e9 * price)
/** A count for a headline: 41, 1,204, "12.3K". */
export const countShort = (n: number) => (n < 10_000 ? n.toLocaleString('en-US') : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n))
/** How far the first reading of a coin's history is, as a sentence: "1,204 of 3,310 transactions read so far." Before the chain has
 *  been asked what there is to read, the coin is waiting for its turn. */
export const readWords = (r?: { done: number; left: number | null } | null) => {
  if (!r) return ''; const n = (v: number) => v.toLocaleString('en-US')
  if (r.left === null) return r.done > 0 ? `${n(r.done)} ${r.done === 1 ? 'transaction' : 'transactions'} read so far.` : 'It is waiting for its turn.'
  const all = r.done + r.left; return `${n(r.done)} of ${n(all)} ${all === 1 ? 'transaction' : 'transactions'} read so far.`
}
/** The same as a share, for where there is room for a number and no more: "36%", or nothing while it is not known. */
export const readShare = (r?: { done: number; left: number | null } | null) => (!r || r.left === null || r.done + r.left <= 0 ? '' : `${Math.min(99, Math.floor(r.done / (r.done + r.left) * 100))}%`)
/** A moment given in seconds, as how long ago. */
export const agoOf = (seconds: number, now = Date.now()) => ago(new Date(seconds * 1000).toISOString(), now)
/** A moment given in seconds, for the axis of a chart: the time of day, or the day when each step is a day or the day has changed. */
export function axisTime(seconds: number, step: number, withDay = false) {
  const d = new Date(seconds * 1000); const dayText = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
  if (step >= 86400) return dayText
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); return withDay ? `${dayText}, ${time}` : time
}

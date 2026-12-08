// How a coin was launched, said in badges: whose it is, whether Lean checked it and the chain agrees, its tax, its Shield, where it
// stands. Each badge has one sentence that says what it means; the list of launches shows the badges and a key to them, a coin's own
// page shows the sentences.
import type { ReactNode } from 'react'
import { pct } from '../lib/format'
import type { CoinRow } from '../lib/types'

export interface Badge { key: string; text: string; kind: 'proven' | 'platform' | 'plain' | 'warn'; what: string }

/** What a coin needs to be read as a row of badges: a row of the list, or a coin's own record cut down to the same fields. */
export type Badged = Pick<CoinRow, 'sample' | 'mint' | 'mode' | 'backend' | 'verified' | 'tax' | 'shield' | 'guard' | 'graduated' | 'phase' | 'platform'>

/** "Proven" is said of a launch only when Lean's own program checked it, and of a coin on chain only when its pool was read back and is
 *  what the plan says. */
export function badgesOf(c: Badged, block0Bps: number): Badge[] {
  const out: Badge[] = []
  if (c.platform) out.push({ key: 'platform', text: 'Platform token', kind: 'platform', what: "The platform's own coin. Its fee wallet launched it here, under the same rules as every other coin." })
  if (c.sample) out.push({ key: 'sample', text: 'Sample', kind: 'plain', what: 'A made-up coin that shows what a launch looks like. It was checked for real and is on no chain.' })
  else if (!c.mint) out.push({ key: 'preview', text: 'Preview', kind: 'plain', what: 'Stated and checked. Nothing of it was sent to a chain.' })
  if (c.backend !== 'lean') out.push({ key: 'mirror', text: 'Checked by the mirror', kind: 'plain', what: "The Lean kernel program was not built on the server that listed this launch, so its JavaScript mirror checked it. It is not called proven here." })
  else if (c.mint && c.verified === false) out.push({ key: 'differs', text: 'Pool differs from plan', kind: 'warn', what: 'Lean checked the launch, and the pool that was read back from the chain is not what the plan says. It is not called proven here.' })
  else out.push({ key: 'proven', text: 'Proven', kind: 'proven', what: c.mint ? "Lean's kernel checked every rule of this launch before anything was built. Its pool was then read back from the chain and is what the proven plan says." : "Lean's kernel checked every rule of this launch." })
  out.push({ key: 'tax', text: `${pct(c.tax)} tax`, kind: 'plain', what: `Every trade pays ${pct(c.tax)}, from the block after the creation block on. The pool cannot raise it.` })
  if (c.shield > 0) out.push({ key: 'shield', text: `${c.shield} min Shield`, kind: 'plain', what: `The fee starts at ${pct(block0Bps)} and falls every minute for ${c.shield} minutes until it is the tax. Buying in the first minutes is expensive, which is the point.` })
  if (c.guard > 0) out.push({ key: 'guard', text: `${pct(c.guard)} Guard`, kind: 'plain', what: `No wallet may hold more than ${pct(c.guard)} of the supply. Proven as a model, and not a program on chain yet.` })
  if (c.mint && c.mode === 'devnet') out.push({ key: 'devnet', text: 'Devnet', kind: 'plain', what: 'A test coin on Solana devnet. The SOL there is not real.' })
  if (c.mint && (c.graduated || c.phase === 'graduated')) out.push({ key: 'graduated', text: 'Graduated', kind: 'plain', what: 'Its curve raised what it set out to. It trades in a pool whose liquidity is locked for good.' })
  else if (c.mint && c.phase === 'complete') out.push({ key: 'complete', text: 'Graduating', kind: 'plain', what: 'Its curve is complete. Nothing trades until it has moved into its pool, which anyone may do.' })
  return out
}

function Mark() { return <svg width="13" height="12" viewBox="0 0 40 36" aria-hidden="true"><circle cx="20" cy="8" r="7.5" fill="currentColor" /><circle cx="8" cy="28" r="7.5" fill="currentColor" /><circle cx="32" cy="28" r="7.5" fill="currentColor" /></svg> }

export function BadgeTag({ b }: { b: Badge }) {
  return <span className={`tag${b.kind === 'proven' ? ' tag-fill' : b.kind === 'platform' ? ' tag-platform' : b.kind === 'warn' ? ' tag-warn' : ''}`} title={b.what}>{(b.kind === 'platform' || b.kind === 'proven') && <Mark />}{b.text}</span>
}

/** The badges of a coin in a row. `only` keeps the row short where there is little room. */
export function Badges({ c, block0Bps, only }: { c: Badged; block0Bps: number; only?: number }) {
  const all = badgesOf(c, block0Bps); const shown = only ? all.slice(0, only) : all
  return <span className="badges">{shown.map(b => <BadgeTag key={b.key} b={b} />)}</span>
}

/** The same badges, each with its sentence: how this coin was launched, in words. `children` are more rows of the same list. */
export function BadgeList({ c, block0Bps, children }: { c: Badged; block0Bps: number; children?: ReactNode }) {
  return <ul className="howlist">{badgesOf(c, block0Bps).map(b => <li key={b.key}><BadgeTag b={b} /><span>{b.what}</span></li>)}{children}</ul>
}

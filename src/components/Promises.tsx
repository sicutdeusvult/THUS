// The promises of a launch: the fields of `structure Promises` in lean/Thus/Launch.lean, in its own words.
import { LeanCode } from './LeanCode'
import { Words } from './Bits'
import type { LaunchSpec, Promise_ } from '../lib/types'

/** The promises that speak about this launch: a coin without a Shield is not promised a Shield's length, and so on. A coin on chain is
 *  not shown the Vault's promise either: the Vault is a model, and on chain the pool pays one wallet, which claims for itself. */
export function promisesFor(all: Promise_[], l?: Pick<LaunchSpec, 'shield' | 'guard'> | null, onChain = false): Promise_[] {
  if (!l) return all
  return all.filter(p => {
    if (p.id === 'next_block_pays_the_tax') return l.shield === 0
    if (p.id === 'shield_lasts_its_minutes') return l.shield !== 0
    if (p.module === 'Guard') return l.guard !== 0 && !onChain
    if (p.module === 'Vault') return !onChain
    return true
  })
}

/** What a promise's own words leave out, said under it until the Lean statement says it itself. One so far: the Lean file divides a
 *  raise in two, the platform's part and the pool's, and Meteora's program takes a part of its own out of the pool's before it locks
 *  the rest. The random tests hold that number to the chain (lean/Model.lean, `meteoraPart`). */
const NOTES: Record<string, string> = {
  raise_fee_is_capped: "Not said by this promise: of the pool's part, Meteora's program keeps 0.2% for itself, and the same share of the coins that graduate with it. The rest is what the pool locks. That number is tested against the chain, not proven.",
}

interface Props { promises: Promise_[]; on?: 'paper' | 'ground'; filled?: number; statements?: boolean }

/** Whether promise `i` is shown as proven: its own state, held back until the count on the page has reached it. */
const shownProven = (p: Promise_, i: number, filled?: number) => p.proven && (filled === undefined || i < filled)

/** `filled` is how many of them are shown as proven so far (the launch page fills them one after another); left out, each shows its own state. */
export function PromiseList({ promises, on = 'paper', filled, statements = true }: Props) {
  return (
    <ul className={`rules${on === 'ground' ? ' on-ground' : ''}`}>
      {promises.map((p, i) => {
        const done = shownProven(p, i, filled)
        return (
          <li key={p.id}>
            <span className={`dot${done && filled !== undefined ? ' pop-html' : ''}`} data-on={done} aria-hidden="true" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="rule-words"><Words text={p.words} /></div>
              {NOTES[p.id] && <p className="small muted" style={{ margin: '4px 0 0' }}>{NOTES[p.id]}</p>}
              <div className="rule-meta"><span>{p.module}</span><span className="mono">{p.id}</span><span className={done ? 'sr-only' : undefined}>{done ? 'proven' : p.proven ? 'waiting for the check' : 'not proven'}</span></div>
              {statements && <details className="more"><summary>The statement in Lean</summary><LeanCode code={`${p.id} :\n  ${p.statement.replace(/\n/g, '\n  ')}`} label={`Lean statement of ${p.id}`} /></details>}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** The same promises as rows of dots, a row a module: the short form, for a page that has more to show. Each dot is one promise. */
export function PromiseDots({ promises, filled }: { promises: Promise_[]; filled?: number }) {
  const groups: { module: string; items: { p: Promise_; i: number }[] }[] = []
  promises.forEach((p, i) => { const g = groups[groups.length - 1]; if (g && g.module === p.module) g.items.push({ p, i }); else groups.push({ module: p.module, items: [{ p, i }] }) })
  return (
    <ul className="tally">
      {groups.map(g => {
        const done = g.items.filter(({ p, i }) => shownProven(p, i, filled)).length
        return (
          <li key={g.module}>
            <span className="tally-name">{g.module}</span>
            <span className="tally-dots" aria-hidden="true">{g.items.map(({ p, i }) => { const on = shownProven(p, i, filled); return <i key={p.id} className={on && filled !== undefined ? 'pop-html' : undefined} data-on={on} title={p.words} /> })}</span>
            <span className="tally-count">{done} of {g.items.length}</span>
          </li>
        )
      })}
    </ul>
  )
}

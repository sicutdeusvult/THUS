// A fee schedule, drawn as it runs: the creation block at 88%, then the fall to the tax. One bar a period.
import { pct, pctOfNumerator } from '../lib/format'
import type { Plan } from '../lib/types'

/** `tall` is for a chart that stands beside a long list of numbers on a wide screen. */
export function FeeChart({ plan, tax, tall = false }: { plan: Plan; tax: number; tall?: boolean }) {
  const top = plan.schedule[0] || 1; const shield = !plan.linear
  /* Block 0 alone is two numbers: show the block, then enough later blocks to read "and ever after" */
  const bars = shield ? plan.schedule : [plan.schedule[0], ...Array(11).fill(plan.schedule[1])]
  const end = plan.schedule[plan.periods]
  return (
    <figure className={tall ? 'chart chart-tall' : 'chart'}>
      <div className="chart-axis"><span>{pctOfNumerator(top, 0)} in the creation block</span><span>{shield ? `${pctOfNumerator(end)} from minute ${plan.periods} on` : `${pct(tax)} one block later`}</span></div>
      <div className="chart-bars" aria-hidden="true">
        {bars.map((v, i) => <i key={i} data-first={i === 0} style={{ height: `${Math.max(3, (v / top) * 100)}%`, animationDelay: `${Math.min(i, 30) * 28}ms` }} />)}
      </div>
      <figcaption className="sr-only">
        {shield ? `The fee starts at ${pctOfNumerator(top, 0)} and falls every minute for ${plan.periods} minutes to ${pctOfNumerator(end)}.` : `The fee is ${pctOfNumerator(top, 0)} in the creation block and ${pct(tax)} in every block after it.`}
      </figcaption>
    </figure>
  )
}

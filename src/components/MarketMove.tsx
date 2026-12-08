import { moved } from '../lib/format'
import type { MovementView } from '../lib/market-move.mjs'

/** A direction and a percentage, with uncertainty made visible in every market view. */
export function MarketMove({ value }: { value: MovementView }) {
  const m = moved(value.change)
  if (!m) return <span className="card-reading">{value.unavailable}</span>
  return <span className={`move move-${m.dir}`} title={value.detail || undefined}>{m.dir !== 'flat' && <i aria-hidden="true" />}<span className="sr-only">{value.approximate ? 'approximately ' : ''}{m.dir === 'up' ? 'up ' : m.dir === 'down' ? 'down ' : ''}</span>{value.approximate && <span aria-hidden="true">≈</span>}{m.text}</span>
}

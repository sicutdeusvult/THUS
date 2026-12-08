// The line of a coin's day on a card: its market cap from the start of the stretch to now. A shape to read at a glance, with no axis:
// the number beside it says how far the coin moved, and the coin's own page has the chart.
export function Spark({ values, width = 112, height = 40, label }: { values?: number[]; width?: number; height?: number; label: string }) {
  if (!values || values.length < 2) return null
  const lo = Math.min(...values), hi = Math.max(...values); const pad = 4
  /* a coin that moved by a hair is drawn as nearly flat: the line's height always stands for at least two percent of the price */
  const span = Math.max(hi - lo, hi * 0.02, 1e-12); const mid = (hi + lo) / 2; const top = mid + span / 2
  const x = (i: number) => pad + (i * (width - 2 * pad)) / (values.length - 1); const y = (v: number) => pad + ((top - v) / span) * (height - 2 * pad)
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ')
  return (
    <svg className="spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(values.length - 1)} cy={y(values[values.length - 1])} r="3.2" fill="currentColor" />
    </svg>
  )
}

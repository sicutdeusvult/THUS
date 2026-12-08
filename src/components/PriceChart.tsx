// A coin's market cap over time, in candles, with the SOL traded in each drawn under it in a panel of its own. Two measures, two
// panels, one scale each. Every candle comes from trades the server read off the chain; a stretch with no trade is a flat mark at the
// price the coin stood at. The table of the same trades is the Trades tab under the chart.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { axisTime, dollars, moved, trim } from '../lib/format'
import { usePolled } from '../lib/hooks'
import type { Candles, Coin, Usd } from '../lib/types'

const STEPS: readonly (readonly [number, string, string])[] = [[60, '1m', 'One minute a candle'], [300, '5m', 'Five minutes a candle'], [900, '15m', 'Fifteen minutes a candle'], [3600, '1h', 'One hour a candle'], [14400, '4h', 'Four hours a candle'], [86400, '1d', 'One day a candle']]
/** The step a coin's chart opens on: fine for a coin that has just launched, coarse for one that has been around. */
function stepFor(createdAt: string) {
  const age = (Date.now() - new Date(createdAt).getTime()) / 1000
  return age < 2 * 3600 ? 60 : age < 12 * 3600 ? 300 : age < 2 * 86400 ? 900 : age < 14 * 86400 ? 3600 : age < 60 * 86400 ? 14400 : 86400
}
interface Slot { t: number; o: number; h: number; l: number; c: number; v: number; n: number }
/** One slot a step from the first candle in view to now. A step nobody traded in stands at the close before it. */
function slotsOf(data: Candles, fit: number): Slot[] {
  if (!data.candles.length) return []
  const step = data.step; const last = Math.max(Math.floor(data.now / step) * step, data.candles[data.candles.length - 1][0]); const from = Math.max(data.candles[0][0], last - (fit - 1) * step)
  const by = new Map(data.candles.map(c => [c[0], c])); let prev = data.open; for (const c of data.candles) { if (c[0] < from) prev = c[4]; else break }
  const out: Slot[] = []
  for (let t = from; t <= last; t += step) { const c = by.get(t); if (c) { out.push({ t, o: c[1], h: c[2], l: c[3], c: c[4], v: c[5], n: c[6] }); prev = c[4] } else out.push({ t, o: prev, h: prev, l: prev, c: prev, v: 0, n: 0 }) }
  return out
}
/** Round numbers for an axis between two values. */
function ticksOf(lo: number, hi: number, want: number) {
  const raw = (hi - lo) / want; if (!(raw > 0)) return { ticks: [lo], step: 1 }
  const mag = 10 ** Math.floor(Math.log10(raw)); const norm = raw / mag; const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag; const ticks: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(v)
  return { ticks, step }
}
const digitsFor = (step: number) => (step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : step >= 0.001 ? 3 : 4)
/** Where the time axis is labelled: at round times of the visitor's own clock (every hour, every six hours, every day), no more of
 *  them than fit. A label at midnight says the day, the others the time. */
const EVERY = [60, 300, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800, 1209600, 2592000]
function labelsOf(slots: Slot[], step: number, most: number): { i: number; text: string }[] {
  if (!slots.length) return []
  const every = EVERY.find(e => e >= step && (slots.length * step) / e <= most) ?? EVERY[EVERY.length - 1]; const zone = -new Date(slots[slots.length - 1].t * 1000).getTimezoneOffset() * 60
  const out = slots.map((s, i) => ({ i, t: s.t })).filter(({ t }) => (t + zone) % every === 0).map(({ i, t }) => ({ i, text: axisTime(t, (t + zone) % 86400 === 0 ? 86400 : step) }))
  return out.length ? out : [{ i: slots.length - 1, text: axisTime(slots[slots.length - 1].t, step) }]
}

export function PriceChart({ coin, usd }: { coin: Coin; usd: Usd | null }) {
  const [step, setStep] = useState(() => stepFor(coin.createdAt)); const [unit, setUnit] = useState<'SOL' | 'USD'>('SOL'); const inUsd = unit === 'USD' && Boolean(usd); const k = inUsd && usd ? usd.sol : 1
  const data = usePolled(() => api.candles(coin.id, step), [coin.id, step], 10_000)
  const box = useRef<HTMLDivElement>(null); const [width, setWidth] = useState(0); const [active, setActive] = useState<number | null>(null)
  useEffect(() => { const el = box.current; if (!el) return; const read = () => setWidth(Math.floor(el.getBoundingClientRect().width)); read(); const watch = new ResizeObserver(read); watch.observe(el); return () => watch.disconnect() }, [])
  useEffect(() => { setActive(null) }, [step, coin.id])

  const narrow = width > 0 && width < 520; const axisW = narrow ? 50 : 64; const plotW = Math.max(40, width - axisW); const priceH = narrow ? 210 : 300; const gap = 14; const volH = narrow ? 46 : 58; const labelH = 24; const top = 10
  const height = top + priceH + gap + volH + labelH; const fit = Math.max(12, Math.floor(plotW / (narrow ? 6 : 8)))
  const slots = useMemo(() => (data.data ? slotsOf(data.data, fit) : []), [data.data, fit])
  const view = useMemo(() => {
    if (!slots.length) return null
    const lo = Math.min(...slots.map(s => s.l)) * k, hi = Math.max(...slots.map(s => s.h)) * k; const pad = (hi - lo) * 0.1 || hi * 0.03 || 1; const y0 = Math.max(0, lo - pad), y1 = hi + pad
    const { ticks, step: tickStep } = ticksOf(y0, y1, narrow ? 3 : 4); const vmax = Math.max(...slots.map(s => s.v)) * k
    const slotW = Math.min(plotW / slots.length, 22); const bodyW = Math.max(1, Math.min(14, slotW - 2)); const left = plotW - slots.length * slotW
    const y = (v: number) => top + ((y1 - v * k) / (y1 - y0)) * priceH; const x = (i: number) => left + (i + 0.5) * slotW
    return { y0, y1, ticks, tickStep, vmax, slotW, bodyW, left, y, x }
  }, [slots, k, plotW, priceH, narrow])
  const money = (v: number, digits?: number) => (inUsd ? dollars(v) : (digits === undefined ? trim(v, v >= 1000 ? 0 : v >= 100 ? 1 : v >= 1 ? 2 : 4) : v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })))
  const amount = (v: number) => (inUsd ? dollars(v) : `${trim(v, v >= 100 ? 1 : v >= 1 ? 2 : 4)} SOL`)

  const at = (e: PointerEvent<HTMLDivElement>) => { if (!view || !box.current) return; const r = box.current.getBoundingClientRect(); const i = Math.floor((e.clientX - r.left - view.left) / view.slotW); setActive(Math.max(0, Math.min(slots.length - 1, i))) }
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!slots.length) return; const lastIndex = slots.length - 1; const cur = active ?? lastIndex
    const next = e.key === 'ArrowLeft' ? Math.max(0, cur - 1) : e.key === 'ArrowRight' ? Math.min(lastIndex, cur + 1) : e.key === 'Home' ? 0 : e.key === 'End' ? lastIndex : e.key === 'Escape' ? null : undefined
    if (next === undefined) return; e.preventDefault(); setActive(next)
  }
  const shown = active !== null && slots[active] ? slots[active] : null; const lastSlot = slots.length ? slots[slots.length - 1] : null
  const wordsOf = (s: Slot) => (s.n === 0 ? `${axisTime(s.t, step, true)}: no trade, the market cap stood at ${amount(s.c * k)}.` : `${axisTime(s.t, step, true)}: opened at ${amount(s.o * k)}, highest ${amount(s.h * k)}, lowest ${amount(s.l * k)}, closed at ${amount(s.c * k)}, ${amount(s.v * k)} traded in ${s.n} ${s.n === 1 ? 'trade' : 'trades'}.`)
  const d = data.data; const stepWords = STEPS.find(s => s[0] === step)?.[2] ?? ''

  return (
    <section className="panel chartpanel" aria-labelledby="chart-title">
      <div className="chart-head">
        <h2 id="chart-title" className="h3">Market cap{inUsd ? ', in dollars' : ', in SOL'}</h2>
        {usd && <div className="seg" role="radiogroup" aria-label="Show the chart in">{(['SOL', 'USD'] as const).map(u => <label key={u} className="seg-item"><input type="radio" name="chart-unit" checked={unit === u} onChange={() => setUnit(u)} />{u}</label>)}</div>}
        <div className="seg chart-steps" role="radiogroup" aria-label="How much time one candle covers">{STEPS.map(([s, short, long]) => <label key={s} className="seg-item" title={long}><input type="radio" name="chart-step" checked={step === s} onChange={() => setStep(s)} aria-label={long} />{short}</label>)}</div>
      </div>
      <div className="pricechart" ref={box} style={{ height }} tabIndex={0} role="group" aria-label={`Candle chart of the market cap of ${coin.ticker}. ${stepWords}. The arrow keys move through the candles.`}
        onPointerMove={at} onPointerDown={at} onPointerLeave={e => { if (e.pointerType === 'mouse') setActive(null) }} onKeyDown={keys} onBlur={() => setActive(null)}>
        {width > 0 && view && d && (
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
            {view.ticks.map(v => <g key={v}><line x1={0} x2={plotW} y1={view.y(v / k)} y2={view.y(v / k)} className="pc-grid" />{/* a label the price now would sit on is left out */ (!lastSlot || Math.abs(view.y(v / k) - view.y(lastSlot.c)) > 13) && <text x={width - 2} y={view.y(v / k) + 4} className="pc-axis" textAnchor="end">{money(v, inUsd ? undefined : digitsFor(view.tickStep))}</text>}</g>)}
            <line x1={0} x2={plotW} y1={top + priceH + gap + volH} y2={top + priceH + gap + volH} className="pc-grid" />
            {view.vmax > 0 && <text x={width - 2} y={top + priceH + gap + 10} className="pc-axis" textAnchor="end">{inUsd ? dollars(view.vmax) : trim(view.vmax, view.vmax >= 100 ? 0 : view.vmax >= 1 ? 1 : 3)}</text>}
            <text x={0} y={top + priceH + gap + 10} className="pc-axis">{inUsd ? 'Traded, in dollars' : 'Traded, in SOL'}</text>
            {slots.map((s, i) => {
              const cx = view.x(i); const up = s.c >= s.o; const yo = view.y(s.o), yc = view.y(s.c); const vh = view.vmax > 0 ? Math.max(s.v > 0 ? 1.5 : 0, (s.v * k / view.vmax) * (volH - 14)) : 0; const base = top + priceH + gap + volH
              return (
                <g key={s.t} className={active === i ? 'pc-candle is-on' : 'pc-candle'}>
                  {s.n === 0 ? <line x1={cx - view.bodyW / 2} x2={cx + view.bodyW / 2} y1={yc} y2={yc} className="pc-flat" />
                    : <><line x1={cx} x2={cx} y1={view.y(s.h)} y2={view.y(s.l)} className={up ? 'pc-wick pc-up' : 'pc-wick pc-down'} /><rect x={cx - view.bodyW / 2} y={Math.min(yo, yc)} width={view.bodyW} height={Math.max(1.5, Math.abs(yc - yo))} rx={1} className={up ? 'pc-body pc-up' : 'pc-body pc-down'} /></>}
                  {vh > 0 && <rect x={cx - view.bodyW / 2} y={base - vh} width={view.bodyW} height={vh} rx={1.5} className="pc-vol" />}
                </g>
              )
            })}
            {lastSlot && <g><line x1={0} x2={plotW} y1={view.y(lastSlot.c)} y2={view.y(lastSlot.c)} className="pc-last" /><rect x={plotW + 2} y={view.y(lastSlot.c) - 10} width={axisW - 2} height={20} rx={10} className="pc-chip" /><text x={width - 8} y={view.y(lastSlot.c) + 4} className="pc-chiptext" textAnchor="end">{money(lastSlot.c * k, inUsd ? undefined : digitsFor(view.tickStep / 10))}</text></g>}
            {labelsOf(slots, step, Math.max(2, Math.floor((slots.length * view.slotW) / (narrow ? 78 : 104)))).map(({ i, text }) => { const cx = view.x(i); return cx < 16 || cx > plotW - 14 ? null : <text key={i} x={cx} y={height - 6} className="pc-axis" textAnchor="middle">{text}</text> })}
            {shown && active !== null && <line x1={view.x(active)} x2={view.x(active)} y1={top} y2={top + priceH + gap + volH} className="pc-cross" />}
          </svg>
        )}
        {shown && view && active !== null && (
          <div className="chart-tip" style={view.x(active) > plotW / 2 ? { left: 8 } : { right: axisW + 8 }}>
            <strong>{axisTime(shown.t, step, true)}</strong>
            {shown.n === 0 ? <span>No trade. It stood at {amount(shown.c * k)}.</span> : (
              <dl>
                <div><dt>Open</dt><dd>{amount(shown.o * k)}</dd></div><div><dt>High</dt><dd>{amount(shown.h * k)}</dd></div><div><dt>Low</dt><dd>{amount(shown.l * k)}</dd></div><div><dt>Close</dt><dd>{amount(shown.c * k)}</dd></div>
                <div><dt>Moved</dt><dd>{(() => { const m = moved(shown.o > 0 ? (shown.c - shown.o) / shown.o : 0); return m ? `${m.dir === 'down' ? 'down ' : m.dir === 'up' ? 'up ' : ''}${m.text}` : '' })()}</dd></div>
                <div><dt>Traded</dt><dd>{amount(shown.v * k)}, {shown.n} {shown.n === 1 ? 'trade' : 'trades'}</dd></div>
              </dl>
            )}
          </div>
        )}
        {d && !slots.length && <div className="chart-empty"><p className="h3">{d.historyError ? 'Trade history temporarily unavailable.' : d.synced ? (d.whole ? 'No trades yet.' : 'No trades in available history.') : 'Reading the trades from the chain.'}</p><p className="muted">{d.historyError ? 'The server is retrying its RPC connection. Current pool price is shown above when available.' : d.synced ? (d.whole ? `${coin.ticker} opened at ${amount(d.open * k)}. The first trade starts the chart.` : 'Some historical transactions were unavailable.') : 'The chart fills in as trades are indexed.'}</p></div>}
        {!d && <div className="chart-empty">{data.error ? <><p className="h3">The chart did not load.</p><p className="muted">{data.error}</p><button type="button" className="btn btn-ghost" onClick={data.reload}>Try again</button></> : <p className="muted" role="status">Reading the trades…</p>}</div>}
        <p className="sr-only" aria-live="polite">{shown ? wordsOf(shown) : ''}</p>
      </div>
      <p className="chart-note">
        {d && slots.length > 0 && !d.synced && 'Trade history is incomplete; newer trades may be missing. '}{d && slots.length > 0 && !d.whole && d.since ? `The chart starts with the trades of ${axisTime(d.since, 86400)}: older ones were not read. ` : ''}
        {d?.historyError && 'RPC history unavailable; retrying. '}{data.error && 'Refresh failed; showing the last successful chart. '}Every candle is made of trades read from the chain. {inUsd && usd ? `Dollars are worked out at one price, today's: ${dollars(usd.sol)} for one SOL, from ${usd.source}.` : 'A mark with no body is a stretch nobody traded in.'} <Link to="/docs/markets">Where the numbers come from</Link>
      </p>
    </section>
  )
}

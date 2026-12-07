// Small pieces used on more than one page.
import { Component, useState, type CSSProperties, type ReactNode } from 'react'
import { copy } from '../lib/hooks'
import { hash, short } from '../lib/format'

/** A button that copies, and says so for a moment. */
export function CopyButton({ text, label = 'Copy', className = 'btn-text' }: { text: string; label?: string; className?: string }) {
  const [said, setSaid] = useState('')
  const go = async () => { setSaid((await copy(text)) ? 'Copied' : 'Could not copy'); setTimeout(() => setSaid(''), 1600) }
  return <button type="button" className={className} onClick={go}><span aria-live="polite">{said || label}</span></button>
}

/** An address, shortened, with the whole of it one tap away. */
export function Address({ value }: { value: string }) {
  if (!value) return <span className="muted">not named</span>
  return <span className="row" style={{ gap: 6 }}><span className="mono" title={value}>{short(value, 5)}</span><CopyButton text={value} label="Copy" /></span>
}

/** A coin's picture: its own when it has one, else the three dots, turned by the coin's ticker so that each looks like itself every time. */
export function Avatar({ ticker, size = 52, image }: { ticker: string; size?: number; image?: string }) {
  if (image && image.startsWith('/media/')) return <img className="avatar avatar-img" src={image} width={size} height={size} alt="" loading="lazy" />
  const h = hash(ticker); const turn = (h % 12) * 30; const tones = [['#FFE14A', '#F5F2E7', '#C3CEFF'], ['#F5F2E7', '#FFE14A', '#C3CEFF'], ['#C3CEFF', '#F5F2E7', '#FFE14A']][(h >>> 4) % 3]
  return (
    <svg className="avatar" width={size} height={size} viewBox="0 0 52 52" aria-hidden="true">
      <circle cx="26" cy="26" r="26" fill="#101A8A" />
      <g transform={`rotate(${turn} 26 26)`}><circle cx="26" cy="15" r="7" fill={tones[0]} /><circle cx="16" cy="33" r="7" fill={tones[1]} /><circle cx="36" cy="33" r="7" fill={tones[2]} /></g>
    </svg>
  )
}

export function Tag({ children, fill = false }: { children: ReactNode; fill?: boolean }) { return <span className={`tag${fill ? ' tag-fill' : ''}`}>{children}</span> }

/** What is shown while something loads, and when it could not be loaded. */
export function Loading({ what = 'Loading' }: { what?: string }) { return <p className="muted" role="status">{what}…</p> }
export function Failed({ error, retry }: { error: string; retry?: () => void }) {
  return <div className="panel stack" role="alert"><p className="h3">That did not load.</p><p className="muted">{error}</p>{retry && <div><button type="button" className="btn btn-ghost" onClick={retry}>Try again</button></div>}</div>
}

/** A page that throws while it is drawn shows this instead of nothing at all; the frame around it keeps working. */
export class PageBoundary extends Component<{ children: ReactNode; at: string }, { error: string | null; at: string }> {
  state = { error: null as string | null, at: this.props.at }
  static getDerivedStateFromError(e: unknown) { return { error: String((e as Error)?.message || e) } }
  static getDerivedStateFromProps(props: { at: string }, state: { at: string }) { return props.at !== state.at ? { error: null, at: props.at } : null }
  render() {
    if (this.state.error) return <div className="panel stack" role="alert"><p className="h3">This page could not be drawn.</p><p className="muted">{this.state.error}</p><div><button type="button" className="btn btn-ghost" onClick={() => window.location.reload()}>Reload</button></div></div>
    return this.props.children
  }
}

/** Words taken from a Lean comment: what stands between backticks there is code, and is shown as code. */
export function Words({ text }: { text: string }) {
  return <>{text.split('`').map((part, i) => (i % 2 ? <code className="inline" key={i}>{part}</code> : part))}</>
}

/** Lines for a terminal, shown as they are typed: never wrapped, scrollable sideways on a phone, and copied whole by one button. */
export function Command({ lines, title = 'In a terminal', label = 'Lines for a terminal' }: { lines: string[]; title?: string; label?: string }) {
  const text = lines.join('\n')
  return (
    <div className="code">
      <div className="code-top"><span>{title}</span><CopyButton text={text} className="" /></div>
      <pre tabIndex={0} aria-label={label}><code>{text}</code></pre>
    </div>
  )
}

/** Pairs of a label and a value, a row each. Every row is laid out on its own, so one long value does not squeeze the labels of all the others. */
export function Facts({ rows, style }: { rows: (readonly [ReactNode, ReactNode] | null | false | undefined)[]; style?: CSSProperties }) {
  return <dl className="facts" style={style}>{rows.map((r, i) => (r ? <div key={i}><dt>{r[0]}</dt><dd>{r[1]}</dd></div> : null))}</dl>
}

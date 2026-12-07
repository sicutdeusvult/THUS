// Lean source, shown as it is written: coloured, scrollable sideways on a phone, never wrapped or changed.
import { useMemo, type ReactNode } from 'react'
import { highlightLean } from '../lib/lean'
import { CopyButton } from './Bits'

interface LeanCodeProps { code: string; title?: string; numbers?: boolean; mark?: number | null; actions?: ReactNode; label?: string }

export function LeanCode({ code, title, numbers = false, mark = null, actions, label = 'Lean source' }: LeanCodeProps) {
  const lines = useMemo(() => highlightLean(code.replace(/\n$/, '')), [code])
  return (
    <div className="code">
      {(title || actions !== undefined) && <div className="code-top"><span className="mono">{title}</span><span className="row" style={{ gap: 0 }}>{actions}<CopyButton text={code} className="" /></span></div>}
      <pre tabIndex={0} aria-label={label}><code>
        {lines.map((line, i) => {
          const body = line.map((tok, j) => (tok.t === 'p' ? tok.v : <span key={j} className={tok.t}>{tok.v}</span>))
          return <span key={i} id={numbers ? `L${i + 1}` : undefined}>{numbers && <span className="ln">{i + 1}</span>}{mark === i + 1 ? <mark>{body}</mark> : body}{'\n'}</span>
        })}
      </code></pre>
    </div>
  )
}

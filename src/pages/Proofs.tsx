import { useEffect } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { api } from '../lib/api'
import { count, day, leanName, toolchainOf } from '../lib/format'
import { useAsync } from '../lib/hooks'
import { Failed, Loading, Tag, Words } from '../components/Bits'
import { Dots } from '../components/Dots'
import { LeanCode } from '../components/LeanCode'
import { PromiseList } from '../components/Promises'
import { Tested } from '../components/Tested'
import { useMode } from '../lib/app'

export function Proofs() {
  const proofs = useAsync(() => api.proofs(), []); const target = useLocation().hash.slice(1); const { chain } = useMode()
  /* a link to one module (/proofs#fee) lands on it once the page has something to land on */
  useEffect(() => { if (proofs.data && target) document.getElementById(target)?.scrollIntoView({ block: 'start' }) }, [proofs.data, target])
  if (proofs.error) return <Failed error={proofs.error} retry={proofs.reload} />
  if (!proofs.data) return <Loading what="Loading the proofs" />
  const v = proofs.data; const all = v.counts.proven === v.counts.theorems && v.checked
  const lean = toolchainOf(v.checked?.toolchain); const walked = v.checked?.library
  const watched = Boolean(chain?.watch && chain.watch.state !== 'off')
  return (
    <>
      <header className="stack">
        <h1 className="h1">The proofs</h1>
        <p className="lead">Everything THUS promises about a coin is a theorem in Lean, a language whose small kernel checks every step of a proof. The files are here to read, with what Lean said of each.</p>
      </header>

      <section className="panel" aria-label="What Lean checked">
        <div className="row" style={{ gap: '18px 28px' }}>
          <Dots size={110} stated proven={v.counts.theorems ? v.counts.proven / v.counts.theorems : 0} thus={Boolean(all)} label={all ? 'All theorems proven' : 'Not all theorems proven'} />
          <div className="stack" style={{ flex: '1 1 300px', minWidth: 0 }}>
            <h2 className="h2">{v.counts.proven} of {v.counts.theorems} theorems proven.</h2>
            {v.checked
              ? <>
                <p className="muted">Checked by {leanName(v.checked)} on {day(v.checked.at)}, and the files on this server are the ones it checked. No theorem rests on anything but Lean's own axioms: {v.allowedAxioms.join(', ')}.</p>
                {lean?.official && <p className="muted">THUS Lean is built from the source of Lean {lean.official} with nothing in it changed, so the proof checker is Lean's own code. Added to it are these theorems and a tool that checks a file against them. <a href={lean.page} target="_blank" rel="noreferrer">Its release</a> carries the record of that comparison, file by file.{walked ? ` Its audit walked all ${count(walked.declarations)} declarations of the library, the definitions too: every proof is finished and nothing is taken from compiled code.` : ''} The same files can be checked with the official Lean {lean.official} on any machine.</p>}
              </>
              : <p className="bad" role="alert">Nothing is shown as proven: {v.problem}. The site says "proven" only of files Lean has checked exactly as they are.</p>}
            <div className="row"><Link to="/docs/proven" className="btn btn-ghost">What counts as proven</Link><Link to="/docs/verify" className="btn btn-ghost">Check it yourself</Link></div>
          </div>
        </div>
      </section>

      <nav className="jump" aria-label="The files">
        <a href="#promises">The promises<span>{v.promises.length}</span></a>
        {v.modules.map(m => <a key={m.id} href={`#${m.id}`}>{m.name}<span>{m.theorems.length}</span></a>)}
        {watched && <a href="#chain">On chain<span>tested</span></a>}
      </nav>

      <section id="promises" className="paper stack" aria-labelledby="promises-title" style={{ scrollMarginTop: 16 }}>
        <h2 id="promises-title" className="h2">What every coin is promised</h2>
        <p className="muted">The {v.promises.length} fields of <code className="inline">Promises</code>. One theorem, <code className="inline">thus</code>, proves them all for every launch that is stated well.</p>
        <PromiseList promises={v.promises} />
      </section>

      {v.modules.map(m => {
        const proven = m.theorems.filter(t => t.proven).length
        return (
          <section key={m.id} id={m.id} className="paper stack" aria-labelledby={`${m.id}-title`} style={{ scrollMarginTop: 16 }}>
            <div className="row between"><h2 id={`${m.id}-title`} className="h2">{m.name}</h2><Link to={`/proofs/source/${m.file}`} className="btn btn-ghost">Read {m.file}</Link></div>
            <p className="muted"><Words text={m.summary[0].toUpperCase() + m.summary.slice(1)} /></p>
            <details className="fold" open={target === m.id}>
              <summary>{proven} of {m.theorems.length} theorems proven</summary>
              <ul className="rules">
                {m.theorems.map(t => (
                  <li key={t.name}>
                    <span className="dot" data-on={t.proven} aria-hidden="true" />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="rule-words">{t.words ? <Words text={t.words} /> : <span className="mono">{t.short}</span>}</div>
                      <div className="rule-meta">{t.tag && <span>{t.tag}</span>}{t.words && <span className="mono">{t.short}</span>}<span>{t.proven ? (t.axioms && t.axioms.length ? `proven on ${t.axioms.join(', ')}` : 'proven on no axioms at all') : 'not proven'}</span></div>
                      <details className="more"><summary>The statement in Lean</summary><LeanCode code={`theorem ${t.statement}`} label={`Lean statement of ${t.short}`} /></details>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          </section>
        )
      })}

      <Tested />
    </>
  )
}

export function Source() {
  const params = useParams(); const file = params['*'] || ''
  const src = useAsync(() => api.source(file), [file])
  if (src.error) return <Failed error={src.error} retry={src.reload} />
  if (!src.data) return <Loading what="Loading the source" />
  const s = src.data
  return (
    <>
      <header className="stack">
        <p><Link to="/proofs" className="btn-text">Back to the proofs</Link></p>
        <h1 className="h1 mono" style={{ fontSize: 'clamp(1.4rem, 5.6vw, 2.4rem)', letterSpacing: 0 }}>{s.file}</h1>
        <div className="row">{s.checked ? <Tag fill>checked by Lean as shown</Tag> : <Tag>changed since Lean checked it</Tag>}<span className="mono muted">sha256 {s.sha256.slice(0, 16)}…</span></div>
      </header>
      <LeanCode code={s.text} numbers title={s.file} label={`The Lean source of ${s.file}`} />
    </>
  )
}

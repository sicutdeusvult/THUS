import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { inspectReceiptBytes, MAX_EVIDENCE_FILE, type LocalEvidenceResult } from '../lib/evidence-local.mjs'

const label = (value: string) => value.replaceAll('-', ' ')
function Finding({ title, value, tone, explanation }: { title: string; value: string; tone: 'ok' | 'bad' | 'unknown'; explanation: string }) {
  return <article><span className="muted small">{title}</span><strong className={`engine-state engine-${tone}`}>{value}</strong><p className="muted small">{explanation}</p></article>
}
function Results({ result }: { result: LocalEvidenceResult }) {
  const { report: r, issuer, source, rows } = result
  const external = r.independentlySuppliedDigest
  const cert = r.certificate
  return <section className="panel stack" aria-label="Local verification result">
    <h2 className="h2">Receipt inspection.</h2>
    {!r.ok && <p className="engine-alert" role="alert">A digest or internal consistency check failed. The reported observations below are untrusted.</p>}
    <div className="engine-evidence local-findings">
      <Finding title="Receipt payload digest" value={result.selfMatches ? 'Matches file digest' : 'Digest differs'} tone={result.selfMatches ? 'ok' : 'bad'} explanation="Recomputed from canonical JSON, not from the raw file bytes." />
      <Finding title="Independent expected digest" value={label(external)} tone={external === 'not-supplied' ? 'unknown' : external === 'matches' ? 'ok' : 'bad'} explanation="Only meaningful if the expected digest came from a trusted independent source." />
      <Finding title="Embedded certificate" value={label(cert.state)} tone={cert.state === 'matches-record' ? 'ok' : cert.state === 'differs-from-record' ? 'bad' : 'unknown'} explanation={cert.consistent ? 'Source and reported certificate fields are internally consistent. The recorded digest is still a receipt claim.' : 'Certificate bytes contradict the receipt’s certificate fields.'} />
      <Finding title="Mathematical proof" value="Not run locally" tone="unknown" explanation={`Receipt claims: ${label(r.reported.proof)}. No Lean code has been executed.`} />
      <Finding title="Chain readback" value="Historical claim" tone="unknown" explanation={`Receipt claims: ${label(r.reported.chain)} at ${r.reported.observedAt ?? 'unknown time'}. No current RPC check.`} />
      <Finding title="Issuer provenance" value="Unsigned" tone="unknown" explanation="A receipt digest is not a signature. Toolchain names and commit IDs are reported values, not authenticated identities." />
    </div>
    <dl className="engine-details">
      {([['Launch ID',r.reported.coin],['Generated',r.reported.generatedAt],['Actual receipt SHA-256',r.sha256],['Declared receipt SHA-256',result.declaredDigest],['Actual certificate SHA-256',cert.sha256],['Recorded certificate SHA-256',cert.recordedSha256],['Reported launchpad release',issuer.release],['Reported toolchain',issuer.toolchain],['Reported toolchain commit',issuer.commit]] as const).map(([k,v])=><div key={k}><dt>{k}</dt><dd className="mono">{v ?? 'Not available'}</dd></div>)}
    </dl>
    {rows.length > 0 && <details className="local-details"><summary>Reported chain comparisons ({rows.length})</summary><p className="muted small">Historical data supplied by the file, not observations made by this page.</p><div className="engine-compare">{rows.map((row,i)=><div className="engine-compare-row" key={i}><div><strong>{row.words}</strong><span className="muted small">{row.ok ? 'Reported match' : 'Reported difference'}</span></div><dl><div><dt>Expected</dt><dd className="mono">{row.want}</dd></div><div><dt>Observed</dt><dd className="mono">{row.got}</dd></div></dl></div>)}</div></details>}
    {source !== null && <details className="local-details"><summary>Inspect embedded Lean source</summary><p className="muted small">Read as text only. Never run untrusted Lean code outside a suitable isolated environment.</p><pre className="local-certificate mono">{source}</pre><button type="button" className="btn btn-ghost" onClick={()=>{const url=URL.createObjectURL(new Blob([source],{type:'text/plain;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='certificate.lean';a.click();window.setTimeout(()=>URL.revokeObjectURL(url),30000)}}>Save certificate.lean</button></details>}
    <p className="muted small">{r.scope} Independently review certificate semantics, confirm the recorded digest against a trusted chain observation, and use the native THUS Lean toolchain in isolation if you need to re-check the proof.</p>
  </section>
}

/** Standalone route: deliberately outside the wallet and API configuration providers. */
export function EvidenceExplorer() {
  const [file,setFile] = useState<File | null>(null)
  const [expected,setExpected] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [result,setResult] = useState<LocalEvidenceResult | null>(null)
  const reset = () => { setError(''); setResult(null) }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!file || busy) return
    reset(); setBusy(true)
    try {
      if (file.size === 0 || file.size > MAX_EVIDENCE_FILE) throw new Error('Choose a nonempty receipt of at most 4 MiB.')
      setResult(await inspectReceiptBytes(new Uint8Array(await file.arrayBuffer()), expected.trim().toLowerCase() || null))
    } catch (e) { setError(e instanceof Error ? e.message : 'Local inspection failed.') }
    finally { setBusy(false) }
  }
  return <main className="local-evidence">
    <header className="engine-hero"><div className="stack"><span className="engine-kicker">THUS / INDEPENDENT INSPECTION</span><h1 className="h1">Evidence Explorer.</h1><p className="lead">Bring your own receipt. Check its contents on your device.</p></div><Link className="btn btn-ghost" to="/engine">Back to Lean Engine</Link></header>
    <section className="panel stack">
      <p className="muted">No wallet or API connection is needed after this page loads. Selected files are not uploaded. The browser checks the versioned receipt digest and embedded certificate bytes; it does not authenticate the issuer, run proofs or verify live chain state.</p>
      <form className="stack local-form" onSubmit={submit}>
        <label htmlFor="evidence-file">THUS evidence receipt (.json, up to 4 MiB)</label>
        <input id="evidence-file" type="file" accept=".json,application/json" disabled={busy} onChange={ev=>{setFile(ev.target.files?.[0] ?? null);reset()}} />
        <label htmlFor="expected-receipt-digest">Expected receipt SHA-256 (optional)</label>
        <input id="expected-receipt-digest" className="mono" type="text" autoComplete="off" spellCheck={false} maxLength={70} value={expected} disabled={busy} onChange={ev=>{setExpected(ev.target.value);reset()}} placeholder="Digest from a trusted independent source" />
        <div className="engine-actions"><button className="btn btn-primary" type="submit" disabled={!file || busy}>{busy ? 'Checking locally…' : 'Inspect receipt'}</button><span className="muted small" role="status">{busy ? 'Computing SHA-256' : file ? 'File selected' : 'Select a receipt to begin'}</span></div>
      </form>
      {error && <p className="engine-alert" role="alert">{error}</p>}
      <p className="muted small">For independent software verification, review the client source or build and run it yourself. A page served by a website is still software supplied by that site.</p>
    </section>
    {result && <Results result={result}/>}
  </main>
}

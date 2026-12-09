import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { useAsync, usePolled, copy } from '../lib/hooks'
import { freshUsd, dollars, short } from '../lib/format'
import { Failed, Loading, Avatar } from '../components/Bits'
import type { Evidence, Markets } from '../lib/types'

const stamp = (s: string | null | undefined) => s && Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString() : 'Not available'
const label = (state: string) => state.replaceAll('-', ' ')
const checked = (v: string) => v === 'matches' || v === 'matches-record' || v === 'certificate-reported-checked'
const uncertain = (v: string) => !checked(v) && !v.startsWith('differs')
function State({ value }: { value: string }) { return <span className={`engine-state ${checked(value) ? 'engine-ok' : uncertain(value) ? 'engine-unknown' : 'engine-bad'}`}>{label(value)}</span> }
function Inspector({ e }: { e: Evidence }) {
  const [copied, setCopied] = useState(false)
  const certPath = `/api/coins/${encodeURIComponent(e.coin.id)}/certificate.lean`
  return <section className="panel stack engine-inspector" aria-label="Launch evidence">
    <div className="engine-heading"><div><p className="muted small">{e.coin.mode}{e.coin.sample ? ' · sample' : ''} / {e.coin.ticker}</p><h2 className="h2">{e.coin.name}</h2></div><Link className="btn btn-primary" to={`/coin/${e.coin.id}`}>Open coin / trade</Link></div>
    <div className="engine-evidence">
      <article><span className="muted small">Proof evidence</span><State value={e.proof.state}/><p className="small muted">{e.proof.state === 'launch-model-checked' ? 'The compiled Lean model checked the launch, not its certificate independently.' : 'The server’s stored certificate-check result, not a local re-check.'}</p></article>
      <article><span className="muted small">Certificate digest</span><State value={e.certificate.state}/><p className="small muted">Compares the certificate bytes to the digest in the launch record.</p></article>
      <article><span className="muted small">Configuration readback</span><State value={e.chain.at && Date.now() - Date.parse(e.chain.at) > 60000 ? 'stale observation' : e.chain.state}/><p className="small muted">{e.chain.at ? `Observed ${stamp(e.chain.at)}` : 'No fresh comparison available.'} Does not verify deployed bytecode.</p></article>
    </div>
    <dl className="engine-details">
      {([['Mint',e.coin.mint],['Curve pool',e.coin.pool],['Graduated pool',e.coin.graduatedPool],['Launch transaction',e.coin.signature],['Lean build',e.proof.kernel],['Kernel SHA-256',e.proof.kernelSha256],['Certificate SHA-256',e.certificate.sha256],['Recorded SHA-256',e.certificate.recordedSha256]] as const).map(([k,v]) => v && <div key={k}><dt>{k}</dt><dd className="mono">{v}</dd></div>)}
    </dl>
    <div className="engine-actions"><a className="btn btn-ghost" href={certPath} download>Download certificate</a><a className="btn btn-ghost" href={`/api/engine/receipt/${encodeURIComponent(e.coin.id)}`} download>Download evidence receipt</a><Link className="btn btn-ghost" to="/evidence">Inspect a receipt locally</Link><button type="button" className="btn btn-ghost" onClick={async()=>setCopied(await copy(JSON.stringify(e,null,2)))}>{copied ? 'Copied' : 'Copy evidence JSON'}</button><Link className="btn btn-ghost" to={`/coin/${e.coin.id}#proof`}>Read proof</Link></div>
    {e.chain.rows.length > 0 && <div className="engine-compare"><h3 className="h3">Plan vs chain</h3>{e.chain.rows.map(r => <div className="engine-compare-row" key={r.id}><div><strong>{r.words}</strong><span className={`engine-state ${r.ok ? 'engine-ok' : 'engine-bad'}`}>{r.ok ? 'Matches' : 'Differs'}</span></div><dl><div><dt>Expected</dt><dd className="mono">{r.want}</dd></div><div><dt>Observed</dt><dd className="mono">{r.got}</dd></div></dl></div>)}</div>}
    <p className="muted small">{e.scope}. A receipt is an unsigned historical snapshot with a digest; it does not certify fresh chain state or proof authenticity. Independently run the native THUS CLI on trusted certificate source to re-check a proof.</p>
  </section>
}

export function Engine() {
  const [params, setParams] = useSearchParams(); const selected = params.get('coin') || ''; const query = params.get('q') || ''; const [draft,setDraft] = useState(query)
  const status = usePolled(api.engine, [], 15000)
  const search = useAsync<Markets | null>(() => query ? api.coins(query,{limit:20}) : Promise.resolve(null),[query])
  const evidence = usePolled<Evidence | null>(() => selected ? api.evidence(selected) : Promise.resolve(null),[selected],selected ? 30000 : 0)
  const submit = (ev: FormEvent) => { ev.preventDefault(); const q = draft.trim(); setParams(q ? {q} : {}) }
  const s = status.data; const price = freshUsd(s?.usd.price)
  return <>
    <header className="engine-hero"><div className="stack"><span className="engine-kicker">THUS / VERIFICATION TOOLCHAIN</span><h1 className="h1">Lean Engine.</h1><p className="lead">Inspect the proof, the certificate, and what the chain actually says. No wallet needed.</p></div><Link className="btn btn-primary" to="/proofs">Theorem library</Link></header>
    {status.error && <p role="alert" className="engine-alert">Engine refresh failed. {s ? 'Showing previous observations. ' : ''}{status.error} <button type="button" className="btn btn-ghost" onClick={status.reload}>Retry</button></p>}
    {s ? <section className="engine-metrics" aria-label="Engine status">
      <article><span>Proof kernel</span><strong>{s.kernel.backend === 'lean' ? 'Lean' : 'Mirror'}</strong><small>{s.kernel.lean || 'Native checker unavailable'}</small></article>
      <article><span>Checked theorems</span><strong>{s.proofs.counts.proven}/{s.proofs.counts.theorems}</strong><small>{s.proofs.checked ? `Manifest ${stamp(s.proofs.checked.at)}` : 'No verified manifest'}</small></article>
      <article><span>Market indexer</span><strong>{!s.chain ? 'Preview' : !s.chain.tape.enabled ? 'Off' : s.chain.tape.historyErrors ? 'Partial' : s.chain.tape.lastPass ? 'Running' : 'Starting'}</strong><small>{s.chain ? `${s.chain.tape.trades.toLocaleString()} indexed · ${s.chain.tape.historyErrors} history errors` : 'Not connected to a chain'}</small></article>
      <article><span>SOL/USD estimate</span><strong>{price ? dollars(price.sol) : 'Unavailable'}</strong><small>{price ? `${price.source} · ${stamp(price.at)}` : label(s.usd.state)}</small></article>
    </section> : status.loading && <Loading what="Reading the engine" />}
    <section className="engine-tools" aria-label="Tools">
      <article className="panel stack"><span className="engine-kicker">01 / SCREENER</span><h2 className="h3">Discover markets.</h2><p className="muted">Browse THUS coins by market cap, volume, trades or holders. Partial history stays marked.</p><div className="engine-actions"><Link className="btn btn-ghost" to="/?sort=volume">Volume</Link><Link className="btn btn-ghost" to="/?sort=holders">Holders</Link><Link className="btn btn-ghost" to="/?sort=trades">Trades</Link></div></article>
      <article className="panel stack"><span className="engine-kicker">02 / DEX</span><h2 className="h3">Trade on existing pools.</h2><p className="muted">Find the launch, review its rules and open its original Meteora curve or graduated pool trading interface.</p><div className="engine-actions"><Link className="btn btn-ghost" to="/">Find a market</Link><Link className="btn btn-ghost" to="/dex-lab">Offline DEX Lab</Link></div></article>
      <article className="panel stack"><span className="engine-kicker">03 / OBSERVER</span><h2 className="h3">Check program builds.</h2><p className="muted">{s?.chain ? `Program test coverage: ${s.chain.programs}.` : 'Program coverage is available on a connected chain.'} This is not a voting validator.</p><div className="engine-actions"><Link className="btn btn-primary" to="/guard">Open THUS Guard</Link><Link className="btn btn-ghost" to="/proofs">View program evidence</Link></div></article>
    </section>
    <section className="panel stack"><span className="engine-kicker">04 / EXPLORER</span><h2 className="h2">Inspect a launch.</h2><form className="engine-search" role="search" onSubmit={submit}><input aria-label="Launch name, ticker, ID, mint or pool" type="search" value={draft} maxLength={100} onChange={ev=>setDraft(ev.target.value)} placeholder="Name, ticker, ID, mint or pool"/><button className="btn btn-primary" type="submit" disabled={!draft.trim()}>Search</button></form>
      {query && search.loading ? <Loading what="Searching launches"/> : query && search.error ? <Failed error={search.error} retry={search.reload}/> : query && search.data ? <div className="engine-results">{search.data.coins.length ? search.data.coins.map(c=><Link className="engine-result" key={c.id} aria-current={selected===c.id?'true':undefined} to={`/engine?q=${encodeURIComponent(query)}&coin=${encodeURIComponent(c.id)}`}><Avatar image={c.image} ticker={c.ticker} size={34}/><span><strong>{c.name}</strong><small className="muted">{c.ticker} · {c.mint ? short(c.mint) : c.id}</small></span><span className="engine-result-go">Inspect ›</span></Link>) : <p className="muted">No matching THUS launches. This explorer is scoped to the launchpad registry.</p>}{search.data.total>20 && <Link to={`/?q=${encodeURIComponent(query)}`}>All {search.data.total} matches in Markets</Link>}</div> : null}
    </section>
    {selected && evidence.loading && !evidence.data && <Loading what="Reading launch evidence"/>}
    {selected && evidence.error && <Failed error={evidence.error} retry={evidence.reload}/>}
    {selected && evidence.data && <Inspector key={evidence.data.coin.id} e={evidence.data}/>}
    {s && <section className="panel stack"><h2 className="h3">Price provider health</h2><p className="muted small">Independent display estimates; quotes and trading never depend on these providers. Last observation expires after ten minutes.</p><div className="engine-providers">{s.usd.providers.map(p=><article key={p.host}><strong>{p.host}</strong><span>{p.lastError ? `${p.lastError} · retry ${stamp(p.retryAt)}` : p.lastSuccess ? `Last success ${stamp(p.lastSuccess)}` : 'Standby'}</span></article>)}</div></section>}
    <section className="panel stack"><span className="engine-kicker">05 / EVIDENCE EXPLORER</span><h2 className="h2">Check a receipt independently.</h2><p className="muted">Inspect a local JSON receipt, its embedded Lean source, and its SHA-256 digest. No wallet, file upload or live chain query is required.</p><div className="engine-actions"><Link className="btn btn-primary" to="/evidence">Open Evidence Explorer</Link></div></section>
    <section className="panel stack engine-developer"><span className="engine-kicker">06 / DEVELOPERS</span><h2 className="h2">Proofs, from the terminal.</h2><p className="muted">Use the network CLI to inspect this service, and THUS Lean’s native CLI to check trusted local proofs.</p><pre className="mono">{`THUS_URL=${window.location.origin} npm run thus -- status\nnpm run thus -- inspect <id-or-mint>\nthus identity\nthus audit Thus\nthus check certificate.lean`}</pre><div className="engine-actions"><a className="btn btn-ghost" href="https://github.com/sicutdeusvult/thus-lean" target="_blank" rel="noreferrer">THUS Lean source</a><a className="btn btn-ghost" href="https://github.com/solana-foundation/leanprover-solanalib" target="_blank" rel="noreferrer">Solanalib research</a></div><p className="muted small">Foundation integration is an isolated research workspace, not a live runtime verifier.</p></section>
  </>
}

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { usePolled } from '../lib/hooks'
import { Failed, Loading } from '../components/Bits'
import type { GuardFreshness, GuardStatus } from '../lib/types'

const stamp = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Not observed'
const shown = (value: string | number | null) => value === null ? 'None' : String(value)
function Tag({ text, tone = 'unknown' }: { text: string; tone?: 'ok' | 'bad' | 'unknown' }) {
  return <span className={`engine-state engine-${tone}`}>{text}</span>
}
const fresh = (state: GuardFreshness, observedAt: string | null, seconds: number, transportError: boolean) => {
  const age = Date.now()-Date.parse(observedAt || '')
  return !transportError && state === 'fresh' && Number.isFinite(age) && age >= -60000 && age <= seconds*1000
}
function Details({ rows }: { rows: [string, string | number | null][] }) {
  return <dl className="engine-details">{rows.map(([k,value])=><div key={k}><dt>{k}</dt><dd className="mono">{shown(value)}</dd></div>)}</dl>
}
function ProgramCard({ p, seconds, failed }: { p: GuardStatus['programs'][number]; seconds: number; failed: boolean }) {
  const current = fresh(p.state,p.last?.observedAt ?? null,seconds,failed)
  const v = p.last
  const rows: [string,string|number|null][] = [['Program',p.program],['Pinned normalized SHA-256',p.pinnedExec]]
  if (v) rows.push(['Observed at',stamp(v.observedAt)],['Finalized context slot',v.contextSlot],['Loader',v.loader],['ProgramData',v.programData],['Deployment slot',v.deploymentSlot],['Upgrade authority',v.authority],['Observed normalized SHA-256',v.exec],['Full executable-region SHA-256',v.rawSha256],['Normalized / raw byte lengths',`${v.bytes} / ${v.rawBytes}`])
  return <article className="panel stack guard-program">
    <div className="engine-heading"><h3 className="h3">{p.name}</h3><Tag text={current ? 'Finalized observation' : v ? 'Historical only' : p.state === 'disabled' ? 'Disabled' : 'Unavailable'} tone={current ? 'ok' : 'unknown'}/></div>
    <div className="guard-tags">
      <Tag text={current ? p.codeMatch === 'matches-pinned' ? 'Matches pinned test build' : p.codeMatch === 'differs-from-pinned' ? 'Differs from pinned build' : 'Code match unknown' : 'Code match unknown'} tone={current ? p.codeMatch === 'matches-pinned' ? 'ok' : p.codeMatch === 'differs-from-pinned' ? 'bad' : 'unknown' : 'unknown'}/>
      <Tag text={current ? p.codeAuthority === 'no-upgrade-authority' ? 'No upgrade authority' : p.codeAuthority === 'upgrade-authority-present' ? 'Upgrade authority present' : 'Authority unknown' : 'Authority unknown'} tone={current && p.codeAuthority === 'upgrade-authority-present' ? 'bad' : 'unknown'}/>
      <Tag text="Bytecode proof not established"/>
    </div>
    {p.problem && <p className="muted small" role="status">{p.problem}</p>}
    <Details rows={rows}/>
    <p className="muted small">A matching normalized hash identifies the pinned test build, not a fully proven executable. An absent upgrade authority does not freeze dependencies or token policies.</p>
  </article>
}
function MintCard({ m, seconds, failed }: { m: GuardStatus['mints'][number]; seconds: number; failed: boolean }) {
  const current = fresh(m.state,m.last?.observedAt ?? null,seconds,failed), v=m.last
  const rows: [string,string|number|null][] = [['Mint',m.mint],['Expected raw supply',m.wantSupply]]
  if (v) rows.push(['Observed at',stamp(v.observedAt)],['Finalized context slot',v.contextSlot],['Token program',v.owner],['Raw supply',v.supply],['Decimals',v.decimals],['Mint authority',v.mintAuthority],['Freeze authority',v.freezeAuthority])
  return <article className="panel stack guard-program">
    <div className="engine-heading"><div><p className="small muted">{m.ticker}</p><h3 className="h3">{m.name}</h3></div><Tag text={current ? m.configuration === 'matches' ? 'Mint fields match plan' : m.configuration === 'differs' ? 'Mint fields differ' : 'Plan unavailable' : v ? 'Historical only' : 'Unavailable'} tone={current ? m.configuration === 'matches' ? 'ok' : m.configuration === 'differs' ? 'bad' : 'unknown' : 'unknown'}/></div>
    {m.problem && <p className="muted small">{m.problem}</p>}
    <Details rows={rows}/>
    <Link className="btn btn-ghost" to={`/engine?q=${encodeURIComponent(m.mint)}&coin=${encodeURIComponent(m.id)}`}>Pool configuration readback (confirmed)</Link>
    <p className="muted small">A supply difference may reflect burns or other legitimate activity. This is not a vault solvency, delegate or withdrawal check.</p>
  </article>
}
export function Guard() {
  const query=usePolled(api.guard,[],15000)
  const [filter,setFilter]=useState('')
  const [page,setPage]=useState(0)
  const s=query.data
  const matches=(s?.mints ?? []).filter(m=>`${m.name} ${m.ticker} ${m.mint}`.toLowerCase().includes(filter.trim().toLowerCase()))
  const pages=Math.max(1,Math.ceil(matches.length/8)), active=Math.min(page,pages-1)
  const failed=Boolean(query.error)
  return <>
    <header className="engine-hero"><div className="stack"><span className="engine-kicker">THUS / READ-ONLY OBSERVATION</span><h1 className="h1">Guard.</h1><p className="lead">Observe program identity, upgrade authority and token configuration. Keep every unknown visible.</p></div><Link className="btn btn-ghost" to="/engine">Lean Engine</Link></header>
    {query.error && <p className="engine-alert" role="alert">Refresh failed. {s ? 'All displayed observations are historical. ' : ''}{query.error}</p>}
    {!s && (query.loading ? <Loading what="Reading Guard"/> : query.error ? <Failed error={query.error} retry={query.reload}/> : null)}
    {s && <>
      <section className="panel stack"><div className="engine-heading"><div><span className="engine-kicker">OBSERVATION STATUS</span><h2 className="h2">{s.enabled ? s.cluster : 'Guard disabled'}</h2></div><button className="btn btn-ghost" onClick={query.reload} disabled={query.loading}>Refresh view</button></div><p className="muted">{s.scope}</p><p className="small muted">RPC-reported finalized commitment · {s.scanning ? 'Scan in progress' : `Last attempt: ${stamp(s.checkedAt)}`} · Automatic scan every {s.everyMinutes} minutes. Data expires after {Math.floor(s.maxAgeSeconds/60)} minutes. Refresh does not bypass the scan interval.</p></section>
      {s.enabled && <>
        <section className="stack"><h2 className="h2">Programs.</h2><p className="muted small">Pinned release identity is distinct from the existing nightly test monitor. See <Link to="/proofs">program test coverage</Link>.</p><div className="guard-grid">{s.programs.map(p=><ProgramCard key={p.program} p={p} seconds={s.maxAgeSeconds} failed={failed}/>)}</div></section>
        <section className="stack"><h2 className="h2">Mint configuration.</h2><p className="muted small">Monitoring {s.coverage.monitoredMints} of {s.coverage.registeredMints} registered mints, newest first. {s.coverage.omittedMints > 0 ? `${s.coverage.omittedMints} older mints are outside this bounded scan.` : 'All registered mints fit within this scan.'} Only legacy SPL mints are decoded. Pool configuration is inspected separately through the existing confirmed readback.</p><input className="guard-filter" type="search" aria-label="Filter monitored mints" placeholder="Search name, ticker or mint" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0)}}/><div className="guard-grid">{matches.slice(active*8,active*8+8).map(m=><MintCard key={m.mint} m={m} seconds={s.maxAgeSeconds} failed={failed}/>)}</div>{!matches.length && <p className="muted">No matching monitored mints.</p>}{pages>1 && <div className="engine-actions"><button className="btn btn-ghost" disabled={active===0} onClick={()=>setPage(active-1)}>Previous</button><span>Page {active+1} of {pages}</span><button className="btn btn-ghost" disabled={active+1>=pages} onClick={()=>setPage(active+1)}>Next</button></div>}</section>
        <section className="panel stack"><h2 className="h2">Observed changes.</h2><p className="muted small">Up to 60 changes across successful observations of code, deployment metadata, and mint fields. First observations establish a baseline. No changes recorded does not prove that no changes occurred between scans.</p>{s.changes.length ? s.changes.map((c,i)=><details className="guard-change" key={`${c.address}-${c.at}-${i}`}><summary><strong>{c.kind === 'program' ? 'Program' : 'Mint'} · {c.fields.map(f=>f.field).join(', ')}</strong><span className="muted small">{stamp(c.at)} · slot {c.contextSlot}</span></summary><p className="mono small">{c.address}</p><div className="engine-compare">{c.fields.map(f=><div className="engine-compare-row" key={f.field}><strong>{f.field}</strong><dl><div><dt>Previous</dt><dd className="mono">{shown(f.before)}</dd></div><div><dt>Observed</dt><dd className="mono">{shown(f.after)}</dd></div></dl></div>)}</div></details>) : <p className="muted">No changes recorded.</p>}</section>
      </>}
      <p className="muted small">Guard never signs, sends, freezes, upgrades or changes the existing launch hold policy. A future frozen protocol requires separate proof-to-code correspondence, dependency and token-authority checks, live solvency checks, and independent review.</p>
    </>}
  </>
}

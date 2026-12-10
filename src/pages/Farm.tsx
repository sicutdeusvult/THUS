import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { SideMenu, BottomBar } from '../components/Navigation'
import { Dots } from '../components/Dots'
import '../styles/farm.css'

type Snapshot = {
  slot: number
  observedAt: string
  phase: 'uninitialized' | 'initialized' | 'closed'
  startUnix: number | null
}

function readSnapshot(value: unknown): Snapshot | null {
  if (!value || typeof value !== 'object') return null
  const data = value as Record<string, unknown>
  const { phase, slot, observedAt, startUnix } = data
  if (data.schema !== 1 || data.scope !== 'mainnet-finalized' ||
      data.depositsEnabled !== false || data.programMatch !== true ||
      typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot <= 0 ||
      typeof observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(observedAt) ||
      !Number.isFinite(Date.parse(observedAt)) ||
      new Date(observedAt).toISOString() !== observedAt.replace(/(\.\d{3})?Z$/, (_, ms) => (ms || '.000') + 'Z')) return null
  if (phase === 'uninitialized' && startUnix === null) return { phase, slot, observedAt, startUnix }
  if ((phase === 'initialized' || phase === 'closed') && typeof startUnix === 'number' &&
      Number.isSafeInteger(startUnix) && startUnix > 0 && startUnix * 1000 <= Date.parse(observedAt)) {
    return { phase, slot, observedAt, startUnix }
  }
  return null
}

function utc(time: string | number) {
  return new Date(time).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
}

function Observation({ snapshot }: { snapshot: Snapshot }) {
  const { phase, slot, observedAt, startUnix } = snapshot
  const title = { uninitialized: 'Awaiting initialization', initialized: 'Farm initialized', closed: 'Farm closed' }
  return <>
    <p className="h2">{title[phase]}</p>
    <p>{startUnix === null ? 'No confirmed start date.' : <>Campaign start · <time dateTime={new Date(startUnix * 1000).toISOString()}>{utc(startUnix * 1000)}</time></>}</p>
    <dl className="farm-meta">
      <div><dt>Observed</dt><dd><time dateTime={observedAt}>{utc(observedAt)}</time></dd></div>
      <div><dt>Finalized slot</dt><dd>{slot}</dd></div>
    </dl>
  </>
}

export function Farm() {
  useEffect(() => { window.scrollTo(0, 0) }, [])
  const [attempt, setAttempt] = useState(0)
  const [snapshot, setSnapshot] = useState<Snapshot | null | 'loading'>('loading')

  useEffect(() => {
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      controller.abort()
      setSnapshot(null)
    }, 10_000)
    async function check() {
      try {
        const response = await fetch('/api/farm/status', {
          method: 'GET', cache: 'no-store', redirect: 'error', signal: controller.signal,
        })
        const result = response.ok ? readSnapshot(await response.json()) : null
        if (!controller.signal.aborted) setSnapshot(result)
      } catch {
        if (!controller.signal.aborted) setSnapshot(null)
      } finally {
        window.clearTimeout(timeout)
      }
    }
    void check()
    return () => { window.clearTimeout(timeout); controller.abort() }
  }, [attempt])

  return <div className="app farm-shell">
    <header className="header between">
      <Link className="brand" aria-label="Back to markets" to="/"><Dots size={38} /><span>THUS</span></Link>
      <span className="farm-label">Read only</span>
    </header>
    <div className="body">
      <SideMenu live />
      <main className="main" id="main">
        <div className="farm-page">
          <section className="farm-notice" aria-labelledby="farm-title">
            <h1 className="h1" id="farm-title">THUS Farm V2</h1>
            <h2 className="h3" id="farm-availability">Deposits unavailable</h2>
            <p>Do not send THUS directly. Direct transfers do not count as deposits and may be unrecoverable.</p>
          </section>
          <div className="farm-grid">
            <section className="paper stack-lg" aria-labelledby="farm-status">
              <div className="row between">
                <h2 id="farm-status" className="farm-label">Mainnet snapshot</h2>
                <button className="btn btn-ghost" type="button" disabled={snapshot === 'loading'}
                  onClick={() => { setSnapshot('loading'); setAttempt(n => n + 1) }}>Refresh</button>
              </div>
              <div role="status" aria-atomic="true" className="stack">
                {snapshot === 'loading' ? <p>Checking finalized state…</p> : snapshot ?
                  <Observation snapshot={snapshot} /> :
                  <><p className="h2">Status unavailable</p><p>We couldn’t verify the Farm state. Try refreshing in a moment.</p></>}
              </div>
              <p className="muted small farm-note">Initialization alone does not confirm launch approval. Deposits remain unavailable here.</p>
            </section>
            <section className="panel stack-lg" aria-labelledby="farm-terms">
              <h2 id="farm-terms" className="h3">Campaign terms</h2>
              <dl className="farm-terms">
                <div><dt>Required reserve</dt><dd>60,000,000 THUS</dd></div>
                <div><dt>Duration</dt><dd>365 days</dd></div>
                <div><dt>Per wallet</dt><dd>300,000–500,000 THUS</dd></div>
                <div><dt>Withdrawal delay</dt><dd>7 days from first request</dd></div>
              </dl>
              <p className="muted small">These terms do not confirm that the reserve has been funded.</p>
            </section>
          </div>
          <section className="farm-guide" aria-labelledby="farm-guide">
            <h2 className="h3" id="farm-guide">How the campaign works</h2>
            <ol>
              <li><strong>Activation</strong> The 365-day clock starts when the full reward reserve is funded through the Farm program.</li>
              <li><strong>Deposits and claims</strong> Each wallet can have one active position. Rewards accrue only for time in the campaign and can be claimed separately.</li>
              <li><strong>Withdrawal</strong> A withdrawal request starts a seven-day wait. A second action returns the full principal and any unclaimed rewards.</li>
            </ol>
          </section>
        </div>
      </main>
    </div>
    <BottomBar live />
  </div>
}

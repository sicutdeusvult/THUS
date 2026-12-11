import { lazy, Suspense, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { SideMenu, BottomBar } from '../components/Navigation'
import { Dots } from '../components/Dots'
import { FARM_WALLET_RELEASED, DAY, TERM, depositRaw, previewPosition, readTotals, thus, type Totals } from '../lib/farm-position.mjs'
import '../styles/farm.css'

const Wallet = lazy(() => import('../components/FarmWallet').then(m => ({ default: m.FarmWallet })))

type Snapshot = {
  slot: number
  observedAt: string
  phase: 'uninitialized' | 'initialized' | 'closed'
  startUnix: number | null
  clockUnix: number
  totals: Totals | null
}

function readSnapshot(value: unknown): Snapshot | null {
  if (!value || typeof value !== 'object') return null
  const data = value as Record<string, unknown>
  const { phase, slot, observedAt, startUnix, clockUnix } = data
  if (data.schema !== 1 || data.scope !== 'mainnet-finalized' ||
      data.programMatch !== true ||
      typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot <= 0 ||
      typeof observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(observedAt) ||
      !Number.isFinite(Date.parse(observedAt)) ||
      new Date(observedAt).toISOString() !== observedAt.replace(/(\.\d{3})?Z$/, (_, ms) => (ms || '.000') + 'Z')) return null
  if (typeof clockUnix !== 'number' || !Number.isSafeInteger(clockUnix) || clockUnix <= 0 || clockUnix > 253402300799 - TERM) return null
  const enabled = FARM_WALLET_RELEASED && phase === 'initialized'
  if ((data.walletEnabled ?? false) !== enabled ||
      data.depositsEnabled !== (enabled && typeof startUnix === 'number' && clockUnix - startUnix < TERM)) return null
  if (phase === 'uninitialized' && startUnix === null && data.totals === null)
    return { phase, slot, observedAt, startUnix, clockUnix, totals: null }
  if ((phase === 'initialized' || phase === 'closed') && typeof startUnix === 'number' &&
      Number.isSafeInteger(startUnix) && startUnix > 0 && startUnix <= clockUnix && startUnix * 1000 <= Date.parse(observedAt)) {
    const totals = readTotals(data.totals, phase === 'closed')
    if (!totals || (phase === 'closed' && clockUnix - startUnix < TERM)) return null
    return { phase, slot, observedAt, startUnix, clockUnix, totals }
  }
  return null
}

function utc(time: string | number) {
  return new Date(time).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
}

function Observation({ snapshot }: { snapshot: Snapshot }) {
  const { phase, slot, observedAt, startUnix } = snapshot
  const ended = startUnix !== null && snapshot.clockUnix >= startUnix + TERM
  const title = { uninitialized: 'Awaiting initialization', initialized: ended ? 'Reward period ended' : 'Farm initialized', closed: 'Farm closed' }
  return <>
    <p className="h2">{title[phase]}</p>
    <p>{startUnix === null ? 'No confirmed start date.' : <>Campaign start · <time dateTime={new Date(startUnix * 1000).toISOString()}>{utc(startUnix * 1000)}</time></>}</p>
    {startUnix !== null && <p>Reward period ends · {utc((startUnix + TERM) * 1000)}</p>}
    <dl className="farm-meta">
      <div><dt>Observed</dt><dd><time dateTime={observedAt}>{utc(observedAt)}</time></dd></div>
      <div><dt>Finalized slot</dt><dd>{slot}</dd></div>
    </dl>
  </>
}

function Ledger({ totals }: { totals: Totals }) {
  return <section className="farm-guide" id="farm-ledger" aria-labelledby="ledger-title">
    <h2 id="ledger-title" className="h3">Campaign balances</h2>
    <dl className="farm-balances">
      <div><dt>Deposited principal</dt><dd>{thus(totals.principal)}</dd></div>
      <div><dt>Uncommitted rewards</dt><dd>{thus(totals.free)}</dd></div>
      <div><dt>Reserved for positions</dt><dd>{thus(totals.reserved)}</dd></div>
      <div><dt>Paid to users</dt><dd>{thus(totals.paid)}</dd></div>
      {totals.recovered > 0n && <div><dt>Recovered by treasury</dt><dd>{thus(totals.recovered)}</dd></div>}
    </dl>
    <p className="muted small">These totals come from the Farm ledger. Direct transfers to a vault are excluded.</p>
  </section>
}

function Preview({ snapshot }: { snapshot: Snapshot }) {
  const [amount, setAmount] = useState('300000')
  const [days, setDays] = useState(30)
  const opening = snapshot.startUnix === null ? 0 : snapshot.clockUnix - snapshot.startUnix
  if (opening >= TERM || snapshot.phase === 'closed') return null
  const result = previewPosition(amount, opening, days, snapshot.totals)
  return <section id="farm-preview" className="farm-preview" aria-labelledby="preview-label">
    <div className="stack">
      <h2 className="h2" id="preview-label">Preview a position</h2>
      <p className="muted">{snapshot.startUnix === null ? 'This example assumes a deposit at campaign start.' :
        'This example assumes a new position at the finalized snapshot time.'} Your inputs stay in this browser. No funds move.</p>
      <label className="field" htmlFor="farm-amount">
        <span>Example deposit in THUS</span>
        <input id="farm-amount" inputMode="decimal" autoComplete="off" value={amount}
          aria-invalid={depositRaw(amount) === null} aria-describedby="farm-preview-result"
          onChange={e => setAmount(e.target.value)} />
      </label>
      <label className="stack" htmlFor="farm-days">
        <span className="row between"><strong>Days until withdrawal request</strong><strong>{days}</strong></span>
        <input type="range" id="farm-days" min="0" max="365" step="1" value={days}
          onChange={e => setDays(Number(e.target.value))} />
      </label>
    </div>
    <div className="panel stack" id="farm-preview-result" aria-live="polite" aria-atomic="true">
      {'error' in result ? <p className="bad">{result.error}</p> : <>
        <h3 className="farm-label">Estimated total rewards</h3>
        <p className="h2">{thus(result.earned)}</p>
        <dl className="farm-terms">
          <div><dt>Earned by request</dt><dd>{thus(result.atRequest)}</dd></div>
          <div><dt>During the seven-day wait</dt><dd>{thus(result.afterClaim)}</dd></div>
          <div><dt>Earliest withdrawal</dt><dd>{(result.exit - opening) / DAY} days after deposit</dd></div>
        </dl>
        <p className="muted small">Assumes withdrawal as soon as eligible. Rewards accrue at 0.1% per day until withdrawal or campaign end, whichever comes first. Actual payouts are not guaranteed.</p>
      </>}
    </div>
  </section>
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

  const ready = FARM_WALLET_RELEASED && snapshot && snapshot !== 'loading' && snapshot.phase === 'initialized' ? snapshot : null
  return <div className="app farm-shell">
    <header className="header between">
      <Link className="brand" aria-label="Back to markets" to="/"><Dots size={38} /><span>THUS</span></Link>
      <span className="farm-label">{ready ? 'Mainnet' : 'Read only'}</span>
    </header>
    <div className="body">
      <SideMenu live />
      <main className="main" id="main">
        <div className="farm-page">
          <section className="farm-notice" aria-labelledby="farm-title">
            <h1 className="h1" id="farm-title">THUS Farm V2</h1>
            <h2 className="h3" id="farm-availability">{ready && ready.startUnix !== null && ready.clockUnix - ready.startUnix < TERM ? 'Manage your position' : 'Deposits unavailable'}</h2>
            <p>Do not send THUS directly. Direct transfers do not count as deposits and may be unrecoverable.</p>
          </section>
          {ready && <Suspense fallback={<p>Loading wallet controls…</p>}><Wallet minSlot={ready.slot} /></Suspense>}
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
              {!ready && <p className="muted small farm-note">Initialization alone does not confirm launch approval. Deposits remain unavailable here.</p>}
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
          {snapshot && snapshot !== 'loading' && <>
            {snapshot.totals && <Ledger totals={snapshot.totals} />}
            <Preview snapshot={snapshot} />
          </>}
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

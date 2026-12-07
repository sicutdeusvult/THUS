// What is tested, not proven: the builds of Meteora's programs the chain holds right now, whether THUS's tests have run against them,
// and what the nightly random tests last reported. A preview server launches nothing on a chain and shows none of this.
import { api } from '../lib/api'
import { useMode } from '../lib/app'
import { ago, count, day } from '../lib/format'
import { useAsync } from '../lib/hooks'
import type { NightRecord, NightSet, Nightly, ProgramRow, Programs } from '../lib/types'
import { Address, Facts } from './Bits'

/** What is said of one program's build. */
function stateWords(p: ProgramRow): string {
  if (p.state === 'unread') return p.problem ? `Not read yet: ${p.problem}.` : 'Not read yet.'
  if (p.state === 'untested') return "THUS's tests have not run against this build."
  if (p.tested?.by === 'nightly') return `The nightly tests ran against this build${p.tested.at ? ` on ${day(p.tested.at)}` : ''}.`
  return 'The tests of this release ran against this build.'
}

function Program({ p, account }: { p: ProgramRow; account: (address: string) => string }) {
  return (
    <li>
      <span className="dot" data-on={p.state === 'tested'} aria-hidden="true" />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="rule-words"><strong>{p.name}.</strong> {p.does}</div>
        <div className="rule-meta">
          <span>{stateWords(p)}</span>
          {p.state !== 'unread' && p.deployedAt && <span>Last deployed {day(p.deployedAt)}</span>}
          {p.state !== 'unread' && <span>{p.upgradeable ? 'Can still be replaced' : 'Can never be replaced'}</span>}
        </div>
        {p.state !== 'unread' && (
          <details className="more">
            <summary>The build</summary>
            <Facts rows={[
              ['Program', <a key="a" href={account(p.program)} target="_blank" rel="noreferrer" className="mono">{p.program}</a>],
              p.exec ? ['SHA-256 of its code', <span key="e" className="mono">{p.exec}</span>] : null,
              p.bytes ? ['Size of its code', `${count(p.bytes)} bytes`] : null,
              p.slot ? ['Last deployed at slot', count(p.slot)] : null,
              ['Who can replace it', p.authority ? <Address key="u" value={p.authority} /> : 'nobody'],
              p.tested?.by === 'release' ? ['Tested build from', p.tested.source] : null,
              p.tested?.by === 'nightly' && p.tested.run ? ['Run', <a key="r" href={p.tested.run} target="_blank" rel="noreferrer">the log of that night</a>] : null,
            ]} />
          </details>
        )}
      </div>
    </li>
  )
}

/** One set of builds a night ran against, in a sentence and a few numbers. */
function Night({ set, record }: { set: NightSet; record: NightRecord }) {
  const which = set.from === 'mainnet' ? 'the builds mainnet held that night' : 'the builds this release was written against'
  if (set.problem) return <p className="bad" role="alert">The run against {which} could not be made: {set.problem}.</p>
  const tests = set.tests
  return (
    <div className="stack">
      <p>
        Against {which}: <strong>{count(set.trades)} random trades</strong> on {count(set.launches)} random launches, {count(set.compared)} numbers compared, and{' '}
        <strong>{set.differences === 0 ? 'no difference' : `${count(set.differences)} ${set.differences === 1 ? 'difference' : 'differences'}`}</strong>.
      </p>
      {set.differences > 0 && set.first && <p className="bad" role="alert">The first difference: <span className="mono">{JSON.stringify(set.first)}</span></p>}
      <Facts rows={[
        ['Random launches', count(set.launches)],
        ['Random trades', count(set.trades)],
        ['Coins taken to graduation', count(set.graduations)],
        ['Trades the pool turned away', count(set.refused)],
        ['Numbers compared', count(set.compared)],
        ['Differences', count(set.differences)],
        tests ? ['Fixed tests', tests.fail === 0 ? `${count(tests.pass)} of ${count(tests.pass + tests.fail)} passed` : `${count(tests.fail)} of ${count(tests.pass + tests.fail)} failed`] : null,
        ['Seed', <span key="s" className="mono">{record.seed}</span>],
      ]} />
    </div>
  )
}

function Nights({ n }: { n: Nightly }) {
  const r = n.latest
  return (
    <div className="stack">
      <h3 className="h3">Random tests, every night</h3>
      <p className="muted">
        Each night a job launches random coins and makes random trades through Meteora's own programs on a local chain. Every number is compared three ways: what the program did, what the Lean model says, and what Meteora's SDK quoted. A difference of one lamport counts.
      </p>
      {r
        ? <>
          <p className="muted">Last reported {day(r.at)} ({ago(r.at)}), by THUS's own nightly job{r.run ? <>: <a href={r.run} target="_blank" rel="noreferrer">the log of that run</a></> : ''}.</p>
          {r.sets.map((s, i) => <Night key={i} set={s} record={r} />)}
          {n.nights.length > 1 && (
            <details className="more">
              <summary>The nights before</summary>
              <Facts rows={n.nights.slice(1, 15).map(x => [day(x.at), `${count(x.trades)} trades, ${x.differences === 0 && x.clean ? 'no difference' : x.differences ? `${count(x.differences)} differences` : 'not a clean run'}`] as const)} />
            </details>
          )}
        </>
        : <p className="muted">No night has reported yet.</p>}
    </div>
  )
}

export function Tested() {
  const { live, chain } = useMode()
  const programs = useAsync<Programs | null>(() => (live ? api.programs() : Promise.resolve(null)), [live])
  const nightly = useAsync<Nightly | null>(() => (live ? api.nightly() : Promise.resolve(null)), [live])
  const v = programs.data; const n = nightly.data
  if (!live || !chain || !v || !v.enabled) return null
  const account = (address: string) => `${chain.explorer.account}${address}${chain.explorer.suffix}`
  return (
    <section id="chain" className="paper stack" aria-labelledby="chain-title" style={{ scrollMarginTop: 16 }}>
      <h2 id="chain-title" className="h2">What runs on chain</h2>
      <p className="muted">
        A coin's pool is run by Meteora's programs, and Meteora can replace them. The theorems on this page are about the rule and the numbers THUS writes into a pool. That a program follows them is tested, not proven, and it is tested one build at a time.
        {v.checkedAt ? ` This is what the chain held ${ago(v.checkedAt)}.` : ''}
      </p>
      <ul className="rules">{v.programs.map(p => <Program key={p.id} p={p} account={account} />)}</ul>
      {n?.enabled && <Nights n={n} />}
    </section>
  )
}

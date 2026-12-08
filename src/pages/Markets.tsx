import { freshUsd } from '../lib/format'
// The front page: every coin launched here, the largest market cap first. A coin shows what it is, how it was launched (its badges), and
// what its pool and its tape say of the last day. On a preview server the same list shows the launches with their rules alone.
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { useConfig, useMode } from '../lib/app'
import { ago, countShort, moved, pct, solShort, usdOf } from '../lib/format'
import { useDebounced, usePolled } from '../lib/hooks'
import type { CoinRow, Usd } from '../lib/types'
import { Avatar, Failed, Loading } from '../components/Bits'
import { Badges, badgesOf } from '../components/Badges'
import { Spark } from '../components/Spark'
import { Pagination } from '../components/Pagination'
const PAGE_SIZE = 24

type Sort = 'cap' | 'volume' | 'new' | 'trades' | 'holders'
type Show = '' | 'curve' | 'graduated'
type Layout = 'cards' | 'rows'
const SORTS: readonly (readonly [Sort, string])[] = [['cap', 'Market cap'], ['volume', 'Volume'], ['trades', 'Trades'], ['holders', 'Holders'], ['new', 'Newest']]
const SHOWS: readonly (readonly [Show, string])[] = [['', 'All'], ['curve', 'On the curve'], ['graduated', 'Graduated']]
const LAYOUT_KEY = 'thus.markets.layout'
/** The layout the visitor chose last time, where the browser keeps such things. */
const savedLayout = (): Layout => { try { return window.localStorage.getItem(LAYOUT_KEY) === 'rows' ? 'rows' : 'cards' } catch { return 'cards' } }

/** How far a coin moved, with the direction in a mark and in words, never in color alone. */
export function Move({ change }: { change: number | null | undefined }) {
  const m = moved(change); if (!m) return <span className="muted">not known</span>
  return <span className={`move move-${m.dir}`}>{m.dir !== 'flat' && <i aria-hidden="true" />}<span className="sr-only">{m.dir === 'up' ? 'up ' : m.dir === 'down' ? 'down ' : ''}</span>{m.text}</span>
}
/** How many wallets hold a coin, as far as the server has counted. */
export const holdersText = (c: { holders?: number | null; holdersMore?: boolean; holdersError?: boolean }) => (c.holders === null || c.holders === undefined ? (c.holdersError ? 'Retrying' : 'Counting…') : `${countShort(c.holders)}${c.holdersMore ? '+' : ''}`)
/** Where a coin on chain stands on its way to graduation, in a few words. */
const standing = (c: CoinRow) => (c.phase === 'graduated' || c.graduated ? 'Graduated' : c.phase === 'complete' ? 'Graduating' : typeof c.progress === 'number' ? `${c.progress > 0 && c.progress < 0.001 ? 'under 0.1' : (Math.floor(c.progress * 1000) / 10).toString()}% to graduation` : '')

function Card({ c, usd, block0 }: { c: CoinRow; usd: Usd | null; block0: number }) {
  const market = Boolean(c.mint); const partial = c.reading || c.partial; const done = c.phase === 'graduated' || Boolean(c.graduated); const day = c.volume !== undefined /* the coin's day is known: the server reads its trades */
  return (
    <Link to={`/coin/${c.id}`} className={`card${c.platform ? ' card-platform' : ''}`}>
      <div className="card-top">
        <Avatar ticker={c.ticker} image={c.image} size={40} />
        <div className="card-id"><span className="card-name">{c.name}</span><span className="card-sub"><span className="mono">{c.ticker}</span><span>{ago(c.createdAt)}</span></span></div>
      </div>
      {c.description && <p className="card-what">{c.description}</p>}
      <Badges c={c} block0Bps={block0} />
      {market && (
        <>
          <dl className="card-stats">
            <div><dt>Market cap</dt><dd>{c.cap !== undefined ? `${c.capEstimated ? '≈' : ''}${solShort(c.cap)} SOL` : 'Unavailable'}</dd>{usd && c.cap !== undefined && <dd className="card-usd">{usdOf(c.cap, usd.sol)}{c.capEstimated ? ' · est.' : ''}</dd>}</div>
            {/* a coin whose trades are still being read for the first time has no day to show yet */}
            {day && <div><dt>{c.since === 'launch' ? 'Since launch' : '24 h change'}</dt>{partial && c.since !== 'launch' ? <dd className="card-reading">{c.historyError ? 'Retrying…' : 'Syncing…'}</dd> : <dd><Move change={c.change} /></dd>}</div>}
            {day && <div><dt>Volume, 24 h</dt><dd>{partial && !c.trades ? <span className="card-reading">{c.historyError ? 'Retrying…' : 'Syncing…'}</span> : `${partial ? '≥' : ''}${solShort(c.volume ?? '0')} SOL`}</dd></div>}
            {day && <div><dt>Holders</dt><dd>{holdersText(c)}</dd></div>}
            {day && <div><dt>Trades, 24 h</dt><dd>{partial && !c.trades ? '—' : `${partial ? '≥' : ''}${countShort(c.trades ?? 0)}`}</dd></div>}
            {day && <div className="card-spark-cell"><dt>{partial ? 'History syncing' : 'Price trend'}</dt>{c.trades ? <dd className="card-spark"><Spark values={c.spark} width={100} height={20} label={`Market cap trend for ${c.ticker}`} /></dd> : <dd className="card-reading">{partial ? '—' : 'No trades'}</dd>}</div>}
          </dl>
          <div className="card-curve">{!done && <span className="meter meter-slim" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(1, c.progress ?? 0)) * 100}%` }} /></span>}<span>{done ? 'Graduated · locked liquidity' : standing(c)}</span></div>
        </>
      )}
    </Link>
  )
}

function Rows({ coins, usd, block0, market }: { coins: CoinRow[]; usd: Usd | null; block0: number; market: boolean }) {
  const day = coins.some(c => c.volume !== undefined) /* whether the server reads trades: without them a row is a coin, its market cap and its curve */
  return (
    <div className={`mtable${market ? (day ? '' : ' mtable-short') : ' mtable-plain'}`} role="table" aria-label="Launches">
      <div className="mrow mhead" role="row"><span role="columnheader">Coin</span>{market && <><span role="columnheader" className="num">Market cap</span>{day && <><span role="columnheader" className="num m-move">Moved</span><span role="columnheader" className="num m-wide">Volume, 24 h</span><span role="columnheader" className="num m-wide">Holders</span></>}<span role="columnheader" className={day ? 'm-wider' : 'm-curve'}>Curve</span>{day && <span role="columnheader" className="m-wider">Last day</span>}</>}</div>
      {coins.map(c => { const has = market && c.cap !== undefined
        return (
          /* a row of a table, and the whole of it leads to the coin: the link is the coin's name, stretched over its row */
          <div key={c.id} className={`mrow mrow-coin${c.platform ? ' mrow-platform' : ''}`} role="row">
            <span className="mcoin" role="cell"><Avatar ticker={c.ticker} image={c.image} size={40} /><span className="mcoin-text"><Link to={`/coin/${c.id}`} className="mname">{c.name}</Link><span className="card-sub"><span className="mono">{c.ticker}</span><span>{ago(c.createdAt)}</span></span></span></span>
            {market && <>
              {/* on a phone a row has room for two columns: how far the coin moved then stands under its market cap */}
              <span role="cell" className="num">{has ? <><strong>{c.capEstimated ? '≈' : ''}{solShort(c.cap!)} SOL</strong>{usd && <span className="card-usd m-usd">{usdOf(c.cap!, usd.sol)}</span>}{day && !c.reading && <span className="m-narrow"><Move change={c.change} /></span>}</> : null}</span>
              {day && <><span role="cell" className="num m-move">{has ? (c.reading ? <span className="card-reading">reading</span> : <><Move change={c.change} />{c.since === 'launch' && <span className="card-usd">since launch</span>}</>) : null}</span>
              <span role="cell" className="num m-wide">{has ? ((c.reading || c.partial) && !c.trades ? <span className="card-reading">{c.historyError ? 'Retrying…' : 'Syncing…'}</span> : `${c.reading || c.partial ? '≥' : ''}${solShort(c.volume ?? '0')} SOL`) : null}</span>
              <span role="cell" className="num m-wide">{has ? holdersText(c) : null}</span></>}
              <span role="cell" className={day ? 'm-wider' : 'm-curve'}>{has ? standing(c) : null}</span>
              {day && <span role="cell" className="m-wider">{has && !c.reading && <Spark values={c.spark} width={96} height={32} label={`The market cap of ${c.ticker} ${c.since === 'launch' ? 'since it launched' : 'over the last day'}`} />}</span>}
            </>}
            <span role="cell" className="mbadges"><Badges c={c} block0Bps={block0} /></span>
          </div>
        ) })}
    </div>
  )
}

/** What each badge on a coin means, in a sentence each. The sentences are the ones a coin's own page shows. */
function BadgeKey({ block0, live, samples }: { block0: number; live: boolean; samples: boolean }) {
  const like = { sample: false, mint: live ? 'mint' : undefined, mode: 'mainnet' as const, backend: 'lean', verified: true, tax: 100, shield: 20, guard: live ? 0 : 200, graduated: live, phase: live ? 'graduated' as const : undefined, platform: live }
  const all = [...badgesOf(like, block0), ...(samples ? badgesOf({ ...like, sample: true }, block0).filter(b => b.key === 'sample') : [])]
  const general: Record<string, [string, string]> = {
    tax: ['Tax', 'The fee every trade pays, from the block after the creation block on. The pool cannot raise it.'],
    shield: ['Shield', `The fee starts at ${pct(block0)} and falls every minute until it is the tax. The badge says for how many minutes.`],
    guard: ['Guard', 'No wallet may hold more than the share of the supply the badge names. Proven as a model, and not a program on chain yet.'],
  }
  return (
    <details className="fold">
      <summary>What the badges mean</summary>
      <ul className="howlist">
        {all.map(b => <li key={b.key}><span className={`tag${b.kind === 'proven' ? ' tag-fill' : b.kind === 'platform' ? ' tag-platform' : ''}`}>{general[b.key]?.[0] ?? b.text}</span><span>{general[b.key]?.[1] ?? b.what}</span></li>)}
        <li><span className="tag">Every coin</span><span>A buy in the creation block pays {pct(block0)}, whatever the coin's badges. {live ? "A coin's supply is fixed and nobody can mint more of it, and when it graduates all of its pool's liquidity is locked for good." : 'Each of these rules is a theorem Lean has checked.'}</span></li>
      </ul>
    </details>
  )
}

export function Markets() {
  const [params, setParams] = useSearchParams(); const config = useConfig(); const { live, where } = useMode(); const navigate = useNavigate(); const block0 = config.menu.block0Bps
  const [q, setQ] = useState(params.get('q') || ''); const wanted = useDebounced(q.trim(), 250); const [layout, setLayout] = useState<Layout>(savedLayout)
  const sortParam = params.get('sort'); const sort: Sort = sortParam === 'volume' || sortParam === 'new' || sortParam === 'trades' || sortParam === 'holders' ? sortParam : 'cap'; const showParam = params.get('show'); const show: Show = showParam === 'curve' || showParam === 'graduated' ? showParam : ''
  const page = Math.max(0, Math.min(100000, Math.trunc(Number(params.get('page'))) - 1 || 0));
  const put = (next: { q?: string; sort?: Sort; show?: Show; page?: number }) => { const v = { q: wanted, sort, show, page: 0, ...next }; const p = new URLSearchParams(); if (v.q) p.set('q', v.q); if (v.sort !== 'cap') p.set('sort', v.sort); if (v.show) p.set('show', v.show); if (v.page > 0) p.set('page', String(v.page + 1)); setParams(p, { replace: true }) }
  /* the address bar and the search box follow each other: what is typed goes into the address once typing rests, and an address that
     arrives from elsewhere (the header's search) fills the box */
  useEffect(() => { const from = params.get('q') || ''; if (from !== wanted) setQ(from) }, [params.get('q')]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (wanted !== (params.get('q') || '')) put({ q: wanted }) }, [wanted]) // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (v: Layout) => { setLayout(v); try { window.localStorage.setItem(LAYOUT_KEY, v) } catch { /* a browser that keeps nothing: the choice lasts for this visit */ } }
  const list = usePolled(() => api.coins(wanted, { ...(live ? { sort, phase: show } : {}), limit: PAGE_SIZE, offset: page * PAGE_SIZE }), [wanted, sort, show, live, page], live && page === 0 ? 10_000 : 0, false)
  /* On chain, a list that was lost is read back from the chain by the server. While that runs, or while the page is empty, the page
     asks how far it is, and shows the coins as they are found. */
  const empty = Boolean(list.data && list.data.coins.length === 0); const [busy, setBusy] = useState(false)
  const reading = usePolled(() => (live ? api.relist() : Promise.resolve(null)), [live], live && !wanted && !show && (empty || busy) ? 4000 : 0)
  const found = reading.data?.listed.length ?? 0; const running = Boolean(reading.data?.running)
  useEffect(() => { setBusy(running) }, [running])
  useEffect(() => { if (found > 0 && !wanted) list.reload() }, [found, running]) // eslint-disable-line react-hooks/exhaustive-deps
  /* A coin's own address in the search box: when it is not in the list, it can be looked for on chain. */
  const address = live && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wanted); const [look, setLook] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  useEffect(() => { setLook({ busy: false, error: null }) }, [wanted])
  const find = async () => { setLook({ busy: true, error: null }); try { const r = await api.relistOne(wanted); navigate(`/coin/${r.coin.id}`) } catch (e) { setLook({ busy: false, error: String((e as Error)?.message || e) }) } }
  const d = list.data; useEffect(() => { if (d && !list.loading && page > 0 && page * PAGE_SIZE >= d.total) put({ page: Math.max(0, Math.ceil(d.total / PAGE_SIZE) - 1) }) }, [d, list.loading, page]); const usd = freshUsd(d ? d.usd : config.usd); const stats = d?.stats; const market = live && Boolean(d?.coins.some(c => c.cap !== undefined))
  return (
    <>
      <header className={`markets-head${stats ? ' has-brief' : ''}`}>
        <div className="stack">
          <h1 className="h1">Proven, thus launched.</h1>
          {/* a phone shows the list as soon as it can: the totals in one line, and the coins under it */}
          {stats && <p className="markets-brief">{stats.coins.toLocaleString('en-US')} {stats.coins === 1 ? 'coin' : 'coins'}, {stats.graduated.toLocaleString('en-US')} graduated.{stats.volume !== undefined && !stats.reading ? ` ${solShort(stats.volume)} SOL traded in the last 24 hours${usd ? `, ${usdOf(stats.volume, usd.sol)}` : ''}.` : stats.reading ? ' The trades are being read from the chain.' : ''}</p>}
          <p className="lead markets-lead">{live ? `Every coin here was checked by Lean before it launched on ${where}, and its pool was read back and set next to the plan. The largest market cap comes first.` : 'A coin shows up here after Lean has checked every rule it chose. In this preview a launch is listed with its certificate, and nothing is sent to a chain.'}</p>
        </div>
        <Link to="/launch" className="btn btn-primary btn-lg markets-start">Start a launch</Link>
      </header>

      {stats && (
        <dl className={stats.volume !== undefined ? 'stats stats-4' : 'stats stats-3'} aria-label="The whole list">
          <div><dt>Coins</dt><dd>{stats.coins.toLocaleString('en-US')}</dd></div>
          <div><dt>Graduated</dt><dd>{stats.graduated.toLocaleString('en-US')}</dd></div>
          {stats.volume !== undefined && <div><dt>Traded in 24 h</dt><dd>{stats.reading ? '≥' : ''}{solShort(stats.volume)} SOL</dd><dd className="stat-sub">{stats.reading ? 'Partial · history indexing' : `${usd ? `${usdOf(stats.volume, usd.sol)} in ` : ''}${(stats.trades ?? 0).toLocaleString('en-US')} ${stats.trades === 1 ? 'trade' : 'trades'}`}</dd></div>}
          <div><dt>Launched in 24 h</dt><dd>{stats.launched.toLocaleString('en-US')}</dd></div>
        </dl>
      )}

      <div className="toolbar">
        <form role="search" onSubmit={e => e.preventDefault()} className="toolbar-search">
          <label className="sr-only" htmlFor="coin-search">Search launches</label>
          <input id="coin-search" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={live ? 'Search by name, ticker or address' : 'Search by name or ticker'} />
        </form>
        <div className="toolbar-choices">
        {live && <div className="seg" role="radiogroup" aria-label="Which coins to show">{SHOWS.map(([v, label]) => <label key={v || 'all'} className="seg-item"><input type="radio" name="markets-show" checked={show === v} onChange={() => put({ show: v })} />{label}</label>)}</div>}
        {live && <div className="seg" role="radiogroup" aria-label="Order of the list">{SORTS.filter(([v]) => !['volume', 'trades', 'holders'].includes(v) || config.chain?.tape !== false).map(([v, label]) => <label key={v} className="seg-item"><input type="radio" name="markets-sort" checked={sort === v} onChange={() => put({ sort: v })} />{label}</label>)}</div>}
        <div className="seg" role="radiogroup" aria-label="Layout of the list">{(['cards', 'rows'] as const).map(v => <label key={v} className="seg-item"><input type="radio" name="markets-layout" checked={layout === v} onChange={() => choose(v)} />{v === 'cards' ? 'Cards' : 'Rows'}</label>)}</div>
        </div>
      </div>

      {list.error && !d ? <Failed error={list.error} retry={list.reload} /> : !d ? <Loading what="Loading the launches" /> : d.coins.length === 0 ? (
        address ? (
          <div className="panel empty stack" style={{ alignItems: 'center' }}>
            <p className="h3">That address is not in the list.</p>
            <p className="muted">If it is the mint of a coin that was launched here, it can be read back from the chain: its pool is checked against Lean's plan, and the coin is listed again.</p>
            <button type="button" className="btn btn-primary" onClick={find} disabled={look.busy}>{look.busy ? 'Looking on chain' : 'Look for it on chain'}</button>
            {look.error && <p className="bad" role="alert">{look.error}</p>}
          </div>
        ) : (
          <div className="panel empty stack" style={{ alignItems: 'center' }}>
            <p className="h3">{wanted ? `Nothing is called "${wanted}".` : show === 'graduated' ? 'No coin has graduated yet.' : show === 'curve' ? 'No coin is on its curve right now.' : busy ? 'The list is being read back from the chain.' : 'No launches yet.'}</p>
            <p className="muted">{wanted ? (live ? "Try another name or ticker, or the coin's own address." : 'Try another name or ticker.') : show ? 'The other coins are one press away.' : busy ? "Every coin launched here is on Solana. Each one is checked against Lean's plan again and appears here as it is found." : 'State a coin, let Lean check it, and it is listed here.'}</p>
            {show ? <button type="button" className="btn btn-ghost" onClick={() => put({ show: '' })}>Show all coins</button> : !wanted && !busy && <Link to="/launch" className="btn btn-primary">Start a launch</Link>}
          </div>
        )
      ) : (
        <>
          {list.error && <p className="muted small" role="status">The list could not be refreshed just now, so these are the last numbers read.</p>}
          {layout === 'cards' ? <div className="cards">{d.coins.map(c => <Card key={c.id} c={c} usd={usd} block0={block0} />)}</div> : <Rows coins={d.coins} usd={usd} block0={block0} market={market} />}
          <Pagination page={page} size={PAGE_SIZE} total={d.total} busy={list.loading} onChange={p => { put({ page: p }); document.querySelector('.toolbar')?.scrollIntoView({ block: 'start', behavior: 'auto' }) }} />
          <BadgeKey block0={block0} live={live} samples={config.samples} />
          {market && <p className="muted small" style={{ maxWidth: '78ch' }}>Market cap is the whole supply at the pool's own price, read from the chain.{config.chain?.tape !== false ? ' Volume and holders come from the trades and accounts the chain shows, wherever a trade was made.' : ''}{usd ? ` Dollars are a reading aid: SOL at ${usdOf(1_000_000_000, usd.sol)}, from ${usd.source}.` : ''} <Link to="/docs/markets">Where the numbers come from</Link></p>}
        </>
      )}
    </>
  )
}

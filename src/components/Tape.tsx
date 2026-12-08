// What the chain shows of a coin: its trades, newest first, and who holds it. Both are read from the chain by the server (its tape);
// nothing here is counted from what this site sent. Both lists come a page at a time.
import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { api } from '../lib/api'
import { useWallet } from '../lib/app'
import { agoOf, coinsOf, day, readWords, short, solOf, solShort, usdOf } from '../lib/format'
import { usePolled } from '../lib/hooks'
import type { Coin, HolderKind, HolderRow, Usd } from '../lib/types'
import { Failed, Loading, Tag } from './Bits'
import { Explorer } from './Chain'

const when = (seconds: number) => new Date(seconds * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const count = (n: number) => n.toLocaleString('en-US')
const TRADES_A_PAGE = 25
const HOLDERS_A_PAGE = 20

/** The way through a list that is longer than a page: a box that names the page and opens on any other, and four steps (to the
 *  first page, one back, one on, to the last). `page` counts from 0, and `words` are what the four steps are called for this list.
 *  A step that leads nowhere stays where it is and says so: a button that vanished under the finger or the keyboard would take the
 *  place in the page with it. On a phone the two far steps make room, and the box still reaches every page. */
export function Pager({ label, page, pages, go, words }: { label: string; page: number; pages: number; go: (page: number) => void; words: [first: string, back: string, on: string, last: string] }) {
  if (pages <= 1) return null
  const at = Math.min(Math.max(0, page), pages - 1); const start = at === 0; const end = at >= pages - 1
  const step = (to: number, off: boolean, text: string, far = false) => <button type="button" className={`btn btn-ghost${far ? ' pager-end' : ''}`} aria-disabled={off} onClick={() => { if (!off) go(to) }}>{text}</button>
  return (
    <nav className="pager" aria-label={label}>
      <label className="pager-jump"><span className="sr-only">Go to a page</span>
        <select value={at} onChange={e => go(Number(e.target.value))}>{Array.from({ length: pages }, (_, i) => <option key={i} value={i}>Page {count(i + 1)} of {count(pages)}</option>)}</select>
      </label>
      {step(0, start, words[0], true)}{step(at - 1, start, words[1])}{step(at + 1, end, words[2])}{step(pages - 1, end, words[3], true)}
      <span className="sr-only" role="status">Page {count(at + 1)} of {count(pages)}</span>
    </nav>
  )
}

/** The tape of a coin as a table, twenty-five trades a page. The first page is asked for again every few seconds, so a trade shows as
 *  it lands. An older page is asked for when it is opened and again now and then: it moves down by one with every new trade. */
export function TradesTable({ coin, usd }: { coin: Coin; usd: Usd | null }) {
  const { wallet } = useWallet(); const [page, setPage] = useState(0)
  const got = usePolled(() => api.trades(coin.id, { limit: TRADES_A_PAGE, offset: page * TRADES_A_PAGE }), [coin.id, page], page === 0 ? 8000 : 30_000, true)
  const d = got.data; const pages = d ? Math.max(1, Math.ceil(d.total / TRADES_A_PAGE)) : 1
  /* a tape that got shorter (the server lets go of its oldest trades) can leave this page past the end */
  useEffect(() => { if (d && page > pages - 1) setPage(pages - 1) }, [d, page, pages])
  if (!d) return got.error ? <Failed error={got.error} retry={got.reload} /> : <Loading what="Reading the trades" />
  const now = d.now * 1000; const rows = d.trades; const from = d.offset ?? 0; const turning = from !== page * TRADES_A_PAGE
  if (!d.total) return <div className="empty stack" style={{ alignItems: 'center' }}><p className="h3">{d.synced ? `Nobody has traded ${coin.ticker} yet.` : 'Reading the trades from the chain.'}</p><p className="muted">{d.synced ? 'Every trade made here or anywhere else shows up in this list once the chain has it.' : `They appear here as they are read. ${readWords(d.read)}`}</p></div>
  const missing = d.missing ?? 0
  return (
    <div className="stack">
      <div className="table-scroll" aria-busy={turning}>
        <table className="tape">
          <thead><tr><th scope="col">When</th><th scope="col">Side</th><th scope="col" className="num">SOL</th><th scope="col" className="num">{coin.ticker}</th><th scope="col" className="num col-wide">Market cap after</th><th scope="col" className="col-wide">Wallet</th></tr></thead>
          <tbody>
            {rows.map(t => (
              <tr key={t.key}>
                <td><Explorer kind="tx" value={t.signature}><span title={when(t.t)}>{agoOf(t.t, now)}</span></Explorer></td>
                <td><span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><span className={`side side-${t.side}`}><i aria-hidden="true" />{t.side === 'buy' ? 'Buy' : 'Sell'}</span>{/* where there is no room for the wallet, the two wallets a visitor looks for are still named */}<span className="col-narrow">{wallet && t.by === wallet.address ? <Tag>you</Tag> : t.by === coin.creator ? <Tag>creator</Tag> : null}</span></span></td>
                <td className="num">{solOf(t.sol, 4)}</td>
                <td className="num">{coinsOf(t.units, 0)}</td>
                <td className="num col-wide">{solShort(t.cap)} SOL{usd && <span className="muted"> {usdOf(t.cap, usd.sol)}</span>}</td>
                <td className="col-wide"><span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><Explorer kind="account" value={t.by}><span className="mono">{short(t.by)}</span></Explorer>{t.by === coin.creator && <Tag>creator</Tag>}{wallet && t.by === wallet.address && <Tag>you</Tag>}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="listfoot">
        <p className="muted small">
          {pages > 1 ? `Trades ${count(from + 1)} to ${count(from + rows.length)} of ${count(d.total)}, the newest first.` : !d.synced ? (d.total === 1 ? 'The one trade read so far.' : `The ${count(d.total)} trades read so far.`) : d.total === 1 ? 'One trade on the tape.' : `All ${count(d.total)} trades on the tape.`} Each is read from the chain, whoever sent it. A buy is counted at what it paid, a sell at what it got.
          {!d.synced && ` More are still being read. ${readWords(d.read)}`}
          {missing > 0 && ` ${missing === 1 ? 'One transaction' : `${count(missing)} transactions`} could not be read from the server's endpoint yet and ${missing === 1 ? 'is' : 'are'} asked for again. A trade in ${missing === 1 ? 'it' : 'them'} is not in this list until then.`}
          {!d.whole && d.since ? ` The tape starts on ${day(new Date(d.since * 1000).toISOString())}: older trades were not read.` : ''}
        </p>
        <Pager label={`Pages of the trades of ${coin.ticker}`} page={page} pages={pages} go={setPage} words={['Newest', 'Newer', 'Older', 'Oldest']} />
      </div>
      {got.error && turning && <p className="bad" role="alert">That page could not be read just now: {got.error}</p>}
    </div>
  )
}

const KIND: Record<Exclude<HolderKind, ''>, string> = { curve: 'the curve', pool: 'the pool', creator: 'creator', platform: 'platform', 'creator and platform': 'creator and platform' }
const share = (v: number) => (v > 0 && v < 0.0001 ? 'under 0.01%' : `${(Math.floor(v * 10000) / 100).toFixed(2)}%`)

/** Who holds a coin: how many wallets, and the list of them, the largest first, twenty a page. */
export function HoldersList({ coin, graduated }: { coin: Coin; graduated: boolean }) {
  const [page, setPage] = useState(0)
  const h = usePolled(() => api.holders(coin.id, { limit: HOLDERS_A_PAGE, offset: page * HOLDERS_A_PAGE }), [coin.id, page], 30_000, true)
  const d = h.data; const total = d ? d.total ?? d.top.length : 0; const pages = Math.max(1, Math.ceil(total / HOLDERS_A_PAGE))
  useEffect(() => { if (d && page > pages - 1) setPage(pages - 1) }, [d, page, pages])
  if (!d) return h.error ? <Failed error={h.error} retry={h.reload} /> : <Loading what="Counting the holders" />
  const rows: HolderRow[] = d.holders ?? d.top; const from = d.offset ?? 0; const last = from + rows.length; const turning = pages > 1 && from !== page * HOLDERS_A_PAGE
  /* what the curve and the pool are is said under every page: they are the first rows of the list, whichever page is open */
  const pool = d.top.some(r => r.what === 'pool'); const curve = d.top.some(r => r.what === 'curve'); const listed = d.listed ?? total
  return (
    <div className="stack">
      <p className="lead">{d.more ? `At least ${count(d.count)} wallets hold ${coin.ticker}.` : d.count === 1 ? `One wallet holds ${coin.ticker}.` : `${count(d.count)} wallets hold ${coin.ticker}.`}</p>
      {rows.length > 0 && (
        <ol className="holders" start={from + 1} aria-busy={turning} style={{ '--rank': `${Math.max(2, String(last).length) + 1}ch` } as CSSProperties}>
          {rows.map((r, i) => (
            <li key={r.owner}>
              <span className="holders-rank">{r.rank ?? from + i + 1}</span>
              <span className="holders-who"><Explorer kind="account" value={r.owner}><span className="mono" title={r.owner}>{short(r.owner, 5)}</span></Explorer>{r.what && <Tag>{KIND[r.what]}</Tag>}</span>
              <span className="holders-bar" aria-hidden="true"><i style={{ width: `${Math.max(0.6, Math.min(100, r.share * 100))}%` }} /></span>
              <span className="holders-amount">{coinsOf(r.amount, 0)}</span>
              <span className="holders-share">{share(r.share)}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="listfoot">
        <p className="muted small">
          Counted on the chain {agoOf(d.at / 1000, d.now)}.{pages > 1 ? ` Places ${count(from + 1)} to ${count(last)} of ${count(total)}, the largest first.` : ''}{listed > total ? ` The list holds the largest ${count(total)} of ${count(listed)} accounts.` : ''}
          {pool ? " The pool's coins are the liquidity that is locked for good." : ''}{curve ? (graduated ? ' What the curve was left with at graduation stays with the curve.' : ' The curve holds the coins nobody has bought yet.') : ''}{pool && curve ? ' Neither is counted as a holder.' : pool || curve ? ' It is not counted as a holder.' : ''}
          {d.more ? " This server's endpoint lists a coin's twenty largest accounts and no more, so the count is of those." : ''}
        </p>
        <Pager label={`Pages of the holders of ${coin.ticker}`} page={page} pages={pages} go={setPage} words={['First', 'Previous', 'Next', 'Last']} />
      </div>
      {h.error && turning && <p className="bad" role="alert">That page could not be read just now: {h.error}</p>}
    </div>
  )
}

// What the chain shows of a coin: its trades, newest first, and who holds it. Both are read from the chain by the server (its tape);
// nothing here is counted from what this site sent.
import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { useWallet } from '../lib/app'
import { agoOf, coinsOf, day, short, solOf, solShort, usdOf } from '../lib/format'
import { usePolled } from '../lib/hooks'
import type { Coin, HolderKind, Usd } from '../lib/types'
import { Failed, Loading, Tag } from './Bits'
import { Explorer } from './Chain'
import { Pagination } from './Pagination'
const PAGE_SIZE = 20

const when = (seconds: number) => new Date(seconds * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** The tape of a coin as a table. The newest trades are asked for again every few seconds; older ones are fetched a page at a time. */
export function TradesTable({ coin, usd }: { coin: Coin; usd: Usd | null }) {
  const { wallet } = useWallet(); const [cursors, setCursors] = useState<string[]>(['']); const index = cursors.length - 1; const before = cursors[index]
  const page = usePolled(() => api.trades(coin.id, { limit: PAGE_SIZE, before }), [coin.id, before], index === 0 ? 8000 : 0)
  const d = page.data; const rows = d?.trades ?? []; const now = (d?.now ?? 0) * 1000
  const go = (n: number) => { if (n < index) setCursors(old => old.slice(0, n + 1)); else if (d?.more && rows.length) setCursors(old => [...old, rows[rows.length - 1].key]) }
  if (!d) return page.error ? <Failed error={page.error} retry={page.reload} /> : <Loading what="Reading the trades" />
  if (!rows.length) return <div className="empty stack" style={{ alignItems: 'center' }}><p className="h3">{index > 0 ? 'This history page is no longer available.' : d.historyError ? 'Trade history temporarily unavailable.' : d.synced ? (d.whole ? `Nobody has traded ${coin.ticker} yet.` : 'No trades in the available history.') : 'Reading the trades from the chain.'}</p><p className="muted">{d.historyError ? 'The RPC provider could not supply transaction history. The server is retrying.' : d.synced ? 'Trades are shown as they are indexed.' : 'History is being indexed; available trades will appear here.'}</p><button className="btn btn-ghost" type="button" onClick={() => index ? setCursors(['']) : page.reload()}>{index ? 'Back to latest trades' : 'Refresh'}</button></div>
  return (
    <div className="stack">
      <div className="table-scroll">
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
      <Pagination page={index} size={PAGE_SIZE} total={d.total} cursor hasNext={d.more} busy={page.loading} onChange={go} />
      {index > 0 && <button className="btn btn-ghost latest-button" type="button" onClick={() => setCursors([''])}>Back to latest trades</button>}
      <p className="muted small" role="status">{d.total.toLocaleString('en-US')} trades indexed.{!d.synced && ' More history is being read.'}{d.historyError && ' RPC unavailable; retrying.'}{!d.whole && ' Some older transactions may be unavailable.'}{!d.whole && d.since ? ` Earliest indexed trade: ${day(new Date(d.since * 1000).toISOString())}.` : ''}{page.error && ' Refresh failed; showing last available results.'}</p>
    </div>
  )
}

const KIND: Record<Exclude<HolderKind, ''>, string> = { curve: 'the curve', pool: 'the pool', creator: 'creator', platform: 'platform', 'creator and platform': 'creator and platform' }
const share = (v: number) => (v > 0 && v < 0.0001 ? 'under 0.01%' : `${(Math.floor(v * 10000) / 100).toFixed(2)}%`)

/** Who holds a coin: paginated wallets ordered by balance. */
export function HoldersList({ coin, graduated }: { coin: Coin; graduated: boolean }) {
  const [page, setPage] = useState(0); const h = usePolled(() => api.holders(coin.id, page * PAGE_SIZE, PAGE_SIZE), [coin.id, page], page === 0 ? 12_000 : 30_000)
  useEffect(() => { if (h.data && !h.data.pending && page > 0 && page * PAGE_SIZE >= h.data.total) setPage(Math.max(0, Math.ceil(h.data.total / PAGE_SIZE) - 1)) }, [h.data, page])
  if (!h.data) return h.error ? <Failed error={h.error} retry={h.reload} /> : <Loading what="Counting the holders" />
  const d = h.data; if (d.count === null) return <div className="empty stack" role="status"><p className="h3">{d.holdersError ? 'Holder data temporarily unavailable' : 'Counting holders…'}</p><p className="muted">{d.holdersError ? 'The RPC provider could not return token accounts. Retrying automatically.' : 'Reading token accounts from the chain.'}</p><button className="btn btn-ghost" type="button" onClick={h.reload}>Refresh</button></div>; const pool = d.top.some(r => r.what === 'pool'); const curve = d.top.some(r => r.what === 'curve')
  return (
    <div className="stack">
      <p className="lead">{d.more ? `At least ${d.count.toLocaleString('en-US')} wallets hold ${coin.ticker}.` : d.count === 1 ? `One wallet holds ${coin.ticker}.` : `${d.count.toLocaleString('en-US')} wallets hold ${coin.ticker}.`}</p>
      {d.top.length > 0 && (
        <ol className="holders">
          {d.top.map((r, i) => (
            <li key={r.owner}>
              <span className="holders-rank">{d.offset + i + 1}</span>
              <span className="holders-who"><Explorer kind="account" value={r.owner}><span className="mono" title={r.owner}>{short(r.owner, 5)}</span></Explorer>{r.what && <Tag>{KIND[r.what]}</Tag>}</span>
              <span className="holders-bar" aria-hidden="true"><i style={{ width: `${Math.max(0.6, Math.min(100, r.share * 100))}%` }} /></span>
              <span className="holders-amount">{coinsOf(r.amount, 0)}</span>
              <span className="holders-share">{share(r.share)}</span>
            </li>
          ))}
        </ol>
      )}
      <Pagination page={page} size={PAGE_SIZE} total={d.total} busy={h.loading} onChange={setPage} />
      <p className="muted small" style={{ maxWidth: '74ch' }}>
        Counted on the chain {agoOf(d.at / 1000, d.now)}.{d.pending ? ' Refreshing the holder index.' : ''}{d.holdersError || h.error ? ' Refresh failed; showing the last successful snapshot.' : ''}
        {pool ? " The pool's coins are the liquidity that is locked for good." : ''}{curve ? (graduated ? ' What the curve was left with at graduation stays with the curve.' : ' The curve holds the coins nobody has bought yet.') : ''}{pool && curve ? ' Neither is counted as a holder.' : pool || curve ? ' It is not counted as a holder.' : ''}
        {d.more ? " This server's endpoint lists a coin's twenty largest accounts and no more, so the count is of those." : ''}
      </p>
    </div>
  )
}

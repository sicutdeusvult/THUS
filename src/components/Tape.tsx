// What the chain shows of a coin: its trades, newest first, and who holds it. Both are read from the chain by the server (its tape);
// nothing here is counted from what this site sent.
import { useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api'
import { useWallet } from '../lib/app'
import { agoOf, coinsOf, day, short, solOf, solShort, usdOf } from '../lib/format'
import { usePolled } from '../lib/hooks'
import type { Coin, HolderKind, TapeTrade, Usd } from '../lib/types'
import { Failed, Loading, Tag } from './Bits'
import { Explorer } from './Chain'

const when = (seconds: number) => new Date(seconds * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** The tape of a coin as a table. The newest trades are asked for again every few seconds; older ones are fetched a page at a time. */
export function TradesTable({ coin, usd }: { coin: Coin; usd: Usd | null }) {
  const { wallet } = useWallet(); const page = usePolled(() => api.trades(coin.id, { limit: 40 }), [coin.id], 8000)
  /* every trade seen so far, by its key: the newest page moves on as trades land, and what it drops stays on the page */
  const [seen, setSeen] = useState<Map<string, TapeTrade>>(new Map()); const [more, setMore] = useState<{ busy: boolean; error: string | null; end: boolean }>({ busy: false, error: null, end: false })
  useEffect(() => { setSeen(new Map()); setMore({ busy: false, error: null, end: false }) }, [coin.id])
  useEffect(() => { const got = page.data?.trades; if (!got?.length) return; setSeen(old => { if (got.every(t => old.has(t.key))) return old; const next = new Map(old); for (const t of got) next.set(t.key, t); return next }) }, [page.data])
  const rows = useMemo(() => [...seen.values()].sort((a, b) => b.t - a.t || b.slot - a.slot), [seen])
  if (!page.data) return page.error ? <Failed error={page.error} retry={page.reload} /> : <Loading what="Reading the trades" />
  const d = page.data; const now = d.now * 1000; const hasMore = !more.end && (rows.length < d.total)
  const older = async () => { const last = rows[rows.length - 1]; if (!last) return; setMore(m => ({ ...m, busy: true, error: null }))
    try { const r = await api.trades(coin.id, { limit: 40, before: last.key }); setSeen(old => { const next = new Map(old); for (const t of r.trades) next.set(t.key, t); return next }); setMore({ busy: false, error: null, end: !r.more }) }
    catch (e) { setMore({ busy: false, error: String((e as Error)?.message || e), end: false }) } }
  if (!rows.length) return <div className="empty stack" style={{ alignItems: 'center' }}><p className="h3">{d.synced ? `Nobody has traded ${coin.ticker} yet.` : 'Reading the trades from the chain.'}</p><p className="muted">{d.synced ? 'Every trade made here or anywhere else shows up in this list once the chain has it.' : 'They appear here as they are read. It takes a moment the first time.'}</p></div>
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
      <div className="row between">
        <p className="muted small" style={{ maxWidth: '70ch' }}>
          {rows.length === d.total ? `All ${d.total.toLocaleString('en-US')} ${d.total === 1 ? 'trade' : 'trades'} on the tape.` : `The newest ${rows.length.toLocaleString('en-US')} of ${d.total.toLocaleString('en-US')} trades on the tape.`} Each is read from the chain, whoever sent it. A buy is counted at what it paid, a sell at what it got.
          {!d.synced && ' More are still being read.'}{!d.whole && d.since ? ` The tape starts on ${day(new Date(d.since * 1000).toISOString())}: older trades were not read.` : ''}
        </p>
        {hasMore && <button type="button" className="btn btn-ghost" onClick={older} disabled={more.busy}>{more.busy ? 'Loading' : 'Show older trades'}</button>}
      </div>
      {more.error && <p className="bad" role="alert">{more.error}</p>}
    </div>
  )
}

const KIND: Record<Exclude<HolderKind, ''>, string> = { curve: 'the curve', pool: 'the pool', creator: 'creator', platform: 'platform', 'creator and platform': 'creator and platform' }
const share = (v: number) => (v > 0 && v < 0.0001 ? 'under 0.01%' : `${(Math.floor(v * 10000) / 100).toFixed(2)}%`)

/** Who holds a coin: how many wallets, and the largest twenty with what each is. */
export function HoldersList({ coin, graduated }: { coin: Coin; graduated: boolean }) {
  const h = usePolled(() => api.holders(coin.id), [coin.id], 30_000)
  if (!h.data) return h.error ? <Failed error={h.error} retry={h.reload} /> : <Loading what="Counting the holders" />
  const d = h.data; const pool = d.top.some(r => r.what === 'pool'); const curve = d.top.some(r => r.what === 'curve')
  return (
    <div className="stack">
      <p className="lead">{d.more ? `At least ${d.count.toLocaleString('en-US')} wallets hold ${coin.ticker}.` : d.count === 1 ? `One wallet holds ${coin.ticker}.` : `${d.count.toLocaleString('en-US')} wallets hold ${coin.ticker}.`}</p>
      {d.top.length > 0 && (
        <ol className="holders">
          {d.top.map((r, i) => (
            <li key={r.owner}>
              <span className="holders-rank">{i + 1}</span>
              <span className="holders-who"><Explorer kind="account" value={r.owner}><span className="mono" title={r.owner}>{short(r.owner, 5)}</span></Explorer>{r.what && <Tag>{KIND[r.what]}</Tag>}</span>
              <span className="holders-bar" aria-hidden="true"><i style={{ width: `${Math.max(0.6, Math.min(100, r.share * 100))}%` }} /></span>
              <span className="holders-amount">{coinsOf(r.amount, 0)}</span>
              <span className="holders-share">{share(r.share)}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="muted small" style={{ maxWidth: '74ch' }}>
        Counted on the chain {agoOf(d.at / 1000, d.now)}.{d.top.length >= 20 ? ' These are the largest twenty.' : ''}
        {pool ? " The pool's coins are the liquidity that is locked for good." : ''}{curve ? (graduated ? ' What the curve was left with at graduation stays with the curve.' : ' The curve holds the coins nobody has bought yet.') : ''}{pool && curve ? ' Neither is counted as a holder.' : pool || curve ? ' It is not counted as a holder.' : ''}
        {d.more ? " This server's endpoint lists a coin's twenty largest accounts and no more, so the count is of those." : ''}
      </p>
    </div>
  )
}

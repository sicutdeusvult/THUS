import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { useMode } from '../lib/app'
import { ago, pct } from '../lib/format'
import { useAsync, useDebounced, usePolled } from '../lib/hooks'
import type { CoinRow } from '../lib/types'
import { Avatar, Failed, Loading, Tag } from '../components/Bits'

/** What a row says about where a launch stands: a sample, a preview, or on chain (and then whether its pool is what the plan says). */
export function CoinTags({ c }: { c: CoinRow }) {
  return <>{c.sample ? <Tag>sample</Tag> : c.mint ? <Tag fill={c.mode === 'mainnet' && c.verified !== false}>{c.mode === 'mainnet' ? 'on Solana' : 'devnet'}</Tag> : <Tag>preview</Tag>}
    {c.mint && (c.graduated || c.phase === 'graduated') && <Tag>graduated</Tag>}{c.mint && c.verified === false && <Tag>pool differs from plan</Tag>}{c.backend !== 'lean' && <Tag>mirror</Tag>}</>
}

export function Coins() {
  const [params, setParams] = useSearchParams(); const [q, setQ] = useState(params.get('q') || ''); const wanted = useDebounced(q.trim(), 250)
  useEffect(() => { setQ(params.get('q') || '') }, [params])
  useEffect(() => { if (wanted !== (params.get('q') || '')) setParams(wanted ? { q: wanted } : {}, { replace: true }) }, [wanted]) // eslint-disable-line react-hooks/exhaustive-deps
  const list = useAsync(() => api.coins(wanted), [wanted]); const { live, where } = useMode(); const navigate = useNavigate()
  /* On chain, a list that was lost is read back from the chain by the server. While that runs, or while the page is empty, the page
     asks how far it is, and shows the coins as they are found. */
  const empty = Boolean(list.data && list.data.coins.length === 0); const [busy, setBusy] = useState(false)
  const reading = usePolled(() => (live ? api.relist() : Promise.resolve(null)), [live], live && !wanted && (empty || busy) ? 4000 : 0)
  const found = reading.data?.listed.length ?? 0; const running = Boolean(reading.data?.running)
  useEffect(() => { setBusy(running) }, [running])
  useEffect(() => { if (found > 0 && !wanted) list.reload() }, [found, running]) // eslint-disable-line react-hooks/exhaustive-deps
  /* A coin's own address in the search box: when it is not in the list, it can be looked for on chain. */
  const address = live && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wanted); const [look, setLook] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  useEffect(() => { setLook({ busy: false, error: null }) }, [wanted])
  const find = async () => { setLook({ busy: true, error: null }); try { const r = await api.relistOne(wanted); navigate(`/coin/${r.coin.id}`) } catch (e) { setLook({ busy: false, error: String((e as Error)?.message || e) }) } }
  return (
    <>
      <header className="stack">
        <h1 className="h1">Proven, thus launched.</h1>
        <p className="lead">{live ? `A coin shows up here after Lean has checked every rule it chose, its launch has landed on ${where}, and its pool has been read back and set next to the plan.` : 'A coin shows up here after Lean has checked every rule it chose. In this preview a launch is listed with its certificate, and nothing is sent to a chain.'}</p>
      </header>
      <form role="search" onSubmit={e => e.preventDefault()} className="field" style={{ maxWidth: 520 }}>
        <label className="sr-only" htmlFor="coin-search">Search launches</label>
        <input id="coin-search" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={live ? 'Search by name, ticker or address' : 'Search by name or ticker'} style={{ borderRadius: 999, border: 0, background: 'var(--deep)', color: 'var(--paper)', padding: '0 20px' }} />
      </form>
      {list.error ? <Failed error={list.error} retry={list.reload} /> : !list.data ? <Loading what="Loading the launches" /> : list.data.coins.length === 0 ? (
        address ? (
          <div className="panel empty stack" style={{ alignItems: 'center' }}>
            <p className="h3">That address is not in the list.</p>
            <p className="muted">If it is the mint of a coin that was launched here, it can be read back from the chain: its pool is checked against Lean's plan, and the coin is listed again.</p>
            <button type="button" className="btn btn-primary" onClick={find} disabled={look.busy}>{look.busy ? 'Looking on chain' : 'Look for it on chain'}</button>
            {look.error && <p className="bad" role="alert">{look.error}</p>}
          </div>
        ) : (
          <div className="panel empty stack" style={{ alignItems: 'center' }}>
            <p className="h3">{wanted ? `Nothing is called "${wanted}".` : busy ? 'The list is being read back from the chain.' : 'No launches yet.'}</p>
            <p className="muted">{wanted ? (live ? "Try another name or ticker, or the coin's own address." : 'Try another name or ticker.') : busy ? "Every coin launched here is on Solana. Each one is checked against Lean's plan again and appears here as it is found." : 'State a coin, let Lean check it, and it is listed here.'}</p>
            {!wanted && !busy && <Link to="/launch" className="btn btn-primary">Start a launch</Link>}
          </div>
        )
      ) : (
        <div className="coin-list">
          {list.data.coins.map(c => (
            <Link key={c.id} to={`/coin/${c.id}`} className="coin-row">
              <Avatar ticker={c.ticker} image={c.image} />
              <span className="coin-name">{c.name}</span>
              <span className="coin-sub">
                <span className="mono">{c.ticker}</span><span>{pct(c.tax)} tax</span>{c.shield > 0 && <span>{c.shield} min Shield</span>}{c.guard > 0 && <span>{pct(c.guard)} Guard</span>}
                {c.mint && c.phase === 'curve' && typeof c.progress === 'number' && <span>{Math.floor(c.progress * 100)}% to graduation</span>}{c.mint && c.phase === 'complete' && <span>graduating</span>}
                <span>{ago(c.createdAt)}</span><CoinTags c={c} /></span>
            </Link>
          ))}
        </div>
      )}
    </>
  )
}

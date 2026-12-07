import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { useMode } from '../lib/app'
import { ago, pct } from '../lib/format'
import { useAsync, useDebounced } from '../lib/hooks'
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
  const list = useAsync(() => api.coins(wanted), [wanted]); const { live, where } = useMode()
  return (
    <>
      <header className="stack">
        <h1 className="h1">Proven, thus launched.</h1>
        <p className="lead">{live ? `A coin shows up here after Lean has checked every rule it chose, its launch has landed on ${where}, and its pool has been read back and set next to the plan.` : 'A coin shows up here after Lean has checked every rule it chose. In this preview a launch is listed with its certificate, and nothing is sent to a chain.'}</p>
      </header>
      <form role="search" onSubmit={e => e.preventDefault()} className="field" style={{ maxWidth: 520 }}>
        <label className="sr-only" htmlFor="coin-search">Search launches</label>
        <input id="coin-search" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search by name or ticker" style={{ borderRadius: 999, border: 0, background: 'var(--deep)', color: 'var(--paper)', padding: '0 20px' }} />
      </form>
      {list.error ? <Failed error={list.error} retry={list.reload} /> : !list.data ? <Loading what="Loading the launches" /> : list.data.coins.length === 0 ? (
        <div className="panel empty stack" style={{ alignItems: 'center' }}>
          <p className="h3">{wanted ? `Nothing is called "${wanted}".` : 'No launches yet.'}</p>
          <p className="muted">{wanted ? 'Try another name or ticker.' : 'State a coin, let Lean check it, and it is listed here.'}</p>
          {!wanted && <Link to="/launch" className="btn btn-primary">Start a launch</Link>}
        </div>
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

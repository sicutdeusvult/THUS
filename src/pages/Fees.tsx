// What waits in the pools for the platform's fee wallet, coin by coin, and the button that claims it. Anyone can read this page; only
// the fee wallet can claim, because the pool pays nobody else: the claim is a transaction that wallet signs. A claim made here is for
// the platform's side alone: where the fee wallet launched a coin itself, its creator's side is claimed on that coin's page.
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { STAGE_WORDS, useMode, useSend, useWallet } from '../lib/app'
import { solOf } from '../lib/format'
import { usePolled } from '../lib/hooks'
import type { FeesView } from '../lib/types'
import { Address, Avatar, Failed, Loading, Tag } from '../components/Bits'
import { SendLine } from '../components/Chain'

function FeeRow({ c, mine, changed }: { c: FeesView['coins'][number]; mine: boolean; changed: () => void }) {
  const { wallet } = useWallet(); const send = useSend()
  const claim = async () => { if (!wallet?.signs) return; const sent = await send.run(async () => { const p = await api.prepareClaim(c.id, wallet.address, 'platform'); return { id: p.txId, transaction: p.transaction } }); if (sent) changed() }
  const parts = [BigInt(c.curve) > 0n && `${solOf(c.curve, 6)} on the curve`, BigInt(c.raise) > 0n && `${solOf(c.raise, 6)} of the raise`, c.pool === null ? 'its locked position not read yet' : BigInt(c.pool) > 0n && `${solOf(c.pool, 6)} in the locked position`].filter(Boolean).join(', ')
  return (
    <li className="fee-row">
      <Link to={`/coin/${c.id}`} className="row" style={{ flexWrap: 'nowrap', textDecoration: 'none', minWidth: 0 }}><Avatar ticker={c.ticker} image={c.image} size={44} /><span style={{ minWidth: 0 }}><span className="rule-words">{c.name}</span> <span className="mono muted">{c.ticker}</span>{c.phase === 'graduated' && <> <Tag>graduated</Tag></>}</span></Link>
      <div className="stack" style={{ gap: 4, minWidth: 0 }}><span className="rule-words">{solOf(c.total, 6)} SOL</span><span className="rule-meta">{parts}</span></div>
      {mine && <div className="stack" style={{ gap: 4 }}><div><button type="button" className="btn btn-ink" disabled={send.busy || (c.total === '0' && c.pool !== null)} onClick={claim}>{send.busy ? STAGE_WORDS[send.stage] : 'Claim'}</button></div><SendLine send={send} done="Claimed. If more waits in another place, claim again." /></div>}
    </li>
  )
}

export function Fees() {
  const { live, chain } = useMode(); const { wallet, openSheet } = useWallet()
  const fees = usePolled(() => (live ? api.fees() : Promise.resolve(null)), [live], 20_000)
  if (!live || !chain) return <div className="panel stack"><h1 className="h1">Platform fees</h1><p className="muted">This server is a preview: nothing is on a chain, so no fees wait anywhere.</p></div>
  const mine = Boolean(wallet?.signs && wallet.address === chain.feeWallet)
  return (
    <>
      <header className="stack">
        <h1 className="h1">Platform fees</h1>
        <p className="lead">Every pool keeps the platform's side of its fees for one wallet, and only that wallet can take it out. THUS itself holds no key and moves nothing: this page reads the pools, and the fee wallet claims with its own signature.</p>
        <div className="row muted" style={{ gap: '2px 8px' }}><span>The fee wallet is</span><Address value={chain.feeWallet} /></div>
      </header>
      {fees.error && !fees.data ? <Failed error={fees.error} retry={fees.reload} /> : !fees.data ? <Loading what="Reading the pools" /> : (
        <section className="paper stack-lg" aria-labelledby="waiting-title">
          <div className="row between"><h2 id="waiting-title" className="h2">{solOf(fees.data.total, 6)} SOL waits</h2>{fees.error && <Tag>not refreshed</Tag>}</div>
          {mine ? <p><strong>The fee wallet is connected.</strong> A claim is one transaction a coin and a place: the curve's pool, the raise, the locked position.</p>
            : <div className="row"><p className="muted" style={{ flex: '1 1 260px' }}>Connect the fee wallet to claim. Any other wallet can read this page and claim nothing.</p>{!wallet?.signs && <button type="button" className="btn btn-ghost" onClick={openSheet}>Connect wallet</button>}</div>}
          {fees.data.coins.length === 0 ? <p className="muted">Nothing waits right now. Fees gather as coins trade.</p> : <ul className="rules">{fees.data.coins.map(c => <FeeRow key={c.id} c={c} mine={mine} changed={fees.reload} />)}</ul>}
          <p className="hint">To claim many coins at once from a terminal, see <Link to="/docs/deploy">the deploy guide</Link>.</p>
        </section>
      )}
    </>
  )
}

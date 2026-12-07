import { useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { api } from '../lib/api'
import { useConfig, useWallet } from '../lib/app'
import { ago, checkLines, coins as wholeCoins, day, leanLabel, pct, pctOfNumerator, short, sol, toolchainOf } from '../lib/format'
import { useAsync, usePolled } from '../lib/hooks'
import type { Coin as CoinT, Phase } from '../lib/types'
import { Address, Avatar, Command, CopyButton, Facts, Failed, Loading, Tag } from '../components/Bits'
import { Explorer, Graduate, Live, OnChainTable, Payees, TradePanel } from '../components/Chain'
import { Dots } from '../components/Dots'
import { FeeChart } from '../components/FeeChart'
import { LeanCode } from '../components/LeanCode'
import { PromiseList, promisesFor } from '../components/Promises'
import { Pinned } from '../components/Pinned'

/** The live part of a coin on chain: its pool, a trade, who is paid, its graduation. Asked again every few seconds while the page is in front. */
function OnChain({ coin, onPhase }: { coin: CoinT; onPhase: (p: Phase) => void }) {
  const { wallet } = useWallet(); const owner = wallet?.signs ? wallet.address : ''
  const state = usePolled(() => api.state(coin.id), [coin.id], 5000); const phase = state.data?.phase
  useEffect(() => { if (phase) onPhase(phase) }, [phase, onPhase])
  const view = usePolled(() => (owner ? api.walletView(coin.id, owner) : Promise.resolve(null)), [coin.id, owner], 15_000)
  const changed = () => { state.reload(); view.reload() }
  if (!state.data) return state.error ? <Failed error={state.error} retry={state.reload} /> : <Loading what="Reading the pool" />
  const s = state.data
  return (
    <>
      <Live coin={coin} state={s} stale={Boolean(state.error)} />
      {s.phase === 'complete' && <Graduate coin={coin} changed={changed} />}
      <div className="cols cols-2" style={{ alignItems: 'start' }}>
        <TradePanel coin={coin} state={s} view={view.data} changed={changed} />
        <Payees coin={coin} state={s} view={view.data} changed={changed} />
      </div>
    </>
  )
}

export function Coin() {
  const { id = '' } = useParams(); const config = useConfig()
  const coin = useAsync(() => api.coin(id), [id]); const proofs = useAsync(() => api.proofs(), []); const [phase, setPhase] = useState<Phase | ''>('')
  /* a link to a coin's certificate (/coin/<id>#certificate) lands on it once the page has something to land on, and stays on it while the
     parts above it (the pool, the rows read back from the chain) arrive and push it down: for a few seconds, or until the visitor moves */
  const { hash } = useLocation(); const loaded = Boolean(coin.data)
  useEffect(() => {
    if (!loaded || hash !== '#certificate') return
    let moved = false; const land = () => { if (!moved) document.getElementById('certificate')?.scrollIntoView({ block: 'start' }) }
    const stop = () => { moved = true }; const signs = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const
    land(); const watch = new ResizeObserver(land); watch.observe(document.body); const timer = window.setTimeout(() => watch.disconnect(), 4000)
    signs.forEach(e => window.addEventListener(e, stop, { passive: true }))
    return () => { watch.disconnect(); window.clearTimeout(timer); signs.forEach(e => window.removeEventListener(e, stop)) }
  }, [loaded, hash])
  if (coin.error) return <Failed error={coin.error} retry={coin.reload} />
  if (!coin.data) return <Loading what="Loading the launch" />
  const c = coin.data; const l = c.launch; const p = c.plan; const on = c.chain
  const promises = [...promisesFor(proofs.data?.promises ?? [], l, Boolean(on)), ...(on ? proofs.data?.chainPromises ?? [] : [])]
  const byLean = c.kernel.backend === 'lean'
  /* "proven" is said of this launch only when Lean checked it: its kernel program, or Lean itself on the certificate. Of a coin on chain it
     is said only when, on top of that, its pool was read back and is what the plan says. */
  const checked = byLean || Boolean(c.lean?.checked); const sure = checked && (!on || on.verified)
  const leanSaid = c.lean?.checked ? ` Lean itself then checked its certificate, on ${c.lean.axioms?.length ? c.lean.axioms.join(', ') : 'no axioms'}.` : ''
  const links = c.links ? ([['Website', c.links.website], ['X', c.links.x], ['Telegram', c.links.telegram]] as const).filter(([, v]) => v) : []
  /* the lines that check the certificate with THUS Lean alone are printed only when the Lean that checked the files carries these very files
     built in: the server's manifest says so, and names the toolchain. Otherwise the certificate is checked next to the sources, as before. */
  const by = proofs.data?.checked; const lean = toolchainOf(by?.toolchain)
  const how = by?.library?.inToolchain ? checkLines({ toolchain: by.toolchain, origin: window.location.origin, id: c.id, ticker: c.ticker, sha256: c.chain?.certificate?.held ? c.chain.certificate.sha256 : '' }) : null
  return (
    <>
      <header className="stack">
        <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><Avatar ticker={c.ticker} size={64} image={c.image} /><div style={{ minWidth: 0 }}><h1 className="h1">{c.name}</h1><p className="mono muted" style={{ fontSize: '1rem' }}>{c.ticker}</p></div></div>
        <div className="row">{c.sample && <Tag>sample</Tag>}{on ? <Tag fill={on.cluster === 'mainnet'}>{on.cluster === 'mainnet' ? 'on Solana' : 'on devnet'}</Tag> : <Tag>preview, not on chain</Tag>}{on && !on.verified && <Tag>its pool is not what the plan says</Tag>}{on && (on.graduatedAt || phase === 'graduated') && <Tag>graduated</Tag>}{!byLean && <Tag>checked by the mirror</Tag>}<span className="muted small" title={day(c.createdAt)}>{on ? 'launched' : 'stated'} {ago(c.createdAt)}</span></div>
        {c.description && <p className="lead">{c.description}</p>}
        {c.readBack && <p className="hint">This coin's place in the list was read back from the chain on {day(c.readBack.at)}, and its pool was checked against Lean's plan again.{c.readBack.missing.includes('its metadata file') ? ' The file with its description and its picture could not be read again.' : c.readBack.missing.length ? ' Its picture could not be read again.' : ''}</p>}
        {on && <div className="row linkrow"><span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><span className="mono" title={on.mint}>{short(on.mint, 6)}</span><CopyButton text={on.mint} label="Copy the mint" /></span><Explorer kind="token" value={on.mint}>Solscan</Explorer>{links.map(([name, href]) => <a key={name} href={href} target="_blank" rel="noreferrer nofollow">{name}</a>)}</div>}
      </header>

      {on && <OnChain coin={c} onPhase={setPhase} />}

      <section className="panel" aria-label="The argument">
        <div className="row" style={{ gap: '18px 28px' }}>
          <Dots size={120} pop thus={sure} label={sure ? 'Stated, proven, thus launched' : 'Stated; not called proven here'} />
          <div className="stack" style={{ flex: '1 1 300px', minWidth: 0 }}>
            <h2 className="h2">{sure ? 'Stated. Proven. Thus, launched.' : on && checked ? 'Stated and proven. Its pool is not what was proven.' : 'Stated, and checked by the mirror.'}</h2>
            {byLean
              ? <p className="muted">The kernel program {c.kernel.version}, compiled from the Lean files with {leanLabel(c.kernel.lean)}, checked this launch{on ? ' before anything was built' : ''}.{leanSaid} {on ? (on.verified ? `Its pool was then read back from the chain and is what the plan says. The ${promises.length} promises below hold for it.` : 'Its pool was then read back from the chain and is NOT what the plan says: see the rows below.') : `The ${promises.length} promises below hold for it.`}</p>
              : <p className="muted">The Lean kernel program was not built on the server that listed this launch, so its JavaScript mirror checked it instead.{leanSaid} {sure ? `The ${promises.length} promises below hold for it.` : `The ${promises.length} promises below are proven for every launch that is stated well, and the certificate lets Lean check that this one is.`}</p>}
            <div className="row"><a className="btn btn-primary" href={`/api/coins/${c.id}/certificate.lean`} download={`${c.ticker}.lean`}>Download the certificate</a>{how ? <a href="#certificate" className="btn btn-ghost">Check it yourself</a> : <Link to="/docs/verify" className="btn btn-ghost">Check it yourself</Link>}</div>
          </div>
        </div>
      </section>

      {on && <OnChainTable coin={c} />}

      <section className="panel stack-lg" aria-labelledby="pays-title">
        <h2 id="pays-title" className="h2">What a trade pays</h2>
        <div className="cols cols-2">
          <FeeChart plan={p} tax={l.tax} tall />
          <Facts style={{ alignSelf: 'start' }} rows={[
            ['A 1 SOL buy in the creation block pays', `${sol(c.preview.block0.fee)} SOL`],
            [l.shield ? `After the ${l.shield} minute Shield, the fee is` : 'From the next block on, the fee is', pctOfNumerator(p.schedule[p.periods])],
            ['Of a 1 SOL trade then: the fee', `${sol(c.preview.settled.fee)} SOL`],
            ["Meteora's protocol share of it", `${sol(c.preview.settled.protocol)} SOL`],
            [`The creator side (${pct(l.creatorSide)} of the claim)`, `${sol(c.preview.settled.creatorSide)} SOL`],
            ['The platform side', `${sol(c.preview.settled.platformSide)} SOL`],
          ]} />
        </div>
      </section>

      <div className="cols cols-2" style={{ alignItems: 'start' }}>
        {!on && (
          <section className="paper stack" aria-labelledby="who-title">
            <h2 id="who-title" className="h2">Who is paid</h2>
            <p className="muted">The creator side of every fee, split by this list. The last wallet takes what rounding leaves, so the payouts add up to the unit.</p>
            <ul className="rules">
              {p.shares.map((bps, i) => (
                <li key={i} className="payee"><span className="dot" data-on="true" aria-hidden="true" />
                  <div className="rule-words">{pct(bps)}</div><div className="rule-words nowrap">{sol(c.preview.settled.payouts[i])} SOL</div>
                  <div className="rule-meta payee-who"><Address value={c.wallets[i] || ''} /></div></li>
              ))}
            </ul>
            <p className="hint">The amounts are for one 1 SOL trade at the settled fee.</p>
            {c.creator && <p className="hint">Stated by <Address value={c.creator} /></p>}
          </section>
        )}

        <section className="paper stack" aria-labelledby="plan-title">
          <h2 id="plan-title" className="h2">{on ? 'What went on chain' : 'What goes on chain'}</h2>
          <p className="muted">{on ? 'The plan Lean worked out for this launch: the numbers its pool was created with.' : 'The plan Lean worked out for this launch. When THUS is on chain, these are the numbers the pool is created with.'}</p>
          <Facts rows={[
            ['Fee schedule', p.linear ? 'linear' : 'exponential'],
            ['Starts at (fee numerator)', p.cliff.toLocaleString('en-US')],
            ['Ends at (fee numerator)', p.schedule[p.periods].toLocaleString('en-US')],
            ['Periods', `${p.periods} of ${p.frequency} ${p.slotClock ? (p.frequency === 1 ? 'block' : 'blocks') : 'seconds'}`],
            ['Reduction a period', p.reduction.toLocaleString('en-US')],
            ['First swap at the lowest fee', p.firstSwapAtMinFee ? 'on' : 'off'],
            on ? ["The creator's part of the fees", `${p.creatorFeePct}%`] : null,
            on ? ['Opens at a market cap of', `${sol(p.openCap, 3)} SOL`] : null,
            on ? ['Graduates at a market cap of', `${sol(p.gradCap, 3)} SOL`] : null,
            on ? ['Locked liquidity after graduation', `${p.creatorLockedLp}% the creator's, ${p.platformLockedLp}% the platform's`] : null,
            on ? ["The graduated pool's fee", pct(p.graduatedFee)] : null,
            on ? ["The platform's part of the raise", `${p.raiseFee}%`] : null,
            on ? ["Meteora's part of what graduates", '0.2% of the SOL and of the coins'] : null,
            on ? null : l.guard ? [`Guard: the most one wallet may hold (${pct(l.guard)})`, `${wholeCoins(p.guardCap)} coins`] : ['Guard', 'none'],
            ['Supply', config.menu.supply.toLocaleString('en-US')],
          ]} />
        </section>
      </div>

      <section className="paper stack" aria-labelledby="promises-title">
        <h2 id="promises-title" className="h2">The promises</h2>
        <p className="muted">Each is a field of <code className="inline">Promises</code>{on && <> or of <code className="inline">ChainPromises</code></>} in <Link to="/proofs/source/Thus/Launch.lean">Thus/Launch.lean</Link>, and the theorem <code className="inline">thus</code>{on && <> (with <code className="inline">thus_onchain</code>)</>} proves all of them for every launch that is stated well.</p>
        {proofs.error ? <Failed error={proofs.error} retry={proofs.reload} /> : <PromiseList promises={promises} />}
      </section>

      <section id="certificate" className="stack" aria-labelledby="cert-title" style={{ scrollMarginTop: 16 }}>
        <h2 id="cert-title" className="h2">The certificate</h2>
        {how && lean ? (
          <>
            <p className="lead">A Lean file: this one launch as it was stated, and the proof that every promise holds for it. {how.same ? 'Three' : 'Two'} lines in a terminal check it on your own machine.</p>
            <Command lines={how.same ? [how.save, how.same, how.check] : [how.save, how.check]} label={`The lines that check the certificate of ${c.ticker}`} />
            <p className="muted small" style={{ maxWidth: '78ch' }}>The first line saves the certificate. {how.same ? 'The second says OK when it is the text whose SHA-256 the coin\'s metadata carries. The last' : 'The second'} hands it to <a href={lean.page} target="_blank" rel="noreferrer">THUS Lean</a>, which has the theorems of the <Link to="/proofs">proofs page</Link> built in. <a href="https://lean-lang.org/install/manual" target="_blank" rel="noreferrer">elan</a>, Lean's version manager, fetches it the first time: about 600 MB, for Linux on x86-64, which on Windows is WSL. The last line it prints starts with <code className="inline">ok:</code> only when Lean's kernel accepts every proof in the file on Lean's own three axioms. <Link to="/docs/verify">What that does and does not check, and the same with the official Lean</Link></p>
          </>
        ) : <p className="lead">A Lean file. Put it next to the THUS sources and run <code className="inline">lake env lean {c.ticker}.lean</code>: Lean's kernel checks this one launch and prints the axioms it rests on.</p>}
        <Pinned coin={c} />
        <LeanCode code={c.certificate} title={how?.file ?? `${c.ticker}.lean`} label="The certificate of this launch" />
      </section>
    </>
  )
}

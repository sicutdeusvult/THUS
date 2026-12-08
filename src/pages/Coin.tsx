import { freshUsd } from '../lib/format'
// A coin's own page. What it is and how it was launched stand at the top; on chain, six numbers, the chart and the trade stand under
// that, side by side on a wide screen. Everything else is one tab away: the trades, the holders, the rules, the proof, and the rest.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { api } from '../lib/api'
import { useConfig, useWallet } from '../lib/app'
import { ago, checkLines, coins as wholeCoins, day, leanLabel, pct, pctOfNumerator, short, sol, solOf, toolchainOf } from '../lib/format'
import { useAsync, usePolled, type Async } from '../lib/hooks'
import type { Coin as CoinT, CoinState, Phase, Proofs, WalletView } from '../lib/types'
import { Address, Avatar, Command, CopyButton, Facts, Failed, Loading } from '../components/Bits'
import { BadgeList, Badges, type Badged } from '../components/Badges'
import { Explorer, Graduate, OnChainTable, Payees, StatStrip, TradePanel } from '../components/Chain'
import { Dots } from '../components/Dots'
import { FeeChart } from '../components/FeeChart'
import { LeanCode } from '../components/LeanCode'
import { PriceChart } from '../components/PriceChart'
import { PromiseList, promisesFor } from '../components/Promises'
import { Pinned } from '../components/Pinned'
import { HoldersList, TradesTable } from '../components/Tape'

type Tab = 'trades' | 'holders' | 'rules' | 'proof' | 'about'
const LABEL: Record<Tab, string> = { trades: 'Trades', holders: 'Holders', rules: 'Rules', proof: 'Proof', about: 'About' }

/** The tabs of the page. Which one is open is kept in the address (#trades, #proof), so a link can point at one. */
function Tabs({ tabs, tab, go, counts }: { tabs: Tab[]; tab: Tab; go: (t: Tab) => void; counts: Partial<Record<Tab, string>> }) {
  const list = useRef<HTMLDivElement>(null)
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.indexOf(tab); const to = e.key === 'ArrowRight' ? tabs[(at + 1) % tabs.length] : e.key === 'ArrowLeft' ? tabs[(at - 1 + tabs.length) % tabs.length] : e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs[tabs.length - 1] : null
    if (!to) return; e.preventDefault(); go(to); window.requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(`#tab-${to}`)?.focus())
  }
  return (
    <div className="tabs" role="tablist" aria-label="More about this coin" ref={list} onKeyDown={keys}>
      {tabs.map(t => <button key={t} type="button" role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls={`panel-${t}`} tabIndex={tab === t ? 0 : -1} className="tab" onClick={() => go(t)}>{LABEL[t]}{counts[t] && <span className="tab-count">{counts[t]}</span>}</button>)}
    </div>
  )
}

/** The rules every coin on chain was launched under, with this coin's own numbers in them. */
function EveryCoin({ c, supply }: { c: CoinT; supply: number }) {
  const p = c.plan
  return (
    <>
      <li><span className="tag">Block 0</span><span>A buy in the creation block pays {pctOfNumerator(p.schedule[0], 0)}. Whoever buys in the block a coin is created in is a bot or a bundle, and the pool itself charges them, on every site.</span></li>
      <li><span className="tag">Supply</span><span>{supply.toLocaleString('en-US')} coins, all of them made at launch. Nobody can mint more, and nobody can freeze a wallet.</span></li>
      <li><span className="tag">Graduation</span><span>At a market cap of {sol(p.gradCap, 3)} SOL the coin moves into a pool. All of that pool's liquidity is locked for good: {p.creatorLockedLp}% of it is the creator's and {p.platformLockedLp}% the platform's, and neither can ever take it out.</span></li>
      {p.raiseFee > 0 && <li><span className="tag">The raise</span><span>At graduation the platform takes {p.raiseFee}% of the SOL the curve raised. Meteora's program keeps 0.2% of the rest, and the pool locks what is left.</span></li>}
    </>
  )
}

function Rules({ c, row, state, view, changed }: { c: CoinT; row: Badged; state: CoinState | null; view: WalletView | null; changed: () => void }) {
  const config = useConfig(); const l = c.launch; const p = c.plan; const on = c.chain; const block0 = config.menu.block0Bps
  return (
    <>
      <section className="panel stack-lg" aria-labelledby="how-title">
        <div className="stack"><h2 id="how-title" className="h2">How {c.ticker} was launched</h2><p className="muted" style={{ maxWidth: '70ch' }}>{on ? 'These rules were written into the pool when the coin was made. The pool runs them on every trade, and nobody can change them afterwards.' : 'These are the rules this launch chose. On chain they are written into the pool when the coin is made.'}</p></div>
        {on && !on.verified && <p className="bad" role="note">This coin's pool is not what the plan says. Read the lines below as the plan, not as the chain: the Proof tab lists what differs.</p>}
        <BadgeList c={row} block0Bps={block0}>{on && <EveryCoin c={c} supply={config.menu.supply} />}</BadgeList>
      </section>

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
            state ? ['Fees collected so far for the creator and the platform', `${solOf(state.fees.trading)} SOL`] : null,
          ]} />
        </div>
      </section>

      <div className="cols cols-2" style={{ alignItems: 'start' }}>
        {on && state ? <Payees coin={c} state={state} view={view} changed={changed} /> : !on ? (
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
        ) : <section className="paper"><Loading what="Reading the pool" /></section>}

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
    </>
  )
}

function Proof({ c, proofs, sure, checked }: { c: CoinT; proofs: Async<Proofs>; sure: boolean; checked: boolean }) {
  const l = c.launch; const on = c.chain; const byLean = c.kernel.backend === 'lean'
  const promises = [...promisesFor(proofs.data?.promises ?? [], l, Boolean(on)), ...(on ? proofs.data?.chainPromises ?? [] : [])]
  const leanSaid = c.lean?.checked ? ` Lean itself then checked its certificate, on ${c.lean.axioms?.length ? c.lean.axioms.join(', ') : 'no axioms'}.` : ''
  /* the lines that check the certificate with THUS Lean alone are printed only when the Lean that checked the files carries these very files
     built in: the server's manifest says so, and names the toolchain. Otherwise the certificate is checked next to the sources, as before. */
  const by = proofs.data?.checked; const lean = toolchainOf(by?.toolchain)
  const how = by?.library?.inToolchain ? checkLines({ toolchain: by.toolchain, origin: window.location.origin, id: c.id, ticker: c.ticker, sha256: c.chain?.certificate?.held ? c.chain.certificate.sha256 : '' }) : null
  return (
    <>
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

      <section className="paper stack" aria-labelledby="promises-title">
        <h2 id="promises-title" className="h2">The promises</h2>
        <p className="muted">Each is a field of <code className="inline">Promises</code>{on && <> or of <code className="inline">ChainPromises</code></>} in <Link to="/proofs/source/Thus/Launch.lean">Thus/Launch.lean</Link>, and the theorem <code className="inline">thus</code>{on && <> (with <code className="inline">thus_onchain</code>)</>} proves all of them for every launch that is stated well.</p>
        {proofs.error ? <Failed error={proofs.error} retry={proofs.reload} /> : <PromiseList promises={promises} />}
      </section>

      {on && <OnChainTable coin={c} />}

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

function About({ c, state }: { c: CoinT; state: CoinState | null }) {
  const on = c.chain; const links = c.links ? ([['Website', c.links.website], ['X', c.links.x], ['Telegram', c.links.telegram]] as const).filter(([, v]) => v) : []
  const price = state ? `${state.price.toFixed(12).replace(/0+$/, '').replace(/\.$/, '')} SOL` : ''
  return (
    <section className="paper stack-lg" aria-labelledby="about-title">
      <div className="stack">
        <h2 id="about-title" className="h2">About {c.name}</h2>
        <p style={{ maxWidth: '70ch' }}>{c.description || 'Whoever launched this coin wrote no description for it.'}</p>
        {links.length > 0 && <div className="row linkrow">{links.map(([name, href]) => <a key={name} href={href} target="_blank" rel="noreferrer nofollow">{name}</a>)}</div>}
        {c.readBack && <p className="hint">This coin's place in the list was read back from the chain on {day(c.readBack.at)}, and its pool was checked against Lean's plan again.{c.readBack.missing.includes('its metadata file') ? ' The file with its description and its picture could not be read again.' : c.readBack.missing.length ? ' Its picture could not be read again.' : ''}</p>}
      </div>
      <Facts rows={[
        [on ? 'Launched' : 'Stated', day(c.createdAt)],
        c.creator ? [on ? 'Launched by' : 'Stated by', <Address key="c" value={c.creator} />] : null,
        on ? ['The coin (its mint)', <Explorer key="m" kind="token" value={on.mint}><span className="mono">{on.mint}</span></Explorer>] : null,
        on && state?.phase === 'graduated' ? ['It trades in', <Explorer key="d" kind="account" value={state.pool}>its DAMM v2 pool, whose liquidity is locked</Explorer>] : on ? ['It trades on', <Explorer key="p" kind="account" value={on.pool}>its curve, a pool of Meteora's Dynamic Bonding Curve program</Explorer>] : null,
        on && on.graduatedAt ? ['Graduated', day(on.graduatedAt)] : null,
        price ? ['One coin costs', price] : null,
        on ? ['The launch', on.signature ? <Explorer key="t" kind="tx" value={on.signature}><span className="mono">{short(on.signature, 8)}</span></Explorer> : 'its transaction was not found again when the list was read back from the chain'] : null,
        on && on.uri ? ['Its metadata file', <a key="u" href={on.uri.startsWith('ipfs://') ? `https://ipfs.io/ipfs/${on.uri.slice(7)}` : on.uri} target="_blank" rel="noreferrer">open it</a>] : null,
      ]} />
    </section>
  )
}

/** What waits for the wallet that is connected, when it is the coin's creator or the platform's fee wallet: one line under the trade. */
function Yours({ view, toClaim }: { view: WalletView; toClaim: () => void }) {
  const waiting = BigInt(view.claimable?.total || '0'); const both = view.sides.length > 1
  return (
    <div className="paper yours">
      <p><strong>{both ? "Both sides of this coin's fees are yours." : view.role === 'creator' ? 'You launched this coin.' : "This is the platform's fee wallet."}</strong> {waiting > 0n ? `${solOf(view.claimable!.total, 6)} SOL waits for you.` : 'Nothing waits for you right now.'}</p>
      {waiting > 0n && <button type="button" className="btn btn-ink" onClick={toClaim}>Go to the claim</button>}
    </div>
  )
}

function CoinPage({ c, proofs }: { c: CoinT; proofs: Async<Proofs> }) {
  const config = useConfig(); const { wallet } = useWallet(); const on = c.chain; const live = Boolean(on); const owner = wallet?.signs ? wallet.address : ''
  /* the pool right now and what the connected wallet holds: asked again every few seconds while the page is in front */
  const state = usePolled(() => (live ? api.state(c.id) : Promise.resolve(null)), [c.id, live], live ? 5000 : 0)
  const view = usePolled(() => (live && owner ? api.walletView(c.id, owner) : Promise.resolve(null)), [c.id, owner, live], live ? 15_000 : 0)
  const changed = () => { state.reload(); view.reload() }
  const s = state.data; const phase: Phase | undefined = s?.phase ?? (on?.graduatedAt ? 'graduated' : undefined); const usd = freshUsd(s ? s.usd : config.usd)
  /* "proven" is said of this launch only when Lean checked it: its kernel program, or Lean itself on the certificate. Of a coin on chain it
     is said only when, on top of that, its pool was read back and is what the plan says. */
  const checked = c.kernel.backend === 'lean' || Boolean(c.lean?.checked); const sure = checked && (!on || on.verified)
  const row: Badged = { sample: Boolean(c.sample), mint: on?.mint, mode: c.mode, backend: checked ? 'lean' : c.kernel.backend, verified: on?.verified, tax: c.launch.tax, shield: c.launch.shield, guard: c.launch.guard, graduated: Boolean(on?.graduatedAt), phase, platform: Boolean(on && config.chain?.platformMint && on.mint === config.chain.platformMint) }
  const links = c.links ? ([['Website', c.links.website], ['X', c.links.x], ['Telegram', c.links.telegram]] as const).filter(([, v]) => v) : []

  /* a server may be set not to read trades from the chain: a coin then has no chart, no list of trades and no count of holders */
  const taped = live && config.chain?.tape !== false
  const tabs: Tab[] = taped ? ['trades', 'holders', 'rules', 'proof', 'about'] : ['rules', 'proof', 'about']
  const { hash } = useLocation(); const navigate = useNavigate(); const asked = hash === '#certificate' ? 'proof' : hash.slice(1); const tab: Tab = (tabs as string[]).includes(asked) ? (asked as Tab) : tabs[0]
  const go = (t: Tab) => navigate({ hash: `#${t}` }, { replace: true })
  const toClaim = () => { go('rules'); window.setTimeout(() => document.getElementById('who-title')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 80) }
  /* a link to a coin's certificate (/coin/<id>#certificate) opens the proof and lands on the certificate, and stays on it while the parts
     above it arrive and push it down: for a few seconds, or until the visitor moves */
  useEffect(() => {
    if (hash !== '#certificate') return
    let moved = false; const land = () => { if (!moved) document.getElementById('certificate')?.scrollIntoView({ block: 'start' }) }
    const stop = () => { moved = true }; const signs = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const
    land(); const watch = new ResizeObserver(land); watch.observe(document.body); const timer = window.setTimeout(() => watch.disconnect(), 4000)
    signs.forEach(e => window.addEventListener(e, stop, { passive: true }))
    return () => { watch.disconnect(); window.clearTimeout(timer); signs.forEach(e => window.removeEventListener(e, stop)) }
  }, [hash])
  /* on a phone the trade sits under the chart: a bar above the navigation leads to it for as long as it is out of sight */
  const trade = useRef<HTMLDivElement>(null); const [tradeSeen, setTradeSeen] = useState(true)
  useEffect(() => { const el = trade.current; if (!el || typeof IntersectionObserver !== 'function') return; const watch = new IntersectionObserver(([e]) => setTradeSeen(e.isIntersecting), { threshold: 0.15 }); watch.observe(el); return () => watch.disconnect() }, [live, Boolean(s)])

  let panel: ReactNode
  if (tab === 'trades') panel = <section className="panel"><TradesTable coin={c} usd={usd} /></section>
  else if (tab === 'holders') panel = <section className="panel"><HoldersList coin={c} graduated={phase === 'graduated'} /></section>
  else if (tab === 'rules') panel = <Rules c={c} row={row} state={s} view={view.data} changed={changed} />
  else if (tab === 'proof') panel = <Proof c={c} proofs={proofs} sure={sure} checked={checked} />
  else panel = <About c={c} state={s} />

  return (
    <>
      <header className="coin-head">
        <div className="coin-top">
          <div className="coin-title">
            <Avatar ticker={c.ticker} size={64} image={c.image} />
            <div className="coin-title-text">
              <h1 className="coin-h1">{c.name}</h1>
              <p className="coin-ticker"><span className="mono">{c.ticker}</span><span title={day(c.createdAt)}>{on ? 'launched' : 'stated'} {ago(c.createdAt)}</span></p>
            </div>
          </div>
          {on && <div className="row linkrow"><span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><span className="mono" title={on.mint}>{short(on.mint, 6)}</span><CopyButton text={on.mint} label="Copy the mint" /></span><Explorer kind="token" value={on.mint}>Solscan</Explorer>{links.map(([name, href]) => <a key={name} href={href} target="_blank" rel="noreferrer nofollow">{name}</a>)}</div>}
        </div>
        <Badges c={row} block0Bps={config.menu.block0Bps} />
        {c.description && <p className="coin-what">{c.description}</p>}
        <div className="proofline">
          <Dots size={40} thus={sure} label={sure ? 'Stated, proven, thus launched' : 'Stated; not called proven here'} />
          <p><strong>{sure ? 'Stated. Proven. Thus, launched.' : on && checked ? 'Stated and proven. Its pool is not what was proven.' : 'Stated, and checked by the mirror.'}</strong> <span className="proofline-more">{sure ? (on ? 'Lean checked every rule of this launch before anything was built, and its pool on chain is what the proven plan says.' : 'Lean checked every rule this launch chose.') : 'The Proof tab says what differs.'}</span></p>
          <button type="button" className="btn btn-ghost" onClick={() => go('proof')}><span className="proofline-long">Read the proof</span><span className="proofline-short">The proof</span></button>
        </div>
      </header>

      {!live && <p className="notice-inline"><strong>A preview.</strong> This launch was checked for real, and nothing of it is on a chain: there is no pool, no price and nothing to trade.</p>}

      {live && (
        <>
          {s ? <StatStrip coin={c} state={s} usd={usd} stale={Boolean(state.error)} /> : state.error ? <Failed error={state.error} retry={state.reload} /> : <Loading what="Reading the pool" />}
          {s?.phase === 'complete' && <Graduate coin={c} changed={changed} />}
          <div className="deck">
            {taped ? <PriceChart coin={c} usd={usd} /> : <section className="panel stack"><h2 className="h3">No chart on this server</h2><p className="muted">This server is set not to read trades from the chain, so it has no chart, no list of trades and no count of holders to show. The price and the curve above are the pool's own, read from the chain as you look.</p></section>}
            <div className="deck-side" ref={trade} id="trade">
              {s ? <TradePanel coin={c} state={s} view={view.data} changed={changed} /> : <section className="paper"><Loading what="Reading the pool" /></section>}
              {view.data?.role && <Yours view={view.data} toClaim={toClaim} />}
            </div>
          </div>
        </>
      )}

      <Tabs tabs={tabs} tab={tab} go={go} counts={{ trades: s?.trades && !s.reading ? `${s.trades.toLocaleString('en-US')} in 24 h` : undefined, holders: s && s.holders !== null && s.holders !== undefined ? `${s.holders.toLocaleString('en-US')}${s.holdersMore ? '+' : ''}` : undefined }} />
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="tabpanel">{panel}</div>

      {live && s && s.phase !== 'complete' && !tradeSeen && <div className="tradebar"><button type="button" className="btn btn-primary" onClick={() => trade.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>Trade {c.ticker}</button></div>}
    </>
  )
}

export function Coin() {
  const { id = '' } = useParams(); const coin = useAsync(() => api.coin(id), [id]); const proofs = useAsync(() => api.proofs(), [])
  if (coin.error) return <Failed error={coin.error} retry={coin.reload} />
  if (!coin.data) return <Loading what="Loading the launch" />
  return <CoinPage key={coin.data.id} c={coin.data} proofs={proofs} />
}

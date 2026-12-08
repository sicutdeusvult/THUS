// The frame every page sits in: the ticker, the header, the navigation (a side column on a wide screen, a bar under the thumb on a
// phone) and the footer.
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { api } from '../lib/api'
import { useConfig, useMode, useWallet } from '../lib/app'
import { day, leanLabel, leanName, moved, pct, short, solShort } from '../lib/format'
import type { CoinRow } from '../lib/types'
import { movementView } from '../lib/market-move.mjs'
import { PageBoundary } from './Bits'
import { Dots, NavIcon } from './Dots'
import { WalletSheet } from './WalletSheet'

/* The front page is the list of coins. What THUS is and how a launch goes is a page of its own, read once. */
const NAV = [
  { to: '/', label: 'Markets', plain: 'Launches', short: 'Markets', plainShort: 'Launches', icon: 'coins' as const },
  { to: '/launch', label: 'New launch', plain: 'New launch', short: 'Launch', plainShort: 'Launch', icon: 'launch' as const },
  { to: '/proofs', label: 'Proofs', plain: 'Proofs', short: 'Proofs', plainShort: 'Proofs', icon: 'proofs' as const },
  { to: '/engine', label: 'Lean Engine', plain: 'Lean Engine', short: 'Engine', plainShort: 'Engine', icon: 'engine' as const },
  { to: '/docs', label: 'Docs', plain: 'Docs', short: 'Docs', plainShort: 'Docs', icon: 'docs' as const },
  { to: '/about', label: 'How it works', plain: 'How it works', short: 'About', plainShort: 'About', icon: 'home' as const },
]
/** Whether a page belongs to an entry of the navigation: the list of coins is the front page, its old address, and every coin's own page. */
const under = (to: string, pathname: string) => (to === '/' ? pathname === '/' || pathname === '/coins' || pathname.startsWith('/coin/') : pathname === to || pathname.startsWith(`${to}/`))

/** What every page says about where this site stands: a preview, live on Solana, on devnet, or cut off from its chain. */
function useStanding(): { strong: string; rest: string } {
  const { mode, chain } = useMode()
  if (chain && !chain.ready) return { strong: 'The chain cannot be reached.', rest: `Launches and trades wait until it can: ${chain.problem}.` }
  /* Meteora deployed a program anew and the tests have not run against the new build yet: said on every page, in the words of the
     proofs page. Which programs are news is the server's to say (THUS_WATCH_NOTICE). */
  const untested = chain?.watch?.state === 'untested' ? chain.watch.programs : []
  if (untested.length) { const p = untested[0]; const which = untested.length > 1 ? 'its curve and pool programs' : p.id === 'pool' ? 'its pool program' : 'its curve program'
    return { strong: 'Untested build on chain.', rest: `Meteora last deployed ${which}${p.deployedAt ? ` on ${day(p.deployedAt)}` : ''}, and THUS's tests have not run against that build yet.${chain?.watch?.hold ? ' New launches wait until they have.' : ''}` } }
  if (mode === 'mainnet') return { strong: 'Live on Solana.', rest: 'A launch is a coin on chain, in a pool built from the plan Lean checked. You sign everything in your own wallet.' }
  if (mode === 'devnet') return { strong: 'Devnet.', rest: 'Coins here are tests, and the SOL here is not real.' }
  return { strong: 'Preview.', rest: 'Launches are checked for real. Nothing is sent to a chain yet.' }
}

function MiniDots() { return <svg width="18" height="16" viewBox="0 0 40 36" aria-hidden="true"><circle cx="20" cy="8" r="7" fill="#FFE14A" /><circle cx="8" cy="28" r="7" fill="#FFE14A" /><circle cx="32" cy="28" r="7" fill="#FFE14A" /></svg> }

function Ticker() {
  const config = useConfig(); const [coins, setCoins] = useState<CoinRow[]>([])
  useEffect(() => { let on = true; api.coins().then(r => { if (on) setCoins(r.coins.slice(0, 8)) }).catch(() => { /* the ticker then carries the facts alone */ }); return () => { on = false } }, [])
  const items = useMemo(() => {
    const p = config.proofs; const facts = [`Block 0 pays ${pct(config.menu.block0Bps)}`, 'Every rule of a coin is a Lean theorem', p.checked ? `${leanName(p.checked)} checked ${p.counts.proven} of ${p.counts.theorems} theorems` : 'Nothing is shown as proven until Lean has checked it', 'Stated. Proven. Thus, launched.']
    /* "proven" is said of a launch only when Lean's own program checked it, and of a coin on chain only when its pool is what the plan says.
       A coin with a market says what it is worth and how far it moved. */
    const launched = coins.map(c => { const standing = c.backend !== 'lean' ? 'stated, checked by the mirror' : c.mint && c.verified === false ? 'on chain, and its pool differs from the plan' : 'proven, thus launched'
      if (c.cap === undefined) return `${c.name}: ${standing}${c.sample ? ' (sample)' : ''}`
      const v = movementView(c); const m = moved(v.change); return `${c.name}: ${c.capEstimated ? '≈' : ''}${solShort(c.cap)} SOL${m && m.dir !== 'flat' ? `, ${m.dir} ${v.approximate ? '≈' : ''}${m.text}${c.since === 'launch' ? ' since launch' : c.since === 'day' ? ' in 24 h' : ''}` : ''}${standing === 'proven, thus launched' ? '' : `, ${standing}`}` })
    const base = [...launched, ...facts]; return [...base, ...base, ...base, ...base]
  }, [coins, config])
  return (
    <div className="ticker" aria-hidden="true">
      <div className="ticker-track">{items.map((text, i) => <span className="ticker-item" key={i}><span>{text}</span><MiniDots /></span>)}</div>
    </div>
  )
}

function Header() {
  const { wallet, openSheet } = useWallet(); const navigate = useNavigate(); const { pathname } = useLocation(); const [q, setQ] = useState('')
  const search = (e: FormEvent) => { e.preventDefault(); navigate(`/${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`); setQ('') }
  return (
    <header className="header">
      <Link to="/" className="brand" aria-label="THUS, home"><Dots size={38} pop /><span>THUS</span></Link>
      {pathname !== '/' && pathname !== '/coins' && <form className="search" role="search" onSubmit={search}><input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search launches" aria-label="Search launches" /></form>} {/* the list of launches has its own search */}
      <div className="header-grow"><button type="button" className="btn btn-primary btn-wallet" onClick={openSheet} aria-label={wallet ? `Wallet ${short(wallet.address)}` : 'Connect wallet'}>{wallet ? short(wallet.address) : <><span className="at-wide">Connect wallet</span><span className="at-narrow">Connect</span></>}</button></div>
    </header>
  )
}

function SideNav() {
  const config = useConfig(); const standing = useStanding(); const { pathname } = useLocation(); const { live } = useMode()
  return (
    <nav className="sidenav" aria-label="Main">
      <div className="sidenav-inner">
        {NAV.map(n => { const on = under(n.to, pathname); return <Link key={n.to} to={n.to} className="navlink" aria-current={on ? 'page' : undefined}>{on ? <Dots size={28} pop className="nav-dots" /> : <NavIcon name={n.icon} />}<span>{live ? n.label : n.plain}</span></Link> })}
        <p>Two premises under one conclusion. That is the whole launchpad.</p>
        <p><strong style={{ color: 'var(--paper)' }}>{standing.strong}</strong> {standing.rest}</p>
        <p>{config.kernel.backend === 'lean' ? `Kernel: ${leanLabel(config.kernel.lean)}` : 'Kernel: the mirror answers here, not Lean'}</p>
      </div>
    </nav>
  )
}

function BottomBar() {
  const { pathname } = useLocation(); const { live } = useMode()
  return <nav className="bottombar" aria-label="Main">{NAV.map(n => <Link key={n.to} to={n.to} aria-current={under(n.to, pathname) ? 'page' : undefined}><NavIcon name={n.icon} size={24} /><span>{live ? n.short : n.plainShort}</span></Link>)}</nav>
}

function Footer() {
  const config = useConfig(); const p = config.proofs; const links = config.links; const { mode, live } = useMode()
  return (
    <footer className="footer">
      <div className="footer-row">
        <Link to="/">{live ? 'Markets' : 'Launches'}</Link><Link to="/about">How it works</Link><Link to="/proofs">Proofs</Link><Link to="/engine">Lean Engine</Link><Link to="/docs">Docs</Link>{live && <Link to="/fees">Platform fees</Link>}
        {links.x && <a href={links.x} target="_blank" rel="noreferrer">X</a>}{links.telegram && <a href={links.telegram} target="_blank" rel="noreferrer">Telegram</a>}{links.github && <a href={links.github} target="_blank" rel="noreferrer">GitHub</a>}
      </div>
      <p className="footer-note">{p.checked ? `Every theorem on this site was checked by ${leanName(p.checked)} on ${day(p.checked.at)}.` : 'Lean has not checked the files on this server, so nothing here is shown as proven.'} {mode === 'mainnet' ? 'Launches here are coins on Solana, in pools of Meteora\'s Dynamic Bonding Curve program. THUS holds no wallet: every transaction is signed in yours.' : mode === 'devnet' ? 'This site runs on Solana devnet: its coins are tests and its SOL is not real.' : 'This is a preview: launches are checked for real and nothing is sent to a chain.'}</p>
      <div className="wordmark" aria-hidden="true" /> {/* the word is drawn by the stylesheet: it is decoration, and is not read out or held to the contrast of text */}
    </footer>
  )
}

export function Shell({ children }: { children: ReactNode }) {
  const { pathname, hash } = useLocation(); const standing = useStanding(); const { mode, chain } = useMode()
  useEffect(() => { if (!hash) window.scrollTo(0, 0) }, [pathname, hash])
  return (
    <div className="app">
      <Ticker />
      <Header />
      <div className="body">
        <SideNav />
        <main className="main" id="main">
          {(mode !== 'mainnet' || (chain && (!chain.ready || (chain.watch?.state === 'untested' && chain.watch.programs.length > 0)))) && <p className="notice"><strong>{standing.strong}</strong> {standing.rest}</p>} {/* phones only: a wide screen reads it in the side column. Live on Solana with the chain in reach, there is nothing to warn of */}
          <div className={`page${pathname === '/' || pathname === '/coins' ? ' page-market' : pathname.startsWith('/coin/') ? ' page-coin' : ''}`} key={pathname}><PageBoundary at={pathname}>{children}</PageBoundary></div>
        </main>
      </div>
      <Footer />
      <BottomBar />
      <WalletSheet />
    </div>
  )
}

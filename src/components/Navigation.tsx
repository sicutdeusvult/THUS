// Shared routing and active states. The standalone Farm page never mounts the wallet provider.
import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Dots, NavIcon } from './Dots'

/* The front page is the list of coins. What THUS is and how a launch goes is a page of its own, read once. */
const NAV = [
  { to: '/', label: 'Markets', plain: 'Launches', short: 'Markets', plainShort: 'Launches', icon: 'coins' as const },
  { to: '/launch', label: 'New launch', plain: 'New launch', short: 'Launch', plainShort: 'Launch', icon: 'launch' as const },
  { to: '/farm', label: 'Farm', plain: 'Farm', short: 'Farm', plainShort: 'Farm', icon: 'farm' as const },
  { to: '/proofs', label: 'Proofs', plain: 'Proofs', short: 'Proofs', plainShort: 'Proofs', icon: 'proofs' as const },
  { to: '/engine', label: 'Lean Engine', plain: 'Lean Engine', short: 'Engine', plainShort: 'Engine', icon: 'engine' as const },
  { to: '/docs', label: 'Docs', plain: 'Docs', short: 'Docs', plainShort: 'Docs', icon: 'docs' as const },
  { to: '/about', label: 'How it works', plain: 'How it works', short: 'About', plainShort: 'About', icon: 'home' as const },
]
/** Whether a page belongs to an entry of the navigation: the list of coins is the front page, its old address, and every coin's own page. */
const under = (to: string, pathname: string) => (to === '/' ? pathname === '/' || pathname === '/coins' || pathname.startsWith('/coin/') : pathname === to || pathname.startsWith(`${to}/`))

export function SideMenu({ live, children }: { live: boolean; children?: ReactNode }) {
  const { pathname } = useLocation()
  return (
    <nav className="sidenav" aria-label="Main">
      <div className="sidenav-inner">
        {NAV.map(n => {
          const on = under(n.to, pathname)
          return <Link key={n.to} to={n.to} className="navlink" aria-current={on ? 'page' : undefined}>
            {on ? <Dots size={28} pop className="nav-dots" /> : <NavIcon name={n.icon} />}
            <span>{live ? n.label : n.plain}</span>
          </Link>
        })}
        {children}
      </div>
    </nav>
  )
}

export function BottomBar({ live }: { live: boolean }) {
  const { pathname } = useLocation()
  return <nav className="bottombar" aria-label="Main">
    {NAV.map(n => <Link key={n.to} to={n.to} aria-current={under(n.to, pathname) ? 'page' : undefined}>
      <NavIcon name={n.icon} size={24} />
      <span>{live ? n.short : n.plainShort}</span>
    </Link>)}
  </nav>
}

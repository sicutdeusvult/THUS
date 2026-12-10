// The mark: two premises under one conclusion. Everything that shows progress on the site is this, in one state or another.

interface DotsProps {
  size?: number
  /** The first premise: stated. */
  stated?: boolean
  /** The second premise: how much is proven, from 0 to 1. */
  proven?: number
  /** The conclusion. */
  thus?: boolean
  /** Let the dots arrive one after another (the logo on load, the conclusion when it lands). */
  pop?: boolean
  /** Drawn on the ultramarine ground, or on paper. */
  on?: 'ground' | 'paper'
  label?: string
  className?: string
}

export function Dots({ size = 40, stated = true, proven = 1, thus = true, pop = false, on = 'ground', label, className }: DotsProps) {
  const premise = on === 'paper' ? '#2231D4' : '#F5F2E7'; const share = Math.max(0, Math.min(1, proven)) * 100
  return (
    <svg className={`dots ${className || ''}`} width={size} height={size * 0.9} viewBox="0 0 40 36" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {stated ? <circle className={pop ? 'pop' : undefined} cx="8" cy="28" r="7" fill={premise} /> : <circle cx="8" cy="28" r="5.75" fill="none" stroke={premise} strokeWidth="2.5" />}
      <circle cx="32" cy="28" r="5.75" fill="none" stroke={premise} strokeWidth="2.5" />
      <circle className="pie" cx="32" cy="28" r="3.5" fill="none" stroke={premise} strokeWidth="7" pathLength={100} strokeDasharray={`${share >= 100 ? 200 : share} 100`} transform="rotate(-90 32 28)" style={pop ? { transitionDelay: '0.25s' } : undefined} />
      {thus
        ? <circle key="on" className="pop" cx="20" cy="8" r="7" fill="#FFE14A" stroke={on === 'paper' ? '#2231D4' : 'none'} strokeWidth={on === 'paper' ? 1.5 : 0} style={pop ? { animationDelay: '0.55s' } : undefined} />
        : <circle key="off" cx="20" cy="8" r="5.75" fill="none" stroke={on === 'paper' ? '#2231D4' : '#FFE14A'} strokeWidth="2.5" strokeDasharray="2.6 2.6" />}
    </svg>
  )
}

/** A ring that fills as a count is reached: one premise, on its own. */
export function Pie({ share, size = 38, on = 'paper' }: { share: number; size?: number; on?: 'ground' | 'paper' }) {
  const c = on === 'paper' ? '#2231D4' : '#F5F2E7'; const pctDone = Math.max(0, Math.min(1, share)) * 100
  return (
    <svg className="dots" width={size} height={size} viewBox="0 0 38 38" aria-hidden="true" style={{ flex: `0 0 ${size}px` }}>
      <circle cx="19" cy="19" r="17" fill="none" stroke={c} strokeWidth="3" />
      <circle className="pie" cx="19" cy="19" r="8.5" fill="none" stroke={c} strokeWidth="17" pathLength={100} strokeDasharray={`${pctDone >= 100 ? 200 : pctDone} 100`} transform="rotate(-90 19 19)" />
    </svg>
  )
}

/** The small pictures of the navigation, drawn from the same dots. */
export function NavIcon({ name, size = 28 }: { name: 'home' | 'launch' | 'coins' | 'proofs' | 'docs' | 'engine' | 'farm'; size?: number }) {
  const p = { width: size, height: size, viewBox: '0 0 28 28', 'aria-hidden': true as const, fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  if (name === 'farm') return <svg {...p}><path d="M14 23v-7C14 9 19 5 25 5c0 7-4 11-11 11ZM14 19C7 19 3 15 3 9c6 0 11 4 11 10ZM6 24h16" /></svg>
  if (name === 'engine') return <svg {...p}><rect x="6" y="6" width="16" height="16" rx="3" /><path d="M10 2v4m8-4v4M10 22v4m8-4v4M2 10h4m-4 8h4m16-8h4m-4 8h4M10 14l3 3 5-6" /></svg>
  if (name === 'home') return <svg {...p}><circle cx="7" cy="20" r="4.2" fill="currentColor" stroke="none" /><circle cx="21" cy="20" r="4.2" fill="currentColor" stroke="none" /><circle cx="14" cy="7.5" r="4.2" fill="currentColor" stroke="none" /></svg>
  if (name === 'launch') return <svg {...p}><circle cx="14" cy="14" r="10" /><path d="M14 9v10M9 14h10" /></svg>
  if (name === 'coins') return <svg {...p}><circle cx="6" cy="7" r="2.6" fill="currentColor" stroke="none" /><path d="M12 7h11" /><circle cx="6" cy="14" r="2.6" fill="currentColor" stroke="none" /><path d="M12 14h11" /><circle cx="6" cy="21" r="2.6" fill="currentColor" stroke="none" /><path d="M12 21h11" /></svg>
  if (name === 'proofs') return <svg {...p}><circle cx="14" cy="14" r="10" /><path d="M9 14.5l3.4 3.4L19.5 10.5" /></svg>
  return <svg {...p}><path d="M7 4h10l5 5v15H7z" /><path d="M11 13h7M11 18h7" /></svg>
}

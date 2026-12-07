// Connecting a wallet. Every wallet that registers itself with the browser (the Wallet Standard) is listed. On a phone outside a wallet's
// own browser there is none to list, so the sheet offers to open this page inside one. In a preview an address can also be typed in,
// since nothing is signed there; on chain it cannot, because only a wallet can sign.
import { useEffect, useRef, useState } from 'react'
import { looksLikeAddress, openInWallet, useMode, useWallet } from '../lib/app'

export function WalletSheet() {
  const { wallet, choices, sheet, closeSheet, connect, setAddress, disconnect } = useWallet(); const { live, mode } = useMode()
  const [error, setError] = useState(''); const [busy, setBusy] = useState(''); const [typed, setTyped] = useState(''); const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!sheet) return
    setError(''); setBusy(''); const before = document.activeElement as HTMLElement | null; box.current?.focus()
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') closeSheet() }
    document.addEventListener('keydown', key); document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', key); document.body.style.overflow = ''; before?.focus?.() }
  }, [sheet, closeSheet])
  if (!sheet) return null
  const go = async (name: string) => { setError(''); setBusy(name); try { await connect(name) } catch (e) { setError(String((e as Error)?.message || e)) } finally { setBusy('') } }
  return (
    <div className="sheet-back" onClick={e => { if (e.target === e.currentTarget) closeSheet() }}>
      <div className="sheet paper stack-lg" role="dialog" aria-modal="true" aria-labelledby="wallet-title" tabIndex={-1} ref={box}>
        <div className="row between"><h2 id="wallet-title" className="h2">Connect a wallet</h2><button type="button" className="btn-text" onClick={closeSheet}>Close</button></div>
        {wallet && <div className="stack"><p>Connected {wallet.signs ? `with ${wallet.via}` : 'by hand'}:</p><p className="mono" style={{ fontSize: '0.9375rem' }}>{wallet.address}</p><div><button type="button" className="btn btn-ghost" onClick={() => { disconnect(); closeSheet() }}>Disconnect</button></div><hr className="rule" /></div>}
        {choices.length > 0 && <div className="stack">{choices.map(c => <button key={c.name} type="button" className="wallet-choice" disabled={busy !== ''} onClick={() => go(c.name)}><span className="row" style={{ gap: 12, flexWrap: 'nowrap' }}>{c.icon.startsWith('data:image/') && <img src={c.icon} alt="" width="28" height="28" style={{ borderRadius: 6 }} />}<span>{c.name}</span></span><span className="small">{busy === c.name ? 'Waiting for the wallet…' : 'Connect'}</span></button>)}</div>}
        {choices.length === 0 && <p>No wallet answered in this browser. On a computer, install a Solana wallet and reload. On a phone, open this page inside your wallet's own browser:</p>}
        {choices.length === 0 && <div className="stack">{openInWallet().map(c => <a key={c.name} className="wallet-choice" href={c.href}><span>Open in {c.name}</span><span className="small" aria-hidden="true">opens the app</span></a>)}</div>}
        {error && <p className="bad" role="alert">{error}</p>}
        {mode === 'devnet' && <p className="hint">This site is on devnet. Set your wallet to devnet too (in Phantom: Settings, Developer Settings, Testnet Mode), or what it shows before you sign will not match.</p>}
        {!live && <>
          <hr className="rule" />
          <form className="stack" onSubmit={e => { e.preventDefault(); if (looksLikeAddress(typed)) setAddress(typed); else setError('That is not a Solana address.') }}>
            <label className="field"><span>Or type an address</span><input value={typed} onChange={e => setTyped(e.target.value)} placeholder="A Solana address" autoComplete="off" autoCapitalize="off" spellCheck={false} inputMode="text" /></label>
            <p className="hint">Enough for a preview: nothing is signed here. An address typed by hand is not proof that it is yours, and THUS shows it as such.</p>
            <div><button type="submit" className="btn btn-ink">Use this address</button></div>
          </form>
        </>}
      </div>
    </div>
  )
}

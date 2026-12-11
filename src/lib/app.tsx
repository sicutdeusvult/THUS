// What every page shares: the server's configuration, and the visitor's wallet.
//
// The wallet is reached through the Wallet Standard, the protocol Phantom, Solflare, Backpack and the other Solana wallets register
// themselves by, in a desktop browser and inside their own apps. A transaction travels as bytes: the server builds it, the wallet signs
// it, the server sends it. So nothing here knows what is inside a transaction, and the site carries no Solana library.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getWallets } from '@wallet-standard/app'
import { api, ApiError } from './api'
import { useAsync } from './hooks'
import type { Config, Sent } from './types'

const ConfigContext = createContext<Config | null>(null)
/** The server's configuration. Pages are only drawn once it is here. */
export function useConfig(): Config { const c = useContext(ConfigContext); if (!c) throw new Error('the configuration is not loaded'); return c }
/** Whether launches here go on chain, and the words for where. */
export function useMode() { const c = useConfig(); const live = c.mode !== 'preview'; return { mode: c.mode, live, chain: c.chain, where: c.mode === 'mainnet' ? 'Solana' : c.mode === 'devnet' ? 'Solana devnet' : 'a preview' } }

export function ConfigProvider({ children, fallback }: { children: ReactNode; fallback: (error: string | null, retry: () => void) => ReactNode }) {
  const { data, error, reload } = useAsync(() => api.config(), [])
  if (!data) return <>{fallback(error, reload)}</>
  return <ConfigContext.Provider value={data}>{children}</ConfigContext.Provider>
}

/* ---------------------------------------------------------------- the wallet */
interface StdAccount { address: string; chains: readonly string[] }
interface StdWallet { name: string; icon: string; chains: readonly string[]; features: Record<string, any>; accounts: readonly StdAccount[] } // eslint-disable-line @typescript-eslint/no-explicit-any
export interface WalletChoice { name: string; icon: string }
/** `signs` is false for an address typed by hand (a preview only): it names a wallet and cannot sign for it. */
export interface Wallet { address: string; via: string; signs: boolean }

const solana = (list: readonly string[]) => list.some(c => c.startsWith('solana:'))
const usable = (w: StdWallet) => solana(w.chains) && typeof w.features['standard:connect']?.connect === 'function' && typeof w.features['solana:signTransaction']?.signTransaction === 'function'
const registry = () => getWallets()
/** The wallets this browser can reach right now. */
const found = (): StdWallet[] => (registry().get() as unknown as StdWallet[]).filter(usable)
/** The links that open this page inside a wallet's own browser, for a phone whose browser has no wallet in it. */
export function openInWallet(): { name: string; href: string }[] {
  const here = encodeURIComponent(window.location.href), ref = encodeURIComponent(window.location.origin)
  return [{ name: 'Phantom', href: `https://phantom.app/ul/browse/${here}?ref=${ref}` }, { name: 'Solflare', href: `https://solflare.com/ul/v1/browse/${here}?ref=${ref}` }]
}
export const looksLikeAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim())

const toBytes = (base64: string) => Uint8Array.from(atob(base64), c => c.charCodeAt(0))
const toBase64 = (bytes: Uint8Array) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s) }
/** What a wallet says when its owner says no, in the many ways wallets say it. */
const declined = (e: unknown) => /reject|denied|declin|cancel|abort|closed/i.test(String((e as Error)?.message || e)) || (e as { code?: number })?.code === 4001

interface WalletApi {
  wallet: Wallet | null; choices: WalletChoice[]; sheet: boolean; openSheet: () => void; closeSheet: () => void
  connect: (name: string) => Promise<void>; setAddress: (address: string) => void; disconnect: () => void
  /** Hand a transaction to the wallet and get it back signed. Both as base64. */
  sign: (transaction: string, expectedOwner?: string) => Promise<string>
}
const WalletContext = createContext<WalletApi | null>(null)
export function useWallet(): WalletApi { const w = useContext(WalletContext); if (!w) throw new Error('the wallet is not set up'); return w }

const KEY = 'thus-wallet'
const remembered = (): { name: string; address: string } | null => { try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return v && typeof v.address === 'string' && typeof v.name === 'string' ? v : null } catch { return null } }
const remember = (v: { name: string; address: string } | null) => { try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY) } catch { /* private mode: it is simply not remembered */ } }

export function WalletProvider({ children }: { children: ReactNode }) {
  const config = useConfig(); const chain = config.mode === 'devnet' ? 'solana:devnet' : 'solana:mainnet'
  const [wallet, setWallet] = useState<Wallet | null>(null); const [sheet, setSheet] = useState(false); const [choices, setChoices] = useState<WalletChoice[]>([])
  const held = useRef<{ std: StdWallet; account: StdAccount; session: symbol; off?: () => void } | null>(null)
  const attempt = useRef(0)
  const release = useCallback(() => {
    ++attempt.current
    const h = held.current
    held.current = null
    h?.off?.()
    return h
  }, [])

  const take = useCallback((std: StdWallet, accounts: readonly StdAccount[]) => {
    const account = accounts.find(a => solana(a.chains)) ?? accounts[0]; if (!account) throw new Error(`${std.name} did not name an account`)
    release()
    // A queued event can arrive even after unsubscribe and a reconnect to the same provider.
    const session = Symbol()
    /* the wallet says when its owner switches account or disconnects from inside it */
    const off = std.features['standard:events']?.on?.('change', (change: { accounts?: readonly StdAccount[] }) => {
      if (held.current?.session !== session || !change.accounts) return
      const next = change.accounts.find(a => solana(a.chains))
      if (!next) { release(); setWallet(null); remember(null); return }
      held.current = { std, account: next, session, off }; setWallet({ address: next.address, via: std.name, signs: true }); remember({ name: std.name, address: next.address })
    })
    held.current = { std, account, session, off }; setWallet({ address: account.address, via: std.name, signs: true }); remember({ name: std.name, address: account.address })
  }, [release])

  useEffect(() => {
    const startingAttempt = attempt.current
    const list = () => setChoices(found().map(w => ({ name: w.name, icon: w.icon })))
    /* come back as the visitor left: a wallet that still trusts this site connects without asking, an address typed by hand is simply there */
    const back = () => {
      const last = remembered(); if (!last || held.current || startingAttempt !== attempt.current) return
      if (last.name === 'by hand') { if (config.mode === 'preview' && looksLikeAddress(last.address)) setWallet({ address: last.address, via: 'by hand', signs: false }); return }
      const std = found().find(w => w.name === last.name); if (!std) return
      std.features['standard:connect'].connect({ silent: true }).then((r: { accounts: readonly StdAccount[] }) => { if (startingAttempt === attempt.current && r.accounts.length && !held.current) take(std, r.accounts) }).catch(() => { /* not trusted any more: the visitor connects again when they want to */ })
    }
    list(); back()
    const offs = [registry().on('register', () => { list(); back() }), registry().on('unregister', list)]
    return () => { release(); for (const off of offs) off() }
  }, [config.mode, take, release])

  const connect = useCallback(async (name: string) => {
    const std = found().find(w => w.name === name); if (!std) throw new Error(`${name} is not in this browser`)
    const id = ++attempt.current
    let r: { accounts: readonly StdAccount[] }
    try { r = await std.features['standard:connect'].connect() } catch (e) { throw new Error(declined(e) ? `You said no in ${name}.` : `${name} did not connect: ${String((e as Error)?.message || e).slice(0, 120)}`) }
    if (id !== attempt.current) return
    take(std, r.accounts.length ? r.accounts : std.accounts); setSheet(false)
  }, [take])
  const setAddress = useCallback((address: string) => { const a = address.trim(); release(); setWallet({ address: a, via: 'by hand', signs: false }); remember({ name: 'by hand', address: a }); setSheet(false) }, [release])
  const disconnect = useCallback(() => { const h = release(); h?.std.features['standard:disconnect']?.disconnect?.().catch(() => { /* gone already */ }); setWallet(null); remember(null) }, [release])
  const sign = useCallback(async (transaction: string, expectedOwner?: string) => {
    const h = held.current; if (!h) throw new Error('Connect a wallet first.')
    if (expectedOwner !== undefined && (h.account.address !== expectedOwner || !h.account.chains.includes(chain)))
      throw new Error('The selected account or network changed.')
    try {
      const [out] = await h.std.features['solana:signTransaction'].signTransaction({ account: h.account, transaction: toBytes(transaction), chain })
      if (expectedOwner !== undefined && (held.current !== h || h.account.address !== expectedOwner || !h.account.chains.includes(chain)))
        throw new Error('The wallet changed during approval.')
      if (!out?.signedTransaction) throw new Error('the wallet returned nothing'); return toBase64(out.signedTransaction as Uint8Array)
    } catch (e) { throw new Error(declined(e) ? 'You said no in the wallet. Nothing was sent.' : `${h.std.name} did not sign: ${String((e as Error)?.message || e).slice(0, 140)}`) }
  }, [chain])
  const value = useMemo(() => ({ wallet, choices, sheet, openSheet: () => setSheet(true), closeSheet: () => setSheet(false), connect, setAddress, disconnect, sign }), [wallet, choices, sheet, connect, setAddress, disconnect, sign])
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>
}

/* ---------------------------------------------------------------- one transaction, from the button to the chain */
export type Stage = 'idle' | 'preparing' | 'signing' | 'sending' | 'done' | 'failed'
export const STAGE_WORDS: Record<Stage, string> = { idle: '', preparing: 'Building the transaction…', signing: 'Waiting for your wallet…', sending: 'Sending, and waiting for the chain…', done: '', failed: '' }
interface Handed { id: string; transaction: string }
/** Runs one prepared transaction through the wallet and the chain, and says where it stands. `run(prepare)` resolves with what the chain
 *  said, or null when it failed (the reason is in `error`). `signature` is set when the answer was lost on the way: the transaction may
 *  have landed all the same, and can be looked up by it. */
export function useSend() {
  const { sign } = useWallet(); const [stage, setStage] = useState<Stage>('idle'); const [error, setError] = useState(''); const [signature, setSignature] = useState(''); const busy = stage === 'preparing' || stage === 'signing' || stage === 'sending'
  const run = useCallback(async (prepare: () => Promise<Handed>): Promise<Sent | null> => {
    setError(''); setSignature(''); setStage('preparing')
    try {
      const handed = await prepare(); setStage('signing'); const signed = await sign(handed.transaction); setStage('sending')
      const sent = await api.submit(handed.id, signed); setStage('done'); return sent
    } catch (e) { if (e instanceof ApiError && e.signature) setSignature(e.signature); setError(String((e as Error)?.message || e)); setStage('failed'); return null }
  }, [sign])
  const reset = useCallback(() => { setStage('idle'); setError(''); setSignature('') }, [])
  return { run, stage, busy, error, signature, reset }
}

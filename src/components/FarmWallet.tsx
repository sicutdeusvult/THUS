import { useEffect, useRef, useState } from 'react'
import { ConfigProvider, useMode, useWallet, WalletProvider } from '../lib/app'
import { readTotals, reward, TERM, type Totals } from '../lib/farm-position.mjs'
import { checkIntent } from '../lib/farm-intent.mjs'
import { WalletSheet } from './WalletSheet'
import { FarmRequests, type FarmPosition, type FarmRequest } from './FarmRequests'

type View = { slot: number; now: number; created: boolean; hasAta: boolean; balance: bigint; nextNonce: bigint
  totals: Totals; position: FarmPosition | null }
type Receipt = { signature: string; status: 'finalized' | 'pending' | 'failed' | 'expired'; slot?: number; lastValidBlockHeight?: number }
type Ticket = { transaction: string; id: string; expiresAt: number; simulated: number; lastValidBlockHeight: number }
class Rejected extends Error {}

async function post<T>(path: string, body: object): Promise<T> {
  const response = await fetch('/api/farm/' + path, {
    method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000),
  })
  if (response.status === 409) throw new Rejected()
  if (!response.ok) throw new Error('Farm unavailable')
  return response.json()
}

function valid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Farm response did not match')
}
function raw(v: unknown) {
  valid(typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) < 1n << 64n)
  return BigInt(v)
}
const seconds = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

function readPosition(data: Record<string, unknown>, owner: string, minimum: number): View {
  const { slot, now, created, hasAta, phase } = data
  valid(data.owner === owner && seconds(slot) && slot >= minimum && phase === 'initialized' &&
    seconds(now) && typeof created === 'boolean' && typeof hasAta === 'boolean')
  const totals = readTotals(data.totals, false)
  const balance = raw(data.balanceRaw), nextNonce = raw(data.nextNonce)
  valid(totals && (hasAta || balance === 0n))
  let position: FarmPosition | null = null
  if (data.position !== null) {
    valid(created && data.position && typeof data.position === 'object')
    const p = data.position as Record<string, unknown>
    const nonce = raw(p.nonce), claimed = raw(p.claimedRaw), principal = raw(p.principalRaw)
    const { opened, requested } = p
    valid(nonce < nextNonce && seconds(opened) && opened <= now && opened < TERM &&
      (requested === null || (seconds(requested) && requested >= opened && requested <= now)) &&
      principal >= 300000000000n && principal <= 500000000000n && principal <= totals.principal &&
      claimed <= reward(principal,opened,now) && claimed <= totals.paid &&
      reward(principal,opened,TERM) - claimed <= totals.reserved)
    position = { nonce, principal, opened, requested, claimed }
  }
  return { slot, now, created, hasAta, balance, nextNonce, totals, position }
}

const signaturePattern = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/
function pendingKey(owner: string) { return 'thus-farm-pending-' + owner }
function previous(owner: string): Receipt | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey(owner)) || 'null')
    if (typeof value?.signature === 'string' && signaturePattern.test(value.signature) && seconds(value.lastValidBlockHeight))
      return { signature:value.signature, status:'pending', lastValidBlockHeight:value.lastValidBlockHeight }
  } catch { /* Storage may be unavailable. */ }
  return null
}

function Account({ owner, minSlot }: { owner: string; minSlot: number }) {
  const { sign } = useWallet()
  const [view, setView] = useState<View | null>(null)
  const [error, setError] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<Receipt | null>(() => previous(owner))
  const active = useRef(false)
  const floor = useRef(minSlot)
  const inFlight = useRef(false)
  const locked = busy || receipt?.status === 'pending'
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useEffect(() => {
    if (locked) return
    let cancelled = false
    let timer: number | undefined
    async function load() {
      try {
        const data = await post<Record<string, unknown>>('position', { owner, minSlot: floor.current })
        if (cancelled || inFlight.current) return
        const next = readPosition(data, owner, floor.current)
        floor.current = next.slot
        setView(next)
        setError(false)
      } catch {
        if (!cancelled && !inFlight.current) { setView(null); setError(true) }
      }
      if (!cancelled) timer = window.setTimeout(load, 30000)
    }
    void load()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [locked, owner, refresh])

  // A delayed response from an earlier visit must never clear a newer request.
  function clearPending(expected: string) {
    if (active.current && previous(owner)?.signature === expected) {
      try { sessionStorage.removeItem(pendingKey(owner)) } catch { /* optional persistence */ }
    }
  }
  function finish(result: Receipt, expected: string) {
    valid(result.signature === expected)
    if (result.status === 'pending') return
    valid((result.status === 'finalized' || result.status === 'failed' || result.status === 'expired') && seconds(result.slot) && result.slot > 0)
    if (!active.current) return
    clearPending(expected)
    floor.current = Math.max(floor.current, result.slot)
    setReceipt(result)
    setView(null)
    setRefresh(n => n+1)
  }
  useEffect(() => {
    if (busy || receipt?.status !== 'pending') return
    let cancelled = false
    let timer: number | undefined
    const { signature, lastValidBlockHeight } = receipt
    async function check() {
      try {
        const res = await post<Receipt>('receipt', { signature, lastValidBlockHeight })
        if (!cancelled) finish(res,signature)
      } catch { /* Uncertain. Never rebuild or send here. */ }
      if (!cancelled) timer = window.setTimeout(check, 8000)
    }
    timer = window.setTimeout(check, 2500)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [busy, receipt])

  async function review(request: FarmRequest) {
    valid(active.current && !locked && !inFlight.current && owner === request.owner && view)
    inFlight.current = true
    setBusy(true)
    setReceipt(null)
    try {
      const ticket = await post<Ticket>('prepare', { ...request, nonce:String(request.nonce), amountRaw:String(request.amountRaw) })
      valid(typeof ticket.id === 'string' && /^[a-f0-9]{48}$/.test(ticket.id) && seconds(ticket.simulated) && ticket.simulated >= view.slot)
      const { lastValidBlockHeight } = ticket
      valid(seconds(lastValidBlockHeight) && lastValidBlockHeight > 0)
      await checkIntent(request,ticket.transaction)
      valid(active.current && seconds(ticket.expiresAt) && ticket.expiresAt > Date.now())
      const signed = await sign(ticket.transaction, owner)
      const signature = await checkIntent(request, ticket.transaction, signed)
      valid(active.current && signaturePattern.test(signature) && ticket.expiresAt > Date.now())
      // Record only the public signature and blockhash expiry before the one allowed submission attempt.
      try { sessionStorage.setItem(pendingKey(owner),JSON.stringify({ signature,lastValidBlockHeight })) } catch { /* optional persistence */ }
      setReceipt({ signature, status:'pending', lastValidBlockHeight })
      try {
        finish(await post<Receipt>('submit', { id:ticket.id, signed }),signature)
      } catch (e) {
        if (e instanceof Rejected) {
          clearPending(signature)
          if (active.current) setReceipt(null)
          throw e
        }
        // A lost response cannot prove rejection. Keep controls locked for receipt lookup.
      }
    } finally {
      inFlight.current = false
      if (active.current) setBusy(false)
    }
  }

  return <div className="stack">
    {receipt && <div className="panel stack" role="status">
      <strong>{receipt.status === 'pending' ? 'Awaiting finality. Do not resubmit.' :
        receipt.status === 'expired' ? 'Blockhash expired without a receipt. Check the refreshed position before starting a new request.' :
        receipt.status === 'finalized' ? 'Transaction finalized' : 'Transaction failed on chain'}</strong>
      <p className="mono">{receipt.signature}</p>
    </div>}
    {view && <>
      <div className="row between">
        <p>Finalized position at slot {view.slot}</p>
        <button type="button" className="btn btn-ghost" disabled={locked} onClick={() => setRefresh(n => n+1)}>Refresh position</button>
      </div>
      {!view.hasAta && <p role="status">Restore your associated THUS token account in your wallet, then refresh this position.
        Farm actions are paused until the account is available.</p>}
      {!view.position && view.now >= TERM ? <p>The reward period has ended. No open position.</p> :
        (view.hasAta || view.position) && <FarmRequests {...view} owner={owner} onReview={review} locked={locked} />}
    </>}
    {error && !locked && <div role="alert">Couldn’t verify this position. <button type="button" className="btn btn-ghost"
      onClick={() => setRefresh(n => n+1)}>Try again</button></div>}
    {!view && !error && !locked && <p>Checking the finalized position…</p>}
  </div>
}

function Participant({ minSlot }: { minSlot: number }) {
  const { wallet, openSheet } = useWallet()
  const { mode, chain } = useMode()
  if (mode !== 'mainnet' || !chain?.ready) return <p>Farm wallet access unavailable.</p>
  return <section className="stack farm-participant">
    <button type="button" className="btn btn-primary" id="farm-connect" onClick={openSheet}>
      {wallet?.signs ? 'Wallet ' + wallet.address.slice(0,6) + '…' + wallet.address.slice(-5) : 'Connect wallet'}
    </button>
    <WalletSheet />
    {wallet?.signs && <Account key={wallet.address} owner={wallet.address} minSlot={minSlot} />}
  </section>
}

export function FarmWallet({ minSlot = 479983682 }: { minSlot?: number }) {
  return <ConfigProvider fallback={() => <p>Checking wallet availability…</p>}>
    <WalletProvider><Participant minSlot={minSlot} /></WalletProvider>
  </ConfigProvider>
}

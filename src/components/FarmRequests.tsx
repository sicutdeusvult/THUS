// Participant controls. All amounts are raw THUS units.
// The host owns the wallet boundary, validation of instructions and refreshed state.
import { useRef, useState } from 'react'
import { DAY, DELAY, depositRaw, previewPosition, reward, thus, type Totals } from '../lib/farm-position.mjs'

export type FarmRequest = {
  action: 'create' | 'deposit' | 'claim' | 'request' | 'exit'
  owner: string
  nonce: bigint
  amountRaw: bigint
}
export type FarmPosition = {
  nonce: bigint
  principal: bigint
  opened: number
  claimed: bigint
  requested: number | null
}
type Props = {
  owner: string
  balance: bigint
  hasAta?: boolean
  totals: Totals
  now: number
  created: boolean
  nextNonce: bigint
  position: FarmPosition | null
  locked?: boolean
  onReview: (request: FarmRequest) => Promise<void>
}

function waitTime(seconds: number) {
  return [Math.floor(seconds / DAY) + 'd', Math.floor(seconds / 3600) % 24 + 'h',
    Math.floor(seconds / 60) % 60 + 'm', seconds % 60 + 's'].join(' ')
}

export function FarmRequests({ owner, now, balance, totals, created, nextNonce, position, onReview, locked = false, hasAta = true }: Props) {
  const [amount, setAmount] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const preview = previewPosition(amount, now, 0, totals)
  const problem = 'error' in preview ? preview.error : preview.principal > balance ? 'Insufficient THUS.' : ''
  const claimable = position ? reward(position.principal, position.opened, now) - position.claimed : 0n
  const wait = position?.requested == null ? null : Math.max(0, position.requested + DELAY - now)

  async function review(action: FarmRequest['action']) {
    if (locked || !hasAta || pending.current || !owner) return
    if (action === 'create' && (created || position)) return
    if (action === 'deposit' && (!created || position || problem)) return
    if (action === 'claim' && claimable <= 0n) return
    if (action === 'request' && (!position || wait !== null)) return
    if (action === 'exit' && wait !== 0) return
    const amountRaw = action === 'deposit' ? depositRaw(amount) : 0n
    if (amountRaw === null) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await onReview({ owner, action, amountRaw, nonce: action === 'create' ? 0n : position?.nonce ?? nextNonce })
    } catch {
      setError('Request declined or unavailable. Check the position before trying again.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <fieldset disabled={locked || !hasAta} className="paper stack farm-controls" aria-labelledby="position-title">
    <h2 id="position-title" className="h3">My position</h2>
    {hasAta && <p>Wallet balance <strong>{thus(balance)}</strong></p>}
    {position ? <>
      <p>Deposited <strong>{thus(position.principal)}</strong></p>
      <p>Unclaimed rewards <strong>{thus(claimable)}</strong></p>
      <button type="button" className="btn btn-ink" id="claim" disabled={busy || claimable <= 0n}
        onClick={() => review('claim')}>Claim rewards</button>
      {wait === null ? <>
        <p>Requesting a withdrawal starts a seven-day wait. Return to withdraw after the wait.</p>
        <button type="button" id="request" className="btn btn-ghost" disabled={busy}
          onClick={() => review('request')}>Request withdrawal</button>
      </> : <>
        <p id="countdown">{wait > 0 ? 'Withdrawal available in ' + waitTime(wait) :
          hasAta ? 'Withdrawal available' : 'The withdrawal waiting period has ended.'}</p>
        <button type="button" id="exit" className="btn btn-ink" disabled={busy || wait > 0}
          onClick={() => review('exit')}>Withdraw principal and rewards</button>
      </>}
    </> : !created ?
      <button type="button" id="create" className="btn btn-ink" disabled={busy}
        onClick={() => review('create')}>Create Farm account</button> :
      <>
        <label className="field"><span>Deposit amount in THUS</span>
          <input id="deposit-amount" disabled={busy} inputMode="decimal" value={amount}
            onChange={event => { setAmount(event.target.value); setError('') }} /></label>
        {problem && <p className="hint">{problem}</p>}
        <button type="button" className="btn btn-ink" id="deposit" disabled={busy || !!problem}
          onClick={() => review('deposit')}>Deposit THUS</button>
      </>}
    {busy && <p role="status">Checking this request…</p>}
    {error && <p role="alert" className="bad">{error}</p>}
  </fieldset>
}

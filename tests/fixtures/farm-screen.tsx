// Standalone browser test entry. The Vite test build replaces the wallet registry.
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { ConfigProvider, WalletProvider, useMode, useWallet } from '../../src/lib/app'
import { FarmRequests, type FarmRequest, type FarmPosition } from '../../src/components/FarmRequests'
import { reward } from '../../src/lib/farm-position.mjs'
import { declineNext, requests } from './farm-standard'

declare const __OWNER__: string
declare const __FIXTURES__: Record<string, string>
function Screen() {
  const { wallet, choices, connect, sign } = useWallet()
  const { mode } = useMode()
  const [now, setNow] = useState(0)
  const [created, setCreated] = useState(false)
  const [balance, setBalance] = useState(500000000000n)
  const [nonce, setNonce] = useState(19n)
  const [position, setPosition] = useState<FarmPosition | null>(null)
  const [last, setLast] = useState('')
  const [calls, setCalls] = useState<string[]>([])
  if (mode !== 'devnet') throw new Error('Fixture configuration mismatch')
  if (!wallet) return <button id="connect" disabled={choices.length !== 1}
    onClick={() => connect('THUS offline test double')}>Connect mock</button>
  async function check({ action, amountRaw, nonce: id, owner }: FarmRequest) {
    const tx = __FIXTURES__[[action,id,amountRaw].join('/')]
    if (owner !== __OWNER__ || !tx) throw new Error('Outside fixture set')
    try {
      if (await sign(tx) !== tx) throw new Error('Unexpected mock response')
    } finally { setCalls(requests()) }
    // Synthetic post-state only, without any server or simulated RPC submission.
    if (action === 'create') setCreated(true)
    if (action === 'deposit') {
      setPosition({ nonce:id, principal:amountRaw, opened:now, claimed:0n, requested:null })
      setBalance(balance - amountRaw)
      setNonce(nonce + 1n)
    }
    if (position) {
      if (action === 'request') setPosition({ ...position, requested:now })
      if (action === 'claim' || action === 'exit') {
        const accrued = reward(position.principal, position.opened, now)
        setBalance(balance + accrued - position.claimed + (action === 'exit' ? position.principal : 0n))
        setPosition(action === 'exit' ? null : { ...position, claimed:accrued })
      }
    }
    setLast(action)
  }
  return <>
    <h1>Offline Farm rehearsal</h1>
    <FarmRequests owner={wallet.address} balance={balance} now={now} position={position}
      created={created} nextNonce={nonce} onReview={check}
      totals={{ principal:0n, free:60000000000000n, reserved:0n, paid:0n, recovered:0n }} />
    <button id="day" onClick={() => setNow(now+86400)}>Advance one day</button>
    <button id="almost" onClick={() => setNow(now+604799)}>Advance just under a week</button>
    <button id="second" onClick={() => setNow(now+1)}>Advance one second</button>
    <button id="decline" onClick={declineNext}>Decline next</button>
    <span id="last">{last}</span><span hidden id="calls">{JSON.stringify(calls)}</span>
  </>
}
createRoot(document.getElementById('root')!).render(
  <ConfigProvider fallback={() => <p>Waiting for mock config</p>}><WalletProvider><Screen /></WalletProvider></ConfigProvider>,
)

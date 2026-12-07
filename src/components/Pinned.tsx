// A certificate pinned by its hash: the SHA-256 the coin's metadata file carries, set next to the SHA-256 of the certificate on the
// page, worked out in the visitor's own browser.
import { useEffect, useState } from 'react'
import type { Coin } from '../lib/types'
import { Facts } from './Bits'

/** The SHA-256 of a text, in this browser: null where the browser cannot (a page that is not served over https). */
async function sha256Hex(text: string): Promise<string | null> {
  try { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('') } catch { return null }
}
/** An address that opens in a browser: an ipfs:// address goes through a public gateway. */
const opens = (uri: string) => (uri.startsWith('ipfs://') ? `https://ipfs.io/ipfs/${uri.slice(7)}` : uri)

export function Pinned({ coin }: { coin: Coin }) {
  const pin = coin.chain?.certificate
  const [mine, setMine] = useState<string | null | undefined>(undefined)
  useEffect(() => { let on = true; setMine(undefined); sha256Hex(coin.certificate).then(h => { if (on) setMine(h) }); return () => { on = false } }, [coin.certificate])
  if (!coin.chain) return null
  if (!pin) return <p className="muted small" style={{ maxWidth: '78ch' }}>This coin was launched before THUS wrote a certificate's SHA-256 into the coin's metadata (version 0.4). Its certificate is written from the numbers of its pool, and this page sets those numbers next to the chain.</p>
  const same = mine === pin.sha256
  return (
    <div className="panel stack" aria-label="The certificate, pinned by its hash">
      <h3 className="h3">Pinned at launch</h3>
      <p className="muted">The SHA-256 of this certificate went into the coin's metadata file when the coin was launched. The record on chain names that file by its content and can never be changed, so no other certificate can be handed out for this coin.</p>
      <Facts rows={[
        ["In the coin's metadata", <span key="p" className="mono">{pin.sha256}</span>],
        ['Of the certificate on this page', <span key="m" className="mono">{mine === undefined ? 'working it out' : mine === null ? 'this browser cannot work it out here' : mine}</span>],
        coin.chain.uri ? ['The metadata file', <a key="u" href={opens(coin.chain.uri)} target="_blank" rel="noreferrer">open it</a>] : null,
        pin.uri ? ['A copy kept by that number', <a key="c" href={opens(pin.uri)} target="_blank" rel="noreferrer">open it</a>] : null,
      ]} />
      {mine === undefined || mine === null
        ? null
        : same
          ? <p role="status"><strong>The same.</strong> Your browser worked the second number out from the text below: this is the certificate that was pinned.</p>
          : <p className="bad" role="alert"><strong>Not the same.</strong> {pin.held ? 'The text below is not what this site says it keeps.' : "The text below was written again from the coin's numbers, and it is not the text whose SHA-256 the metadata carries."} Go by the number in the metadata file.</p>}
    </div>
  )
}

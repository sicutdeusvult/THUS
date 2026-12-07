// A coin on chain: its pool right now, a trade, who is paid and what waits for them, its graduation, and its pool set next to Lean's plan.
// Every amount comes from the server as whole lamports or raw units and is shown without rounding up; every transaction is built by the
// server, signed in the visitor's wallet and sent by the server (lib/app.tsx useSend).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, type TradeBody } from '../lib/api'
import { STAGE_WORDS, useMode, useSend, useWallet } from '../lib/app'
import { coinsOf, parseUnits, pct, pctShort, solOf, span } from '../lib/format'
import { useAsync, useDebounced, usePolled } from '../lib/hooks'
import type { Coin, CoinState, Quote, WalletView } from '../lib/types'
import { Address, Facts, Tag } from './Bits'

/** An explorer's address for a value: the value goes into the path, in front of the cluster the server names (devnet has one). */
const explorerUrl = (base: string, value: string) => { const [path, query = ''] = base.split('?'); return `${path}${value}${query ? `?${query}` : ''}` }
/** A link to an explorer, for an address or a transaction. */
export function Explorer({ kind, value, children }: { kind: 'tx' | 'account' | 'token'; value: string; children: ReactNode }) {
  const { chain } = useMode(); if (!chain) return <>{children}</>
  return <a href={explorerUrl(chain.explorer[kind], value)} target="_blank" rel="noreferrer">{children}</a>
}

/** How far a curve is: a bar, and the two numbers under it. */
export function Meter({ share, label }: { share: number; label: string }) {
  const p = Math.max(0, Math.min(1, share))
  return <div className="meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p * 100)} aria-label={label}><i style={{ width: `${p * 100}%` }} /></div>
}

/** Where a transaction stands, and what went wrong when it did. */
export function SendLine({ send, done }: { send: ReturnType<typeof useSend>; done?: ReactNode }) {
  const { chain } = useMode()
  if (send.busy) return <p className="hint" role="status">{STAGE_WORDS[send.stage]}</p>
  if (send.stage === 'failed') return <p className="bad" role="alert">{send.error}{send.signature && chain && <> <a href={explorerUrl(chain.explorer.tx, send.signature)} target="_blank" rel="noreferrer">Look it up</a></>}</p>
  if (send.stage === 'done' && done) return <p role="status"><strong>{done}</strong></p>
  return null
}

/** The fee a coin pays right now, in a sentence. */
export function feeWords(s: CoinState, tax: number) {
  const f = s.fee
  if (s.phase === 'graduated') return `Every trade pays the tax, ${pct(tax)}.`
  if (f.settled) return `Every trade pays the tax, ${pctShort(f.numerator)}.`
  if (f.unit === 'blocks') return `This block is the creation block: a swap in it pays ${pctShort(f.numerator)}. The next block pays the tax.`
  return `A trade pays ${pctShort(f.numerator)} right now. It falls every minute and reaches the tax in ${span(f.endsIn)}.`
}

/** The pool right now. */
export function Live({ coin, state, stale }: { coin: Coin; state: CoinState; stale: boolean }) {
  const s = state; const raised = solOf(s.reserve, 3), goal = solOf(s.threshold, 3)
  const title = s.phase === 'graduated' ? 'Graduated.' : s.phase === 'complete' ? 'The curve is complete.' : s.fee.settled ? 'On its curve.' : `Paying ${pctShort(s.fee.numerator)} right now.`
  return (
    <section className="panel stack-lg" aria-labelledby="live-title">
      <div className="row between"><h2 id="live-title" className="h2">{title}</h2>{stale && <Tag>not refreshed</Tag>}</div>
      {s.phase !== 'graduated' && <div className="stack"><Meter share={s.progress} label="How much of the curve is sold" /><p className="muted">{raised} of {goal} SOL raised. At {goal} SOL the coin graduates into a pool whose liquidity is locked for good.</p></div>}
      <Facts rows={[
        ['The whole supply is worth', `${solOf(s.marketCap, 2)} SOL`],
        ['One coin costs', `${s.price.toFixed(12).replace(/0+$/, '').replace(/\.$/, '')} SOL`],
        s.phase === 'complete' ? null : ['A trade pays', s.phase === 'graduated' ? pct(coin.launch.tax) : pctShort(s.fee.numerator)], /* a complete curve trades nothing until it has graduated */
        !s.fee.settled && s.phase === 'curve' ? [s.fee.unit === 'blocks' ? 'It pays the tax from' : 'It reaches the tax in', s.fee.unit === 'blocks' ? 'the next block' : span(s.fee.endsIn)] : null,
        ['Fees collected for the creator and the platform', `${solOf(s.fees.trading)} SOL`],
        s.phase === 'graduated' ? ['It trades on', <Explorer key="p" kind="account" value={s.pool}>its DAMM v2 pool</Explorer>] : null,
      ]} />
    </section>
  )
}

const SLIPPAGE = [100, 300, 500]

/** Buy or sell. The quote follows what is typed; the button builds the trade, the wallet signs it, the server sends it. */
export function TradePanel({ coin, state, view, changed }: { coin: Coin; state: CoinState; view: WalletView | null; changed: () => void }) {
  const { wallet, openSheet } = useWallet(); const send = useSend(); const { chain } = useMode()
  const [side, setSide] = useState<'buy' | 'sell'>('buy'); const [text, setText] = useState(''); const [slippage, setSlippage] = useState(300); const [last, setLast] = useState<{ words: string; signature: string } | null>(null)
  const amount = parseUnits(text, side === 'buy' ? 9 : 6); const wanted = useDebounced(amount, 350)
  const body: TradeBody | null = wanted ? { coin: coin.id, side, amount: wanted, slippageBps: slippage } : null; const key = body ? JSON.stringify(body) : ''
  /* asked again when the pool's fee moves, so the quote on the page is never for a fee that has passed */
  const quote = useAsync<Quote | null>(() => (body ? api.quote(body) : Promise.resolve(null)), [key, state.fee.numerator, state.phase])
  useEffect(() => { setText(''); setLast(null); send.reset() }, [side]) // eslint-disable-line react-hooks/exhaustive-deps
  const q = quote.data && amount === wanted ? quote.data : null; const closed = state.phase === 'complete'
  const quick = side === 'buy' ? ['0.1', '0.5', '1'] : ['25%', '50%', '100%']
  const pick = (v: string) => { if (side === 'buy') return setText(v); const held = BigInt(view?.tokens || '0'); const part = held * BigInt(parseInt(v, 10)) / 100n; setText(part > 0n ? (Number(part) / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '') : '') }
  const go = async () => {
    if (!wallet?.signs || !amount) return; setLast(null)
    const sent = await send.run(async () => { const p = await api.prepareTrade({ coin: coin.id, side, amount, slippageBps: slippage, owner: wallet.address }); return { id: p.txId, transaction: p.transaction } })
    if (sent) { setLast({ words: side === 'buy' ? `Bought ${coin.ticker}.` : `Sold ${coin.ticker}.`, signature: sent.signature }); setText(''); changed() }
  }
  const high = q && q.phase === 'curve' && q.settled === false
  return (
    <section className="paper stack-lg" aria-labelledby="trade-title">
      <h2 id="trade-title" className="h2">Trade</h2>
      {closed ? <p>The curve is complete, so nothing trades until the coin has graduated. Trading then goes on in its pool.</p> : <>
        <div className="chips" role="radiogroup" aria-label="Buy or sell">{(['buy', 'sell'] as const).map(v => <label className="chip" key={v}><input type="radio" name="side" checked={side === v} onChange={() => setSide(v)} />{v === 'buy' ? 'Buy' : 'Sell'}</label>)}</div>
        <label className="field"><span>{side === 'buy' ? 'SOL to spend' : `${coin.ticker} to sell`}</span>
          <input value={text} onChange={e => setText(e.target.value.replace(/[^\d.,]/g, '').slice(0, 24))} inputMode="decimal" placeholder={side === 'buy' ? '0.5' : '1,000,000'} autoComplete="off" aria-invalid={text !== '' && !amount} />
          {text !== '' && !amount && <span className="bad">{side === 'buy' ? 'An amount of SOL, like 0.5.' : `An amount of ${coin.ticker}, like 1000.`}</span>}</label>
        <div className="chips" aria-label="Quick amounts">{quick.map(v => <button type="button" className="chip chip-button" key={v} onClick={() => pick(v)} disabled={side === 'sell' && !(BigInt(view?.tokens || '0') > 0n)}>{side === 'buy' ? `${v} SOL` : v}</button>)}</div>
        {view && <p className="hint">Your wallet holds {solOf(view.lamports)} SOL and {coinsOf(view.tokens)} {coin.ticker}.</p>}
        {quote.error && amount && <p className="bad" role="alert">{quote.error}</p>}
        {q && (
          <Facts rows={[
            [side === 'buy' ? 'You get about' : 'You get about', side === 'buy' ? `${coinsOf(q.out)} ${coin.ticker}` : `${solOf(q.out, 6)} SOL`],
            ['At the least', side === 'buy' ? `${coinsOf(q.minOut)} ${coin.ticker}` : `${solOf(q.minOut, 6)} SOL`],
            [`The fee (${pctShort(q.numerator)})`, `${solOf(q.fee.total, 6)} SOL`],
            q.cashback !== '0' ? ['Of it, back to you', `${solOf(q.cashback, 9)} SOL`] : null,
            q.partial ? ['Only this much is taken', `${solOf(q.used, 6)} SOL`] : null,
          ]} />
        )}
        {high && q && <p role="note"><strong>{state.fee.unit === 'blocks' ? `This is the creation block: this trade pays ${pctShort(q.numerator)}.` : `The Shield is on: this trade pays ${pctShort(q.numerator)}.`}</strong> {state.fee.unit === 'blocks' ? 'One block later it pays the tax.' : `The fee falls every minute and reaches the tax in ${span(state.fee.endsIn)}.`}</p>}
        {q?.partial && <p role="note">This buy completes the curve. Only what the curve still sells is taken, the rest stays in your wallet, and the coin graduates.</p>}
        <div className="stack">
          {!wallet?.signs ? <div><button type="button" className="btn btn-ink btn-lg" onClick={openSheet}>Connect a wallet to trade</button></div>
            : <div><button type="button" className="btn btn-ink btn-lg" disabled={!q || send.busy} onClick={go}>{send.busy ? STAGE_WORDS[send.stage] : side === 'buy' ? `Buy ${coin.ticker}` : `Sell ${coin.ticker}`}</button></div>}
          <SendLine send={send} />
          {last && chain && <p role="status"><strong>{last.words}</strong> <a href={explorerUrl(chain.explorer.tx, last.signature)} target="_blank" rel="noreferrer">See the transaction</a></p>}
        </div>
        <details className="fold"><summary>Slippage: {pct(slippage)}</summary>
          <fieldset className="stack"><legend className="sr-only">Slippage</legend><div className="chips">{SLIPPAGE.map(v => <label className="chip" key={v}><input type="radio" name="slippage" checked={slippage === v} onChange={() => setSlippage(v)} />{pct(v)}</label>)}</div>
            <p className="hint">If the price moves further than this before your trade lands, the pool refuses it and nothing moves.</p></fieldset>
        </details>
      </>}
    </section>
  )
}

/** Who is paid by the pool, what waits for them, and the button that claims it for the wallet it waits for. */
export function Payees({ coin, state, view, changed }: { coin: Coin; state: CoinState; view: WalletView | null; changed: () => void }) {
  const { wallet } = useWallet(); const send = useSend(); const { chain } = useMode(); const [claimed, setClaimed] = useState<{ amount: string; signature: string; more: number } | null>(null)
  const side = coin.plan.creatorFeePct; const mine = view?.role ? view.claimable : null; const waiting = mine ? BigInt(mine.total) : 0n
  /* the fee wallet may have launched the coin itself: then both sides are its own, and each is claimed with its own transaction */
  const sides = view?.sides ?? []; const both = sides.length > 1; const next = view?.next ?? null; const claims = view?.claims ?? 0
  const claim = async () => {
    if (!wallet?.signs) return; setClaimed(null); let amount = '0', more = 0
    const sent = await send.run(async () => { const p = await api.prepareClaim(coin.id, wallet.address); amount = p.amount; more = p.more; return { id: p.txId, transaction: p.transaction } })
    if (sent) { setClaimed({ amount, signature: sent.signature, more }); changed() }
  }
  return (
    <section className="paper stack" aria-labelledby="who-title">
      <h2 id="who-title" className="h2">Who is paid</h2>
      <p className="muted">The pool itself divides every fee. Nobody moves the money for anybody: each side claims its own from the pool, with its own wallet.</p>
      <ul className="rules">
        <li className="payee"><span className="dot" aria-hidden="true" /><div className="rule-words">Meteora, whose program runs the pool</div><div className="rule-words nowrap">a fifth</div><div className="rule-meta payee-who">of every fee, taken first. The creator and the platform share the rest.</div></li>
        <li className="payee"><span className="dot" data-on="true" aria-hidden="true" /><div className="rule-words">The creator: {side}% of the rest</div><div className="rule-words nowrap">{solOf(state.fees.creator)} SOL waits</div><div className="rule-meta payee-who"><Address value={coin.creator} /></div></li>
        <li className="payee"><span className="dot" data-on="true" aria-hidden="true" /><div className="rule-words">The platform: {100 - side}% of the rest</div><div className="rule-words nowrap">{solOf(state.fees.platform)} SOL waits</div><div className="rule-meta payee-who"><Address value={coin.chain?.feeWallet || ''} /></div></li>
      </ul>
      {state.phase === 'graduated' && <p className="hint">Since graduation, fees also gather in the locked liquidity: {side}% of it is the creator's and {100 - side}% the platform's, and neither can ever take the liquidity itself out.</p>}
      {view?.role && (
        <div className="stack">
          <p><strong>{both ? "You launched this coin with the platform's fee wallet, so both sides are yours." : view.role === 'creator' ? 'You launched this coin.' : "This is the platform's fee wallet."}</strong> {waiting > 0n ? `${solOf(mine!.total, 6)} SOL waits for you${claims > 1 ? `, in ${claims} claims: each is its own transaction` : ''}.` : 'Nothing waits for you right now.'}</p>
          {waiting > 0n && next && <div><button type="button" className="btn btn-ink" disabled={send.busy} onClick={claim}>{send.busy ? STAGE_WORDS[send.stage] : `Claim ${both ? (next.as === 'creator' ? "the creator's " : "the platform's ") : ''}${solOf(next.amount, 6)} SOL`}</button></div>}
          <SendLine send={send} />
          {claimed && chain && <p role="status"><strong>Claimed {solOf(claimed.amount, 6)} SOL.</strong> <a href={explorerUrl(chain.explorer.tx, claimed.signature)} target="_blank" rel="noreferrer">See the transaction</a>{claimed.more > 0 ? ' More waits: claim again.' : ''}</p>}
        </div>
      )}
    </section>
  )
}

/** A complete curve waits to graduate. On mainnet Meteora's keeper does it for a curve that raised 10 SOL or more; anyone may, anywhere. */
export function Graduate({ coin, changed }: { coin: Coin; changed: () => void }) {
  const { wallet, openSheet } = useWallet(); const send = useSend(); const [note, setNote] = useState('')
  const go = async () => {
    if (!wallet?.signs) return; setNote(''); let step = ''; let done = false
    const sent = await send.run(async () => { const p = await api.prepareGraduate(coin.id, wallet.address); if (p.done) { done = true; throw new Error('It has graduated already.') } step = p.step; return { id: p.txId, transaction: p.transaction } })
    if (done) { send.reset(); setNote('It has graduated already.'); changed(); return }
    if (sent) { setNote(step === 'record' ? 'The first step is done. Press again for the second.' : 'Graduated.'); changed() }
  }
  /* Meteora runs its keeper on mainnet only, and only for a curve that raised 10 SOL or more (docs.meteora.ag, DBC, migration). */
  const on = coin.chain; const big = on ? BigInt(on.threshold) >= 10_000_000_000n : false
  const keeper = on?.cluster !== 'mainnet' ? "Meteora's keeper does not run on devnet, so someone has to do this by hand." : big ? "Meteora runs a keeper that does this for a curve like this one. If it has not come yet, there is no need to wait for it." : "Meteora's keeper only does this for a curve that raised 10 SOL or more, and this one raised less, so someone has to do it by hand."
  return (
    <section className="panel stack" aria-labelledby="grad-title">
      <h2 id="grad-title" className="h2">Ready to graduate.</h2>
      <p className="lead">The curve has raised what it set out to. Its SOL and the rest of the coins now move into a DAMM v2 pool, less the platform's part of the raise where this site states one and the 0.2% Meteora's program keeps, and all of the pool's liquidity is locked for good. {keeper} Anyone can: it costs about 0.03 SOL for the accounts the pool needs, and gives the one who does it nothing.</p>
      <div className="row">{wallet?.signs ? <button type="button" className="btn btn-primary" disabled={send.busy} onClick={go}>{send.busy ? STAGE_WORDS[send.stage] : 'Graduate it now'}</button> : <button type="button" className="btn btn-primary" onClick={openSheet}>Connect a wallet to graduate it</button>}</div>
      <SendLine send={send} />{note && <p role="status"><strong>{note}</strong></p>}
    </section>
  )
}

/** The pool's config and the coin's mint as the chain holds them, set next to what Lean's plan says they must be. */
export function OnChainTable({ coin }: { coin: Coin }) {
  const [open, setOpen] = useState(false); const live = usePolled(() => (open ? api.onchain(coin.id) : Promise.resolve(null)), [coin.id, open], 60_000)
  const rows = live.data?.rows ?? coin.chain?.rows ?? []; const bad = useMemo(() => rows.filter(r => !r.ok), [rows]); const verified = live.data ? live.data.verified : Boolean(coin.chain?.verified)
  return (
    <section className="paper stack" aria-labelledby="onchain-title">
      <h2 id="onchain-title" className="h2">The pool, next to Lean's plan</h2>
      <p className="muted">After the launch landed, THUS read the pool's config and the coin's mint back from the chain and set them next to the plan the kernel printed. {verified ? `All ${rows.length} rows agree.` : `${bad.length} of ${rows.length} rows do not agree, so this coin is not called proven here.`} What Lean proves is the rule and these numbers. The program that runs them is Meteora's, and is not proven here. <Link to="/docs/chain">What that means</Link></p>
      {bad.length > 0 && <ul className="rules">{bad.map(r => <li key={r.id}><span className="dot" aria-hidden="true" /><div style={{ minWidth: 0, flex: 1 }}><div className="rule-words">{r.words}</div><div className="rule-meta"><span>the plan says <span className="mono">{r.want}</span></span><span>the chain holds <span className="mono">{r.got}</span></span></div></div></li>)}</ul>}
      <details className="fold" onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}><summary>Read the {rows.length} rows</summary>
        {live.error && <p className="bad" role="alert">The chain could not be read again just now, so these are the rows read at launch. {live.error}</p>}
        <ul className="rules">{rows.map(r => <li key={r.id}><span className="dot" data-on={r.ok} aria-hidden="true" /><div style={{ minWidth: 0, flex: 1 }}><div className="rule-words">{r.words}</div><div className="rule-meta"><span className="mono">{r.got}</span><span className={r.ok ? 'sr-only' : undefined}>{r.ok ? 'as the plan says' : `the plan says ${r.want}`}</span></div></div></li>)}</ul>
        {live.data && <p className="hint">Read from the chain again just now.</p>}
      </details>
      <Facts rows={[
        ['The coin (its mint)', <Explorer key="m" kind="token" value={coin.chain!.mint}><span className="mono">{coin.chain!.mint}</span></Explorer>],
        ['Its pool on the curve', <Explorer key="p" kind="account" value={coin.chain!.pool}><span className="mono">{coin.chain!.pool}</span></Explorer>],
        ["The pool's config", <Explorer key="c" kind="account" value={coin.chain!.config}><span className="mono">{coin.chain!.config}</span></Explorer>],
        ['The launch', coin.chain!.signature ? <Explorer key="t" kind="tx" value={coin.chain!.signature}><span className="mono">{coin.chain!.signature.slice(0, 20)}…</span></Explorer> : 'its transaction was not found again when the list was read back from the chain'],
        [coin.chain!.slotClock ? 'The creation block' : "Created at, by the cluster's clock", coin.chain!.slotClock ? coin.chain!.activationPoint.toLocaleString('en-US') : `${new Date(coin.chain!.activationPoint * 1000).toISOString().replace('T', ' ').slice(0, 19)} UTC`],
      ]} />
    </section>
  )
}

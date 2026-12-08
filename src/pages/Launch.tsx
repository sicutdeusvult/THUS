// A new launch, in the order of the argument: it is stated, it is proven, thus it launches.
//
// While the form is typed, the page works the launch out with the mirror of the Lean definitions, so the definition and the numbers follow
// every keystroke. "Check with Lean" sends the launch to the server, where the kernel program compiled from the Lean files checks it; only
// a launch the server has checked, unchanged since, can be launched.
//
// In a preview the launch is then listed. On chain it becomes a coin: the server builds one transaction from the plan the kernel printed,
// the creator's wallet signs it, the server sends it, and the pool is read back from the chain and set next to the plan.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, ApiError, type LaunchBody } from '../lib/api'
import { looksLikeAddress, useConfig, useMode, useWallet } from '../lib/app'
import { coins as wholeCoins, leanLabel, pct, pctOfNumerator, sol, solOf } from '../lib/format'
import { calm, useAsync } from '../lib/hooks'
import * as M from '../lib/mirror.mjs'
import type { Check, ConditionId, PreparedLaunch } from '../lib/types'
import { Facts } from '../components/Bits'
import { Dots, Pie } from '../components/Dots'
import { FeeChart } from '../components/FeeChart'
import { LeanCode } from '../components/LeanCode'
import { PromiseDots, PromiseList, promisesFor } from '../components/Promises'

interface Row { wallet: string; weight: string }

const CONDITION_WORDS: Record<ConditionId, string> = {
  tax: 'The tax is on the menu', shield: 'The Shield is on the menu', guard: 'The Guard is on the menu', wallets: 'Between one and eight wallets share the fee',
  weights: 'The weights add up to something', everyone: 'Every wallet on the list gets a share of at least 0.01%', sides: 'The creator side is at most the whole claim',
  curve: 'The coin graduates above where it opens', raise: "The platform's part of the raise is at most half",
}
type Step = '' | 'building' | 'signing' | 'sending' | 'listing'
const STEP_WORDS: Record<Step, string> = { '': '', building: 'Building the launch from the plan…', signing: 'Waiting for your wallet…', sending: 'Sending, and waiting for the chain…', listing: 'It landed. Reading the pool back…' }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export function Launch() {
  const config = useConfig(); const { menu } = config; const { live, chain, mode } = useMode(); const { wallet, openSheet, sign } = useWallet(); const navigate = useNavigate()
  const [name, setName] = useState(''); const [ticker, setTicker] = useState(''); const [description, setDescription] = useState('')
  const [tax, setTax] = useState(100); const [shield, setShield] = useState(0); const [guardPick, setGuard] = useState(0)
  const [rows, setRows] = useState<Row[]>([{ wallet: '', weight: '100' }])
  const [picture, setPicture] = useState<{ id: string; url: string } | null>(null); const [uploading, setUploading] = useState(false); const [pictureError, setPictureError] = useState(''); const fileInput = useRef<HTMLInputElement>(null)
  const [website, setWebsite] = useState(''); const [x, setX] = useState(''); const [telegram, setTelegram] = useState('')
  const [checked, setChecked] = useState<{ key: string; result: Check } | null>(null); const [checking, setChecking] = useState(false); const [filled, setFilled] = useState(0)
  const [step, setStep] = useState<Step>(''); const [launching, setLaunching] = useState(false); const [error, setError] = useState(''); const [asked, setAsked] = useState<PreparedLaunch | null>(null)
  const proofs = useAsync(() => api.proofs(), [])
  const byLean = config.kernel.backend === 'lean' /* whether Lean's own program answers on this server, or its mirror */
  const guard = live ? 0 : guardPick /* on chain a coin has no Guard yet */
  const creatorSide = chain ? chain.creatorSideBps : config.creatorSideBps

  /* in a preview the first wallet on the list is the creator's own, once they have one */
  useEffect(() => { if (wallet && !live) setRows(rs => (rs[0].wallet ? rs : [{ ...rs[0], wallet: wallet.address }, ...rs.slice(1)])) }, [wallet, live])

  const weights = live ? [1] : rows.map(r => (/^\d{1,9}$/.test(r.weight.trim()) ? Number(r.weight.trim()) : 0))
  const linkOk = (v: string) => v.trim() === '' || (/^https:\/\/[^\s"'<>\\]+$/.test(v.trim()) && v.trim().length <= 200)
  const links = { website: website.trim(), x: x.trim(), telegram: telegram.trim() }
  const body: LaunchBody = useMemo(() => ({ name: name.trim().replace(/\s+/g, ' '), ticker: ticker.trim().toUpperCase(), tax, shield, guard, shares: live ? [{ wallet: '', weight: 1 }] : rows.map((r, i) => ({ wallet: r.wallet.trim(), weight: weights[i] })), description: description.trim(), creator: wallet?.address || '', ...(live ? { image: picture?.id || '', links } : {}) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [name, ticker, tax, shield, guard, JSON.stringify(rows), description, wallet?.address, live, picture?.id, website, x, telegram])
  /* what Lean checks: the launch itself. The picture, the words and the wallet are not part of the definition. */
  const key = JSON.stringify({ name: body.name, ticker: body.ticker, tax, shield, guard, weights })
  const spec = { name: body.name, ticker: body.ticker, tax, shield, guard, shares: weights, creatorSide, ...(chain ? { openCap: chain.openCap, gradCap: chain.gradCap, raiseFee: chain.raiseFee, chain: true } : {}), amount: 1_000_000_000 }
  const mirror = useMemo(() => M.check(spec, menu),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, menu, creatorSide, chain?.openCap, chain?.gradCap, chain?.raiseFee])

  const walletProblems = live ? [] : rows.map(r => (r.wallet.trim() && !looksLikeAddress(r.wallet) ? 'This is not a Solana address' : ''))
  const named = live ? [] : rows.map(r => r.wallet.trim()).filter(Boolean); const twice = new Set(named).size !== named.length
  const touched = name !== '' || ticker !== ''
  const stated = mirror.ok && walletProblems.every(p => !p) && !twice
  const fresh = checked && checked.key === key ? checked.result : null
  const proven = Boolean(fresh?.ok)
  const shown = fresh?.ok ? fresh : mirror.ok ? mirror : null /* the numbers on the page: the server's once it has answered, the mirror's while typing */
  const promises = [...promisesFor(proofs.data?.promises ?? [], { shield, guard }, live), ...(live ? proofs.data?.chainPromises ?? [] : [])]
  const shares = M.normalized(weights.some(w => w > 0) ? weights : [1])
  const definition = M.certificate({ name: body.name || '…', ticker: body.ticker || '…', tax, shield, guard, shares: weights, creatorSide, openCap: chain?.openCap ?? menu.openCapDefault, gradCap: chain?.gradCap ?? menu.gradCapDefault, raiseFee: chain?.raiseFee ?? 0 }).split('\n\n')[1].split('\n').slice(1).join('\n') /* the definition alone, without the line of words above it */

  /* a check that passed fills the promises in, one after another */
  useEffect(() => {
    if (!proven) { setFilled(0); return }
    if (calm()) { setFilled(promises.length); return }
    setFilled(0); let n = 0; const t = setInterval(() => { n += 1; setFilled(n); if (n >= promises.length) clearInterval(t) }, 90)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proven, checked?.key, promises.length])

  const runCheck = async () => {
    setError(''); setChecking(true)
    try { const result = await api.check(body); setChecked({ key, result }) } catch (e) { setError(String((e as Error).message || e)) } finally { setChecking(false) }
  }
  const choosePicture = async (file: File | undefined) => {
    if (!file) return; setPictureError(''); setPicture(null)
    if (file.size > 4_500_000) { setPictureError('The picture is larger than 4.5 MB.'); return }
    setUploading(true)
    try { setPicture(await api.upload(file)) } catch (e) { setPictureError(String((e as Error).message || e)) } finally { setUploading(false); if (fileInput.current) fileInput.current.value = '' }
  }
  const runPreview = async () => {
    setError(''); setLaunching(true)
    try { const coin = await api.launch(body); navigate(`/coin/${coin.id}`) }
    catch (e) { if (e instanceof ApiError && e.check) setChecked({ key, result: e.check }); setError(String((e as Error).message || e)) } finally { setLaunching(false) }
  }
  /** Wait for a launch that landed to be listed: the server reads its pool back as soon as the chain shows it. */
  const waitListed = async (launchId: string) => {
    for (let i = 0; i < 40; i++) { const s = await api.launchStatus(launchId).catch(() => null); if (s?.status === 'listed' && s.coin) return s.coin; if (s?.status === 'unknown' || s?.status === 'waiting') return null; await sleep(3000) }
    return null
  }
  const runLaunch = async () => {
    setError(''); setAsked(null); setLaunching(true); let prepared: PreparedLaunch | null = null
    try {
      setStep('building'); prepared = await api.prepareLaunch(body); setAsked(prepared)
      setStep('signing'); const signed = await sign(prepared.transaction)
      setStep('sending'); const sent = await api.submit(prepared.launchId, signed)
      let coin = sent.coin ?? null; if (!coin) { setStep('listing'); coin = await waitListed(prepared.launchId) }
      if (coin) navigate(`/coin/${coin.id}`); else setError('The launch landed on chain, and this server has not listed it yet. It will appear on the front page by itself: do not launch it again.')
    } catch (e) {
      if (e instanceof ApiError && e.check) setChecked({ key, result: e.check })
      if (e instanceof ApiError && e.signature && prepared) { setStep('listing'); const coin = await waitListed(prepared.launchId); if (coin) { navigate(`/coin/${coin.id}`); return } setError('The chain did not say in time what became of the launch. It may still land: look under Launches in a minute before trying again.') }
      else setError(String((e as Error).message || e))
    } finally { setLaunching(false); setStep('') }
  }
  const setRow = (i: number, patch: Partial<Row>) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const share = proven ? Math.min(1, filled / Math.max(1, promises.length)) : 0
  const linksOk = linkOk(website) && linkOk(x) && linkOk(telegram)
  const ready = proven && filled >= promises.length && (!live || (Boolean(picture) && linksOk && Boolean(wallet?.signs) && chain!.ready))
  const missing = !live ? '' : !chain!.ready ? `The chain cannot be used right now: ${chain!.problem}.` : !picture ? 'Choose a picture for the coin.' : !linksOk ? 'A link must start with https://.' : !wallet?.signs ? 'Connect the wallet that launches the coin.' : ''

  return (
    <>
      <header className="stack">
        <h1 className="h1">New launch</h1>
        <div className="steps" aria-label="Where this launch stands">
          <span className="step" data-done={stated}><i />Stated</span>
          <span className="step" data-done={proven}><i />{byLean ? 'Proven' : 'Checked by the mirror'}</span>
          <span className="step" data-done={false} data-last="true"><i />Thus, launched</span>
        </div>
      </header>

      <div className="cols cols-2" style={{ alignItems: 'start' }}>
        <section className="paper stack-lg" aria-labelledby="stated-title">
          <div className="row"><Dots size={44} on="paper" stated={stated} proven={0} thus={false} /><h2 id="stated-title" className="h2">It is stated.</h2></div>
          <label className="field"><span>Name</span><input value={name} onChange={e => setName(e.target.value)} maxLength={40} placeholder="Sample Coin" autoComplete="off" />{touched && !M.nameOk(body.name) && <span className="bad">1 to 32 characters that fit in 32 bytes, without quotes or slashes.</span>}</label>
          <label className="field"><span>Ticker</span><input value={ticker} onChange={e => setTicker(e.target.value.toUpperCase())} maxLength={10} placeholder="SMPL" autoComplete="off" autoCapitalize="characters" spellCheck={false} />{touched && !M.tickerOk(body.ticker) && <span className="bad">2 to 10 capital letters and digits.</span>}</label>
          <label className="field"><span>Description <span className="hint">(optional)</span></span><textarea value={description} onChange={e => setDescription(e.target.value)} maxLength={live ? 500 : 280} placeholder="What the coin is, in a line or two." /></label>

          {live && (
            <div className="stack"><span className="legend" id="picture-label">Picture</span><p className="hint">A PNG, JPEG, WebP or GIF up to 4.5 MB. Wallets and explorers show it next to the coin. {chain!.pinned ? 'When you launch, it is pinned to IPFS.' : 'It is kept on this server.'}</p>
              <div className="picker">
                {picture ? <img src={picture.url} alt="The coin's picture" width="72" height="72" /> : <span className="picker-empty" aria-hidden="true" />}
                <div className="stack" style={{ gap: 6, minWidth: 0 }}>
                  <input ref={fileInput} id="picture" className="sr-only" type="file" accept="image/png,image/jpeg,image/webp,image/gif" aria-labelledby="picture-label" onChange={e => choosePicture(e.target.files?.[0])} />
                  <div><label htmlFor="picture" className="btn btn-ghost" aria-disabled={uploading}>{uploading ? 'Uploading…' : picture ? 'Choose another' : 'Choose a picture'}</label></div>
                  {pictureError && <span className="bad" role="alert">{pictureError}</span>}
                </div>
              </div>
            </div>
          )}
          {live && (
            <details className="fold"><summary>Links (optional)</summary>
              <div className="stack">
                <label className="field"><span>Website</span><input value={website} onChange={e => setWebsite(e.target.value)} maxLength={200} placeholder="https://" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-invalid={!linkOk(website)} /></label>
                <label className="field"><span>X</span><input value={x} onChange={e => setX(e.target.value)} maxLength={200} placeholder="https://x.com/" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-invalid={!linkOk(x)} /></label>
                <label className="field"><span>Telegram</span><input value={telegram} onChange={e => setTelegram(e.target.value)} maxLength={200} placeholder="https://t.me/" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-invalid={!linkOk(telegram)} /></label>
                {!linksOk && <span className="bad">A link starts with https:// and has no spaces.</span>}
              </div>
            </details>
          )}

          <fieldset className="stack"><legend className="legend">Tax</legend><p className="hint">What every trade pays once the creation block has passed.</p>
            <div className="chips">{menu.taxMenu.map(t => <label className="chip" key={t}><input type="radio" name="tax" checked={tax === t} onChange={() => setTax(t)} />{pct(t)}</label>)}</div></fieldset>

          <div className="stack"><span className="legend">Block 0</span><p className="hint">Always on. A swap in the creation block pays {pct(menu.block0Bps)}, whoever makes it.</p><div className="chips"><span className="chip chip-fixed">{pct(menu.block0Bps)}, always on</span></div></div>

          <fieldset className="stack"><legend className="legend">Shield</legend><p className="hint">Off, the next block already pays the tax. On, the fee starts at {pct(menu.block0Bps)} and falls to the tax, a step a minute.</p>
            <div className="chips">{menu.shieldMenu.map(m => <label className="chip" key={m}><input type="radio" name="shield" checked={shield === m} onChange={() => setShield(m)} />{m === 0 ? 'Off' : `${m} min`}</label>)}</div></fieldset>

          {live ? (
            <div className="stack"><span className="legend">Who is paid</span>
              <p className="hint">The pool pays {pct(creatorSide)} of the fees it collects, after Meteora's fifth, to the wallet that launches the coin. That wallet claims it from the pool whenever it likes. The other {pct(10000 - creatorSide)} is the platform's. After graduation the locked liquidity is shared the same way.</p>
              <div className="chips"><span className="chip chip-fixed">{wallet?.signs ? `${wallet.address.slice(0, 4)}…${wallet.address.slice(-4)}, ${pct(creatorSide)}` : `Your wallet, ${pct(creatorSide)}`}</span></div>
              {!wallet?.signs && <div><button type="button" className="btn-text" onClick={openSheet}>Connect the wallet that launches</button></div>}
              <p className="hint">The Guard and a fee split between several wallets are proven as models and are not programs on chain yet, so a coin on chain has neither. <Link to="/docs/chain">What is on chain</Link></p>
            </div>
          ) : <>
            <fieldset className="stack"><legend className="legend">Guard</legend><p className="hint">The most of the supply one wallet may hold while the coin is on its curve.</p>
              <div className="chips">{menu.guardMenu.map(g => <label className="chip" key={g}><input type="radio" name="guard" checked={guard === g} onChange={() => setGuard(g)} />{g === 0 ? 'Off' : pct(g)}</label>)}</div></fieldset>

            <fieldset className="stack"><legend className="legend">Shares</legend><p className="hint">Who is paid the creator side of the fee ({pct(config.creatorSideBps)} of what THUS claims). Weights become shares, and the last wallet takes what rounding leaves.</p>
              {rows.map((r, i) => (
                <div className="share-row" key={i}>
                  <label className="field"><span className={i ? 'sr-only' : undefined}>Wallet</span><input value={r.wallet} onChange={e => setRow(i, { wallet: e.target.value })} placeholder="Solana address" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-invalid={Boolean(walletProblems[i])} />{walletProblems[i] && <span className="bad">{walletProblems[i]}</span>}</label>
                  <label className="field"><span className={i ? 'sr-only' : undefined}>Weight</span><input value={r.weight} onChange={e => setRow(i, { weight: e.target.value.replace(/[^\d]/g, '').slice(0, 9) })} inputMode="numeric" aria-label={`Weight of wallet ${i + 1}`} /></label>
                  <div className="row" style={{ gap: 0, flexWrap: 'nowrap' }}><span className="share-pct" aria-label={`Share of wallet ${i + 1}`}>{pct(shares[i] ?? 0)}</span>
                    <button type="button" className="icon-btn" disabled={rows.length === 1} onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} aria-label={`Remove wallet ${i + 1}`}><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg></button></div>
                </div>
              ))}
              {twice && <p className="bad">A wallet is on the list twice.</p>}
              <div className="row">
                <button type="button" className="btn btn-ghost" disabled={rows.length >= menu.maxWallets} onClick={() => setRows(rs => [...rs, { wallet: '', weight: '100' }])}>Add a wallet</button>
                {!wallet && <button type="button" className="btn-text" onClick={openSheet}>Connect a wallet to fill yours in</button>}
              </div>
              {rows.length >= menu.maxWallets && <p className="hint">{menu.maxWallets} wallets is the most a coin can name.</p>}
            </fieldset>
          </>}
        </section>

        <div className="stack-lg">
          <section className="paper stack" aria-labelledby="def-title">
            <h2 id="def-title" className="h3">The definition, as Lean reads it</h2>
            <LeanCode code={definition} label="The launch definition in Lean" />
            {live && <p className="hint">The creator's side, where the coin opens and where it graduates are this site's own numbers: the same for every coin here, and part of what Lean checks.</p>}
            {touched && !mirror.ok && (
              <ul className="rules">
                {mirror.problems.map(p => <li key={p}><span className="dot" aria-hidden="true" /><span className="rule-words">{p[0].toUpperCase() + p.slice(1)}.</span></li>)}
                {mirror.conditions.filter(c => !c.ok).map(c => <li key={c.id}><span className="dot" aria-hidden="true" /><span className="rule-words">Not yet: {CONDITION_WORDS[c.id].toLowerCase()}.</span></li>)}
              </ul>
            )}
          </section>

          <section className="paper stack-lg" aria-labelledby="proven-title">
            <div className="row"><Pie share={share} /><h2 id="proven-title" className="h2" style={{ flex: 1 }}>It is proven.</h2><span className="h3">{proven ? Math.min(filled, promises.length) : 0} of {promises.length}</span></div>
            <p>{byLean
              ? 'The theorems are checked already, for every launch that fits the menu. What is left is to check that yours fits: the kernel program, compiled from the same Lean, does that on the server.'
              : 'The theorems are checked already, for every launch that fits the menu. What is left is to check that yours fits. The kernel program is not built on this server, so a JavaScript mirror of the Lean definitions does that here, and says so.'}</p>
            <div className="row">
              <button type="button" className="btn btn-ink" disabled={!stated || checking} onClick={runCheck}>{checking ? 'Checking…' : proven ? 'Check again' : byLean ? 'Check with Lean' : 'Check with the mirror'}</button>
              {!stated && <span className="hint">{touched ? 'State the launch well first.' : 'Give the coin a name and a ticker first.'}</span>}
            </div>
            {fresh && (fresh.ok
              ? (fresh.backend === 'lean'
                ? <p role="status"><strong>Checked by the Lean kernel program {fresh.kernel.version}, built with {leanLabel(fresh.kernel.lean)}.</strong></p>
                : <p role="status"><strong>Checked by the JavaScript mirror, not by Lean:</strong> the kernel program is not built on this server. The theorems are proven all the same, and the launch is listed as checked by the mirror. <Link to="/docs/kernel">What the mirror is</Link></p>)
              : <p className="bad" role="alert">Lean does not accept this launch as stated: {[...fresh.problems, ...fresh.conditions.filter(c => !c.ok).map(c => `not yet: ${CONDITION_WORDS[c.id].toLowerCase()}`)].join('; ')}.</p>)}
            {promises.length > 0 && <>
              <PromiseDots promises={promises} filled={proven ? filled : 0} />
              <details className="fold"><summary>Read the {promises.length} promises</summary><PromiseList promises={promises} filled={proven ? filled : 0} statements={false} /></details>
            </>}
          </section>
        </div>
      </div>

      {shown?.plan && shown.preview && (
        <section className="panel stack-lg" aria-labelledby="numbers-title">
          <div className="stack"><h2 id="numbers-title" className="h2">What a trade pays</h2><p className="muted">{fresh?.ok ? 'Worked out by the kernel program for this launch.' : 'Worked out as you type. The check on the server is the one that counts.'}</p></div>
          <div className="cols cols-2">
            <FeeChart plan={shown.plan} tax={tax} tall />
            <Facts style={{ alignSelf: 'start' }} rows={[
              ['A 1 SOL buy in the creation block pays', `${sol(shown.preview.block0.fee)} SOL`],
              [shield ? `After the ${shield} minute Shield, the fee is` : 'From the next block on, the fee is', pctOfNumerator(shown.plan.schedule[shown.plan.periods])],
              ['Of a 1 SOL trade then: the fee', `${sol(shown.preview.settled.fee)} SOL`],
              ["Meteora's protocol share of it", `${sol(shown.preview.settled.protocol)} SOL`],
              [live ? 'Your side, paid by the pool to your wallet' : 'The creator side, split by the list', `${sol(shown.preview.settled.creatorSide)} SOL`],
              ['The platform side', `${sol(shown.preview.settled.platformSide)} SOL`],
              guard > 0 && ['The most one wallet may hold', `${wholeCoins(shown.plan.guardCap)} coins`],
              live && ['The coin opens at a market cap of', `${sol(shown.plan.openCap, 3)} SOL`],
              live && ['and graduates at', `${sol(shown.plan.gradCap, 3)} SOL`],
              live && shown.plan.raiseFee > 0 && ["The platform's part of the raise at graduation", `${shown.plan.raiseFee}%`],
            ]} />
          </div>
        </section>
      )}

      <section className="panel" aria-labelledby="thus-title">
        <div className="row" style={{ gap: '18px 28px' }}>
          <Dots size={120} stated={stated} proven={share} thus={false} label="Stated, proven, thus launched" />
          <div className="stack" style={{ flex: '1 1 280px', minWidth: 0 }}>
            <h2 id="thus-title" className="h2">Thus, it launches.</h2>
            {live
              ? <p className="muted">{proven ? `Both premises hold. Launching creates the coin on ${mode === 'mainnet' ? 'Solana' : 'Solana devnet'}, in a pool built from the plan Lean checked. Your wallet pays for the accounts the launch creates: about ${solOf(30_000_000, 2)} SOL, and your wallet shows the exact amount before you sign. Nothing can be changed afterwards.` : 'The button wakes when the launch is stated well and Lean has checked it, unchanged since.'}</p>
              : <p className="muted">{proven ? (fresh?.backend === 'lean' ? 'Both premises hold. This is a preview: the coin is listed with its certificate, and nothing is sent to a chain.' : 'Stated, and checked by the mirror. This is a preview: the coin is listed with its certificate, marked as checked by the mirror, and nothing is sent to a chain.') : (byLean ? 'The button wakes when the launch is stated well and Lean has checked it, unchanged since.' : 'The button wakes when the launch is stated well and checked, unchanged since.')}</p>}
            {live && proven && missing && <p className="hint" style={{ color: 'var(--paper)' }}>{missing}</p>}
            {asked && launching && <p role="status">Your wallet is asked for <strong>{solOf(asked.cost.total, 5)} SOL</strong>: {solOf(asked.cost.rent, 5)} for the accounts this launch creates{asked.newConfig ? ', a new pool config among them' : ''}, and {solOf(asked.cost.networkFee, 6)} for the network.</p>}
            {launching && step && <p className="hint" role="status" style={{ color: 'var(--paper)' }}>{STEP_WORDS[step]}</p>}
            {error && <p className="bad" role="alert">{error}</p>}
            <div className="row">
              <button type="button" className="btn btn-primary btn-lg" disabled={!ready || launching} onClick={live ? runLaunch : runPreview}>{launching ? 'Launching…' : proven ? `Launch ${body.name}` : 'Waiting on the proofs'}</button>
              {live && proven && !wallet?.signs && <button type="button" className="btn btn-ghost" onClick={openSheet}>Connect wallet</button>}
            </div>
          </div>
        </div>
      </section>
    </>
  )
}

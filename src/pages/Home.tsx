import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { useConfig, useMode } from '../lib/app'
import { ago, day, leanVersion, pct, sol } from '../lib/format'
import { useAsync } from '../lib/hooks'
import * as M from '../lib/mirror.mjs'
import { Avatar, Facts, Words } from '../components/Bits'
import { CoinTags } from './Coins'
import { Dots } from '../components/Dots'
import { FeeChart } from '../components/FeeChart'
import { LeanCode } from '../components/LeanCode'

const DEFINITION = `def launch : Launch :=
  { name := "Sample Coin",
    ticker := "SMPL",
    tax := 100,
    shield := 20,
    guard := 200,
    shares := [8000, 2000] }`
/** On chain a coin has one paid wallet and no Guard, so the definition shown there is one that can launch there. */
const DEFINITION_ON_CHAIN = `def launch : Launch :=
  { name := "Sample Coin",
    ticker := "SMPL",
    tax := 100,
    shield := 20 }`
const CERTIFICATE_ON_CHAIN = `theorem stated :
    launch.Valid := by decide

theorem proven :
    Promises launch :=
  thus launch stated

theorem onchain :
    launch.OnChain := by decide

theorem proven_onchain :
    ChainPromises launch :=
  thus_onchain launch stated onchain`
const CERTIFICATE = `theorem stated :
    launch.Valid := by decide

theorem proven :
    Promises launch :=
  thus launch stated`
/** The one theorem that says most about each module, for its tile. */
const HEADLINE: Record<string, string> = { block0: 'creation_block_pays_88', fee: 'total_le_amount', schedule: 'never_above_peak', shield: 'every_shield_ends_at_its_tax', shares: 'shares_sum_to_whole', guard: 'no_wallet_over_cap', vault: 'always_solvent', graduation: 'raise_fee_is_capped', launch: 'thus', basic: 'lastTakesRest_sum' }
/** The modules that are proven as models and are not programs on chain yet. */
const MODELS = new Set(['guard', 'vault'])

/** Block 0, with the visitor's hand on the two numbers that shape it. The numbers come from the mirror of the Lean definitions. */
function Block0() {
  const { menu, creatorSideBps } = useConfig(); const [tax, setTax] = useState(100); const [shield, setShield] = useState(0)
  const r = useMemo(() => M.check({ name: 'Sample Coin', ticker: 'SMPL', tax, shield, guard: 0, shares: [1], creatorSide: creatorSideBps, amount: 1_000_000_000 }, menu), [tax, shield, menu, creatorSideBps])
  const taxes = menu.taxMenu.filter(t => [50, 100, 200, 500].includes(t))
  return (
    <section className="panel stack-lg" aria-labelledby="block0-title">
      <div className="stack">
        <h2 id="block0-title" className="h2">The creation block pays {pct(menu.block0Bps)}.</h2>
        <p className="lead">A coin is created in one block. Whoever buys in that same block is a bot or a bundle, and pays {pct(menu.block0Bps)} of what they put in as a fee. One block later the coin's own tax applies. It is the pool's rule, so it holds on every site and through every bot.</p>
      </div>
      <div className="cols cols-2">
        <div className="stack">
          <fieldset><legend className="legend" style={{ marginBottom: 8 }}>Tax</legend><div className="chips on-deep">{taxes.map(t => <label className="chip chip-ground" key={t}><input type="radio" name="home-tax" checked={tax === t} onChange={() => setTax(t)} />{pct(t)}</label>)}</div></fieldset>
          <fieldset><legend className="legend" style={{ marginBottom: 8 }}>Shield</legend><div className="chips">{menu.shieldMenu.map(m => <label className="chip chip-ground" key={m}><input type="radio" name="home-shield" checked={shield === m} onChange={() => setShield(m)} />{m === 0 ? 'Off' : `${m} min`}</label>)}</div></fieldset>
          {r.plan && <FeeChart plan={r.plan} tax={tax} />}
        </div>
        {r.preview && (
          <Facts style={{ alignSelf: 'start' }} rows={[
            ['A 1 SOL buy in the creation block pays', `${sol(r.preview.block0.fee)} SOL`],
            ['and buys with', `${sol(r.preview.block0.net)} SOL`],
            [shield ? `The same buy after ${shield} minutes pays` : 'The same buy one block later pays', `${sol(r.preview.settled.fee)} SOL`],
            ['Can the first swap skip the schedule', 'No'],
          ]} />
        )}
      </div>
    </section>
  )
}

export function Home() {
  const config = useConfig(); const p = config.proofs; const { live, mode } = useMode()
  const proofs = useAsync(() => api.proofs(), []); const coins = useAsync(() => api.coins(), [])
  const latest = coins.data?.coins.slice(0, 4) ?? []
  return (
    <>
      <section className="hero">
        <Dots className="hero-mark" size={330} pop label="Two premises under one conclusion" />
        <div className="stack-lg">
          <h1 className="display"><span>Stated.</span><span>Proven.</span><span>Thus, launched.</span></h1>
          <p className="lead">THUS is a launchpad where every rule of a coin is a theorem in Lean. You state the coin, Lean's kernel checks that every promise holds for it, and only then does it launch.</p>
          <div className="cta"><Link to="/launch" className="btn btn-primary btn-lg">Start a launch</Link><Link to="/proofs" className="btn btn-ghost btn-lg">Read the proofs</Link></div>
          <p className="muted small">{p.checked ? `Lean ${leanVersion(p.checked.lean)} checked all ${p.counts.theorems} theorems on ${day(p.checked.at)}.` : 'Lean has not checked the files on this server yet, so nothing is shown as proven.'}{live ? ` ${mode === 'mainnet' ? 'Live on Solana' : 'Running on Solana devnet'}: a launch is a coin in a pool of Meteora's Dynamic Bonding Curve, built from the plan Lean checked.` : ''}</p>
        </div>
      </section>

      <Block0 />

      <section className="cols cols-3" aria-label="How a launch goes">
        <article className="paper stack">
          <Dots size={54} on="paper" stated proven={0} thus={false} />
          <h2 className="h2">State it</h2>
          <p>A launch is one Lean definition: a name, a ticker, a tax and the modules you pick. Nothing about the coin lives outside it.</p>
          <LeanCode code={live ? DEFINITION_ON_CHAIN : DEFINITION} label="A launch definition in Lean" />
        </article>
        <article className="paper stack">
          <Dots size={54} on="paper" stated proven={1} thus={false} />
          <h2 className="h2">Prove it</h2>
          <p>Every module brings its theorems. Lean's kernel has checked them for every launch that fits the menu. A program compiled from the same Lean checks that yours does.</p>
          <p className="muted">{live ? `${p.counts.promises} promises come with every launch, and ${p.counts.chainPromises} more with a coin on chain: the first block pays ${pct(config.menu.block0Bps)}, the fee only falls, the creator's side is written into the pool, the liquidity is locked for good.` : `${p.counts.promises} promises come with every coin: the first block pays ${pct(config.menu.block0Bps)}, the fee only falls, the shares add up, no wallet goes over the cap.`}</p>
        </article>
        <article className="paper stack">
          <Dots size={54} on="paper" />
          <h2 className="h2">Thus, launch</h2>
          <p>{live ? 'A launch that passes becomes a coin on chain, and no wallet but yours signs for it. Its pool is read back and set next to the plan, and it carries a certificate: a Lean file anyone can hand to Lean.' : 'A launch that passes gets a certificate: a Lean file that anyone can hand to Lean and have the kernel check that one coin.'}</p>
          <LeanCode code={live ? CERTIFICATE_ON_CHAIN : CERTIFICATE} label="The theorems of a certificate" />
        </article>
      </section>

      <section className="stack" aria-labelledby="modules-title">
        <div className="row between"><h2 id="modules-title" className="h2">The modules</h2><Link to="/proofs" className="btn-text">All proofs</Link></div>
        <div className="cols cols-3">
          {(proofs.data?.modules ?? []).map(m => (
            <Link key={m.id} to={`/proofs#${m.id}`} className="tile">
              <h3 className="h3">{m.name}</h3>
              <p className="muted"><Words text={(m.theorems.find(t => t.short === HEADLINE[m.id]) ?? m.theorems.find(t => t.tag))?.words ?? m.summary} /></p>
              <span className="count">{m.theorems.length} theorems, {m.theorems.filter(t => t.proven).length} proven{live && MODELS.has(m.id) ? '. A model: not on chain yet' : ''}</span>
            </Link>
          ))}
        </div>
      </section>

      {latest.length > 0 && (
        <section className="stack" aria-labelledby="latest-title">
          <div className="row between"><h2 id="latest-title" className="h2">Latest launches</h2><Link to="/coins" className="btn-text">All launches</Link></div>
          <div className="coin-list">
            {latest.map(c => (
              <Link key={c.id} to={`/coin/${c.id}`} className="coin-row">
                <Avatar ticker={c.ticker} image={c.image} />
                <span className="coin-name">{c.name}</span>
                <span className="coin-sub"><span className="mono">{c.ticker}</span><span>{pct(c.tax)} tax</span><span>{ago(c.createdAt)}</span><CoinTags c={c} /></span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  )
}

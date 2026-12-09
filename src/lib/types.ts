// The shapes the server answers in. They follow lean/Main.lean, which is where the answers are made.

export interface ShieldEntry { tax: number; minutes: number; cliff: number; reduction: number }
export interface Menu {
  kernel: { name: string; version: string; lean: string | null }
  block0Bps: number; supply: number; supplyRaw: number; decimals: number
  taxMenu: number[]; shieldMenu: number[]; guardMenu: number[]; maxWallets: number; creatorSideDefault: number
  maxRaiseFee: number; openCapDefault: number; gradCapDefault: number; onChain: { maxWallets: number; guardMenu: number[]; creatorSideStep: number }
  shields: ShieldEntry[]
}
export interface LaunchSpec { name: string; ticker: string; tax: number; shield: number; guard: number; shares: number[]; creatorSide: number; openCap: number; gradCap: number; raiseFee: number }
export interface Plan {
  linear: boolean; cliff: number; periods: number; frequency: number; reduction: number; slotClock: boolean
  firstSwapAtMinFee: boolean; guardCap: number; shares: number[]; schedule: number[]
  creatorFeePct: number; creatorLockedLp: number; platformLockedLp: number; graduatedFee: number; openCap: number; gradCap: number; raiseFee: number; supplyRaw: number
}
export interface Trade { numerator: number; fee: number; net: number; protocol: number; referralMost: number; claim: number; creatorSide: number; platformSide: number; payouts: number[] }
export type ConditionId = 'tax' | 'shield' | 'guard' | 'wallets' | 'weights' | 'everyone' | 'sides' | 'curve' | 'raise'
export interface Check {
  ok: boolean; valid: boolean; chain: boolean; onchain: boolean
  kernel: { name: string; version: string; lean: string | null }
  backend?: 'lean' | 'mirror' | 'none'; kernelSha256?: string
  launch: LaunchSpec; problems: string[]; conditions: { id: ConditionId; ok: boolean }[]
  plan?: Plan; preview?: { amount: number; block0: Trade; settled: Trade }; certificate?: string
}
export interface KernelStatus { backend: 'lean' | 'mirror'; version: string; lean: string | null; sha256: string | null; required: boolean }
export interface ProofCounts { files: number; theorems: number; proven: number; promises: number; promisesProven: number; chainPromises: number; chainPromisesProven: number }
/** preview: a launch is checked and listed, nothing is sent to a chain. mainnet, devnet: a launch is a coin on Solana. */
export type Mode = 'preview' | 'mainnet' | 'devnet'
/** What the server says of the chain it launches on. Amounts are whole lamports. */
export interface ChainInfo {
  cluster: 'mainnet' | 'devnet'; ready: boolean; problem: string | null; program: string; quote: 'SOL'; feeWallet: string; publicUrl: string
  openCap: number; gradCap: number; raiseFee: number; creatorSideBps: number; cashback: boolean; pinned: boolean; leanCheck: boolean
  /** The mint of the platform's own coin, or '' when it has none. */
  platformMint?: string
  /** Whether the server reads trades from the chain: a coin then has a day, a chart, trades and holders. */
  tape?: boolean
  /** Whether the builds of Meteora's programs on chain are ones THUS's tests have run against, in short (the whole of it: Programs). */
  watch?: WatchNotice
  explorer: { tx: string; account: string; token: string; suffix: string }
}
/** tested: the tests ran against the builds on chain. untested: against some other build. unread: the chain has not answered yet. off: the server does not look.
 *  `programs` are the ones every page is to name as untested: after a new deployment the watch saw, or always, as the server is set up. */
export interface WatchNotice { state: 'tested' | 'untested' | 'unread' | 'off'; hold: boolean; programs: { id: string; name: string; slot: number | null; deployedAt: string | null }[] }
/** One program a coin lives in, as the chain holds it now. `exec` is the SHA-256 of its code without the zeros after it. */
export interface ProgramRow {
  id: 'curve' | 'pool' | 'metadata'; program: string; name: string; does: string; problem: string | null; state: 'tested' | 'untested' | 'unread'
  tested?: { by: 'release'; source: string } | { by: 'nightly'; at: string | null; run: string | null } | null; changed?: boolean
  loader?: 'upgradeable' | 'final'; programData?: string | null; slot?: number | null; deployedAt?: string | null; upgradeable?: boolean; authority?: string | null; exec?: string; bytes?: number; seenAt?: string | null
}
export interface Programs {
  enabled: boolean; state: WatchNotice['state']; hold: boolean; checkedAt: string | null; everyMinutes: number; programs: ProgramRow[]
  changes: { program: string; from: string; to: string; slot: number | null; deployedAt: string | null; seenAt: string }[]; pinned: { repo: string; commit: string; path: string }
}
/** What one night of random tests reported for one set of builds (the ones mainnet held that night, or the ones the release pins). */
export interface NightSet {
  from: 'mainnet' | 'release'; builds: { program: string; exec: string; bytes: number; slot: number | null }[]; problem: string | null; tests: { pass: number; fail: number; skip: number } | null
  launches: number; trades: number; graduations: number; refused: number; compared: number; differences: number; first: Record<string, unknown> | null
}
export interface NightRecord { v: 1; at: string; thus: string; seed: string; seconds: number; sets: NightSet[]; lean: string; model: { sha256: string }; sdk: string; litesvm: string; run: string | null }
export interface Nightly { enabled: boolean; latest: NightRecord | null; nights: { at: string; trades: number; compared: number; differences: number; clean: boolean; run: string | null }[] }
export interface Config {
  name: string; mode: Mode; menu: Menu; creatorSideBps: number; kernel: KernelStatus; leanCheck: boolean
  proofs: { checked: Checked | null; problem: string | null; counts: ProofCounts }
  links: { x: string; github: string; telegram: string }; samples: boolean; chain: ChainInfo | null; usd?: Usd | null
}
/** The price of one SOL in dollars as the server last heard it, when, and from which host. A reading aid: nothing on chain is counted in dollars. */
export interface Usd { sol: number; at: string; source: string }
export type Phase = 'curve' | 'complete' | 'graduated'
export interface CoinRow { id: string; name: string; ticker: string; description: string; creator: string; createdAt: string; mode: Mode; sample: boolean; tax: number; shield: number; guard: number; wallets: number; backend: string
  mint?: string; image?: string; verified?: boolean; graduated?: boolean; phase?: Phase; progress?: number
  /** On chain, from the coin's pool and its tape. `cap`: the whole supply at the pool's price, in lamports. `change`: how far that moved
   *  over the last day, as a fraction, or since the coin opened when it is younger than a day (`since` says which). `volume`: the SOL
   *  traded in the last day, in lamports, in `trades` trades. `holders`: the wallets that hold it (null until they were counted;
   *  `holdersMore`: at least that many). `spark`: the market cap over the same stretch, in SOL, oldest first. */
  cap?: string; change?: number | null; since?: 'day' | 'launch'; volume?: string; trades?: number; lastTrade?: number | null; holders?: number | null; holdersMore?: boolean; spark?: number[]
  /** The coin's trades are still being read from the chain for the first time: its move, its volume and its line are not known yet. */
  reading?: boolean; partial?: boolean; historyError?: boolean; holdersError?: boolean; capEstimated?: boolean
  /** Whether the coin's record on chain names its certificate by SHA-256, and whether it is the platform's own coin. */
  pinned?: boolean; platform?: boolean }
/** The list of launches. On chain it comes with the totals of the whole list and the price of SOL in dollars. */
export interface Markets { total: number; coins: CoinRow[]; sort?: 'cap' | 'new' | 'volume' | 'trades' | 'holders'; stats?: { coins: number; graduated: number; launched: number; volume?: string; trades?: number; reading?: boolean }; usd?: Usd | null }
/** One trade as the chain shows it. `sol` is what a buy paid, or what a sell got, in lamports; `units` the coins, in raw units; `cap` the
 *  whole supply at the price the trade left; `on` says whether it was on the curve or in the graduated pool. */
export interface TapeTrade { key: string; t: number; slot: number; side: 'buy' | 'sell'; sol: string; units: string; cap: string; fee: string; by: string; signature: string; on: 'curve' | 'pool'; approx?: boolean }
/** `whole`: the tape reaches back to the coin's first trade. `synced`: everything on the chain so far has been read. */
export interface Trades { trades: TapeTrade[]; more: boolean; total: number; since: number | null; whole: boolean; synced: boolean; historyError?: boolean; now: number }
/** A candle of the market cap, in SOL: when it starts (seconds), where it opened, its highest, its lowest, where it closed, the SOL traded in it, and its trades. */
export type Candle = [start: number, open: number, high: number, low: number, close: number, volume: number, trades: number]
/** `now` is the server's clock in seconds: the chart ends there, whatever the clock of the visitor's device says. */
export interface Candles { step: number; open: number; candles: Candle[]; since: number | null; whole: boolean; synced: boolean; historyError?: boolean; now: number }
export type HolderKind = '' | 'curve' | 'pool' | 'creator' | 'platform' | 'creator and platform'
/** Who holds a coin: how many wallets (`more`: at least that many), and one page ordered by balance. `share` is of the whole supply. */
export interface Holders { at: number; now: number; count: number | null; more?: boolean; total: number; offset: number; pending?: boolean; holdersError?: boolean; top: { owner: string; amount: string; share: number; what: HolderKind }[] }
/** One thing read from the chain, set next to what Lean's plan says it must be. */
export interface ChainRow { id: string; words: string; want: string; got: string; ok: boolean }
/** Where a coin is on chain. */
export interface CoinChain {
  cluster: 'mainnet' | 'devnet'; program: string; quote: string; mint: string; pool: string; config: string; newConfig: boolean; uri: string; imageUri: string; feeWallet: string
  signature: string; slot: number; activationPoint: number; slotClock: boolean; threshold: string; verified: boolean; rows: ChainRow[]
  /** The SHA-256 of the certificate as the coin's metadata file carries it, where a copy is kept by that number, and whether the
   *  certificate this site serves is that text. Coins launched before version 0.4 have none. */
  certificate?: { sha256: string; uri: string; held: boolean }
  dammPool?: string; graduatedAt?: string; graduationSignature?: string
}
export interface Coin {
  id: string; name: string; ticker: string; description: string; creator: string; createdAt: string; mode: Mode; sample?: boolean
  launch: LaunchSpec; wallets: string[]; plan: Plan; preview: { amount: number; block0: Trade; settled: Trade }; certificate: string
  kernel: { backend: 'lean' | 'mirror' | 'none'; name: string; version: string; lean: string | null; sha256: string | null }
  lean: { checked: boolean; axioms?: string[]; reason?: string } | null
  image?: string; links?: { website: string; x: string; telegram: string }; chain?: CoinChain
  /** Set on a coin whose place in the list was read back from the chain: when, and what could not be read (its metadata file, its picture). */
  readBack?: { at: string; missing: string[] }
}
/** What the last reading of the list back from the chain found. */
export interface Relist { running: boolean; runs: number; startedAt: string | null; finishedAt: string | null; configs: { known: number; found: number; other: number }; pools: number
  listed: { id: string; ticker: string; mint: string }[]; already: number; mended: number; left: { mint: string; pool: string; why: string }[]; problem: string | null }
/** The fee a coin's schedule holds right now. `nextIn` and `endsIn` count in `unit`. */
export interface FeeNow { numerator: number; period: number; periods: number; settled: boolean; unit: 'blocks' | 'seconds'; nextIn: number; endsIn: number }
/** A coin's pool right now. Amounts are whole lamports, as text. */
export interface CoinState {
  id: string; phase: Phase; slot: number; time: number; reserve: string; threshold: string; progress: number; marketCap: string; price: number; fee: FeeNow
  fees: { creator: string; platform: string; trading: string; protocol: string }; pool: string; graduatedAt: string | null
  /** The coin's last day, as on the list (CoinRow), and the price of SOL in dollars. */
  change?: number | null; since?: 'day' | 'launch'; volume?: string; trades?: number; holders?: number | null; holdersMore?: boolean; reading?: boolean; partial?: boolean; historyError?: boolean; holdersError?: boolean; usd?: Usd | null
}
export interface Quote {
  phase: Phase; side: 'buy' | 'sell'; amountIn: string; used: string; refund: string; out: string; minOut: string
  fee: { total: string; trading?: string; protocol?: string; referral?: string; in: 'SOL' }; numerator: number; period?: number; settled?: boolean; partial: boolean; completes: boolean; cashback: string; priceImpact?: number
}
/** A transaction the server built, waiting for a wallet's signature. */
export interface Prepared { txId: string; transaction: string; expiresAt: string; networkFee: number }
export interface PreparedTrade extends Prepared { quote: Quote }
export type Side = 'creator' | 'platform'
/** One claim: a place fees wait in (the curve's pool, the raise, a locked position) and the side it is claimed as. `more` are left after it. */
export interface PreparedClaim extends Prepared { what: 'curve' | 'raise' | 'pool'; as: Side; amount: string; more: number; role: Side }
export type PreparedGraduation = { done: true } | (Prepared & { done: false; step: 'migrate' | 'record' })
export interface PreparedLaunch {
  launchId: string; transaction: string; expiresAt: string; id: string; mint: string; pool: string; config: string; newConfig: boolean
  cost: { rent: number; networkFee: number; total: number }; balance: number; check: Check
}
export interface Sent { kind: 'launch' | 'trade' | 'claim' | 'graduate'; signature: string; slot: number; explorer?: string; coin?: Coin | null; step?: string }
export interface LaunchStatus { status: 'waiting' | 'sent' | 'listed' | 'unknown'; signature?: string | null; mint?: string; pool?: string; coin?: Coin }
/** `sides`: what the wallet is paid as for this coin. Both, when the platform's fee wallet launched the coin itself. `next` is the claim that comes first, of `claims`. */
export interface WalletView { owner: string; lamports: string; tokens: string; role: '' | Side; sides: Side[]; claimable: { curve: string; raise: string; pool: string; total: string } | null; next: { what: 'curve' | 'raise' | 'pool'; as: Side; amount: string } | null; claims: number }
export interface OnChain { id: string; at: string; verified: boolean; rows: ChainRow[] }
export interface FeesView { feeWallet: string; at: string; total: string; coins: { id: string; name: string; ticker: string; image: string; phase: Phase; curve: string; raise: string; pool: string | null; total: string }[] }
export interface Theorem { name: string; short: string; tag: string; words: string; statement: string; line: number; axioms: string[] | null; proven: boolean }
export interface ProofModule { id: string; name: string; file: string; summary: string; sha256: string; theorems: Theorem[] }
export interface Promise_ { id: string; module: string; words: string; statement: string; proven: boolean }
/** Which Lean checked the files that are here, and when. `official` is the toolchain of the official Lean it is built from, when it is a THUS
 *  Lean. `library` is what THUS Lean's audit walked; `inToolchain` says the toolchain carries these very files built in, so a certificate
 *  is checked by the toolchain alone. A manifest written before there was an audit has no `library`. */
export interface Checked { lean: string; toolchain: string; at: string; official: string | null; library: { declarations: number; modules: number; inToolchain: boolean } | null }
export interface Proofs {
  checked: Checked | null; problem: string | null; allowedAxioms: string[]
  kernel: Record<string, { sha256: string; bytes: number }>; counts: ProofCounts; modules: ProofModule[]; promises: Promise_[]; chainPromises: Promise_[]
}
export interface Source { file: string; text: string; sha256: string; checked: boolean }

/** Evidence is intentionally split: a server-reported proof check, recorded hash and chain readback are not bytecode equivalence. */
export interface PriceStatus { enabled: boolean; state: 'off' | 'available' | 'cached' | 'refreshing' | 'unavailable'; price: Usd | null; maxAgeSeconds: number; providers: { host: string; failures: number; lastError: string | null; lastSuccess: string | null; retryAt: string | null }[] }
export interface EngineStatus { schema: number; mode: Mode; at: string; kernel: KernelStatus; proofs: Config['proofs']; chain: { ready: boolean; programs: WatchNotice['state']; tape: { enabled: boolean; historyErrors: number; holderErrors: number; coins: number; trades: number; running: boolean; lastPass: string | null } } | null; usd: PriceStatus; foundation: { repository: string; commit: string; toolchain: string; integration: string } }
export interface Evidence { schema: number; generatedAt: string; scope: string; coin: { id: string; name: string; ticker: string; mode: Mode; sample: boolean; mint: string | null; pool: string | null; graduatedPool: string | null; signature: string | null; slot: number | null; createdAt: string }; proof: { state: 'certificate-reported-checked' | 'launch-model-checked' | 'not-checked'; kernel: string | null; kernelSha256: string | null; axioms: string[] | null }; certificate: { sha256: string | null; recordedSha256: string | null; state: 'missing' | 'not-pinned' | 'matches-record' | 'differs-from-record'; path: string }; chain: { state: 'not-on-chain' | 'unavailable' | 'matches' | 'differs'; at: string | null; rows: ChainRow[] } }

export type GuardFreshness = 'fresh' | 'stale' | 'unavailable' | 'disabled'
export interface GuardProgramObservation {
  program: string; contextSlot: number; loader: string; programData: string | null; deploymentSlot: number | null
  authority: string | null; exec: string; bytes: number; rawSha256: string; rawBytes: number; observedAt: string
}
export interface GuardMintObservation {
  mint: string; contextSlot: number; owner: string; supply: string; decimals: number
  mintAuthority: string | null; freezeAuthority: string | null; observedAt: string
}
export interface GuardStatus {
  schema: 1; enabled: boolean; cluster: string; commitment: 'finalized'; scanning: boolean; checkedAt: string | null
  everyMinutes: number; maxAgeSeconds: number; scope: string
  coverage: { registeredMints: number; monitoredMints: number; omittedMints: number }
  programs: { id: string; name: string; program: string; state: GuardFreshness; last: GuardProgramObservation | null; problem: string | null
    codeMatch: 'matches-pinned' | 'differs-from-pinned' | 'unknown'; codeAuthority: 'no-upgrade-authority' | 'upgrade-authority-present' | 'unknown'; pinnedExec: string; pinnedBytes: number }[]
  mints: { id: string; name: string; ticker: string; mint: string; wantSupply: string | null; state: GuardFreshness; last: GuardMintObservation | null; problem: string | null; configuration: 'matches' | 'differs' | 'unknown' }[]
  changes: { kind: 'program' | 'mint'; address: string; at: string; contextSlot: number; fields: { field: string; before: string | number | null; after: string | number | null }[] }[]
  pinned?: { repo: string; commit: string }
}

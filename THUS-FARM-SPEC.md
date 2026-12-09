# THUS Farm — proposed frozen-protocol research specification

Status: design and proof obligations, not a deployed product, verified contract, guaranteed return, or authorization to deploy/freeze a program. This workstream follows the existing Machine, Simulator, Guard and DEX research gates. The validator remains independent execution/consensus research.

## Minimal first protocol

A fixed-term, single-sided vault with a finite pre-funded reward reserve, rather than a leveraged lending market or an AMM position. Prefer a single explicitly selected legacy SPL token mint for initial principal and reward accounting, with independently recorded token program, mint and authorities. If separate reward assets are added, account for each asset independently. No arbitrary CPI, external strategy, oracle, leverage, credit or reward minting. A later LP staking variant must explicitly accept the AMM's price, withdrawal and upgrade risks; it is not the first protocol.

Each position is uniquely keyed by farm and depositor (plus a nonce if multiple positions are supported). The immutable configuration fixes start/end slots, rate numerator/denominator, allowed mint, vault derivations, eligibility bounds and exact reward formula. Reserve the entire promised maximum reward at deposit; reject a deposit that exceeds available reward capacity or remaining term. A reward funding instruction can only add to unallocated rewards; it may never pull principal or committed rewards. Only the authenticated owner can claim or withdraw to validated token accounts. On withdrawal, repay all principal, pay the earned reward under the specified slot-based policy, and release unused reserved rewards. Define an early exit policy that never confiscates principal; distinguish the availability of principal from reward eligibility. Do not promise perpetual or external yield: rewards are finite sponsor-funded incentives.

Start with zero fees and no administrative withdrawal path. If surplus is reclaimable later, formally constrain it to separately measured unallocated rewards after all liabilities are zero; alternatively leave the surplus irrevocably funded. Account closure/rent must not affect other users. Treat unsolicited token transfers as surplus, not ownership or reward credit. No authority may bypass these transitions, redirect a user's payout or alter eligibility retroactively. A future governance mechanism is a separate design, not part of this frozen candidate.

## Required mathematical obligations

1. **Solvency:** the principal vault balance covers the sum of open principal claims, and the reward vault covers the sum of committed unpaid rewards plus explicitly tracked free rewards. Same-asset designs must also ensure the combined liability is covered without double counting. Prove preservation by every admitted transition; reconcile actual vault balances and donations at the boundary.
2. **Conservation and exact rounding:** no hidden creation, loss, double counting, unchecked overflow, or rounding-dependent extraction across repeated claims/deposits. Specify integer units and maximum multiplication widths; prove floor/ceil bounds and reward allocation.
3. **Authorization and isolation:** only an authenticated position owner can claim or exit; reject substituted mint, vault, owner, PDA, program, duplicate or aliased accounts and invalid privilege flags. One user's operation cannot decrease another user's principal or reserved reward.
4. **No double redemption:** position identity, claim accounting and close transitions prevent repeated payout, replay or reinitialization of spent liabilities.
5. **Withdrawal liveness:** state the conditions under which every valid position owner can recover principal and earned rewards, including adequate rent/compute/account setup and available token program. Prove successful progress for valid inputs, not merely safety of a transition that always rejects. Demonstrate user exits after farming ends and after rewards are exhausted.
6. **Bounded rewards:** committed rewards cannot exceed prefunded budget; new deposits are not needed to pay previous positions. Reward arithmetic, time boundary and early-exit cases require counterexamples and exact positive tests.
7. **Implementation correspondence:** specify Rust/Lean/sBPF trust boundary; pin build inputs and executable hash, connect decoded account state and instructions to the model, differential-test native execution, and formally refine the implementation where possible. No claim of universally proven binary behavior based only on specification proofs or sampled tests.
8. **On-chain enforcement:** validate authorities, mints, PDAs, account owners, writable/signature flags and exact transfer deltas; reject on failed checks. Ensure atomic rollback and no partial payout in tested real runtime. Prove guard checks do not block legitimate exits within stated assumptions.

## Freeze gate and THUS Guard

Before accepting real funds: independent code and theorem review, executable model, audited program implementation, positive/negative/differential tests, account lifecycle and liveness testing, reviewed dependency and runtime assumptions, verified reproducible bytecode build, a fresh read of executable bytes and all authorities. Reject or separately account for mint freeze/mint/delegate authorities and token extensions that can alter transfer behavior or seize balances. An immutable program with mutable dependent programs or token policies is not an immutable economic system.

Guard must read at finalized commitment, record cluster/program ID/loader/program-data identity/deployment slot/hash/upgrade authority, check approved artifact identity and dependency/mint/vault assumptions, record freshness and drift, and report unknown or stale data as such. "Frozen", "tested binary", "proof checked", "model-to-code correspondence", and "live invariant observation" are distinct facts. Removing an upgrade authority is irreversible; do not perform it from the research workflow, automate it, or remove authorities from the existing Meteora programs. Obtain separate explicit deployment/funding/freeze approval after independent review.

## Research boundary

The design reduces the number of assumptions relative to leveraged or oracle-dependent farms, but never establishes freedom from all non-price risk. Residual dependencies include Solana runtime/network behavior, token program and mint rules, account/compute availability, cryptographic assumptions, proof specification adequacy, compiler correspondence and operational security. Principal and reward values may still lose market value. No claim of guaranteed yield, guaranteed withdrawal under arbitrary network failures, or full protocol security.

Sources: [Solana program deployment and immutability](https://solana.com/developers/docs/core/programs/program-deployment), [token permanent delegate risk](https://solana.com/developers/docs/tokens/extensions/permanent-delegate), [Solanalib](https://github.com/solana-foundation/leanprover-solanalib/tree/06f9e500a973055139810516bd23f39697799794).

## Delivery sequence

Simulator replay and differential verification -> Guard observation and drift reports -> DEX exact swap and LP accounting specifications/differential tests -> Farm executable specification, authorization/solvency/liveness proofs, local program implementation and independent review. Validator is isolated research into independent execution, then consensus compatibility; never run it as a production voting validator or claim runtime equivalence at this stage.

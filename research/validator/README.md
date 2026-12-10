# THUS Validator research — single-round weighted quorum arithmetic

This is an isolated first consensus-research milestone based on main 5bd3ced8c05d1ab822fcdb46d0f7ce1c69112dee after Evidence Explorer, Machine, Simulator, Guard, DEX and bounded Stake execution research. It is not a Solana validator, Tower BFT proof, consensus client, vote instruction, staking operation or live trading code. No network, RPC, keys, secrets, signatures, state sync, transaction submission or deployment. It does not import the AGPL SVM workspace or link its artifacts. No production service or existing proof gate is modified.

## Model and assumptions

A fixed committee has distinct synthetic index identities and positive natural-number weights. For two distinct candidate labels in the same round, the two vote sets are supplied, not authenticated. The set of faulty members is supplied as a modeling assumption. Honest members cannot vote for both candidates; this condition is checked, not assumed true for every input. Each member counts at most once in each vote set. The total T is common to both candidates, their support is L and R, overlap O, and total faulty weight F. A strict quorum has 3*support > 2*T. The modeled fault budget is 3*F <= T. No floating-point arithmetic.

Proposed Lean proof targets: L+R <= T+O; under the honest non-equivocation assumption O <= F; two strict quorums imply 3*O > T; therefore two conflicting strict quorums are impossible under both assumptions. The list is a per-member projection (one row per identity); the theorem alone does not authenticate the committee or prove correspondence with Python or production code. Natural weights can be zero in the Lean theorem; the executable rejects zero.

The strict inequality matters: with weights (1,1,1), an overlapping weight-one faulty member can support two weight-two certificates if equality at 2/3 is allowed. With (2,1,1), two strict quorums can overlap at the weight-two faulty member when the modeled fault budget is exceeded. With four equal weights, two weight-three certificates can exist when honest non-equivocation is violated. These are assumption counterexamples, not network exploits or observations.

## Reproduce

From this directory, run `python3 test_quorum.py`. The standard-library implementation checks duplicates, indices, positive integer weights and round/candidate scope. The independent bounded oracle enumerates every committee of 1–4 members with each weight in 1–3, and every pair of vote subsets and faulty subset: 346200 comparisons. It checks all tallies and threshold flags and rejects a contradiction under the assumptions. Unit cases include exact threshold, excessive faulty weight, honest equivocation, invalid inputs, arbitrary-precision arithmetic and permutation.

Development run on 2026-12-10: eight unit tests passed; all 346200 comparisons matched; 24690 strict quorum pairs (counted across faulty-subset assignments), 7700 strict pairs within the fault budget, 46308 assignments satisfying the fault budget and honest non-equivocation, zero contradictions. The exact tested Python blobs are 9fc5f46c2593a3784c065287c8f746e568af7324 and 1b14e20d0b1f6fa9f6f71c89295791a293926d8c.

The separate CI uses the official Lean 4.34.0 archive and exact SHA-256 already pinned by Machine research, without Mathlib or external packages. It compiles the module, independently replays it with leanchecker, requires exactly four named transitive axiom reports with only the standard allowlist, and saves source-linked unsigned reports. Lean checks are pending until the actual exact-head run completes. No native_decide or admitted facts.

## Next gate

Review the model and prove/audit the four targets, then explore vote authentication and epoch/committee binding in a synthetic state machine, including duplicate votes, invalid context, equivocation and explicit adversarial scheduling. Real Solana locking, ancestry, fork-choice, weighted committee changes, liveness under network assumptions, runtime/ledger validity and consensus are not established. Treat the completed Stake fixture proofs as separate execution evidence, not consensus correctness. Keep this branch draft until its exact-head proof, executable and both Engine regression checks pass. No production validator operation or mainnet financial or authority action is authorized by this milestone.

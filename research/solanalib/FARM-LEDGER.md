# THUS Farm Ledger 0.1.0-dev.1

This additive research module extends the already verified single-active-position ThusFarm library. It is not a new token program or a financial product. The reward formula is reused directly from the original kernel. One immutable configuration applies to every position; the initial modeled time starts at the configured start slot. Time advances monotonically. Deposits reserve the full remaining-term reward before adding principal, and each position has a never-reused append-only index. Withdrawal by its matching synthetic owner with a supplied signer flag returns principal and the earned reward once, clears the position to a tombstone, and releases unused reservation. There are no interim claims or administrative withdrawals.

## Invariants and tests

The explicit Valid predicate requires principal balance = sum of all outstanding principal claims, reward balance = unallocated rewards + sum of all reserved rewards, lifetime funded rewards = reward balance + lifetime paid rewards, and each distinct modeled vault balance below 2^64. Lifetime counters and intermediate arithmetic use arbitrary-precision Nat. The 26 named proof targets include sums over position lists, initialization, preservation by funding/time/deposit/withdrawal, immutable terms on those transitions, bounds, authorization, exact payout, withdrawal progress with no free-reward requirement, and non-interference with other positions. Tombstone and append theorems prevent reuse of an old index in these transitions; physical account closure and reinitialization still need a separate program-level proof. The previous eight Farm proofs and all Machine/Simulator/DEX gates remain.

Build and test from research/solanalib with bash check-farm-ledger.sh. Example (raw units, not an APR or yield forecast):

```sh
.lake/build/bin/thus-farm-ledger replay 0 10 1 100 300 \
  deposit:7:1000:1 deposit:8:2000:1 time:5 exit:7:0:1 time:10 exit:8:1:1
```

Outputs are decimal strings, full modeled state snapshots including position claims, and explicit local-only events. Exit 0 means the scenario completed; exit 1 identifies a rejected action and the preceding local state; exit 2 means invalid input. No scenario commits a blockchain transaction. The native CLI accepts at most 64 actions and u64 inputs. Funding represents an already validated incoming transfer, not proof that a sponsor transferred real tokens. An independent Python reference uses a dictionary of active positions and arbitrary-precision integers. It is compared against the compiled Lean executable for complete traces, rejection indices, tombstones, capacity, u64 boundaries, deterministic generated actions, and multi-owner exits in shuffled order. This is sampled implementation comparison, not a proof of Python equivalence or a local SPL program test.

## Remaining trust boundary

Still required: exact token account/mint/PDA validation and physical account lifecycle, wide checked arithmetic for a real Rust implementation, signed transaction authentication, actual token transfers and rollback, dependency/authority validation, local program differential execution, formal refinement and independent code/theorem/security review. The verified model does not guarantee Solana transaction inclusion, real principal recovery or safety beyond the stated assumptions. No actual mint selection, mainnet funding, deployment or irreversible freeze. Research artifacts are unsigned. The existing npm advisories remain open.

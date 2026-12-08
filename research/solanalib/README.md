# THUS × Solanalib — research workspace

This intentionally separate Lake project pins the official Solana Foundation model at `06f9e500a973055139810516bd23f39697799794`, reviewed 2026-12-08. It uses official Lean 4.34.0 and upstream's Mathlib dependency. The production THUS Lean 4.36.0-thus.1 package and its manifest are unchanged. Do not copy `.olean` files across those toolchains.

## Build (requires elan, network and disk space)

```sh
cd research/solanalib
elan toolchain install leanprover/lean4:v4.34.0
lake update
lake build
lake env lean ThusSolanaResearch.lean
```

This compatibility probe imports the upstream runtime, contract vocabulary, Pinocchio token specs and worked System transfer example and asks Lean for the latter's axiom dependencies. It has not been built in the packaging environment. It adds no new checked theorem to the production proof manifest. Commit the generated `lake-manifest.json` after validating the workspace to lock transitive dependencies.

## Next proof boundary

1. Model the exact pinned Meteora DBC and DAMM instructions that THUS uses (including rounding, account ownership, signer/writable flags, CPI and failure/rollback).
2. State a refinement relation between THUS's integer fee model, Solanalib's account state and actual decoded program input/output. Start with a transfer, then one swap, then graduation; use pre/post-state snapshots from version-pinned fixtures.
3. Prove fee conservation, bounded output, locked liquidity invariants and rejecting incorrect authority against those semantics. Differentially test the executable model against LiteSVM and Agave; tests are evidence, not proofs of binary equivalence.
4. Tie evidence to program ID, executable hash, deployment slot, model/toolchain commits, theorem identifiers and assumptions. A new program build invalidates prior binary-specific evidence.
5. Independently validate proofs and review compiler/runtime correspondence before any new mainnet program holds funds.

Sources: [Solanalib README at pinned commit](https://github.com/solana-foundation/leanprover-solanalib/blob/06f9e500a973055139810516bd23f39697799794/README.md), [worked example](https://github.com/solana-foundation/leanprover-solanalib/blob/06f9e500a973055139810516bd23f39697799794/examples/SolanalibTest/Examples/CheckedTransfer.lean).

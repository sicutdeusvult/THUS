# THUS × Solanalib — research workspace

This intentionally separate Lake project pins the official Solana Foundation model at `06f9e500a973055139810516bd23f39697799794`, reviewed 2026-12-08. It uses official Lean 4.34.0 and upstream's Mathlib dependency. The production THUS Lean 4.36.0-thus.2 package and its manifest are unchanged. Do not copy `.olean` files across those toolchains.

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

## THUS Machine 0.1.0-dev.1

The new executable checks supplied numeric conservation and graduation witnesses. `system_transfer_passes` connects the conservation predicate to the official runtime model's successful System transfer theorem. This is a modeled instruction boundary, not a proof of transaction admission, fees, live account state or Meteora sBPF. The graduation predicate checks the numerical partition, including the modeled 0.2% bound; it does not authenticate observed amounts or establish arbitrary swap correctness.

```sh
bash check-machine.sh
.lake/build/bin/thus-machine conserve 121 121
.lake/build/bin/thus-machine graduation 100000 10000 180 89820
```

Exit 0 means the supplied numbers satisfy the selected predicate; exit 1 means they do not, and exit 2 means invalid input. No keys, RPC, transactions, deposits or validator operations. CI must successfully build the pinned dependency, audit the three named theorems, replay the library with leanchecker, and check positive and negative executable cases before any release. The generated Lake lockfile must be reviewed and committed before calling the research package reproducibly released. No production theorem counts change.

# THUS Machine 0.1.0 — offline research

THUS Machine is a separate executable Lean research package. It uses official Lean 4.34.0 and the Solana Foundation Solanalib commit 06f9e500a973055139810516bd23f39697799794, with ten exact dependency revisions committed in lake-manifest.json. It does not replace the production THUS Lean 4.36.0-thus.3 kernel or its 115 launch theorems. Never copy compiled Lean libraries between these toolchains.

## Build and verification

From this directory on Linux x86-64, install the pinned toolchain through elan. Run:

```sh
elan toolchain install leanprover/lean4:v4.34.0
bash check-machine.sh
```

Use the committed lockfile; do not run lake update as part of a release build. CI verifies the official Lean archive's SHA-256, compiles the package and compatibility probe, replays the Machine library through leanchecker, checks the axiom dependencies of eight named theorems against propext, Classical.choice and Quot.sound, runs the CLI's positive/negative/boundary tests and verifies every checked-out dependency against the lock. The package script creates a Linux x86-64 archive containing the native executable, source, lockfile, audit and unsigned build record, with individual and archive checksums. CI tests the extracted executable. This is a reproducible build recipe; bit-for-bit independent rebuild equivalence and cryptographic artifact attestation are not claimed. A successful CI run is required before calling the package released.

## CLI

```sh
.lake/build/bin/thus-machine identity
.lake/build/bin/thus-machine conserve 121 121
.lake/build/bin/thus-machine graduation 100000 10000 180 89820
.lake/build/bin/thus-machine fee-check 1001 300 970 25 5 1 1
.lake/build/bin/thus-machine transfer 100 20 7 1 1 1
```

Exit 0 means the supplied numeric predicate holds or the modeled instruction succeeds and passes conservation; exit 1 is a rejected witness or modeled instruction; exit 2 is malformed command input. All values are raw decimal integer amounts, not decimal SOL values. The transfer and fee commands accept individual u64 amounts. Aggregated totals are natural numbers and serialized as decimal strings to avoid JSON number precision loss.

- conserve checks equality of supplied totals.
- graduation checks accounting, the modeled Meteora deduction cap and the locked portion bound. It does not recover the configured platform percentage or establish actual graduation execution.
- fee-check takes gross, basis points, net, trading/partner fee, protocol fee, referral fee and whether a referral was named (0 or 1). It checks exact constant-bps ceil rounding and floor allocations from THUS's specified fee model, and conservation. This does not cover dynamic schedules, swap pricing or bytecode equivalence.
- transfer takes source balance, destination balance, amount, signer flag, source-writable flag and destination-writable flag (flags 0 or 1). It calls Solanalib sysTransfer on two distinct synthetic, empty-data, System-owned accounts and a fixed System program account with one lamport. The output shows modeled balances before/after and total conservation. The signer flag is supplied input, not a cryptographic signature check. Failed modeled calls report an error and do not claim a committed post-state. No transaction admission, fee payer, real account decoding, rent enforcement, CPI, live RPC or network consensus is modeled by this command.

The eight audited Machine theorems characterize the numerical checks, fee conservation and rounding, and connect successful modeled System transfers to conservation, including rejection of a missing signer flag. They are separate research theorems, not additional production launch proofs.

## Trust boundaries and sources

The fixed synthetic account layout follows Solanalib's [CheckedTransfer example](https://github.com/solana-foundation/leanprover-solanalib/blob/06f9e500a973055139810516bd23f39697799794/examples/SolanalibTest/Examples/CheckedTransfer.lean) (Copyright 2026 Harmonic / Solanalib Contributors, Apache-2.0; see upstream LICENSE). The executable uses the pinned [System model](https://github.com/solana-foundation/leanprover-solanalib/blob/06f9e500a973055139810516bd23f39697799794/packages/solanalib-runtime/Solanalib/Runtime/System.lean) and [conservation theorem](https://github.com/solana-foundation/leanprover-solanalib/blob/06f9e500a973055139810516bd23f39697799794/packages/solanalib-runtime/Solanalib/Runtime/Transfer.lean). Fee arithmetic is based on the THUS production lean/Thus/Fee.lean specification. This package does not prove correspondence to Rust compiler output, actual Solana bytecode, or a full runtime. The next Simulator milestone should add authenticated, version-pinned state-transition fixtures and differential comparisons against real SVM execution; no new program should hold funds without independent security review and proof/implementation correspondence.

No wallet, keys, transaction submission, custody, validator voting or mainnet deployment.

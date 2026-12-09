# THUS Mainnet Replay — exact-image research gate

## Scope

Read-only capture of an exact program image is the first step from our financial specifications and local model comparisons toward verification of deployed bytecode. This module is separate from the live launchpad, Farm, Guard service and transaction construction. It does not execute the Stake ELF or any other program, prove an instruction result, verify consensus, authenticate an RPC response, or establish that a deployed program is secure. No production key, wallet, stake delegation, deposit or transaction submission.

## Pinned upstream evidence

- Lean Directory, [lean-stake-model](https://github.com/kaylum54/lean-stake-model/tree/4516bd81ead4d65c6b9053912b02fe7b95b83ac7), Apache-2.0. Its README reports 108 model theorems, all 18 instruction models, 90 hand cases and 36,004/36,004 stage-2 differential matches against a pinned mainnet Stake ELF using Mollusk 0.18. These are upstream results, not THUS results. The model uses decoded account state. Its coverage notes identify gaps, including 26 successful instruction cases that fail the post-execution rent check. See CONTRACT.md and results/s2/coverage-notes.md in that exact source revision.
- Stake program: Stake11111111111111111111111111111111111111. The source contract records a read on 2026-12-08, context slot 478972514, loader-v3, no upgrade authority, deployment slot 443232000, 212,056 bytes and the SHA-256 in stake-pin.json. These are a reference pin; THUS must fetch its own observation and compare the entire byte region, including trailing zeros. Never substitute a normalized digest or a different binary if the pin fails.
- The reported newer Deactivate kernel experiment (8,966 VM steps, 160 syscalls, 48 seconds, no native_decide) is not present in the inspected stake-model revision. Do not claim to have reproduced it. An equivalence proof linking its alternative stepper to the reference SVM is still reported as open.
- Asymmetric Research, [lean-svm](https://github.com/asymmetric-research/lean-svm/tree/4b2128c4b277dc7b3f54b4cb57f711cc53f7833a), separates Svm.Spec and Svm.Exec, with executable refinements, conformance fixtures and mainnet replay tools. It has a distinct nightly toolchain (nightly-2026-11-17). Its pinned p-token example's Refinement/Image.lean and Refinement/Check.lean distinguish ordinary kernel-checked refinement proofs from closed native_decide certificates. THUS must audit each dependency of any new theorem before claiming kernel-only evaluation. No third-party source is copied or executed by this initial gate. Review the licenses and toolchain compatibility before importing dependencies.

## Use

From the repository root with Node 22 and pinned npm dependencies installed:

```sh
node --test research/mainnet-replay/stake-observe.test.mjs
node research/mainnet-replay/stake-observe.mjs capture ./stake-observation
node research/mainnet-replay/stake-observe.mjs verify ./stake-observation/observation.json
(cd stake-observation && sha256sum --check SHA256SUMS.txt)
```

The output directory must not already exist. Default transport is the public Solana mainnet-beta RPC; THUS_READONLY_RPC_URL may select an authorized HTTPS endpoint locally. Do not put credential-bearing URLs in logs or source. Requests are limited to getGenesisHash and getMultipleAccounts. The canonical program and ProgramData PDA are read together in one reported finalized context at or after the pin's minimum context slot. The script checks cluster identity before and after capture, owner and executable flags, pointer, deployment slot, absent authority and exact code length/hash. It writes the captured account bytes, ELF, identity report and checksum only after every gate passes. RPC errors, rate limits, unsupported layouts, changed padding or a changed binary are errors, never a successful observation. Public RPC may be unavailable from CI. Offline verification checks internal consistency and the reference digest, not live authenticity or freshness. The observation is unsigned and can be fabricated by someone who knows the pinned bytes. Independent RPC comparisons and authenticated provenance are separate future work.

See Solana's [getMultipleAccounts](https://solana.com/developers/docs/rpc/http/getmultipleaccounts) and [program deployment](https://solana.com/developers/docs/core/programs/program-deployment) documentation.

## Next milestones

1. Reproduce the pinned upstream stake-model hand cases and axiom audit under its own Lean 4.36.0 workspace, then use a reviewed isolated Mollusk harness with the captured ELF and deterministic fixture inputs. No external code execution with production credentials.
2. Pin the Asymmetric SVM spec, executable refinement and toolchain in a separate workspace; capture full instruction inputs, sysvar/feature configuration and pre-state. Replay the same successful and rejecting Stake instructions and compare exact account bytes, errors and return data. Do not substitute current accounts for historical transaction pre-state.
3. Add a kernel-evaluable bounded instruction stepper only if needed. Prove a one-step refinement theorem under explicit feature, memory, loader and syscall assumptions, then lift it to finite traces. Check the ELF-to-Lean input linkage, audit the full transitive axiom set and replay the proof independently. A one-case closed equality is not universal program correctness.
4. Bind future THUS Farm/DEX local program binaries to their specification via a reviewed refinement and state decoding, real SVM differential execution and adversarial account/authorization cases. Keep deployment, funding and irreversible authority removal behind independent review and separate approval.

For a later Validator workstream, distinguish these facts in every receipt: exact byte identity, provenance of the observation, runtime/feature scope, tested execution correspondence, kernel proof result, universal refinement status, and consensus verification status. A green identity check does not imply any of the later claims.

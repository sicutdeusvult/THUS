# THUS Stake Execution — research candidate

This extends the merged Mainnet Replay identity gate. It does not replace the THUS Lean .3 production toolchain, Machine's Lean 4.34 Solanalib workspace or any live trading code. No new stake, transfer, validator vote, financial contract or authority changes.

## Reproduction gate

We use Lean Directory's [lean-stake-model at 4516bd81](https://github.com/kaylum54/lean-stake-model/tree/4516bd81ead4d65c6b9053912b02fe7b95b83ac7) (Apache-2.0) without modifying its code, and its pinned [Stake source interface at 4cf7a41](https://github.com/solana-program/stake/tree/4cf7a41c977ebc525f241ebf19e7fbe3f6fed3b5). The interface is used by the local harness; the program executed is the exact mainnet ELF, not a Rust rebuild. The published 108 model theorems, 90 hand cases and 36,004 stage-2 comparisons are upstream evidence, not THUS results until reproduced.

Pins are in pins.json: official Lean 4.36.0 archive length and SHA-256, Rust 1.98.1, original Cargo.lock blob, Mollusk 0.18.1, Solana runtime 4.4.2 and sBPF 0.24.0, source commits, seed 20261208, exact ELF hash and length. The Lean workspace is separate from all existing production and research toolchains. We retain upstream attribution and license in the evidence bundle.

The new workflow first runs seven local verifier unit tests and captures a fresh finalized Stake observation through the existing exact-identity gate. The separate replay job does not check out the private THUS repository. It receives only public observation bytes and the authored research drivers. Public source and toolchain dependencies are fetched before compiling/running upstream code; cargo uses the original lockfile and frozen/offline builds. Compilation, Lean audit and execution are run as the ordinary hosted-runner user inside a distinct network namespace with a clean environment. If isolation is unavailable, the job fails rather than falling back to an unrestricted run. This reduces exposure; it is not a proof of sandbox security or a review of every transitive dependency.

The first bounded run requires:
- Lean build and leanchecker replay of StakeModel.Theorems2; all 108 named axiom reports with only propext, Classical.choice or Quot.sound.
- All 90 upstream hand cases with exact output count.
- Local Mollusk ELF smoke execution, 3,600 generated stage-2 cases and four named hand cases. All 18 instruction classes must appear; both success and rejection must occur.
- An independent exact-integer Python comparator checks every unique case ID in order, record counts, success/error, decoded stake state, all reported other accounts and return data. It rejects missing records, duplicate IDs, missing fields, harness panics and mismatches. Rent rejection after raw program success is reported separately, never presented as successful transaction commit.
- Evidence includes pin manifest, toolchain versions, upstream lockfile and license, original observation identity, audit, fixture inputs, both decoded result streams, coverage report, comparator output and SHA-256 manifest. No upstream executable is distributed in this artifact.

The workflow can also be manually dispatched with full_suite=true to request 36,000 generated plus four hand cases. The bounded run must pass first; resource limits or mismatches are blockers, not permission to change the pin or skip checks. On pull requests the verifier tests run without duplicating live RPC and heavy external builds; the dedicated branch push is the actual execution gate.

## What this does not prove

The Lean model works on decoded account state. Its theorem audit does not establish that the mainnet binary implements the model for every input. Mollusk executes actual deployed bytes in a synthetic instruction environment, not a historical mainnet bank. Its raw program result is distinct from full runtime admission and post-execution rent checks. This comparison checks the fields that the pinned harness emits, not equality of all raw post-account bytes. It neither evaluates the Stake ELF in Lean's kernel nor implements Asymmetric's stepper-equivalence theorem.

Next: capture raw account bytes and explicit runtime/feature assumptions in a reviewed harness, pin and build Asymmetric Research's separate nightly SVM workspace, compare a selected Deactivate instruction with an exact ELF/state linkage, then prove a bounded stepper refinement and audit its transitive axioms. The reported upstream fast kernel stepper is not present in the inspected stake-model commit. No claim of reproducing the 48-second experiment, consensus, or safe-to-fund Farm/DEX is made. Mainnet access here is read-only. Independent code/theorem/security review remains required before deploying or freezing financial programs.

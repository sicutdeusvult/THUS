# Final automatic-activation production review handoff — 2026-12-10

**Review target is frozen; no new Farm features.** Exact production-bound source artifact 16440106062 from [run 48620231364](https://github.com/sicutdeusvult/THUS/actions/runs/48620231364), head 67e61036e8ea095133424ad03aa4ad4895dca721. All eleven applicable workflows at that head succeeded; binder fixtures 6/6. Latest application baseline is 91a708084ed3c3b0a2f78cd113499a33c9952fc0. The independent review and compilation guard remain open; this is development evidence, not an independent security audit.

Original unsigned archives verified by the development assistant (ZIP SHA-256):
| Artifact | SHA-256 |
|---|---|
| 16440106062 production review source | b8ce96a8159e9f78163825bea5b0985a8ed4700eecf457bfe7ea629a07bbfd1f |
| 16438689815 combined Clock observation | 9e6d80eea89aa3ded78f43672b2460eb368d28088318928911d7daed89ef503e |
| 16439383393 canonical local build | 80358a1f77bbd1d8b45e3881d44f18434ed68dfccfbc55dcdcf3ac1c03824188 |
| 16437659136 local runtime evidence | 4ff1f6007ac3396d0645cc17a70d5747fc2dcfdb36539f8ee641a351b31f25a7 |
| 16437638623 original build inputs | f7b8ee6272db40dced1de9c25f274d36d914d9beaf0f4bab04a9062b5b4b0e11 |

Independently checked all 106 original input manifest members, all eight draft SHA-256 values and reconstructed every draft source byte from the exact application inputs (sbf-root.rs maps to research/farm-program/native-plan.rs per the V2 source map). Only two public identity constant replacements and the unconditional compile_error were permitted; all other source bytes match. No Cargo manifest in review ZIP. Canonical local ELF 135248 bytes, SHA-256 0297152da4b968888b6674e4a46267208d29a974d56efb84eb58d25f24c037cf; runtime reports match. Terminal 80-byte THUSCLS3 state retains activation 1800000000 in the synthetic capacity fixture; 59860000000000 paid + 140000000000 recovered = 60000000000000 raw. All 14 capacity terminal rejection hash pairs and 33 supplemental rejection hash pairs match. Five actual local suites passed, zero skips; Machine 48616839079 14 native tests, 2932 differential comparisons. These do not prove universal binary correctness.

Latest verified historical public observation: slot 479905647, Clock 1796928441, capture skew -1 second, raw observation SHA-256 eb59590fc9f1f3da9cb76cb9028584b71a8c29d28e2ee22ed4aaeef32376ba56. The existing read-only combined preflight now includes the approved fixed treasury ATA in the same finalized batch (11 accounts, combined schema 2; historical schema 1 evidence retained). It reuses the already tested fixed-recipient verifier; absent or incompatible ATA fails closed and raw evidence is preserved, with no account creation, signing or funding. This is the existing production identity gate, not a new contract feature; new observation pending CI. No proof of key possession or rent exemption from this check. Fresh observation still required before an actual release.

Independent reviewers must use the above automatic-activation source, actual current proof/dependency artifacts and scoped review requirements below, not the historical fixed-date/pre-recovery verifier as the final target. Review the permissionless full-reserve activation policy, immutable stored Clock, late exits and terminal recovery. Confirm the dedicated program key role locally; no private key disclosure. Separately authorized reviewed local production build and exact binary runtime/reproduction still required, followed by separate explicit deployment and reserve-funding approval. No current reviewer sign-off or approval is asserted. No live operations.

---

## Historical development evidence and review requirements

# Automatic activation verified local baseline (2026-12-10)

Exact head 91a708084ed3c3b0a2f78cd113499a33c9952fc0 passed all eleven applicable push/PR workflows. [Runtime run 48616838933](https://github.com/sicutdeusvult/THUS/actions/runs/48616838933) passed all five actual local SBF suites, no failures or skips. Independently downloaded canonical/replica/runtime artifacts 16439383393, 16438681894, 16438067848 and 16437659136, matched all four published ZIP digests, compared all three entire ELFs byte-for-byte, and matched source-head files and runtime report ELF identities: 135248 bytes, SHA256 0297152da4b968888b6674e4a46267208d29a974d56efb84eb58d25f24c037cf. Machine run 48616839079 passed 14 native V2 tests and 2932 comparisons (2904 accepted, 28 rejected). Evidence is unsigned local research.

The source-only binder now pins the verified automatic-activation baseline. Production source edits are limited to public program/mint constants and unconditional compile_error; no START substitution. Scheduled review dates reject, while raw Clock owner/layout/slot/skew and all identity gates remain. A successful fully funded bootstrap fixes the activation timestamp; bare deployment does not activate or fund anything. A party able to fund the entire reserve could activate before the intended sponsor. Production dates are not preselected; actual start/end remain unknown until bootstrap. Prior fixed-date review and audit artifacts below are historical. New binder and Clock tests/observations pending CI; no production binary, independent review, program-key possession or deployment/funding approval established.

---

# Activation policy update (2026-12-10)

The owner selected automatic activation instead of a scheduled UTC date. The exact previously verified feature-frozen source below uses a compile-time start. This change replaces it with the immutable actual Clock timestamp of the first **successful, fully funded** bootstrap. Bare executable deployment does not fund or activate the Farm. Permissionless full-budget bootstrap remains unchanged; a party able to fund the entire reserve could activate before the intended sponsor. No automatic funding, transaction signing, deployment or authority change is approved.

The economic state transition and all reward, principal, delay and terminal rules remain unchanged. The new 80-byte active/terminal account versions THUSFRM3/THUSCLS3 retain all former offsets and append the positive checked Unix activation timestamp at offset 72. All relative time uses that stored start, with checked subtraction; pre-activation and regressed timestamps reject. Terminal recovery retains the start, and no existing operation can reset it. Old 72-byte fixtures are not a supported migration input; no production Farm has been deployed. Existing five actual SBF suites and native differential corpus are adapted to the new layout and exact same economic expectations. In the actual lifecycle suite a complete failed bootstrap rolls back at an earlier time, a later successful bootstrap fixes the start, an earlier Clock at a higher slot rejects, and a duplicate bootstrap after a day of accrual cannot reset it. Different fixture activation timestamps exercise the same compiled program. Native tests cover invalid activation times, arbitrary valid bootstrap times, old versions, and terminal timestamp preservation. No new workflow or unrelated proof goal.

This change invalidates the historical production source binding and binary evidence for the final candidate. The existing guarded binder is deliberately **not repinned before exact-head runtime verification**; it rejects the changed application blobs. Once the existing build/proof/runtime gates pass, replace the fixed-date binding with automatic activation and refresh the review package using the actual new verified artifacts. Independent review and separate deployment/funding approval still mandatory. No live operations.

---

## Prior verified fixed-date candidate (historical)

# THUS Farm V2 — final feature set and release review target

**Current target: terminal recovery included.** The pre-recovery package below is retained solely as historical evidence. It does not describe the final Farm. No further speculative features are in scope for the initial release. Independent reviewers must review the exact final production configuration and executable before separate deployment/funding approval.

Verified local source head: [f3b85c6](https://github.com/sicutdeusvult/THUS/commit/f3b85c607ac9f9b9a0d210d13ee5bbaa51a441d1). All 11 applicable workflows passed (15 successful checks, 2 intentionally skipped PR-only public observation jobs). [Actual runtime run 48609209248](https://github.com/sicutdeusvult/THUS/actions/runs/48609209248): five suites, no failures or skips, including three supplemental terminal campaigns. Local ELF 134504 bytes, SHA-256 bd2a9a19753b33803a57bd9dbf36ca56a8c1882ef90cfb749afc9b15cb4512d8, identical across two clean replicas and canonical artifact, no normalization. Development assistant independently downloaded all five original build/runtime archives, matched ZIP checksums, checked 106 input manifest members and all application/dependency blob identities included in the source binder. Terminal edge reports match the same ELF: empty-existing-recipient and empty-missing-recipient recover 60000000000000 raw each, late user paid 109500000000 raw and recovered 59890500000000 raw; 9+9+15 rejection hash pairs match. This is unsigned local research evidence, not signed attestation or independent audit.

Current evidence (download original ZIP bytes, do not repackage):
| Run | Evidence | Artifact IDs |
|---|---|---|
| 48609209248 | build inputs, replicas, canonical binary, runtime | 16436050564, 16434168389, 16433994810, 16434744593, 16435811739 |
| 48609209301 | budget, wallet policy, ledger, terminal recovery and native | 16435723340, 16435052465, 16434508141, 16434503130, 16435267247 |
| 48584067225 | prior combined finalized identity/Clock | 16421184711 |

Machine run 48609209301 passed ten recovery audit targets with permitted axioms, 14 native V2 tests and 2932 native/BigInt comparisons. Prior 32 budget/wallet/aggregate V2 targets remain required. Machine artifact metadata is referenced here; do not confuse it with independent reviewer replay. Independent reviewers should reproduce exact source and tests, including the conditional zero-principal-to-empty-book lemma and actual runtime correspondence assumptions.

Approved economic and recipient policy unchanged: 60M THUS, 164M concurrent cap, 36.5% simple annual rate, 365 days, 300k–500k per wallet, seven-day delay, claims while waiting; no forfeiture or admin principal access. Terminal tag THUSCLS2, one exact PDA-signed recovery of credited unused rewards only after end and zero liabilities. Fixed treasury owner SGvis4P8y1DnB4iSZy4mWjvxV7B5xz5REC2FqwZCZxD; canonical production THUS ATA Fw8B6zYswVJ61pWkjYZmSXw25MNXaSXuK3P5x9DFQphh. No caller-selected payout, no donation or principal recovery. Review recipient authentication, persistent close, no reopening, liability and timing checks, rollback, and conditions for late exits and terminal liveness.

The existing V2 binder now pins the exact final verified eight Rust sources, dependency inputs and selected treasury configuration; it verifies the already embedded treasury constant against the approved public address and preserves both terminal modules byte-for-byte. Existing source-draft workflow and existing six fixtures are updated, not a new feature or proof gate. Source-only output binds production program and mint, retains unconditional compilation guard and null dates. Next: choose actual campaign dates, confirm dedicated program key role, verify actual treasury account and refresh public identities before release, obtain independent code/theorem/security/dependency review and exact production-specific compilation/reproduction/runtime evidence. Separate explicit deployment and funding approval remain required. No live operations performed or authorized.

---

## Historical pre-recovery record (superseded release target)

Historical status: evidence consistency checked; independent reviewers not assigned. The following original verifier and artifacts apply only to the pre-recovery source.

## Review target and exact evidence

The local V2 application source and dependency baseline is cab4f9a85a2b71f0ef04dbfacfc55c998590c02d. The guarded, production identity-bound draft was generated at 22c85be65e3dc99386f8e6f59f229e3df3a332dc; its dates remain unset. The latest read-only snapshot was captured at 7ba35ad8472881d489b5812c2d9a713714e6b38a. All ten applicable workflows at the latter head passed, including actual public Clock observation and eight offline tests.

Download the original ZIPs from these runs, retaining original bytes; rename locally to github-actions-artifact-<ID>.zip if the download UI uses another name. Do not unpack/repackage them for the verifier.

| Run | Evidence | Artifact IDs |
|---|---|---|
| [48570437416](https://github.com/sicutdeusvult/THUS/actions/runs/48570437416) | Locked build inputs, two clean replicas, reproduced ELF, four runtime reports | 16417226051, 16417871378, 16417601806, 16417421329, 16415909076 |
| [48573799720](https://github.com/sicutdeusvult/THUS/actions/runs/48573799720) | Guarded production source draft | 16418896197 |
| [48584067225](https://github.com/sicutdeusvult/THUS/actions/runs/48584067225) | Combined finalized account batch and Clock | 16421184711 |
| [48584078695](https://github.com/sicutdeusvult/THUS/actions/runs/48584078695) | Budget, wallet/claim/delay, aggregate ledger audits and V2 native comparisons | 16422249127, 16424450129, 16424165486, 16422019553 |

Run from a trusted checkout:

    python3 research/farm-release/audit/verify_v2_review.py /path/to/original-zips

The stdlib-only checker uses exact ZIP SHA-256 pins, reads bounded members without extraction or execution, checks the complete input manifest and the three identical local ELFs, and independently reconstructs the exact allowed source edits (program/mint, unset START, unconditional build guard). It also independently decodes raw mint, Token ProgramData and Clock bytes, checks all 36 rejected transaction hash pairs, expected report counts and key rollback witnesses, and exact named axiom audit reports and native source linkage. A different or missing archive fails closed. It verifies historical evidence consistency, not cryptographic provenance, new kernel replay, an independent security audit, actual mainnet bytecode or present-day address vacancy. Archive expiry is a blocker for this exact historical reproduction, not permission to substitute a newly packaged archive.

On 2026-12-10 the development assistant ran the checker against all 11 downloaded original archives successfully, with 104 manifest members, three identical 122928-byte local ELFs (SHA-256 1e4df39b20c940210e8e29ad4610941e00e1d6653f112e12b55eabfdbf95e8b9), six guarded source files, 2653 accepted Farm transitions, 36 expected rejections, six SPL/ATA repairs, 2932 native comparisons and 32 named V2 audit targets. A corrupted ZIP and a missing ZIP were each rejected in separate local tests. The checked script SHA-256 is aa24a48a7cebfd3f5958de9988352f6aecd159d31a936f9aa67a885fc2f8eeb9. These are development checks, not independent review sign-offs.

At slot 479854587 the six proposed addresses were absent, the raw legacy mint had six decimals and no mint/freeze authority, raw supply 955061853968500, and immutable legacy Token ProgramData matched the 108600-byte ELF pin. Clock Unix time 1796917489 (2026-12-10 15:44:49 UTC), capture skew 0 seconds. Public RPC evidence is unsigned; the exact snapshot is historical. No claim of present vacancy, proof of possession or consensus.

## Independent reviewers: required work (all open)

Reviewers should be independent of the code authors. Report scope, exact commit and file hashes, tool versions, reproducer/test outputs, severity, assumptions and unresolved findings. A code change invalidates affected review scope and requires re-review. Record actual results, never mark a gate passed based on this checklist alone.

- **Runtime and account security:** review canonical seeds, program/owner/signer checks, fixed instruction ABI and exact privileges, account allocation/assignment, rent, lifecycle, all possible token authority/layout changes, delegate and close-authority recovery, PDA signing, CPI and post-state checks, replays/tombstones, aliasing, malicious prefunding, arithmetic/compute/resource exhaustion and actual rollback. Review that runtime token executable identity is assumed from canonical program and observation; pre/post hash equality is not a universal proof of runtime semantics. Specifically examine whether a third-party close authority can indefinitely obstruct eligible withdrawal; previous successful recovery required its cooperation. Verify ordinary and compound exit liveness under stated conditions. Audit global clock regression behavior, including global last accepted time and recovery, rather than assuming clock accuracy.
- **Theorems and specification:** independently rebuild and replay all 32 V2 audit targets plus existing ledger proofs on the pinned Lean toolchain. Inspect propositions and transitive axiom allowlist. Check correspondence assumptions: canonical owner-specific wallet selection, exact ledger reachability, rounding, scaled accrual, conservation, time clamping and budget caps. The current proofs establish preservation of an accounting projection; they do not prove universal Rust/SBF binary correctness or unconditional progress. Review the gap between byte state and mathematical state and whether stronger refinement or adversarial tests are necessary.
- **Dependencies, toolchain and reproducibility:** review exact reviewed registry archives, licenses/notices and host/target build graphs; rerun current advisory screening and inspect actual build scripts and pinned compiler provenance. Historical dependency review covered local execution, not independent production clearance. Rebuild from clean isolated inputs, verify exact unnormalized ELF and all test/proof logs, retain source linkage. Signed release provenance remains separate from unsigned research archives.
- **Economic policy and lifecycle:** approved economics: fixed 60M THUS, 365 days, 36.5% simple full-term rate, 164M concurrent cap, 300k–500k per wallet, seven-day request delay, continuing accrual until exit or term end, cumulative claims. Confirm users' principal and reward liabilities remain separate; no promise of return beyond the assumptions. Per-wallet is not per-human Sybil protection. One active position, no top-ups, partial exits or request cancellation/reset are initial design choices. Review permissionless bootstrap (any eligible sponsor funds exact whole reserve), no subsequent credited funding, no admin withdrawal. The present design has **no sweep** of unused rewards or unsolicited excess tokens: even the entire reserve could remain inaccessible if no eligible positions accrue rewards. Do not approve on the assumption the owner can recover it. If a treasury return is desired, design/prove/test a new restricted lifecycle after the user selects policy and recipient, and re-review the new source; do not introduce a discretionary withdrawal path.
- **Production configuration and operational safety:** confirm dedicated program key role locally (no private key disclosure), separate payer/upgrade authority plan, agreed start/end Unix instants and sufficient lead for review and deployment. Refresh combined read-only identity, exact dependency and Clock preflight. Independently review final source binding, remove compile guard only in a separately authorized reviewed build, reproduce and execute the exact production-specific binary in isolated local runtime with production public identities and synthetic balances. Confirm current proof and security gates, no material unresolved findings, and no existing production liquidity/custody changes. Require separate explicit approval for deployment, funding, authority change or immutability; no action from an audit artifact.

## Open user decisions

The program address is proposed, not proof of key possession. Confirm the dedicated key role, never transmit the keypair. Choose a future start date after independent review and deployment readiness. Decide whether unspent rewards remain locked or whether a separately reviewed, fixed-destination, post-campaign recovery mechanism is needed. The 60M reserve is not funded by this handoff. No date, treasury recipient, new admin permission, or deployment authorization has been inferred.

## Changed terminal implementation needs fresh review inputs

The historical pre-recovery source and evidence pins above are not the current release target. At 886b03d a new local terminal instruction and two conditional zero-principal/empty-book theorem targets were added. The guarded binder must continue to reject changed or missing source files; it must not emit a purported production draft omitting native-terminal.rs or runtime-terminal.rs. Once the full-capacity and supplemental terminal runtime gates pass, pin actual new artifacts/source identities, expand the exact file inventory to both added Rust modules, independently inspect the evidence, regenerate the source-only review draft with dates unset until agreed, and request fresh independent code/theorem/security/dependency review. No old evidence or local review receipt constitutes independent approval for this new executable.

# THUS 0.7.0 release acceptance

This release candidate starts from the live 0.6.1 code. It changes no deployed Solana programs, wallet signing, custody or launch economics. Production deployment is a separate acceptance gate. The official [4.36.0-thus.3 release](https://github.com/sicutdeusvult/thus-lean/releases/tag/v4.36.0-thus.3) was published 2026-12-08 23:54:49 UTC after the upstream Linux tests, 19 THUS checks, and signed archive/identity/check-record verification in [release CI](https://github.com/sicutdeusvult/thus-lean/actions/runs/48171263806). The tag resolves to `1b0551075007bd5ee7bbc2844e9f955ab95973b8`; all 12 source hashes and 115 theorem declarations are unchanged from .2. This development branch now pins the published archive of 611045284 bytes, SHA-256 `0366f96b648e2952e2971017d0bc7f1f1d625c38506cd306fa1616b48b863d52`. Consumer CI must independently verify the attestation (including source digest), rebuild the model, kernel, menu and manifest together, and run all regression tests with pinned local chain fixtures. Do not merge until the new build and reviewed research lockfile pass. Generated artifacts from the old build are not represented as .3 artifacts. The release acceptance requires existing certificates, price and market display regressions, production build and chain fixtures; preserve old certificate version records.

## Portable evidence receipts

GET `/api/engine/receipt/<id-or-mint-or-pool>` downloads JSON with the original certificate source, reported proof state, certificate hash comparison, historical chain readback and server toolchain pin. The receipt payload has a versioned deterministic JSON SHA-256 digest (not a signature).

```sh
thusctl receipt thus-73baxg > evidence.json
thusctl receipt-check evidence.json
thusctl receipt-check evidence.json <independently-obtained-payload-sha256>
```

An intact receipt can still report incomplete or differing evidence. The CLI does not authenticate the issuer, execute Lean or refresh chain state. A matching self-contained digest alone can be recomputed by someone who edits the receipt. Obtain a trusted digest separately and independently review/recheck the certificate and current on-chain state. Do not run untrusted Lean sources outside a real sandbox. The existing native CLI remains the proof checker.

## THUS Machine 0.1.0-dev.1

See `research/solanalib`. Its own CI verifies an executable numerical witness checker and a bridge to Solanalib's System transfer theorem; it does not deploy contracts, run a consensus validator or claim binary equivalence. The reviewed transitive dependency lockfile is committed; CI checks each checkout against the lock. Build completion and artifact review are research acceptance gates, not production verification.

## Pre-release CI evidence — 2026-12-09

Before finalizing the package version, exact development head `ddee10911e4c73c91e0d2d733d5bdd4b81bd3432` and base `9d6964f867f9b821687adcc19aac5976d90ba2f6` passed the push and PR Engine suites (164/164, zero skips or failures), the legacy certificate check, the 115-theorem audit and the locked Machine build. The PR merge test used `9c79ea0aa53a4cc9e2cc9e06529ecad6084666ab`.

- [Engine PR build](https://github.com/sicutdeusvult/THUS/actions/runs/48230299338) and [push build](https://github.com/sicutdeusvult/THUS/actions/runs/48230292593)
- [Machine PR build](https://github.com/sicutdeusvult/THUS/actions/runs/48230299549)
- Engine generated artifact SHA-256: `8dc665eb31c07c193706d44ed554003bb1ba1afc67458a8066cce9af6a284354`; Machine artifact SHA-256: `4ec664303f24a3ab20fe35a239110eb2de05e8c4c727fe416274492b3c268599` (GitHub-reported digests).

The npm dependency graph is identical to the existing main branch apart from package release version metadata. npm ci reports 14 advisories (7 moderate, 7 high); they require separate dependency triage, and this release does not claim a clean security audit. No blind dependency upgrades or suppressed checks are part of the version finalization.

The final 0.7.0 version commit must pass the same workflows on its exact head and base before merge. After Render auto-deploy, verify deployed release identity, kernel, health, SOL/USD, market data and a read-only receipt request. Do not equate local model tests or receipt integrity with a fresh mainnet proof or deployed bytecode verification.

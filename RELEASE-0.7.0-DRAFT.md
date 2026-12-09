# THUS 0.7.0 development

This branch starts from the live 0.6.1 code and is deliberately not deployed to mainnet. Production on `main` remains unchanged. The official [4.36.0-thus.3 release](https://github.com/sicutdeusvult/thus-lean/releases/tag/v4.36.0-thus.3) was published 2026-12-08 23:54:49 UTC after the upstream Linux tests, 19 THUS checks, and signed archive/identity/check-record verification in [release CI](https://github.com/sicutdeusvult/thus-lean/actions/runs/48171263806). The tag resolves to `1b0551075007bd5ee7bbc2844e9f955ab95973b8`; all 12 source hashes and 115 theorem declarations are unchanged from .2. This development branch now pins the published archive of 611045284 bytes, SHA-256 `0366f96b648e2952e2971017d0bc7f1f1d625c38506cd306fa1616b48b863d52`. Consumer CI must independently verify the attestation (including source digest), rebuild the model, kernel, menu and manifest together, and run all regression tests with pinned local chain fixtures. Do not merge until the new build and reviewed research lockfile pass. Generated artifacts from the old build are not represented as .3 artifacts. The release acceptance requires existing certificates, price and market display regressions, production build and chain fixtures; preserve old certificate version records.

## Portable evidence receipts

GET `/api/engine/receipt/<id-or-mint-or-pool>` downloads JSON with the original certificate source, reported proof state, certificate hash comparison, historical chain readback and server toolchain pin. The receipt payload has a versioned deterministic JSON SHA-256 digest (not a signature).

```sh
thusctl receipt thus-73baxg > evidence.json
thusctl receipt-check evidence.json
thusctl receipt-check evidence.json <independently-obtained-payload-sha256>
```

An intact receipt can still report incomplete or differing evidence. The CLI does not authenticate the issuer, execute Lean or refresh chain state. A matching self-contained digest alone can be recomputed by someone who edits the receipt. Obtain a trusted digest separately and independently review/recheck the certificate and current on-chain state. Do not run untrusted Lean sources outside a real sandbox. The existing native CLI remains the proof checker.

## THUS Machine 0.1.0-dev.1

See `research/solanalib`. Its own CI verifies an executable numerical witness checker and a bridge to Solanalib's System transfer theorem; it does not deploy contracts, run a consensus validator or claim binary equivalence. Build completion, transitive dependency lockfile, and artifact review remain separate research acceptance gates.

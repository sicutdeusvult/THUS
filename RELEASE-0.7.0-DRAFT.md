# THUS 0.7.0 development

This branch starts from the live 0.6.1 code and is deliberately not deployed to mainnet. Production remains pinned to the published 4.36.0-thus.2 archive until the official .3 release is available and its signed provenance has been verified. Do not copy the trial archive checksum into the production pin. Rebuild the model, kernel, menu and manifest together when moving the pin. The release acceptance requires existing certificates, price and market display regressions, production build and chain fixtures; preserve old certificate version records.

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

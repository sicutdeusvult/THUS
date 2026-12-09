# THUS Guard 0.1.0 — read-only observation candidate

The /guard page, GET /api/guard and thusctl guard report RPC-reported finalized observations. No keys, signing, transaction submission, authority changes or launch hold-policy changes. The existing watch and nightly program-test coverage are independent and unchanged.

## Program identity

The three pinned program IDs are read on the configured cluster. Guard checks genesis before and after each scan. For an upgradeable program, it derives and validates its canonical ProgramData PDA and re-reads both accounts in one finalized RPC response, validating loader ownership, executable flags, pointer, context slot and metadata. The old final BPF loader is supported separately. Other loaders are reported unavailable. Both a full executable-region hash (including trailing zero allocation) and the existing normalized executable SHA-256 and length are recorded. The normalized match compares to the pinned release test build, not a signed build or arbitrary proof of bytecode. Upgrade-authority absence is a fact about that loader observation, not a system-wide immutability or safety guarantee.

## Token configuration

Each scan batches at most the newest 64 distinct registered launch mints on the configured cluster, and shows coverage and exclusions. Only the initialized, fixed-length legacy SPL mint layout is decoded. Compare supply as a decimal integer string, decimals and absence of mint/freeze authorities with the recorded launch plan. Token-2022 and other owners are explicitly unsupported. Changes in supply may be legitimate burns and are observations, not evidence of exploitation. Existing Engine pool plan readback is linked and labeled confirmed; it is not upgraded to finalized by this monitor. Vault balances, token-account delegates, token extensions, withdrawal progress and solvency require later protocol-specific Guard policies.

## Polling and persistence

THUS_GUARD=0 disables the scanner. THUS_GUARD_MINUTES defaults to 15 and is bounded to 5–60. Start the first background scan after a minute or when requested; concurrent requests share one scan and cannot bypass the interval. The endpoint returns the current cached view, with scanning and freshness explicitly shown. Observations expire after twice the scan interval and become historical immediately when a subsequent observation fails. Missing data cannot become a match or authority assurance. Each account observation has its own reported context slot; this is not a globally atomic snapshot. RPC errors are summarized without leaking endpoint details. RPC honesty, configured same-cluster failover, finality and clock accuracy are assumptions.

Keep a bounded history (60 events) of differences between successful observations, including authority-only changes, deployment slot, normalized/full hash, owner, supply and mint/freeze flags. Persistence is local and unsigned; on restart it is used only as a prior baseline, not a fresh result. No recorded change does not establish that no change occurred between scans.

## Acceptance

Unit fixtures require finalized calls and nonregressing context slots, canonical pointers, strict mint parsing, accurate authority-only and padding drift, persistence and stale/failed observation behavior, bounded coverage and the CLI's read-only route. Existing Engine regression, browser and Lean tests remain mandatory. No program is deployed/frozen or funded by Guard, and no existing on-chain authority is touched. Independent review, a protocol-specific invariant policy and proof-to-code correspondence remain requirements for THUS Farm.

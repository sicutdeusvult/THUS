# THUS 0.5.2 — market data and responsive UI

Version 0.5.2 fixes the strict TypeScript build error in the 0.5.1 polling hook. All market and pagination changes are retained.

This update changes the market reader and UI, not Lean's rules, launch economics, wallet signing, or deployed programs. Keep the existing persistent `THUS_DATA_DIR` (including `coins.json`, `configs.json`, proofs, and media).

## What was repaired

- Blank `THUS_TAPE_RPS`, `THUS_TAPE_SECONDS`, `THUS_TAPE_BACKFILL`, and `THUS_TAPE_KEEP` now use their documented defaults (5 calls/s, 15 seconds, 5,000 transactions, 20,000 retained trades). Previously a blank string was treated as zero and clamped to the minimum (e.g. only 10 transactions/trades).
- An inaccessible pool or failed overview no longer stops all indexing. Trade reads continue from recorded pool addresses, with per-pool retries, fair bounded work, and independent holder refreshes. The server checks signatures periodically even when a price marker is unchanged. Read-only market indexing can start once the correct cluster is verified, independently of transaction preparation readiness and reconciliation.
- Read-only history/token-account methods try configured alternate RPCs on provider JSON-RPC errors; HTTP rate-limit and timeout handling remains in place. Holder search requests are paced; failed refreshes preserve the last successful count. An unsupported full token-account query falls back to the largest token accounts and is labeled a lower bound when incomplete.
- Current market cap is taken from the pool when available (including the graduated pool); estimated/old values are labeled. Available indexed volume/trade count is shown as a lower bound until history is complete. Unavailable data is not replaced with invented trades, candles, or holders.
- Polling no longer replaces an in-flight response with another interval request, and GET requests time out after 25 seconds. The chart and holder/trade views indicate retrying or stale data instead of silently appearing empty.
- Markets: 24 coins per page (URL `page`), filter/search/sort before pagination; trades: 20 per page with cursor navigation, latest page live; holders: 20 ranked account-owner rows per page, including labeled pool/curve balances where present. Full holder enumeration requires RPC support. The market grid uses four columns at desktop widths >=1280px, three at mid-size, two from 390px where appropriate, and one on narrower phones. Scrollable trade tables retain all columns; touch controls, holder rows, and reduced-motion behavior are improved.
- Explicit `script-src 'self'` retains the existing CSP's protection. Conflicts between MetaMask and another extension's injected `window.ethereum` are external to this application, not proof of an RPC data failure. Disable redundant wallet extensions for diagnosis; do not weaken CSP.

## Deploy on Render / a Node host

1. Replace the source files with this release. Use Node >=22, run `npm ci`, `npm run build`, and `npm start` (Render's existing build/start commands can remain). Do not overwrite or delete the persistent disk.
2. Confirm `THUS_CHAIN=mainnet` for your existing mainnet launches. In the host environment, set `THUS_TAPE=1` and retain `SOLANA_RPC_URL` as a private mainnet RPC endpoint. Set `SOLANA_RPC_URLS` to optional comma-separated **same-cluster** backup endpoints. The provider needs `getSignaturesForAddress`, `getTransaction` with `jsonParsed` and version 0 support, `getProgramAccounts` with token-mint filters, and `getTokenLargestAccounts` / `getMultipleAccounts` for fallback. Public or restricted-tier RPCs may not support these methods or historical transactions. The keys must stay server-side.
3. Set `THUS_TAPE_RPS=5`, `THUS_TAPE_SECONDS=15`, `THUS_TAPE_BACKFILL=5000`, `THUS_TAPE_KEEP=20000` as a starting point (adjust to actual provider limits and history). Set `SOLANA_RPC_TIMEOUT_MS=10000` or a suitable provider-specific timeout.
4. After deploy, visit `/api/markets/status` on your domain. It reports whether the tape is enabled/running, last pass time, cached trade count, history/holder error counts and RPC call/error/limit counts without exposing endpoint addresses or keys. Check Render logs for retry messages. Then open `/api/coins?limit=24&offset=0` and a listed coin's `/api/coins/<id>/trades?limit=20`, `/api/coins/<id>/candles?step=60`, and `/api/coins/<id>/holders?limit=20&offset=0`. `pending: true`, `historyError`, and `holdersError` indicate incomplete/unavailable data rather than an empty market. `more: true` in holder responses means a lower-bound count; in trades it means another indexed page is available.
5. The release preserves existing tape files. If the old configuration truncated the history or stored broken cursors, schedule a maintenance restart and **back up/rename only** `<THUS_DATA_DIR>/tape` while the server is stopped. Start again to rebuild the tape from chain. Do not remove `coins.json`, configs, media, or the rest of the disk. Rebuilding can take time and provider credits; missing archival history cannot be recovered from an RPC that does not serve it.

## API additions

- `GET /api/coins?limit=24&offset=24&sort=cap&phase=graduated` (returns total after filtering, global totals unchanged).
- `GET /api/coins/<id>/trades?limit=20&before=<cursor>` (or `offset` for simple clients); missing cursors return an empty page rather than restarting at newest.
- `GET /api/coins/<id>/holders?limit=20&offset=20` (returns `count`, `total`, `offset`, `top`, pending/error flags). The no-query legacy route still returns the top 20.
- `GET /api/markets/status` (aggregate diagnostic counters).

## Verification

The dependency-free USD/toolchain test suite passed (7 tests). All edited JavaScript modules pass `node --check`; all frontend TS/TSX files pass TypeScript transpilation syntax checks. The new reliability tests exercise independent retries, holder paging, cursor/offset paging, preview market paging, RPC fallback, and blank environment defaults. They were run locally with minimal mock SDK imports because npm registry DNS failed (`EAI_AGAIN`); this is not a real SDK integration test. Full `npm ci`, type checking, production bundle, live RPC/mainnet tests, and browser viewport tests must still be run on a connected host. No deployed service or transaction was modified.

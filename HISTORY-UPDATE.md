# THUS 0.5.3 — history RPC and SOL/USD hotfix

The 0.5.2 screenshot confirms live pool state and holders, while `/trades` reports `historyError: true`. That establishes the failing server path, not the underlying provider error. The old tape discarded the original exception. This update adds safe failure diagnostics and a separate read-only history connection. It does not configure LaserStream subscriptions, change wallet signing, or migrate any on-chain program.

## Deploy on Render

- Keep your persistent data disk and `/data` intact. Do not delete the coin registry or reset the tape as an initial troubleshooting step.
- `SOLANA_RPC_URL` must be a Solana JSON-RPC HTTPS endpoint on the correct cluster, e.g. `https://mainnet.helius-rpc.com/?api-key=YOUR_KEY` for mainnet. Do not put a LaserStream gRPC or WebSocket URL here. All optional `SOLANA_RPC_URLS` must be on the same cluster.
- The historical reader has independent retry/cooldown state and a minimum 30-second timeout. It requests JSON-parsed transactions directly, opting in to transaction version 1 without attempting binary v1 decoding through the old trading SDK. The existing swap-event decoder is unchanged.
- Start conservatively with `THUS_TAPE_RPS=2` while troubleshooting. This paces tape calls, not every RPC request from the service. Tune against your actual Helius plan and total request volume.
- If `THUS_USD_URL` is set to the retired `lite-api.jup.ag` host, remove it or replace it with `https://api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112`. The updated default is the new host. Optionally add `THUS_JUPITER_API_KEY` from the Jupiter developer portal. Keep it server-side; it is sent only to the official HTTPS Jupiter host.
- Deploy normally with `npm ci && npm run build`; no new npm dependencies or frontend changes are required.

## Diagnose after deployment

Open `/api/markets/status` and look at `tape.historyFailures` and `historyRpc`. The history failures include coin ID, curve/pool side, method and safe error category plus a numerical RPC/HTTP code when available. They do not contain raw provider messages or API keys. The old `rpc` counters still describe the primary RPC connection.

In Render Shell, from the project directory:

```sh
node scripts/history-doctor.mjs THUS
```

This reads the actual pool addresses from the existing registry, checks genesis, requests ten recent signatures per pool, then requests one successful transaction at max supported version 0 and 1, for each configured endpoint. It never writes to the chain or disk and prints no endpoint keys. A successful recent probe does not establish that the entire historical backfill succeeds.

- HTTP 429: rate limiting; check overall RPC request rates and credit usage.
- HTTP 401/403: key or access restriction; verify the URL and provider account.
- RPC -32015: unsupported transaction version. A successful version 1 probe with a failed version 0 probe confirms this for that transaction.
- RPC -32601/-32602: method unavailable/invalid parameters.
- Timeout or unavailable: endpoint/network availability and cooldown; check Helius metrics.
- Both probes succeed but history is still failing: examine the per-side diagnostic and investigate older transactions, RPC response shape or event decoding rather than assuming a rate limit.

Live LaserStream streaming and paginated Helius getTransactionsForAddress backfills are separate future improvements, not features of 0.5.3. Mainnet verification requires the user's RPC and deployed registry. Mocked tests are not live chain tests.

# THUS 0.6.0 — Lean Engine and developer tools

## Upgrade from 0.5.3

This is a non-custodial, read-only verification and discovery layer over the existing launchpad. No change to production Lean source/manifest, launch economics, signing, wallet custody, DBC or DAMM program IDs. Keep the existing Render `/data` disk and RPC credentials. Deploy on a review branch or staging service first. `npm ci && npm run build` remains the build command; `node server.mjs` remains the start command. Do not merge until the CI build passes.

## SOL/USD 429

Jupiter is the preferred source. The price is display-only, never used to calculate trades, fees or proofs. When Jupiter fails, try Coinbase Exchange SOL-USD and Kraken SOLUSD in order. All requests are server-side, single flight, with one normal refresh per minute, 5-second provider timeouts and exponential per-provider cooldown; Retry-After and Jupiter's reset header extend cooldowns. Last successful estimate is kept in `sol-usd-v1.json` in THUS_DATA_DIR (if writable) and expires in ten minutes. Never fabricate a price. The `at` field denotes time observed by THUS, not a historical candle's own price. Coinbase responses must have a recent trade timestamp. Clients no longer resurrect expired startup data.

```env
THUS_USD=1
THUS_USD_FALLBACK=1
# Optional, not required for public fallback feeds:
THUS_JUPITER_API_KEY=your-key
# Unset THUS_USD_URL for the standard Jupiter URL (old Jupiter Lite URLs migrate automatically).
```

Remove any old or malformed custom `THUS_USD_URL`; a valid custom HTTPS URL is still supported if it returns Jupiter's price response shape. Set `THUS_USD_FALLBACK=0` to restrict the service to its primary source. No key is sent to Coinbase or Kraken. Inspect `/api/prices/sol` for `price`, provider HTTP failure, retry time and observation timestamp; status never exposes URLs containing keys. A 429 at all providers still means the app must use a bounded cached estimate or SOL only. Public providers can have their own outages/geographic restrictions. Docs: [Jupiter limits](https://developers.jup.ag/docs/portal/rate-limits), [Coinbase ticker](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-ticker), [Kraken ticker](https://docs.kraken.com/api-reference/market-data/get-ticker-information).

## Tools

Open `/engine` on desktop or mobile. The engine dashboard surfaces native kernel identity, manifest coverage, market indexer status and USD provider health. The explorer searches the THUS registry by name, ticker, ID, mint, original pool or graduated pool. An evidence receipt distinguishes the stored launch-model/certificate check, the exact SHA-256 of local certificate bytes versus the recorded digest, and a fresh observed config/mint readback. A chain read is unavailable if old, missing or malformed. Existing program checks remain in Proofs. The inspector does not claim independent RPC trust or new proof execution, and the original pool/config/mint comparison does not prove all graduated-pool invariants. Markets adds trade-count and holder sorting; existing pagination and trading UI remain. No wallet is needed for evidence or quotes.

New read endpoints:

- `GET /api/engine/status` (schema 1, kernel, proof counts, chain and market history status, price and Foundation workspace metadata)
- `GET /api/engine/inspect/:id-or-mint-or-pool` (schema 1, evidence receipt)
- `GET /api/prices/sol` (rate-limited provider health and price)

The native `thus` command from [THUS Lean](https://github.com/sicutdeusvult/thus-lean/releases/tag/v4.36.0-thus.1) is separate. The network-facing `thusctl` is dependency-free Node.js 22+, and may be run from the project directory without installing dependencies:

```sh
export THUS_URL=https://YOUR-THUS-HOST
node cli/thusctl.mjs status
node cli/thusctl.mjs price
node cli/thusctl.mjs markets holders 1
node cli/thusctl.mjs inspect thus-73baxg
node cli/thusctl.mjs trades thus-73baxg 1
node cli/thusctl.mjs holders thus-73baxg 1
node cli/thusctl.mjs candles thus-73baxg 900
node cli/thusctl.mjs quote thus-73baxg buy 1000000000 300
node cli/thusctl.mjs certificate thus-73baxg > certificate.lean
node cli/thusctl.mjs hash certificate.lean
# Install local executable if desired; avoid overwriting the native thus binary:
npm link
thusctl help
```

Market/trade/holder pages are bounded; offset pages may shift as trades/holdings change. Existing API cursor support remains. `verify` returns 0 only for all three positive server-reported observations, 1 for explicit mismatch, 2 for missing or incomplete evidence. It is not a local Lean verification. A downloaded Lean file may execute elaborator code; inspect it first and run the native `thus check` only in an isolated, trusted environment without credentials. Use the exact pinned toolchain and compare the expected certificate digest obtained independently. `hash` checks bytes, not mathematical truth. CLI `quote` returns data only, no transaction is constructed/signed/submitted. Raw amount for buys is lamports; sells use raw token units. Slippage range 1–5000 bps matches the server.

## Research architecture

* `thus-lean` tag v4.36.0-thus.1, commit `72bbcaea3635ee50396d3c8c39a9fb529e489f82`: preserves the upstream proof checker according to its identity record, plus theorems, native CLI, strict mode and audit. Source identity is not bit-for-bit binary identity. Keep its native checker separate; consider cross-check with an independent Lean kernel.
* [Foundation Solanalib](https://github.com/solana-foundation/leanprover-solanalib) commit `06f9e500a973055139810516bd23f39697799794`: Agave 4.3.2 model and 55 crate families (selected functions), contracts, source/conformance evidence and theorem audits. Experimental. Separate Lean 4.34.0 workspace in `research/solanalib`; no production proof integration claimed.
* [Yakovenko lean-svm](https://github.com/aeyakovenko/lean-svm): LCNF to sBPF compiler; upstream explicitly marks research only and not audited for production custody. Use devnet, pinned sources, differential tests and independent review before any value-bearing deployment. Its example helper theorems are not full end-to-end equivalence.
* [Yakovenko lean-svm-jit](https://github.com/aeyakovenko/lean-svm-jit): JIT, reference lowering proofs and optimizing Rust path. Verify proof coverage of the path actually executed before claiming runtime correctness.
* [Asymmetric Research lean-svm](https://github.com/asymmetric-research/lean-svm): executable SVM model with conformance/replay and refinement. AGPL-3.0; assess license obligations before integrating or modifying for network use. No code copied into this release.

### Roadmap / release gates

1. **Proof-linked explorer**: build independent certificate provenance checks against metadata, immutable program hashes, model versions, axiom audits and observations. Add independently fetched RPC confirmations and program upgrade alerts.
2. **Data plane**: replace N+1 RPC backfill with Helius `getTransactionsForAddress` in bounded pages (100 full transactions); retain standard fallback. Add LaserStream live ingestion as a separate worker; persist cursors, handle reconnect/replay, confirmed vs finalized/reorgs, deduplicate by signature and instruction index. Only count actual verified swap effects; expose coverage. [Helius historical data](https://www.helius.dev/blog/introducing-gettransactionsforaddress). The existing v0.5.3 history reader is unchanged in this release. `/api/markets/status` and `node scripts/history-doctor.mjs THUS` still diagnose RPC failures. No claim that LaserStream is integrated.
3. **Formal DEX / replay observer**: use the isolated Foundation workspace, bind THUS model assumptions to actual program semantics, and add differential replay of real transaction fixtures. A read-only observer is not a Solana voting validator. Never run untrusted Lean programs in the public web process.
4. **Experimental native programs and validator**: separate repository and devnet; verify instruction lowering, runtime boundaries, economic math, executable reproducibility, security audits. A voting validator additionally needs consensus, networking, state storage and fork choice; don't treat a JIT as a complete validator. No new mainnet contracts or vote accounts in 0.6.0.

## Verification boundaries

Run `node --test tests/usd.test.mjs tests/engine-view.test.mjs tests/cli.test.mjs` locally without npm dependencies. CI runs production TypeScript/Vite build and the focused tests; full SDK-dependent suite and Lean research workspace need installed dependencies. Real providers, mobile browser and the live Render service have not been verified in this environment. No private RPC keys are included.

# THUS Launchpad 0.6.1 — source release candidate

December 8, 2026. **Not a prebuilt or published release.** This archive contains the full launchpad source plus the exact .2 proof sources and a mandatory rebuild. The previous binary/menu/manifest are intentionally absent; do not copy any old generated artifacts into a deployment and claim 115 proven theorems. No production transaction, program upgrade, GitHub push or Render deployment was performed by the preparer.

## SOL/USD: four providers, no single point of failure

The old log (`the price source answered 429`) came from the legacy single-provider reader. Render's earlier logs identified `lite-api.jup.ag`. The new deployment at 16:37 UTC on December 8, 2026 already reported `api.jup.ag`, but still used the .1 kernel. The current price revision identifies itself as `0.6.1` and uses Coinbase → Kraken → Bitstamp → Jupiter by default. Change the order with `THUS_USD_PROVIDER_ORDER`. All prices are display-only; the chain's quotes, launch calculations and signing are independent. Sources are requested sequentially, with single-flight requests, per-provider exponential cooldown, Retry-After handling, 60s refresh interval, a persistent last-good cache (`sol-usd-v2.json`), and a hard ten-minute expiry. Coinbase trade time and Bitstamp ticker time are preserved rather than restamped. Kraken and Jupiter use observation time; that is not proof of the time of the underlying trade. Price errors are logged in aggregate no more than once every 15 minutes. A transition to a successful source is logged. No credentials in status or logs. If all providers fail, USD may legitimately be unavailable.

Use these Render Environment settings:

```
THUS_USD=1
THUS_USD_FALLBACK=1
THUS_USD_PROVIDER_ORDER=coinbase,kraken,bitstamp,jupiter
```

Remove `THUS_USD_URL` if defined (an explicit override gets priority). Keep your existing Jupiter key private; it is optional when other providers work. Only send it to the exact Jupiter origin. Leave the RPC and wallet configuration unchanged. In Render Shell, run:

```
node scripts/price-doctor.mjs
curl -fsS http://127.0.0.1:${PORT:-10000}/api/prices/sol
curl -fsS http://127.0.0.1:${PORT:-10000}/api/health
```

Doctor probes each provider once from the actual service's network without touching the persistent price cache or exposing keys. Price status includes `revision`, `providers`, `lastError`, `retryAt` and `price`. The health route reports `release`. If the service is on a different port, use the actual `$PORT`. If all providers fail, do not report the USD feed as repaired until one succeeds. Bitstamp schema: https://www.bitstamp.net/api/ .

## Lean .2: source synchronization and reproducible build

Release https://github.com/sicutdeusvult/thus-lean/releases/tag/v4.36.0-thus.2 . Tag commit `5abf64f04b5122a8d2e5ccfb2999fa9d5ed69ee1`. All 12 Lean source hashes match the published `thus/Thus.sha256`. Three added graduation theorems cover the modeled 0.2% Meteora deduction from the pool's portion, conservation of the three portions, and the 99.8% lower bound on the locked portion. `Model.lean` now calls the same graduation definitions rather than duplicating the calculation. No change to the deployed protocol, wallet signing, market cap math, liquidity balances, or fee settings. Existing records/certificate hashes are not rewritten; the .2 upstream release reports compatibility with .1 certificates. A genuine .1 fixture is included in CI to independently test that claim for the launchpad.

### Recommended: CI first

1. Copy the full source onto a review branch, commit and push. Preserve repository history. The `Engine build and regression tests` workflow downloads the .2 toolchain and verifies the signed GitHub build record, builds native proofs and binaries, builds the frontend, runs focused tests plus kernel/proof/chain-unit tests, independently repeats `lean:verify`, and checks the archived .1 sample. Check every CI step; the workflow is supplied but has not run in this environment.
2. Download its `thus-lean-0.6.1-generated-artifacts` artifact after green CI and restore its contents into the corresponding `lean/` paths. Commit the regenerated `lean/manifest.json`, `lean/menu.json`, `lean/bin/linux-x64/thus-kernel` and `lean/bin/linux-x64/thus-model` (preserve executable permission). This lets the next build skip rebuilding if all gates pass and runtime Lean is not separately required.
3. Test on devnet/staging before merging to main. Check Render environment `THUS_KERNEL`: remove a stale override or point to the exact rebuilt shipped binary. Do not remove `THUS_REQUIRE_KERNEL`. If `THUS_LEAN_CHECK=1`, keep it enabled and ensure `LAKE` points to the pinned .2 distribution at runtime. The app prefers a built-in `.cache/lean-toolchain` installation if present, otherwise the environment's `LAKE`. The full checker must not run against .1.

### Render build

Your existing `npm ci && npm run build` command now invokes `prebuild` and the release gate. It uses the official .2 binary archive with a pinned SHA-256 and length. If a valid compiled release is not present, `prepare-lean.mjs` installs the approximately 611 MB compressed (roughly 3 GB unpacked) toolchain in the checkout `.cache/lean-toolchain`, not `/data`, rebuilds both programs, compiles the library, runs Lean's axiom audit and writes new artifacts. The build host needs Linux x86-64, curl, tar with zstd, adequate build disk, CPU and network. CI requires GitHub CLI provenance verification; Render by default verifies the pinned archive checksum, not a separate Sigstore attestation. `THUS_VERIFY_ATTESTATION=1` additionally requires `gh` and credentials with permission to verify the public release. `THUS_LEAN_ARCHIVE` may point to a local copy with the exact same digest. `THUS_BUILD_LAKE` is an explicit trusted local toolchain alternative (checks version and source identity, does not independently attest the binary). Runtime `THUS_LEAN_CHECK=1` requires the .2 toolchain to remain available in the deployed artifact or separately installed. Do not put the toolchain on your 1 GB persistent data disk. Render build storage must be sufficient. If the build cannot finish, keep 0.6.0 live and apply the separate price-only hotfix until CI generates the artifacts. Do not bypass the gate or replace the manifest with fabricated proof counts.

```
npm ci
npm run build
npm run prepare:lean -- --check
npm test
```

Startup on mainnet/devnet rejects missing, stale or mismatched kernel/manifest/model. Release status should show `0.6.1`, `.2`, and 115/115 proven only **after** a successful build. If the existing `THUS_KERNEL` path points to an old binary or to a different build, remove the override or use the verified shipped binary. Preserve `/data`, the existing 14 launches and caches. No reset or relist is required.

## Tests performed here

24 focused dependency-free tests passed (10 price, 4 Engine, 4 CLI, 3 release pin, 3 toolchain). Source lint found 115 declarations and all tagged hashes matched. New and modified JS files passed `node --check`. No live provider test, complete npm frontend build, Lean proof replay, full chain tests, CI attestation validation or Render deployment was performed. npm offline installation failed for an uncached package and registry/GitHub DNS were unavailable. No Lean executable is installed here. The .2 upstream release's own checks are not a substitute for the launchpad rebuild. This is a source candidate, not an already-green production release.

## THUS Lean .3

Develop separately from the .2 tag, after the launchpad candidate is accepted. Keep the upstream kernel unchanged. Add local diagnostics, signed-artifact checking, certificate digest/verification, and eventually model execution tooling; leave network commands in `thusctl`. Native `.3` must pass existing strict mode, nanoda/leanchecker, release identity, compatibility and attestation checks before publication. No .3 tag has been created.

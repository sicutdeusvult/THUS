# THUS DEX Lab 0.1.0 — research candidate

A native Lean executable for a hypothetical constant-product pool, separate from the live Meteora trading interface. It never uses wallets, RPC or transaction submission.

For positive reserves x,y, gross input g, and fee b in basis points (0..10000):
- fee = ceil(g*b/10000)
- effective input n = g-fee
- output o = floor(y*n/(x+n))
- post reserves (x+g,y-o), retaining the fee in the input reserve.

The executable rejects zero reserves/input/output, excess fee rate, output below the supplied minimum, and post balances exceeding u64. Lean uses unbounded Nat, so no intermediate overflow is modeled; an eventual Rust implementation must prove checked arithmetic and multiplication width. Eleven theorem targets cover fee bound, exact rounding and conservation, output and reserve product, same-pool immediate round-trip, proportional redemption, and progress/safety of admitted quotes. These are separate research proofs, not new production launch theorems. Round-trip excludes intervening transactions, additional flows, arbitrage and external costs. Proportional redemption assumes valid shares and does not specify their issuance, ownership or chain-level redemption liveness.

Run from research/solanalib: bash check-dex.sh. Example: .lake/build/bin/thus-dex quote 1000 2000 100 30 180. Redemption: .lake/build/bin/thus-dex redeem 1001 2001 3 10.

Outputs are decimal strings, inputs are raw u64 integers, status 0 indicates an admitted modeled calculation, 1 rejection, 2 malformed input. Before a new contract can hold funds: complete LP issuance and account lifecycle specification, authorization, exact mint/token/vault constraints, withdrawal progress, actual runtime implementation/differential tests, formal correspondence, independent review and separate deployment approval. The Farm workstream remains a separately funded, single-sided candidate as described in THUS-FARM-SPEC.md.

The packaged CI evidence is unsigned; no production contract is deployed or frozen.

## Browser lab and differential evidence

The standalone /dex-lab page uses a separate BigInt implementation without API/config/wallet providers. CI compares the actual compiled Lean executable with browser arithmetic on deterministic and boundary inputs, and checks real Chromium local calculation and responsive layouts. This is model-level differential evidence, not a test of a deployed AMM.

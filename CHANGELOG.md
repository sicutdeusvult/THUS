# Changelog

## 0.2.0, on chain

A server now runs in one of two ways. With `THUS_CHAIN` unset it is the preview it was. With `THUS_CHAIN=devnet` or `mainnet`, a launch is a coin on Solana.

- **The launch.** One transaction, built from the plan Lean's kernel program printed and from nothing else, and signed by no wallet but the creator's: the coin, a pool in Meteora's Dynamic Bonding Curve program and, the first time a set of numbers is used, its pool config. A launch the kernel program has not checked is refused, and a server on chain does not start without the kernel program: there is no mirror on this path.
- **Block 0 at 88%, in the pool.** The pool's own fee schedule starts at 88% and is at the coin's tax one block later, or over 10, 20 or 30 minutes with a Shield. What the pool charges is held to what Lean says, to the lamport, by the tests.
- **Read back.** After a launch lands, the pool, its config and the coin's mint are read from the chain and set next to the plan, 43 rows. A coin is called proven only when Lean checked it and every row agrees. A pool that differs is listed as such, and its config is not used again.
- **No key on the server.** The server builds a transaction, a wallet signs it, and the server sends only what it built: the same instructions, in order, for the same payer. The platform's fee wallet is known by its address alone.
- **The wallet signs first.** Every transaction is handed over with no signature on it. The address of a new coin signs only what the wallet returned, so a wallet may add its own guard or budget instructions, as Phantom asks of a transaction with several signers.
- **Pool configs beforehand.** `npm run configs:create` makes the config of every tax and Shield on the menu, about 0.008 SOL each. A launch whose config exists creates the coin and its pool only: under 900 bytes, two signers, the same cost for every creator. Without it, a launch brings its config along.
- **Who is paid, written into the pool.** The creator's side of every fee is the pool's own number, and the creator claims it from the pool. The platform's side waits for the fee wallet. A claim costs the network fee and nothing more.
- **Trading.** Buys and sells on the curve, and on the DAMM v2 pool after graduation, with a quote before every button. A buy that would overshoot the end of the curve takes only what the curve still sells.
- **Graduation.** By Meteora's keeper or by anyone, from the coin's page. All liquidity is locked for good, shared the way the fees are, to one rounding unit of Meteora's.
- **Lean.** 110 theorems in 12 files, up from 99. New: `Thus/Graduation.lean` (the raise is divided exactly), `Launch.OnChain`, `ChainPromises` and the theorem `thus_onchain` (7 promises for a coin on chain), the falling fee as the pool program's own Q64 arithmetic, and `buyer_pays_at_least_8448` (what Meteora's referral leaves of Block 0). The kernel program is 0.2.0 and prints a chain plan with `chain 1`.
- **The site.** A wallet through the Wallet Standard, with deep links into wallet apps on a phone. New launch with a picture and links; a coin's page with its live fee, a trade panel, who is paid, graduation and the pool next to the plan; a page for the platform's fees. The site carries no Solana library: a transaction travels as bytes.
- **When the chain is out of reach.** The server listens before the chain has answered, the list of coins never waits for it, and whatever needs it says so in words within milliseconds once an endpoint is known to be down. An RPC endpoint that fails rests, and the server asks again by itself.
- **Pictures.** A coin's picture is kept on the server and, with a Pinata key, pinned to IPFS when a launch is built with it. Pictures nobody launched with are removed after six hours, and the store is bounded by a setting and by what the disk has free.
- **For the operator.** `npm run chain:doctor` (is this machine ready? sends nothing), `npm run rehearse` (two real launches on a running server, held to what Lean says), `npm run configs:create`, `npm run fees:claim`, `npm run keypair`. New pages in the docs: On chain, Deploy.
- **Tests.** 62, up from 25. The chain tests run against Meteora's own builds of its two programs in a local chain (`npm run chain:fixture`), and skip themselves where that is missing.

Not in this build: the Guard and the Vault as programs on chain (both stay proven as models), a fee split between several wallets on chain, a chart and a trade history.

Not done from where this was built: nothing has been sent to devnet or to mainnet, and no wallet app has signed one of these transactions. `docs/deploy.md` is the way there.

## 0.1.0, the preview

The first build of THUS.

- **Lean.** A package of nine modules and 99 theorems, checked by Lean 4.36.0 on Lean's own three axioms only. One theorem, `thus`, proves the 20 promises of `Promises` for every launch that satisfies `Launch.Valid`.
- **Block 0 at 88%.** `Thus.Block0.bps = 8800`. A swap in the creation block pays 88%, the next block pays the tax, and the pool's first-swap exception is off. With a Shield the fee starts at 88% and falls to the tax over 10, 20 or 30 minutes.
- **The kernel program.** `thus-kernel`, compiled from `lean/Main.lean`: it decides whether a launch is stated well, works out the numbers that go on chain for it, and writes its certificate. Shipped built for Linux x64.
- **The mirror.** The same arithmetic in JavaScript, for the numbers shown while typing and for a machine without the kernel program. Held to the kernel program by a test on 2,100 launches, and labelled wherever it answers.
- **The site.** Home, New launch, Launches, a page for each launch, Proofs with every source, and Docs. A side column on a wide screen, a bar under the thumb on a phone. Checked from 320 to 1440 px wide.
- **The server.** One Node process, no framework: the API, the built site, and one file for the list of launches.

Not in this build: the chain. A launch is checked and listed, and nothing is sent anywhere.

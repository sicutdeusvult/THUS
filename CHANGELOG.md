## 0.7.0 — release candidate

- Pin the signed THUS Lean 4.36.0-thus.3 distribution, rebuild the native kernel/model, menu and manifest together, and retain compatibility with the archived .1 certificate.
- Portable evidence receipts, deterministic SHA-256 integrity checking and CLI export/check commands. A receipt hash is not an issuer signature or a fresh proof or chain observation.
- Isolated Machine research executable, axiom checks and exact transitive dependency lock; no deployed program equivalence or consensus claims.
- Complete local chain regression suite with corrected LiteSVM test runtime, HTTPS-only pricing fixtures and isolated market history retries.
- No changes to deployed Solana contracts, wallet signing, launch economics or custody. Publication and Render smoke tests are separate from CI.

## 0.6.1 — source release candidate

- Synchronize theorem sources with THUS Lean 4.36.0-thus.2; mandatory build gate regenerates proof manifest, menu and native binaries.
- Price Engine: exchange-first fallback, Bitstamp backup, separate quote and observation timestamps, versioned diagnostics.
- No changes to deployed Solana programs, transaction signing or launch economics.

# 0.6.0 — Lean Engine

- Display-only SOL/USD fallback, cooldown, persistent cache and freshness checks.
- Read-only Engine dashboard, launch evidence explorer, `thusctl` CLI and additional screener sorting.
- Pinned isolated Solanalib research workspace and build regression workflow.
- No production Lean, wallet, launch economics or on-chain program changes.

## 0.5.3 — archival RPC diagnostics and Jupiter migration

- Separate history retry state from trading RPC, use read-only raw JSON-parsed archival transactions with v1 opt-in, and expose sanitized per-side RPC failure codes.
- Migrate the default SOL/USD endpoint to api.jup.ag with an optional server-side key.
- No change to wallet signing, launch rules, or cached tape format.

## 0.5.2 — strict TypeScript build hotfix

- Narrow caught errors before reading their messages in the polling and async hooks. Fixes TS2339 without relaxing strict TypeScript settings or changing market indexing.

## 0.5.1 — market reliability and compact responsive pages

- Fixed blank tape configuration defaults; independent trade/holder refresh with bounded, fair per-pool retries and read-only RPC fallback.
- Market, trade and holder pagination; compact four-column desktop cards and adaptive phone layout; sequential polling and explicit partial/stale states.
- Added `/api/markets/status` and regression coverage. See [market update and deployment notes](MARKET-UPDATE.md).

# Changelog

## 0.5.0

The front page is the markets: every coin with what it is worth, how it was launched and what its day was, all read from the chain. A coin's own page fits on a screen, with a chart.

- **The front page lists the coins.** `/` opens on every coin launched here, the largest market cap first, as cards or as rows. A coin shows its picture, what it is, its badges, its market cap, how far it moved in a day, the SOL traded, its holders and how far its curve is. There is a search, "on the curve" and "graduated", and three orders. The totals of the list stand above it. What THUS is and how a launch goes moved to `/about`, and `/coins` still opens the list.
- **Badges say how a coin was launched.** Proven, the tax, the Shield, graduated, and "Platform token" on the platform's own coin: the first one the fee wallet launched with the ticker THUS, or the one `THUS_PLATFORM_MINT` names. "Proven" is said as before, only when Lean's kernel program checked the launch and the pool read back from the chain is what the plan says. A key under the list says what each badge means, and a coin's Rules tab says it with the coin's own numbers.
- **A coin's page: six numbers, a chart, the trade, and tabs.** Market cap, the move of the day, volume, holders, what a trade pays and how far the curve is. Under them the chart, with the trade beside it on a wide screen. Everything else is one tab away, and the tab is in the address: Trades, Holders, Rules, Proof, About. A link to `#certificate` still lands on the certificate. On a phone a bar above the navigation leads to the trade. Nothing a page said before is gone: it is in a tab now.
- **The tape: every trade, read from the chain.** `server/chain/tape.mjs`. The server reads all of its pools in one call. For each pool that moved it reads the new transactions and takes every swap from the program's own event: who traded, how much SOL, how many coins, the fee, and the price the trade left. Nothing is counted from what the site sent, so a trade made through any site or bot is on it, and one made here is on it once the chain shows it. Two files a coin under `tape/` in the data folder: where the reading stands, and the trades, a line each, in a file that is only added to.
- **The chart.** Candles of the market cap with the SOL traded under them, in a panel and on a scale of their own. The site draws it itself, with no chart library. A rise and a fall are two colors that people who do not see red and green apart can still tell apart, and a mark or a word says the direction as well. A crosshair, the arrow keys, six steps from a minute to a day, and the same trades as a table under it.
- **Holders, counted on the chain.** The curve's unsold coins and the graduated pool's are named and left out of the count. Where an endpoint does not serve the search this takes, the twenty largest accounts are read and the page says "at least".
- **Dollars as a reading aid.** One price of SOL from one source, asked about once a minute, named on the page, never waited for, and not shown once it is ten minutes old. The curve, the fees and every rule of a coin stay in SOL.
- **Routes.** On chain `GET /api/coins` answers with each coin's market cap, day, holders and line, with `?sort=cap|new|volume|trades|holders` and `?phase=curve|graduated`, the totals of the list and the price of SOL. New: `GET /api/coins/<id>/trades`, `/candles` and `/holders`. `GET /api/coins/<id>/state` carries the coin's day too.
- **Settings.** `THUS_TAPE`, `THUS_TAPE_SECONDS`, `THUS_TAPE_RPS`, `THUS_TAPE_BACKFILL`, `THUS_TAPE_KEEP`, `THUS_USD`, `THUS_USD_URL`, `THUS_PLATFORM_MINT`. None is needed for the site to run. `docs/markets.md` says where every number on these pages comes from and what the reading asks of an RPC endpoint.
- **The nightly job's link.** The workflow put a link to its run into the record when the event did not say whether the repository is public. It now leaves the link out unless the event says it is.
- The Lean files, the kernel program, the model program and the manifest are those of 0.4.0, byte for byte.
- Not tried from where this was built: the tape on mainnet. It was run against Meteora's own programs on a local chain, and held to the pools' counters to the lamport. The first start on a real endpoint is its first run there: it reads each coin's history back, at no more than five calls a second.
- **Tests.** 119.

## 0.4.0

What is tested, said and shown: random tests every night against the programs mainnet holds, a watch on those programs, and a certificate pinned by its hash.

- **Random tests against Meteora's own programs.** `npm run fuzz` launches coins with random numbers off the menu and trades them at random on a local chain that runs Meteora's builds: from one lamport up, in the creation block, around every minute of a Shield, through graduation and in the graduated pool. Every number of every trade is compared three ways: what the program did (its own event and its pool's counters), what the Lean model says, and what Meteora's SDK quoted. A difference of one lamport ends the run with the trade that shows it. Four minutes of it compared 358,826 numbers on 19,221 trades and found no difference.
- **The Lean model as a program.** `thus-model` is compiled from `lean/Model.lean`, which imports the theorems' own library and nothing else. It is handed what a trade was and answers what it pays. `npm run lean:build` builds it next to the kernel program and the manifest names it. The kernel program is byte for byte the one of 0.3.0.
- **A night of tests, and its record.** `npm run nightly -- --rpc <endpoint>` reads the three programs off mainnet as they are that night, runs the fixed chain tests and ten minutes of random trades against them, and writes a record. `.github/workflows/nightly.yml` runs it every night and hands the record to the site (`POST /api/nightly`, with a token the two share). The proofs page shows it under "What runs on chain". The tests are started without the endpoint and without the token, and the record names neither.
- **A watch on the programs.** The server reads which build of Meteora's two programs and of Metaplex's the chain holds: a program in full once, and 45 bytes every five minutes after that. A build is tested when it is one this release pins or the one a clean night ran against, and the proofs page says which each program is. When the watch sees the curve or the pool program deployed anew, every page says "Untested build on chain" until a clean night has run against the new build, and with `THUS_HOLD_UNTESTED=1` new launches wait. `GET /api/programs`, and `npm run chain:doctor` prints the builds too.
- **A certificate is pinned by its hash.** A launch writes the SHA-256 of its certificate into the coin's metadata file, with where a copy is kept by that number and the Lean it is checked with. The record on chain names that file by its content and cannot be changed. The coin's page shows the number, works the certificate's own out in the visitor's browser, and prints a third line for the terminal: `sha256sum -c`. Coins from before 0.4 have no such number and their page says so.
- **Found by the random tests: Meteora keeps 0.2% of what graduates.** `Thus/Graduation.lean` divides a raise in two, the platform's part and the pool's. Meteora's program takes 20 of every 10,000 of the pool's part, and of the coins that graduate with it, before it locks the rest. The theorems hold as stated. The sentence under the promise, the coin's facts, the graduation panel and the docs now say what the pool really gets, and the model program carries the number so every night holds it. The Lean library itself is unchanged: it is the one THUS Lean 4.36.0-thus.1 carries.
- `npm run chain:fixture -- --chain <endpoint>` reads the programs off a cluster into a folder of their own, and `THUS_SVM_FIXTURES` points the chain tests at it.
- New settings: `THUS_WATCH`, `THUS_WATCH_MINUTES`, `THUS_WATCH_NOTICE`, `THUS_HOLD_UNTESTED`, `THUS_NIGHTLY_TOKEN`. None is needed for the site to run as before.
- Not tried from where this was built: reading mainnet. The path was run against a local chain standing in for a cluster. The first night on GitHub is its first run against the real one.
- **Tests.** 102.

## 0.3.0

THUS runs on THUS Lean: the Lean that checks the proofs carries them built in, so one coin's certificate is checked with that Lean alone.

- **The proofs are checked by THUS Lean.** `lean/lean-toolchain` names `sicutdeusvult/thus-lean:v4.36.0-thus.1`. It is built from the source of the official Lean 4.36.0 with nothing in it changed, so the proof checker is Lean's own code, and each release carries the record of that comparison, file by file. Added to it are these theorems, built in, and a tool, `thus`. The Lean files of this package are byte for byte what they were in 0.2.5.
- **112 theorems, not 110.** The site read the theorems out of the sources by the word `theorem` at the start of a line, and two lines start with an attribute instead: `sumTo_zero` and `sumTo_succ` in `Thus/Basic.lean`. Lean built and checked both with the rest, but the site did not count them and the manifest did not name their axioms. Both rest on no axiom at all. Every page that states a count now says 112.
- **The site's count is held to Lean's.** Before `npm run lean:build` writes a manifest, THUS Lean's audit walks every declaration of the library in Lean's kernel, 610 of them, the definitions too. Every proof must be finished, nothing may be taken from compiled code, and the theorems it finds must be the very ones the site read in the sources, each on the axioms Lean named. A theorem written in a form the reader does not know now stops the build and is named, where before it went uncounted.
- **Two lines check a coin.** Every coin's page prints them: the first saves its certificate from the site, the second hands it to THUS Lean with `thus check`, which needs no copy of this package. It ends with `ok:` only when Lean's kernel accepts every proof in the file on Lean's own three axioms, and with `NOT ok` when a number was changed. The lines name the toolchain the server's manifest names, and they are printed only when that manifest says the toolchain carries these very files: `npm run lean:build` compares them byte for byte and has the toolchain check two certificates of its own build before it says so. Otherwise the page says, as before, to check the certificate next to the sources. "Check it yourself" on a coin's page goes to the lines, and a coin's address with `#certificate` at its end is a link that lands on them.
- **A second opinion from the official Lean.** `npm run lean:verify` also takes the official Lean 4.36.0 (`ELAN_TOOLCHAIN=leanprover/lean4:v4.36.0`). It builds the same files and says whether it agrees with the manifest: the same theorems, each on the same axioms, and a kernel program that prints the same menus. It never writes a manifest. On Linux it agrees.
- **The pages say which Lean.** The home page, the footer, the ticker, the side column and the proofs page name THUS Lean and its whole number, `4.36.0-thus.1`. The proofs page says what THUS Lean is, links its release, and says what its audit walked. A coin listed by an earlier version keeps the Lean that checked it then.
- **The kernel program is built by THUS Lean.** It is the same program from the same `Main.lean`, version 0.2.0, and it asks the system it runs on for exactly what the one in 0.2.5 asked: the same 312 symbols at the same versions.
- **Building the proofs needs Linux on x86-64.** THUS Lean has no build for Windows or macOS, so `npm run lean:build` runs on Linux and in WSL, and a kernel program for Windows itself can no longer be built. Nothing changes for a server on Render or for a preview on Windows. The proofs can still be checked on any machine with the official Lean: `docs/verify.md`.
- `GET /api/proofs` and `GET /api/config` also answer with `checked.official` and `checked.library`. The first certificate a process hands to Lean has Lake bring the package up to date, so a folder last built by another Lean no longer fails that check.
- Two chain tests asked for the site to be built first and failed on a fresh copy before `npm run build`. They no longer do.
- **Tests.** 84. With THUS Lean on hand: its tool checks certificates from an empty folder and refuses a changed one and an unfinished proof, and its audit of the build names the theorems the manifest names, each on the same axioms.

## 0.2.5

From a deploy that emptied the list. The host kept the data folder inside the code, where a deploy replaces it, and every coin that had been launched was gone from the site. The coins were where they had always been, on Solana.

- **The list is read back from the chain.** When the server starts, and every six hours, it finds its pool configs on chain by the fee wallet, finds every pool made from them, and lists each coin that is not in its list. A coin's name and ticker come from its record on chain and its tax and Shield from its config; the launch they state is checked by Lean's kernel like any launch, and the pool, the config and the mint are set next to the plan row by row, as when a launch lands. Nothing is signed, sent or spent, and nothing in the list is changed or removed. A lost disk now costs the site nothing it cannot read again.
- **Configs are found without a list of them.** A config is taken in only when it pays the fee wallet and is, to the row, the plan the kernel prints for one tax and one Shield. A site whose numbers were changed has coins from before: their configs are recognised by the numbers they hold themselves (the creator's side, the raise fee, where the curve opens and graduates), and those coins come back with the launch and the certificate of their own time. A config that is no plan of the kernel for any numbers is left out, with its coins.
- **What only the disk knew.** A coin's description, links, picture and the address its page had are in its metadata file. With `PINATA_JWT` that file and the picture are on IPFS and are read again, picture included. Without it they were on the server's own disk: if that disk is gone, the coin is listed without them, its page says so, and a later reading fills them in if they can be read again.
- **A coin's page is found by its mint.** `/api/coins/<mint>` and `/api/coins/<pool>` answer like the id does, since a coin that was read back without its metadata file gets a new id, made from its mint alone.
- **One coin, by its address.** On the Launches page, an address that is not in the list can be looked for on chain. `POST /api/relist` with a `mint` does it: the pool's address follows from the mint and a config, and when the server does not know the config yet, the coin's own launch transaction says which it was. No search over the program is needed for this, so it also works on an RPC plan that does not allow such searches. `GET /api/relist` says what the last reading found.
- **The server says where it keeps the list** when it starts, and warns when `THUS_DATA_DIR` is not set: on a host that makes a fresh copy of the code at every deploy, a folder inside the code does not survive one. `THUS_READ_BACK=0` turns the reading at start off.
- The searches run in the background over a connection of their own with a long timeout, so a slow answer to them never makes the site's own calls wait.
- **Tests.** 76. A server started on an empty disk lists its coins again by itself, against Meteora's own programs on the local chain.

## 0.2.4

From the first coin launched on mainnet, which the platform's fee wallet launched itself.

- **A fee wallet that launches a coin is paid both sides, and can claim both.** The server gave a wallet one role for a coin, and for such a coin that role was the creator's: nothing built the claim of the platform's side, on the coin's page, on the fees page or from a terminal. The fees were never at risk, since the pool keeps them for that wallet alone, but THUS could not claim them. Now a wallet is the creator, the platform's fee wallet or both.
- **The coin's page claims side by side.** For such a wallet it says that both sides are its own, how many claims wait, and which the next one is: the button reads "Claim the creator's 8.282238 SOL", and after that claim it names the platform's. Each is its own transaction, because the pool keeps each side apart.
- **The fees page and `npm run fees:claim` claim the platform's side alone.** `POST /api/claim/prepare` takes `as: "creator"` or `as: "platform"` for that. A side can be asked for only by the wallet that is paid it.
- **After graduation such a wallet holds two locked positions, and both are read.** Only the larger was kept before, so the fees of the other could not be claimed. Both are now kept with the coin, each with its side, and a coin that graduated under 0.2.3 is mended the next time that wallet opens it. The fees page shows the platform's own position.
- `GET /api/coins/<id>/wallet` also answers with `sides`, `next` and `claims`.
- **Tests.** 68.

## 0.2.3

- **A server can be handed the configs another one made.** `npm run configs:create -- --url <site> --adopt <configs.json>` gives a server the list from another data folder: configs made through a server on your own machine before the site was deployed, or a list saved before a disk was lost. The server reads each config from the chain and takes in only those that are exactly what Lean's kernel plans for its own numbers. Nothing is signed, sent or spent. A config that differs is refused with the rows that differ.
- After making configs through a server on your own machine, the script says that a server elsewhere does not know them yet, and how to hand them over.
- **Tests.** 67.

## 0.2.2

From the first dry runs against mainnet, where its own node ran a launch and all forty pool configs as THUS builds them, and accepted them.

- **Costs are mainnet's.** A launch that brings its config along came to 0.0266 SOL and a config alone to 0.006 SOL, about a quarter less than the local test chain charged. The pages and the scripts no longer state the local figures.
- **`configs:create` says what it is about to make permanent.** Before the list, it prints this server's numbers: the split of the fees, where a curve opens and graduates, and the platform's part of the raise.
- **The doctor says what a raise fee takes,** in SOL for each graduating coin, and what to do when `THUS_DATA_DIR` names a folder this machine cannot write.

## 0.2.1

From the first run on a Windows machine against mainnet.

- **The scripts say what is wrong with an address.** `configs:create`, `rehearse` and `fees:claim` stopped with a JavaScript error when the address they were given answered with something that was not a THUS server (a placeholder page, a host's own page). They now say that THUS is not running there, or that an older THUS is, and sign nothing.
- **The doctor counts one missing kernel program as one thing.** It used to report it four times. On Windows it now says what to do: install Lean once, then `npm run lean:build`. It also says which wallet stands in when `--payer` came without an address.
- **A new keypair file is for any cluster.** What `npm run keypair` prints no longer assumes devnet, and says how to see what pool configs cost before sending the new wallet anything.
- **The deploy guide has a way without devnet:** what mainnet's own node can run without anything being sent, and what only the first real launch shows. It also says where the list of pool configs lives, and how to carry it to another server.
- **Tests.** 65. The three new ones need no chain and run on Windows.

## 0.2.0, on chain

A server now runs in one of two ways. With `THUS_CHAIN` unset it is the preview it was. With `THUS_CHAIN=devnet` or `mainnet`, a launch is a coin on Solana.

- **The launch.** One transaction, built from the plan Lean's kernel program printed and from nothing else, and signed by no wallet but the creator's: the coin, a pool in Meteora's Dynamic Bonding Curve program and, the first time a set of numbers is used, its pool config. A launch the kernel program has not checked is refused, and a server on chain does not start without the kernel program: there is no mirror on this path.
- **Block 0 at 88%, in the pool.** The pool's own fee schedule starts at 88% and is at the coin's tax one block later, or over 10, 20 or 30 minutes with a Shield. What the pool charges is held to what Lean says, to the lamport, by the tests.
- **Read back.** After a launch lands, the pool, its config and the coin's mint are read from the chain and set next to the plan, 43 rows. A coin is called proven only when Lean checked it and every row agrees. A pool that differs is listed as such, and its config is not used again.
- **No key on the server.** The server builds a transaction, a wallet signs it, and the server sends only what it built: the same instructions, in order, for the same payer. The platform's fee wallet is known by its address alone.
- **The wallet signs first.** Every transaction is handed over with no signature on it. The address of a new coin signs only what the wallet returned, so a wallet may add its own guard or budget instructions, as Phantom asks of a transaction with several signers.
- **Pool configs beforehand.** `npm run configs:create` makes the config of every tax and Shield on the menu. A launch whose config exists creates the coin and its pool only: under 900 bytes, two signers, the same cost for every creator. Without it, a launch brings its config along.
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

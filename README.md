# THUS

Stated. Proven. Thus, launched.

THUS is a launchpad where every rule of a coin is a theorem in [Lean](https://lean-lang.org), and a coin launches only after Lean has checked that every promise holds for it.

- **Stated.** A launch is one Lean definition: a name, a ticker, a tax and what it picks.
- **Proven.** One theorem, `thus`, proves 20 promises for every launch that is stated well, and `thus_onchain` proves 7 more for a coin that goes on chain. A program compiled from the same Lean files checks that a launch is stated well.
- **Thus, launched.** On chain, the launch becomes a coin on Solana, in a pool built from the plan Lean checked, and no wallet but the creator's signs for it. Its pool is read back from the chain and set next to the plan.

Block 0 is on for every coin: a swap in the block that creates a coin pays 88%, and one block later the coin's own tax applies.

## Where this build stands

This is version 0.5. A server runs in one of two ways, decided by one setting, `THUS_CHAIN`.

| `THUS_CHAIN` | What a launch is |
|---|---|
| unset | **A preview.** The launch is checked for real and listed with its certificate. Nothing is sent to a chain |
| `devnet` or `mainnet` | **A coin on Solana.** A pool in Meteora's Dynamic Bonding Curve program, with Block 0 at 88% and no launch that Lean has not checked |

On chain:

| There | Not there yet |
|---|---|
| The launch: one transaction, checked by Lean first, signed by no wallet but the creator's | The Guard and the Vault as programs on chain. Both are proven as models |
| Block 0 and the Shield, as the pool's own fee schedule | A fee split between several wallets: on chain the pool pays one, the creator's |
| The creator's side, paid by the pool itself and claimed by the creator | A curve stated in dollars: it is stated in SOL, and the dollars a page shows are a reading aid |
| Trading on the curve and, after graduation, on the DAMM v2 pool | |
| The markets: every coin with its market cap, its day, its chart, its trades and its holders, all read from the chain | |
| Graduation, by Meteora's keeper or by anyone, into liquidity locked for good | |
| The platform's fees, claimed by the fee wallet from a page or from a terminal | |

**The server holds no private key.** It builds each transaction and hands it over unsigned, a wallet signs it first, and the server sends only what it built. The platform's fee wallet is known to it by its address alone.

**What has been run, and what has not.** Everything above has been run against Meteora's own builds of its programs in a local chain: in the tests, to the lamport against what Lean says, and in a headless browser with a wallet that signs. The markets were run the same way: the tape that reads the trades is held to the pools' own counters to the lamport, and a buy made on a coin's page shows up in its list of trades. Nothing has been sent to devnet or to mainnet from where this was built, and no wallet app has signed one of its transactions. `docs/deploy.md` is the way from here to mainnet: a doctor, a rehearsal on devnet, then mainnet.

## Run it

Node 22 or newer. Nothing else is needed to run the site as a preview.

```sh
npm install
npm run dev
```

Open http://127.0.0.1:5177. `npm run dev` starts the server on port 8788 with four sample launches, and the site with live reload. The commands are the same in PowerShell, Command Prompt and a Unix shell.

To run the built site the way a server does:

```sh
npm run build
npm start
```

Then open http://localhost:8788.

## Put it on chain

On Windows, read "On Windows" below first: a server on chain needs the kernel program, and the one in this package is built for Linux.

Copy `.env.example` to `.env` and set four things. Devnet first:

```
THUS_CHAIN=devnet
SOLANA_RPC_URL=https://api.devnet.solana.com
THUS_FEE_WALLET=<the address of the wallet that claims the platform's fees>
THUS_PUBLIC_URL=http://localhost:8788
```

Then:

```sh
npm run chain:doctor
npm run build
npm start
```

The doctor reads the settings and looks at the cluster, and sends nothing. With `--payer <an address holding 0.05 SOL>` it also builds two launches and has the cluster's own node run them without sending them.

Rehearse before mainnet. In the browser, with your wallet set to devnet, launch a coin at http://localhost:8788/launch. Or from a terminal:

```sh
npm run keypair -- --out devnet.json
npm run rehearse -- --url http://localhost:8788 --keypair devnet.json
```

The first makes a throwaway keypair file and prints its address, to fund at [faucet.solana.com](https://faucet.solana.com). The second launches two coins and holds what the pool charged to what Lean says, line by line: 88% on a buy in a Shield's first minute, the tax a few seconds after a launch without one, and the creator's side claimed out of the pool.

For mainnet, set `THUS_CHAIN=mainnet`, a paid RPC endpoint and the site's real https address, run the doctor against it, make the pool configs (`npm run configs:create`), and launch one coin yourself before telling anyone. `docs/deploy.md` (on the site: Docs, Deploy) has every step and every setting.

### Decisions this build makes for you

Each of these is a setting or a small change. They are listed because they shape every coin.

| Decision | Why | To change it |
|---|---|---|
| The curve is stated in SOL: it opens at a market cap of 50 SOL and graduates at 450 SOL (it raises 112.5 SOL) | THUS reads no price feed | `THUS_OPEN_CAP_SOL`, `THUS_GRAD_CAP_SOL` |
| The creator's side is 80% of the fees after Meteora's fifth, and it is written into the pool | So that nobody has to move a creator's money: the pool pays, the creator claims | `THUS_CREATOR_SIDE_BPS`, whole percents |
| The platform takes nothing of the raise at graduation | The quietest default | `THUS_RAISE_FEE_PCT`, up to 50 |
| After graduation all liquidity is locked for good, shared the way the fees are | No liquidity can be pulled | The split follows the creator's side |
| A launch brings its pool config along when its numbers have none yet (a larger transaction, about 0.006 SOL more) | The server has no wallet to pay with | `npm run configs:create` makes all forty beforehand, for about a quarter of a SOL |
| Traders get Meteora's referral part of a fee back (4% of the fee), once a coin's fee has settled at its tax | It costs the creator and the platform nothing | `THUS_CASHBACK=0` |
| A coin's picture and metadata file are kept on this server | No account elsewhere is needed | `PINATA_JWT` pins them to IPFS |

### Two things to know about Block 0 on chain

They are on the site's "On chain" page too, because they are true and a launchpad should say them.

1. **The 88% is a fee, and the pool shares fees.** A fifth goes to Meteora and the rest is divided by the creator's side. A creator who buys their own coin in the creation block gets their side of that fee back: with an 80% side, the buy costs them about 32%, not 88%. Everyone else pays 88%.
2. **Meteora pays a referral.** Any swap may name an account that receives 4% of the fee. A buyer who names their own pays 84.48% in the creation block. That is a theorem in `Thus/Block0.lean`, and no pool config can switch it off.

## On Windows

The kernel program in this package is built for Linux on x86-64 (it is what a Render server runs). As a preview the site works on Windows at once: a JavaScript mirror of the Lean definitions answers the checks there, and says so.

On chain there is no mirror: the server does not start without the kernel program. So to run a server **on chain from a Windows machine**, run it in WSL or on a Linux host, where the shipped kernel program works as it is and nothing has to be built. The rehearsal and the fee scripts only talk to a server over HTTP and run on Windows as they are.

A kernel program for Windows itself can no longer be built: the Lean the proofs are pinned to, THUS Lean, is built for Linux on x86-64, so `npm run lean:build` runs on Linux and in WSL. In WSL:

1. Install elan, Lean's version manager, with the line for Linux from [lean-lang.org/install/manual](https://lean-lang.org/install/manual), and open a new shell.
2. In the project folder: `npm run lean:build`

The first build fetches THUS Lean (the version in `lean/lean-toolchain`, about 600 MB), checks every proof, runs its audit, builds `thus-kernel` and writes the manifest. You only need this after changing a Lean file: the package comes with all of it built.

The proofs themselves can still be checked on Windows and macOS, with the official Lean 4.36.0: see [Check it yourself](docs/verify.md).

In PowerShell, give a script its options by calling it with `node`, as in `node scripts/chain-doctor.mjs --payer <address>`. The same line written as `npm run chain:doctor -- --payer <address>` can lose the options there, because PowerShell may take the `--` for itself. Every `npm run` line in these pages names its script in `package.json`.

## What is in the box

```
lean/                 the Lean package
  Thus/*.lean         the modules: Block0, Fee, Schedule, Shield, Shares, Guard, Vault, Graduation, Launch, Basic
  Main.lean           the kernel program, thus-kernel
  lean-toolchain      the Lean the proofs are pinned to: THUS Lean
  manifest.json       what Lean checked: its version, a hash of every source, the axioms of every theorem, what the audit walked
  menu.json           the menus, as the kernel program prints them
  bin/linux-x64/      the kernel program, built for Linux on x86-64
server.mjs, server/   the server: the API under /api and the built site
  chain/              the chain: from Lean's plan to a pool, transactions, trades, claims, graduation, and the tape that reads every trade back
src/                  the site (React, Vite, TypeScript); src/lib/mirror.mjs is the mirror
docs/                 the pages under /docs on the site
tests/                node --test; tests/chain-*.test.mjs run against Meteora's own programs
scripts/              dev, the Lean build, the doctor, the rehearsal, the fee claims
```

### The Lean side

| File | What it proves |
|---|---|
| `Thus/Block0.lean` | The creation block pays 88%; every later block pays the tax; a buyer in the creation block keeps at most 12%, and pays at least 84.48% whatever comes back to them |
| `Thus/Fee.lean` | A fee is never more than the trade; its parts are the whole fee |
| `Thus/Schedule.lean` | A fee schedule starts at its peak, only falls, and stays where it ends. The falling fee is the pool program's own arithmetic, to the unit |
| `Thus/Shield.lean` | Each of the 30 Shields on the menu starts at 88%, never rises, and ends at its tax, at most 1.2 basis points over |
| `Thus/Shares.lean` | Shares add up to exactly 100%, and payouts to exactly the amount |
| `Thus/Guard.lean` | No wallet ever holds more than the cap, whatever is tried and in whatever order (a model) |
| `Thus/Vault.lean` | What the wallets are owed is always covered by what the vault holds (a model) |
| `Thus/Graduation.lean` | The raise is divided exactly, and the platform's part is never more than stated |
| `Thus/Launch.lean` | `Launch`, `Valid`, `plan`, `Promises`, `thus`; and for the chain `OnChain`, `ChainPromises`, `thus_onchain` |

`Thus/Shield.lean` is generated by `npm run lean:shields` from `tests/sdk-fee-params.json`, a capture of what `@meteora-ag/dynamic-bonding-curve-sdk` 2.0.0 computes for an 88% peak.

### Which Lean

The proofs are checked by [THUS Lean](https://github.com/sicutdeusvult/thus-lean), the version named in `lean/lean-toolchain`. It is built from the source of the official Lean 4.36.0 with nothing in it changed, so the proof checker is Lean's own code, and every release carries the record of that comparison, file by file. Added to it are the theorems of this package, built in, and a tool, `thus`.

Two things follow. A coin's certificate is checked with THUS Lean alone, by the two lines its page prints, with no copy of this package. And `npm run lean:build` does not take the site's word for its own count: THUS Lean's audit walks every declaration of the library in Lean's kernel, and its theorems must be the very ones the site read in the sources, each on the same axioms, or no manifest is written.

Nothing depends on trusting that build. The official Lean 4.36.0 checks the same files on any machine, and `npm run lean:verify` takes it as a second opinion: [Check it yourself](docs/verify.md).

There is a way back as well. Put `leanprover/lean4:v4.36.0` in `lean/lean-toolchain` and run `npm run lean:build`: the manifest is then written by the official Lean, without the audit, and a coin's page says to check its certificate next to the sources. Nothing else changes.

### What "proven" means here

A theorem is shown as proven only when `lean/manifest.json` names it, on nothing but `propext`, `Classical.choice` and `Quot.sound`, and every Lean source still has the hash that Lean checked. Change one character of a Lean file and the site stops saying "proven" until `npm run lean:build` has passed again. `npm run lean:lint` (no Lean needed) refuses `sorry`, new axioms, `native_decide` and imports from outside the package.

A launch is called proven only when Lean checked it: the kernel program, or Lean itself on the certificate (`THUS_LEAN_CHECK=1`). A coin on chain is called proven only when, on top of that, its pool, its config and its mint were read back from the chain and every row is what the plan says.

What Lean proves is the rule and the numbers THUS writes. The program that runs them on chain is Meteora's, and is not proven here: it is tested against. Since 0.4 that means three things (`docs/tested.md`):

- **Random tests, every night.** `npm run nightly` reads Meteora's programs off mainnet as they are that night and runs random launches and trades through them on a local chain. Every number is compared three ways: what the program did, what the Lean model says (`thus-model`, compiled from the theorems' own files), and what Meteora's SDK quoted. The record goes to the site's proofs page.
- **A watch on the programs.** The server reads which build of each program the chain holds, and the proofs page says tested or untested for it. After Meteora deploys anew, every page says so until a clean night has run against the new build.
- **A certificate pinned by its hash.** A launch writes the SHA-256 of its certificate into the coin's metadata file, which the record on chain names by its content. No other certificate can be handed out for the coin later.

The first run of the random tests found one thing the Lean files did not say: Meteora's program keeps 0.2% of the SOL and of the coins that graduate. The site says so now, and the tests hold that number every night.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | The server with sample launches, and the site with live reload |
| `npm run build` | Type-checks and builds the site into `dist/` |
| `npm start` | Runs the server: the API and the built site |
| `npm run demo` | Builds, then runs the server with sample launches |
| `npm test` | The tests |
| `npm run check` | Types, the Lean rules and the tests in one go |
| `npm run lean:lint` | The Lean sources against the rules. Needs no Lean |
| `npm run lean:build` | Checks every proof, runs THUS Lean's audit, builds the kernel program, writes the manifest. Needs THUS Lean: Linux on x86-64, or WSL |
| `npm run lean:verify` | The same build, changing nothing: is the manifest that is checked in still true? Also takes the official Lean, as a second opinion |
| `npm run chain:doctor` | Is this machine ready to launch on chain? Sends nothing |
| `npm run keypair -- --out <file>` | Makes a throwaway keypair file for a devnet rehearsal |
| `npm run rehearse -- --url <site> --keypair <file>` | Two real launches on a running server, held to what Lean says |
| `npm run configs:create -- --url <site> --keypair <file>` | Makes the pool configs beforehand, so that every launch is the small transaction. `--dry` only lists what is missing |
| `npm run configs:create -- --url <site> --adopt <configs.json>` | Hands a server the configs another one made: it takes in those that are exactly what its own numbers give. Nothing is signed or spent |
| `npm run fees:claim -- --url <site> --keypair <file>` | Claims the platform's side of every coin for the fee wallet. `--dry` only lists it |
| `npm run chain:fixture` | Fetches Meteora's own program builds for the chain tests |
| `npm run chain:fixture -- --chain <an RPC endpoint>` | Reads the same programs off a cluster, as it holds them today. Sends nothing |
| `npm run test:chain` | The chain tests alone |
| `npm run fuzz` | Random launches and trades through Meteora's programs, compared with the Lean model and Meteora's SDK to the lamport |
| `npm run nightly -- --rpc <a mainnet RPC endpoint>` | One night of tests against the builds mainnet holds, and the record of it |

## Settings

`.env.example` lists every setting with what it does. The server reads `.env` in the project folder when it starts, and what is set in the shell wins. In PowerShell a setting is given like this: `$env:THUS_SAMPLES = "1"; npm start`

The ones that put a server on chain:

| Variable | What it does |
|---|---|
| `THUS_CHAIN` | `devnet` or `mainnet`. Unset, a preview |
| `SOLANA_RPC_URL`, `SOLANA_RPC_URLS` | The RPC endpoint, and more of them for when it fails. Secrets: they carry keys |
| `THUS_FEE_WALLET` | The address of the wallet that claims the platform's fees |
| `THUS_PUBLIC_URL` | The site's own https address |
| `THUS_CREATOR_SIDE_BPS` | The creator's part of the fees, in basis points. 8000 if unset |
| `THUS_OPEN_CAP_SOL`, `THUS_GRAD_CAP_SOL` | Where a curve opens and where a coin graduates, in SOL. 50 and 450 if unset |
| `THUS_RAISE_FEE_PCT` | The platform's part of the raise, in percent. 0 if unset |
| `PINATA_JWT` | Pins pictures and metadata to IPFS. A secret |

And the rest: `THUS_WATCH`, `THUS_WATCH_MINUTES`, `THUS_WATCH_NOTICE`, `THUS_HOLD_UNTESTED`, `THUS_NIGHTLY_TOKEN` (all five in `docs/tested.md`), `THUS_TAPE`, `THUS_TAPE_SECONDS`, `THUS_TAPE_RPS`, `THUS_TAPE_BACKFILL`, `THUS_TAPE_KEEP`, `THUS_TAPE_HOLDERS`, `THUS_USD`, `THUS_USD_URL`, `THUS_PLATFORM_MINT` (all nine in `docs/markets.md`), `PORT`, `THUS_DATA_DIR`, `THUS_REQUIRE_KERNEL`, `THUS_LEAN_CHECK`, `THUS_SAMPLES`, `THUS_LINK_X`, `THUS_LINK_TELEGRAM`, `THUS_LINK_GITHUB`, `THUS_PRIORITY_FEE_MICROLAMPORTS`, `THUS_CASHBACK`, `THUS_MEDIA_MAX_MB`, `THUS_KERNEL`, `LAKE`, `SOLANA_RPC_TIMEOUT_MS`.

## Deploy on Render

`render.yaml` describes one web service with a disk at `/data`. As it stands it deploys a preview. To launch on chain, set `THUS_CHAIN`, `SOLANA_RPC_URL`, `THUS_FEE_WALLET` and `THUS_PUBLIC_URL` in Render's Environment, never in the file.

- Build: `npm ci && npm run build`
- Start: `node server.mjs`
- Health check: `/api/health`

The Linux kernel program is in the package, needs glibc 2.17 or newer, and is made executable by the server when it starts, so a push from Windows is fine. This build has not been deployed to Render yet, so the first deploy is the test of that: the server's first log lines say whether the kernel program answers and whether the chain is in reach.

The disk matters on chain: it holds the list of coins, the pool configs THUS has made, and the pictures. The coins themselves are on Solana and lose nothing if it is lost, but the site would no longer list them. Back it up.

## Tests

`npm test` runs 128 tests. On Linux with the chain fixture (`npm run chain:fixture`), the kernel program and THUS Lean, all of them run. Where one of those is missing, the tests that need it skip themselves and say why. On Windows the chain tests skip: the local chain they run on has no Windows build.

The Lean side:

- The kernel program and the mirror give the same answer on 3,252 launches, on and off the menu, for a preview and for the chain.
- Every minute of every Shield is, to the unit, what Meteora's own fee arithmetic gives.
- Lean accepts a certificate, with both theorems for a coin on chain, and refuses a forged one.
- THUS Lean alone, in a folder with nothing else in it, accepts a certificate and refuses one with a number changed, and its audit of the build names the theorems the manifest names, each on the same axioms.
- The reader of the sources finds every theorem the manifest names, whatever its line begins with.
- A changed Lean source stops everything from being shown as proven.

The chain, against Meteora's own builds of the Dynamic Bonding Curve and DAMM v2 programs:

- A launch is built from Lean's plan, signed by no wallet but the creator's, and reads back as the plan: 43 rows.
- A buy in the creation block pays 88%, and the pool's own counters are what Lean's kernel program says, to the lamport, on odd amounts. The next block pays the tax.
- Three Shields follow Lean's schedule from the first minute to past the last.
- The pool divides a fee as Lean divides it, and each side claims its own at the cost of the network fee.
- The last buy completes the curve, a stranger graduates the coin, the liquidity is locked, and the raise is divided as `Thus/Graduation.lean` says.
- The server refuses every transaction it did not build: another wallet paying, an instruction slipped in, one taken out. Whatever bytes come in as a signed transaction, the answer is a reading or a refusal in words.
- The wallet signs first: what it is handed carries no signature, and a wallet that adds instructions of its own still launches.
- A pool config made beforehand is used by the next launch with its numbers, which then creates the coin and its pool only. The largest launch there can be still fits a transaction.
- A config made through another server is taken in when it is exactly what this server's numbers give, and refused with the rows that differ when it is not.
- What Lean has not checked never reaches the chain, and a server without the kernel program launches nothing.
- A launch whose answer was lost is found on chain again, also after a restart.
- A chain that is out of reach: the site still answers at once, the list still shows, and what needs the chain says so in words.
- The doctor, the rehearsal, the fee claims and the making of configs run as their own processes, the way a terminal runs them. The doctor tries the reading the markets need on the endpoint it is pointed at, and says in which formats the transactions came.
- A script pointed at an address where no THUS server runs (a placeholder page, an older THUS, nothing at all) says so in words and signs nothing. These run on Windows too.
- Random launches and trades: 160 of them from a fixed seed, every number of every trade the same on the chain, in the Lean model and in Meteora's SDK, and the same again on a second run. A model made to answer one lamport wrong is found, and the first difference says which trade.
- The model program answers in the numbers of the Lean definitions, and the one that is shipped is the one the manifest names.
- The watch reads a program off the chain once and 45 bytes of it after that, says tested, untested or unread, notes a new deployment, and holds a launch when the server is told to. A night's record is taken only with the token, in order, and only a clean night makes a build a tested one.
- A launch pins its certificate: the SHA-256 in the metadata file is the certificate's, the pinned copy is served by that number, and a coin read back from the chain says whether the certificate it is given is the one that was pinned.
- The programs can be read off a cluster into a folder of their own, and the chain tests run on a local chain started from that folder.
- The tape reads every trade from the chain: who made it, what it paid, its fee and the price it left, each held to the pool's own counters to the lamport. A swap sent without this site is on it like any other, and nothing is read twice.
- Candles open where the one before closed, and a day is measured from the price a day ago. After graduation the trades are read from the pool's own events.
- Holders are counted on the chain, the curve's and the pool's coins named and left out. An endpoint that does not search still gives the largest twenty, and the page says "at least".
- A tape is kept on disk, a line a trade in a file that is only added to, read on from where it stopped, and says when it is not whole: a short reach back, a short memory. An endpoint that does not stop where it is told to is not followed back.
- A transaction is read whatever format it was sent in: the first one, version 0 with accounts from a lookup table, version 1, and a version newer than any the reader has heard of, once the node names it.
- No pool keeps another waiting. A transaction the endpoint answers with an error holds back its own pool alone, is passed over after three passes, is asked for again later, and is put on the tape in its place once it is handed out. A pool with a long history takes its share of a pass and no more, and however many long histories there are, a short one is read within a few passes.
- An endpoint that hands out no transactions at all has nothing passed over. One that is over its limit is left alone until the next pass. Both are said at `/api/tape`, with nothing of the endpoint's address in the words.
- Trades and holders come a page at a time: every row is on exactly one page.
- A coin whose trades are still being read says so, where it would otherwise show a day that is too small.
- The list comes with the largest market cap first, each coin with its day and the platform's own coin named. A server set not to read trades lists the pools' own prices and says nothing of a coin's day.
- The price of SOL in dollars comes from one source, is never waited for, and is not shown once it is ten minutes old.

The fixture is Meteora's: `npm run chain:fixture` fetches the program builds Meteora's own toolkit tests with, at a pinned commit, and checks their hashes. They are test builds, not copies of the accounts deployed on mainnet, and nothing here claims the two are the same build. A running server finds that out (the watch), and `npm run nightly -- --rpc` runs the same tests against the builds mainnet holds. That last path reads mainnet, and from where this was built it could only be tried against a local chain standing in for it.

## Notes

- The only third parties a server on chain talks to are your RPC endpoint, the source of the price of SOL (Jupiter's price API, asked about once a minute while somebody is looking, and not at all with `THUS_USD=0`) and, if you set a key, Pinata. The request for the price carries nothing about a visitor. The fonts are bundled, and a visitor's browser talks to this server only.
- The server writes its files atomically, and will not write over a file it cannot read.
- The site sets a content security policy that allows only its own origin. It carries no Solana library: a wallet is reached through the Wallet Standard, and a transaction travels as bytes.
- A keypair file is a wallet. `.gitignore` names the usual ones, and the scripts never send one anywhere.
- `npm audit` lists advisories in the packages Meteora's SDKs bring with them (`bigint-buffer`, `toml`, `uuid`, `stream-json`). None has a fixed version those SDKs accept today. In this code they are handed addresses the server has checked and account data from your RPC endpoint, not the body of a request, and the site carries none of them. Look again when Meteora updates its SDKs.

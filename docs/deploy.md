# Deploy

How to put THUS on chain: first on devnet, where the SOL is free, then on mainnet. The steps are the same on both. Only the settings differ.

## What you need

- **A host** that runs Node 22 and keeps a disk: the list of coins lives in a folder. `render.yaml` describes one on Render.
- **An RPC endpoint** of the cluster. On devnet the public one will do for a rehearsal. On mainnet use a paid one (Helius, QuickNode, Triton and others): the public mainnet endpoint refuses most of what a launchpad asks.
- **A fee wallet.** The wallet that claims the platform's side of the fees. THUS needs its address, never its key. A hardware wallet is fine.
- **The site's own address**, with https. A coin's record on chain points at it, unless you pin to IPFS.
- Optional: **a Pinata key**, so that a coin's picture and metadata file are pinned to IPFS and do not depend on your server staying up.

The server holds no private key, and nothing in these steps asks you to give it one.

## Settings

Copy `.env.example` to `.env` and fill it in. The server reads `.env` when it starts. On a host, set the same names in the host's own settings instead.

| Setting | What it is |
|---|---|
| `THUS_CHAIN` | `devnet` or `mainnet`. Unset, the server is a preview and nothing goes on chain |
| `SOLANA_RPC_URL` | The RPC endpoint. It usually carries a key: keep it out of git |
| `SOLANA_RPC_URLS` | More endpoints, separated by commas, used when the first one fails |
| `THUS_FEE_WALLET` | The address of the fee wallet |
| `THUS_PUBLIC_URL` | The site's address, like `https://thus.example`. No path, at most 64 characters |
| `THUS_CREATOR_SIDE_BPS` | The creator's part of the fees, in basis points. 8000 if unset. A whole percent on chain |
| `THUS_OPEN_CAP_SOL`, `THUS_GRAD_CAP_SOL` | What the whole supply is worth where a curve opens and where a coin graduates, in SOL. 50 and 450 if unset |
| `THUS_RAISE_FEE_PCT` | The platform's part of the raise at graduation, in percent, 0 to 50. 0 if unset |
| `THUS_PRIORITY_FEE_MICROLAMPORTS` | What a compute unit pays for priority. 100000 if unset |
| `THUS_CASHBACK` | `0` stops naming the trader's own account for Meteora's referral part |
| `PINATA_JWT` | A Pinata key. Set, a coin's picture and metadata file are pinned to IPFS when its launch is built |
| `THUS_MEDIA_MAX_MB` | How much room pictures and metadata files may take on the disk. 600 if unset |
| `THUS_LEAN_CHECK` | `1` also hands every certificate to Lean itself before a launch. Needs Lean on the server |
| `THUS_DATA_DIR` | Where the coins, the pool configs and the pictures are kept. On a host, a disk that survives a deploy: without it they are kept in a folder inside the code, which a deploy replaces |
| `THUS_READ_BACK` | `0` stops the server from reading its list back from the chain when it starts and every six hours |
| `THUS_WATCH` | `0` stops the server from watching which builds of Meteora's programs the chain holds. On if unset |
| `THUS_WATCH_MINUTES` | How often the watch reads the 45 bytes that say when a program was last deployed. 5 if unset |
| `THUS_WATCH_NOTICE` | When every page says "Untested build on chain": `changes` (after a new deployment the watch saw, the default), `always` or `never`. The proofs page says it either way |
| `THUS_HOLD_UNTESTED` | `1` refuses new launches while the curve or the pool program is a build the tests have not run against, and every page says why. Unset, launches go on |
| `THUS_NIGHTLY_TOKEN` | A long random text the nightly tests' job shares with this server, so that it can hand in its record. A secret. Unset, the site shows no nightly tests |
| `THUS_TAPE` | `0` stops the server from reading trades and holders from the chain. The pages then show each coin's market cap and curve and no volume, trades, holders or chart. On if unset |
| `THUS_TAPE_SECONDS`, `THUS_TAPE_RPS` | How often the pools are read while somebody is looking, in seconds (15 if unset), and the most calls a second that reading makes to the RPC endpoint (5 if unset) |
| `THUS_TAPE_BACKFILL`, `THUS_TAPE_KEEP` | How many transactions of a pool the first reading reaches back (5000 if unset), and how many trades of a coin are kept (20000 if unset) |
| `THUS_USD`, `THUS_USD_URL` | `0` shows no dollars anywhere. The address is where the price of SOL is asked: Jupiter's price API if unset |
| `THUS_PLATFORM_MINT` | The mint of the platform's own coin, which gets the "Platform token" badge. Unset, it is the first coin the fee wallet launched with the ticker THUS |
| `THUS_TRUSTED_PROXY_IPS` | The proxies in front of the server, separated by commas: single addresses, or whole networks such as `10.0.0.0/8` (no wider than a /8). A visitor is counted by the nearest address in `X-Forwarded-For` that is not on this list. Unset, the server counts by the connection itself, so behind a host's proxy every visitor shares one set of rate limits |
| `THUS_CLIENT_ECHO` | `1` adds `GET /api/client`, which answers with the caller's own address as the rate limits read it. Turn it on to check the setting above, then off again |

Behind a host's proxy (Render, or anything with a load balancer in front) set `THUS_TRUSTED_PROXY_IPS`, then open `/api/client` with `THUS_CLIENT_ECHO=1`: `address` must be your own public address and `source` must say `forwarded`. If `source` says `socket`, add the `peer` it shows. If `address` is one of the host's or the CDN's addresses, add that network too. A visitor whose own address lies inside a listed network is read as a proxy, so list only networks that are proxies and nothing else. The limits count an IPv4 visitor by their address and an IPv6 visitor by their /64 network, since whoever has one address of such a network has them all; `/api/client` shows the address itself.

The curve is stated in SOL, not in dollars, and no price plays a part in a launch. (The dollars a page shows beside an amount of SOL are a reading aid: [The markets](/docs/markets).) 50 and 450 SOL are a starting point. Choose them for the price of SOL on the day you launch, and know that changing them later only affects new coins.

A curve from 50 to 450 SOL raises 112.5 SOL before it graduates. Keep what a curve raises at 10 SOL or more: on mainnet Meteora's keeper graduates only those by itself, and a smaller one waits until someone presses the button on the coin's page. The doctor says what your numbers raise.

## 1. Ask the doctor

```sh
npm run chain:doctor
```

It reads your settings and looks at the cluster: the kernel program, the proofs, the RPC endpoint, Meteora's programs, the fee wallet. It sends nothing.

With the address of a wallet that holds about 0.05 SOL on that cluster, it goes one step further: it builds two real launches and has the cluster's own node run them without sending them. That is the best answer there is, short of launching, to whether the program on that cluster takes a launch as THUS builds it. No key is involved: the node is asked to run the transactions unsigned.

```sh
npm run chain:doctor -- --payer <an address with 0.05 SOL>
```

## 2. Rehearse on devnet

Set `THUS_CHAIN=devnet`, `SOLANA_RPC_URL=https://api.devnet.solana.com` and `THUS_PUBLIC_URL=http://localhost:8788`, then:

```sh
npm run build
npm start
```

**In the browser.** Set your wallet to devnet (in Phantom: Settings, Developer Settings, Testnet Mode), get devnet SOL from [faucet.solana.com](https://faucet.solana.com), and launch a coin at http://localhost:8788/launch. Buy, sell, and claim the creator's side on the coin's page.

**From a terminal.** The rehearsal launches two coins and holds what the pool charged to what Lean says, line by line:

```sh
npm run keypair -- --out devnet.json
npm run rehearse -- --url http://localhost:8788 --keypair devnet.json
```

The first command makes a throwaway keypair file and prints its address to fund at the faucet. The second needs about 0.1 devnet SOL. Every line it prints should start with `ok`. A coin with a Shield must be charged 88% on a buy in its first minute, a coin without one must be charged its tax a few seconds after launch, and the creator's side must come out of the pool to the wallet that launched.

To graduate a coin on devnet, buy until its curve is complete and press **Graduate it now** on its page. Meteora's keeper runs on mainnet only.

## Without devnet

A devnet rehearsal is the cheap way to watch everything work. If you would rather not use devnet at all, mainnet's own node can run most of it without anything being sent:

1. The doctor, with `THUS_CHAIN=mainnet` and `--payer <an address holding 0.05 SOL>`. It builds two real launches and has mainnet's node run them. Nothing is signed and nothing is sent.
2. `npm run configs:create -- --url <your site> --payer <that address> --dry`. Every pool config is built and run the same way, and what each would cost is listed.
3. The site itself: every transaction it builds (a launch, a trade, a claim) is run by the node before a wallet is asked to sign it. One the chain would refuse never reaches the wallet.

What no dry run shows is the fee a buy pays, because that takes a pool that exists. The first real launch shows it: launch a coin with a Shield, buy a little in its first minute, and its page says what the pool charged.

## 3. Go to mainnet

1. Set `THUS_CHAIN=mainnet`, a paid `SOLANA_RPC_URL`, your real `THUS_PUBLIC_URL` and `THUS_FEE_WALLET`, and deploy.
2. Run the doctor against mainnet with `--payer` and a funded address of yours. Both dry launches must say `ok`.
3. Make the pool configs, as the next section says. It is optional, and it makes every launch the small transaction.
4. Launch one coin yourself, with a small buy, before telling anyone. Read its page: the tag must say "on Solana", and "The pool, next to Lean's plan" must say that all rows agree.
5. Claim its fees once from [the fees page](/fees) with the fee wallet, so that you have done it before it matters.

The rehearsal script refuses a mainnet server unless you add `--mainnet`, because there it spends real SOL: about 0.07 for the two launches, plus the buys.

## The pool configs

Every set of numbers a coin can launch with has one pool config on chain: a tax and a Shield, with this site's creator's side, curve and raise fee. All coins with those numbers share it. The menu has forty sets.

A launch whose config is on chain creates the coin and its pool and nothing else. That transaction is under 900 bytes and has two signers: the creator, and the coin's own new address. A launch whose config is not there yet brings it along. That one has three signers, can reach 1,203 of the 1,232 bytes a transaction may have, and costs whoever happens to be first the config's rent as well.

So make them beforehand, once:

```sh
npm run configs:create -- --url https://thus.example --payer <an address> --dry
npm run configs:create -- --url https://thus.example --keypair payer.json --mainnet
```

The first line lists what is missing and what it would cost, and sends nothing. The second makes them: about 0.006 SOL each on mainnet as its node priced them in December 2026, a quarter of a SOL for all forty. `--tax 100,200 --shield 0` makes only some. Any wallet can pay. A config belongs to nobody, and it names your fee wallet as the one that claims the platform's side.

It matters for wallets. Phantom's guidance to developers is to let the wallet sign first when a transaction has several signers, and to keep a transaction clear of the size limit. Phantom may also add assertion instructions of its own to a transaction it signs, which changes the message and takes room. THUS follows the first by itself: every transaction is handed to the wallet unsigned, and a coin's new address signs only what the wallet returned. The second is what this step is for.

Changing `THUS_CREATOR_SIDE_BPS`, the caps or the raise fee later makes forty new sets: run the command again then. Coins that exist keep the config they were launched with.

The script talks to a running THUS server, and the list of configs is `configs.json` in that server's data folder. A config is on chain for good, but a server only uses the ones in its list.

If you made them through another server (one on your own machine before the site was deployed, say), or a disk was lost, hand the live server the list:

```sh
npm run configs:create -- --url https://thus.example --adopt data/configs.json
```

Nothing is signed, sent or spent, and no wallet is needed. The server reads each config from the chain, sets it next to the plan Lean's kernel prints for its tax and Shield with the server's own numbers, and takes in only a config that is exactly that. One that differs is refused with the rows that differ, which is how you find out that the two servers were set up with different numbers: the fee wallet, the creator's side, the caps or the raise fee. Since 0.2.5 a server also finds its configs by itself: when it starts it asks the chain for every config that pays its fee wallet and takes in the ones that pass the same check. Handing a list over is for a server whose RPC plan does not allow searches over a program, or one started with `THUS_READ_BACK=0`.

## On Render

`render.yaml` describes a web service with a 1 GB disk at `/data` and `THUS_DATA_DIR=/data`. Add the settings above under Environment. `SOLANA_RPC_URL` and `PINATA_JWT` are secrets: enter them there, never in the file.

A service made by hand needs both halves: the disk, mounted at `/data`, and `THUS_DATA_DIR=/data` in its Environment. With the disk alone the server never writes to it. It keeps its list in a folder inside the code, and Render replaces the code at every deploy. When the server starts, its log says where the list is kept, and warns when that is inside the code.

- Build: `npm ci && npm run build`
- Start: `node server.mjs`
- Health check: `/api/health`, which also says whether the chain is in reach

The kernel program for Linux is in the package. On chain the server does not start without it, and it never lets the mirror answer for a launch.

For the nightly tests, add `THUS_NIGHTLY_TOKEN` under Environment, a secret like the other two, and give the same text to the job on GitHub. [What is tested](/docs/tested) has the three things the job needs and how to make the token.

## Running it

**The data folder is the site's memory.** It holds `coins.json` (the list), `configs.json` (the pool configs THUS has made), `pending.json` (launches and configs waiting for a signature, without any key), `media/` and `meta/` (pictures and metadata files), and `tape/` (the trades the server has read from the chain, two files a coin). Back it up. `tape/` is the one part that needs no backup: the server reads it from the chain again.

**What a lost data folder costs.** The coins are on chain and lose nothing. The list and the configs are read back from the chain when the server starts: it finds its configs by the fee wallet, every pool made from them, checks each coin against Lean's plan as at launch, and lists it again. Its log says how many coins it listed, and `GET /api/relist` says what the last reading found. What the chain does not hold is what a coin's metadata file held: its description, its links, its picture and the address its page had. With `PINATA_JWT` set those are on IPFS and come back too. Without it they were in `media/` and `meta/` on the lost disk: the coin is listed without them, under an address made from its mint, and its record on chain points at a file this server no longer has, so wallets and explorers show the coin without its picture. That is the reason to set `PINATA_JWT` before real launches, and to back the folder up when it is not set.

A coin that is on chain and not in the list can also be looked for by anyone: on the front page, put its mint's address in the search box. That reads one pool and needs no search over the program.

**A launch that lands is never lost by a restart.** A launch that was sent is written down before it is sent. If the server stops before the chain answers, it asks the chain again when it starts and lists what landed. A launch that was built and not yet sent when the server restarted has to be built again, and the page says so: the key of a coin's new address lives in memory only, for the minute between building and sending.

**Pictures.** A picture is kept when it is uploaded, and is a coin's once a launch that was built with it has landed. Nothing is kept for good before that. Building a launch takes no signature, so what is written for one (its metadata file, its certificate and, with `PINATA_JWT`, the pins) waits with it: when nobody signs, it is taken away again a few minutes after the launch expired, on the disk and on IPFS. A launch that was signed and sent is the chain's to say: what it was built with is given up only once the chain is 600 blocks further and the coin's mint is not there, and is the coin's for good when it is. Files that were on the disk before, and everything a landed launch was built with, are never removed. Pictures nobody has launched with share a quarter of the room (128 MB at the most) and are removed after six hours. When that part is full, the oldest upload of whoever keeps the most gives way to a new one; one visitor keeps twelve uploads (13.5 MB) and three launches under way at the most. A request whose address is the machine's own or a private one is not counted as a visitor: behind a proxy that is not listed in `THUS_TRUSTED_PROXY_IPS` every request looks like that, and one visitor's bounds must not become everybody's. The store stops taking pictures at `THUS_MEDIA_MAX_MB`, or earlier when the disk is nearly full, so that the list of coins can always be written. Limits like these bound what one visitor can take. They do not stop many addresses at once: if someone fills the uploads' part on purpose, new pictures wait until theirs give way, and a proxy in front of the site that can turn them away is what ends it.

**When the RPC endpoint is down.** The site keeps answering. Pages, the list and every coin's own page come from the data folder. What needs the chain (a coin's live numbers, a quote, a launch) says at once that the chain cannot be reached, and the server asks again by itself every 20 seconds. A second endpoint in `SOLANA_RPC_URLS` rides out one provider's bad hour. `/api/health` answers 200 either way and says `"chain": false`, so a host does not restart a server whose only trouble is its RPC provider.

**The markets.** The front page and every coin's chart are made of trades the server reads from the chain ([The markets](/docs/markets)). The first time a server starts with coins that have already traded, it reads their history back: no more than `THUS_TAPE_RPS` calls a second, so a coin with thousands of trades takes some minutes, and its page says "still being read" until it is done. After that a trade costs two calls, and a pass that finds nothing new costs one or two. If the endpoint is on a small plan and the site's own quotes start to wait, lower `THUS_TAPE_RPS`. `THUS_TAPE=0` switches the reading off, and the pages then show the pools' own numbers alone. `GET /api/health` is not touched by any of this.

**Fees.** The platform's side waits in each pool for the fee wallet. Claim it on the fees page, one click a coin, or all at once from your own machine. Where the fee wallet launched a coin itself, both sides are its own: the coin's page claims them one after the other, and the fees page and the script below claim the platform's alone:

```sh
npm run fees:claim -- --url https://thus.example --keypair fee-wallet.json --dry
npm run fees:claim -- --url https://thus.example --keypair fee-wallet.json
```

The script reads each transaction before it signs, and signs only when the fee wallet pays for it and every instruction belongs to Meteora's programs, the token programs or the compute budget. A claim costs the network fee.

**Indexers.** `/api/configs` lists the pool configs THUS has made, and every one of them names the fee wallet as its fee claimer. Terminals that group launches by config or by fee claimer can use either.

## What has been tested, and what has not

Tested, on Meteora's own builds of its programs running in a local chain: the whole road of a coin through this code, from the launch to the claims on its graduated pool, in the tests and in a browser with a wallet that signs.

Not tested from where this was built: a real cluster. No transaction of this build has been sent to devnet or to mainnet from there, and no wallet app has signed one. Whether the program on a cluster is the same build as the one in the tests is not something a package can know. The server finds it out when it runs: it reads the programs off the chain and says whether the tests have run against them, and the nightly tests run against whatever mainnet holds ([What is tested](/docs/tested)). The part of that which reads mainnet has itself only been tried against a local chain standing in for it: the first night on GitHub is its first run against the real one.

The same holds for the markets: the tape reads Meteora's own events on the local chain, to the lamport. It has not read mainnet from where this was built, so the first start on a real endpoint is its first run there. What to look for: the server's log names a coin whose trades or holders it could not read, and says so once when the endpoint does not serve the search the holders take.

Phantom's guidance to developers also names two things this build does not do yet: the newer v1 transaction format, and an explicit limit on the account data a transaction loads. Both need a real cluster to try.

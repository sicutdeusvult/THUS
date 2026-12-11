# What is tested

A theorem here is about THUS's own rules and the numbers THUS writes into a pool. The programs that then run a coin are Meteora's, and Meteora can replace them. That those programs follow the numbers is not proven. It is tested, and this page says how, how often, against which build, and what the site shows of it.

## Three things are compared

Every test of a trade sets three numbers next to each other and asks that they are the same, to the lamport.

| Which | What it is |
|---|---|
| The chain | What Meteora's program did. Its own build runs in a local chain. The numbers come from the event the program emits for a swap and from the counters of its pool, read before and after |
| The model | What the Lean definitions say. `thus-model` is a program compiled from the same files the theorems are about (`lean/Model.lean`). It is handed what a trade was and answers what it should have paid |
| The SDK | What Meteora's own SDK quoted before the trade. That is the number the site showed the trader |

A fee has parts, so one trade is about fifteen comparisons: the fee, the creator's and the platform's part, Meteora's part, the referral part, what reached the curve, what the SDK quoted for each.

## The fixed tests

`npm run test:chain` walks a coin's whole road on the local chain: the launch, the creation block at 88%, three Shields from their first minute to past their last, the division of a fee, both claims, the end of the curve, graduation and trading in the graduated pool. They are the same every time.

## The random tests

`npm run fuzz` makes up launches and trades instead.

```
npm run fuzz                               30 seconds
npm run fuzz -- --seconds 600 --jobs 2     ten minutes, in two processes
npm run fuzz -- --trades 500 --seed x      exactly 500 trades from the seed x: the same run every time
```

A run launches coins the way the site does, with a random tax and Shield off the menu, on a site with a random creator's side, raise fee and curve. Each coin is traded: buys and sells of random sizes from one lamport up, in the creation block, a block later, around every minute of its Shield and long after. Some coins are taken through graduation and traded in the pool they graduate into. For each launch the pool's config is also held to the plan, row by row, and for each graduation what the platform takes, what Meteora's program keeps and what the graduated pool holds.

One number that is not the same is a difference. The run says which, with the line that reproduces it, and ends with exit code 1.

When this version was built, four minutes of it made 19,221 random trades on 556 random launches, 96 of them taken through graduation, against the builds this release pins. 358,826 numbers were compared and none differed.

## Every night, against the builds on mainnet

`npm run nightly` is one night of tests, and it writes a record of it.

```
npm run nightly -- --rpc <a mainnet RPC endpoint>
```

It reads Meteora's two programs and Metaplex's off mainnet, as they are that night, into a folder of their own. It starts a local chain from them, runs the fixed tests, then ten minutes of random trades (`--minutes` changes that). It sends nothing to mainnet and needs no key. Without `--rpc` the night runs against the builds this release pins.

The record says which builds, how many fixed tests passed, how many random trades were made, how many numbers were compared and how many differed. With `--post` the job hands it to the site, which keeps it and shows it on the proofs page, under "What runs on chain".

### Setting it up on GitHub

The package carries the job: `.github/workflows/nightly.yml`. It runs once a night and can be started by hand. It first builds the kernel and model programs from the Lean files with the pinned THUS Lean release, as a deploy does, so a night is held against what the Lean files say today and not against an older build of them. Give it three things, in the repository's settings under Secrets and variables, Actions:

| Kind | Name | What it is |
|---|---|---|
| Secret | `THUS_NIGHTLY_TOKEN` | A long random text. The site must have the same text in its own `THUS_NIGHTLY_TOKEN` |
| Secret | `SOLANA_RPC_URL` | A mainnet RPC endpoint, to read the programs. Without it the night runs against the pinned builds |
| Variable | `THUS_SITE` | The site's address, like `https://solanathus.fun` |

To make the token: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Put the same value in both places and nowhere else.

The endpoint is used for one thing, reading the three programs. The tests themselves are started without it and without the token, and the record names neither: where a read fails, the message is written with the endpoint's address taken out.

The site takes a record only from whoever holds the token, and says on the proofs page that the record is its own job's report. When the repository is public, the record carries a link to the run and anyone can read its log. A private repository's log is private, and the page then shows no link. A night that finds a difference fails the job, and GitHub writes to whoever set the job's schedule.

A night is about fifteen minutes of a GitHub machine. In a private repository that comes out of the account's monthly minutes.

## The watch: which build is on chain

Tests are run against one build at a time. So the server keeps reading the programs a coin lives in off the chain, and says for each one of three things.

| It says | When |
|---|---|
| tested | The code on chain is, byte for byte, a build the tests have run against: one this release pins, or the one a clean night ran against |
| untested | The code on chain is some other build. The tests have not run against it |
| unread | The chain has not answered yet |

A night is clean when its fixed tests all passed, it made trades, and nothing differed.

The proofs page always says which of the three each program is. A notice on every page is kept for news: when the watch itself sees the code of the curve or the pool program change, every page says "Untested build on chain" until the next clean night against the new build. A server that finds an untested build the first time it looks says so on the proofs page and waits for its first clean night, without a notice on every page. `THUS_WATCH_NOTICE` changes that.

A program is a megabyte or two. The server reads it in full once, and again only after a new deployment: every five minutes it reads 45 bytes, which carry the slot of the last deployment. Two builds are told apart by the SHA-256 of their code without the zeros a chain keeps after it.

| Setting | What it does |
|---|---|
| `THUS_WATCH=0` | No watch. The site then says nothing about the builds on chain |
| `THUS_WATCH_MINUTES` | How often the 45 bytes are read. 5 if unset |
| `THUS_WATCH_NOTICE` | When every page carries the notice. `changes`, the default: after a new deployment the watch saw. `always`: whenever the curve or the pool program is untested. `never`: the proofs page alone says it |
| `THUS_HOLD_UNTESTED=1` | New launches are refused while the curve or the pool program is untested, and every page says why. Unset, launches go on |
| `THUS_NIGHTLY_TOKEN` | The secret the nightly job shares with the site. Unset, the site takes no record and shows none |

`GET /api/programs` answers what the watch found, and `GET /api/nightly` the last record. `npm run chain:doctor` prints the builds of the cluster it looks at.

The builds this release pins are the ones Meteora's own launch toolkit ships for its tests. They are not dumps of mainnet. Whether mainnet holds the same builds is exactly what the watch finds out, so the proofs page of a fresh site may say untested until its first clean night.

## What the tests found

**Meteora's program keeps 0.2% of what graduates.** The Lean file `Graduation` divides a raise in two: the platform's part, where a site states one, and the pool's. The random tests held what the graduated pool really holds to that, and it was less. Meteora's program takes 20 of every 10,000 of the pool's part for itself, rounded down, and the same share of the coins that graduate with it, before it locks the rest. On a raise of 128.571428571 SOL with a raise fee of 50%, the pool's part is 64.285714286 SOL, Meteora keeps 0.128571428 SOL of it, and the pool locks 64.157142858 SOL.

The theorems are still true: they are about the two numbers, and the two numbers add up. What was wrong was the sentence that said the pool gets all of its part. The site now says so under that promise, on every coin and on the graduation panel. The model program carries the number (`meteoraPart`), so every night holds it to the chain. It is not in the theorem library yet.

## What this does not say

- A test shows that the program did what the model says on the trades that were tried, on the build that was run. It proves nothing about a trade that was not tried.
- The local chain runs Meteora's builds as they are. It is not mainnet: it has no other traders, no validators and no network.
- The record on the site is a report by the site's own job. A public repository lets anyone read the run. Nothing lets anyone else sign it.
- The model program is compiled from the theorems' files and adds two readings of its own, both stated at the top of `lean/Model.lean`: which period a moment falls in, and Meteora's 0.2% at graduation. Those two are tested like everything else and proven nowhere.

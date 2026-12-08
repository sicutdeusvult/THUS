# The markets

The front page lists every coin launched here, the largest market cap first. A coin's own page shows its chart, its trades and its holders. This page says where each of those numbers comes from.

## Read from the chain

Nothing on these pages is counted from what this site sent. The server reads the pools and the trades from Solana, the way an explorer does. A trade made through another site, a bot or an aggregator is in the numbers like any other, and a trade made here is in them only once the chain shows it.

Each trade is read from the event Meteora's program emits for it: who traded, how much SOL, how many coins, the fee, and the price the trade left. One swap is one trade on the list, however many events the program writes for it.

A transaction is read whatever format it was sent in: Solana's first format, version 0 with its lookup tables, and version 1, which mainnet has carried since September 2026. The server asks its node for each one as plain JSON and names the newest version, and if a node ever answers that it has a newer one still, it is asked again by that name.

## Market cap

A pool holds a price. The market cap is the whole supply at that price: every coin there is, times what one coin costs in the pool right now. On its curve a coin's price is the curve's. After graduation it is the price of its DAMM v2 pool.

It is a way to set coins next to each other, and nothing more. It is not money that sits in a pool, and nobody could sell a whole supply at that price.

## Moved

How far the market cap moved over the last 24 hours, against the price the last trade before that left. A coin younger than a day is measured from where it opened, and the page says "since launch".

A move up is drawn with a mark that points up, a move down with one that points down and in another color. The direction is never said by color alone.

## Volume and trades

The SOL traded in the last 24 hours, and how many trades that was. A buy is counted at what the buyer paid, the fee in it. A sell is counted at what the seller got, the fee already taken off.

A coin's Trades tab lists them newest first, twenty-five to a page, with the way to the older pages under the list. The first page is read again every few seconds, so a trade shows as it lands.

## Holders

How many wallets hold the coin, counted from the coin's token accounts on chain. Two accounts are named and left out of the count:

- **the curve**, which holds the coins nobody has bought yet,
- **the pool**, after graduation, which holds the liquidity that is locked for good.

The creator and the platform's fee wallet are named where they hold the coin, and are counted like anyone else. The count is read again after the coin has traded, a few minutes apart at most.

The Holders tab lists them largest first, twenty to a page. The count is of every wallet. The list itself holds a coin's largest 1,000 accounts, and says so where a coin has more.

Some RPC endpoints do not serve the search this takes. The server then reads the coin's twenty largest accounts instead, and the page says "at least" where there may be more holders than it could count.

## The chart

Candles of the market cap, in SOL: where it opened, its highest, its lowest and where it closed in each stretch of time. The SOL traded in the same stretch is drawn under it, in a panel of its own with its own scale.

A stretch nobody traded in has no body: a flat mark stands at the price the coin was left at. The first candle opens where the coin opened. The Trades tab under the chart is the same trades as a table, and the arrow keys walk through the candles for whoever does not use a pointer.

## Dollars

Everything THUS counts, it counts in lamports. A dollar amount beside an amount of SOL is a reading aid: the SOL times one price, asked of one source about once a minute. The page names the source. When the source does not answer, the pages show SOL alone, and a price older than ten minutes is not shown as today's.

A chart in dollars is worked out at today's price of SOL from its first candle to its last, not at the price of the day each trade was made. The chart says so under itself. The curve, the fees and every rule of a coin are stated in SOL and do not move with the dollar.

## How fresh it is

While somebody is looking, the server reads all of its pools every fifteen seconds, and then the transactions of the pools that moved. A trade made here shows on the coin's page a few seconds after it lands. When nobody has looked for ten minutes, the server reads every five minutes.

The first time a server reads a coin, it reads the coin's history back. No coin keeps another waiting. A pass first gives every waiting coin a small slice, the one that waited longest first, and only what is left after that goes to the coins that have more, the largest market first. So a coin with a handful of trades is read inside the first minute, however many coins with thousands of trades there are, and those take the passes after that. Until a coin is read its card says "reading" with how far it is, and its page says it in full: "1,204 of 3,310 transactions read so far". The chart and the list fill in as the reading goes. A server keeps a coin's newest 20,000 trades. Where a tape does not reach back to the coin's first trade, the chart and the list of trades say from which day they start.

A node sometimes lists a transaction and will not hand it out. The server asks for it on three passes. If the node hands out other transactions in that time and not this one, the server reads on past it, keeps its signature and asks for it again later: after ten minutes, then twenty, then forty, up to every six hours. Until it has it, the coin's page says that a transaction is missing. While a node hands out no transactions at all, nothing is passed over, and the pages keep saying "reading".

## The badges

| Badge | What it says |
|---|---|
| **Proven** | Lean's kernel checked every rule of the launch before anything was built, and the pool that was read back from the chain is what the proven plan says. [What counts as proven](/docs/proven) |
| **Platform token** | The platform's own coin, launched here by its fee wallet under the same rules as every other coin |
| **1% tax** | The fee every trade pays, from the block after the creation block on. The pool cannot raise it |
| **20 min Shield** | The fee starts at 88% and falls every minute for that many minutes until it is the tax |
| **Graduated** | The curve raised what it set out to. The coin trades in a pool whose liquidity is locked for good |
| **Pool differs from plan** | Lean checked the launch, and the pool on chain is not what the plan says. The coin is not called proven, and its page lists what differs |

Every coin, whatever its badges: a buy in the creation block pays 88%, the supply is fixed, and nobody can mint more or freeze a wallet. Each coin's page says these in its Rules tab, with the coin's own numbers.

## For whoever runs the server

The reading is done by the server's tape (`server/chain/tape.mjs`). It keeps three files a coin under `tape/` in the data folder: one that says where the reading stands, one with the trades, a line each, that is only ever added to, and one with the holders as last counted. The folder can be thrown away: the server reads the chain again.

**`GET /api/tape` says where the reading stands**, for you and for anybody else: how many coins are still being read, and for every coin how many transactions of its curve and of its pool have been gone through and how many are left, which one it is waiting for, which were passed over, and the words of whatever stood in the way last. If the endpoint as a whole is in trouble (over its limit, not answering), that is said at the top, with since when. The coins there is something to say about come first, three hundred coins at the most. No text in it carries the endpoint's address or its key. When a number on the site is not there, look here first.

The lists the pages show are there for anybody as well: `GET /api/coins/<id>/trades?limit=25&offset=50` is the third page of a coin's trades, newest first, and `GET /api/coins/<id>/holders?limit=20&offset=20` the second page of its holders, largest first. `<id>` is the coin's id or its mint. Each answer says how many rows there are in all.

| Setting | What it is |
|---|---|
| `THUS_TAPE` | `0` switches the tape off. The pages then show each coin's market cap and its curve, read from its pool, and no volume, trades, holders or chart. On if unset |
| `THUS_TAPE_SECONDS` | How often the pools are read while somebody is looking. 15 if unset |
| `THUS_TAPE_RPS` | The most calls a second the tape makes to the RPC endpoint. 5 if unset. The same endpoint quotes and sends trades, so the tape stays under what the endpoint allows |
| `THUS_TAPE_BACKFILL` | How many transactions of a pool the first reading reaches back. 5000 if unset |
| `THUS_TAPE_KEEP` | How many trades of a coin are kept. 20000 if unset |
| `THUS_TAPE_HOLDERS` | How many of a coin's largest accounts the Holders tab can page through. 1000 if unset. The count of holders is of all of them whatever this is |
| `THUS_USD` | `0` shows no dollars anywhere. On if unset |
| `THUS_USD_URL` | Where the price of SOL is asked. Jupiter's price API if unset. Anything that answers in the same shape will do |
| `THUS_PLATFORM_MINT` | The mint of the platform's own coin. Unset, it is the first coin the fee wallet launched with the ticker THUS |

What it takes on the machine: a kept trade is about a third of a kilobyte of memory and a fifth of one on disk, so a coin with 20,000 trades is about 7 MB of memory. On a small machine with many busy coins, lower `THUS_TAPE_KEEP`.

What it asks of the endpoint: one read of all pools a pass (a second one for the graduated pools), and for each pool that moved, one list of its new transactions and one call for each of them. Holders take one search over a coin's token accounts: after the coin traded, at most every five minutes, and when a visitor opens the Holders tab of a coin that traded since its count was taken a minute ago or longer. On the first start, each coin's history is read back at no more than `THUS_TAPE_RPS` calls a second, 240 transactions a pass, and the passes follow one another until it is done, whether or not anybody is looking. At 5 calls a second that is about 300 transactions a minute.

The calls it makes are `getMultipleAccounts`, `getSignaturesForAddress`, `getTransaction` (as `json`, with `maxSupportedTransactionVersion`) and `getProgramAccounts` on the Token program. An endpoint has to serve transactions of the last days for the first reading, which every paid plan and most free ones do.

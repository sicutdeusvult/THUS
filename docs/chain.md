# On chain

A THUS server runs in one of two ways. As a **preview**, a launch is checked and listed, and nothing leaves the server. **On chain**, a launch that Lean has checked becomes a coin on Solana. This page is about the second.

The side column of the site says which one you are looking at, and so does every coin.

## What a launch creates

One transaction. The creator's wallet is the only wallet that signs it and pays for it. The accounts it creates sign with their own new addresses, as Solana asks of an account that is being created. More on that under "What the server holds", below. It creates:

- **The coin.** A billion coins of six decimals, minted once. Nobody can mint more, freeze a wallet or change the coin afterwards.
- **A pool** in Meteora's Dynamic Bonding Curve program. It sells the coin along a curve, for SOL, and holds the fee schedule.
- **A pool config**, when a set of numbers has none yet. It holds those numbers, and every launch with the same numbers shares it. A site can make its configs beforehand, and then a launch creates the coin and its pool only.

The path is the one launchpads on Meteora use. THUS changes three things about it: nothing is built before Lean has checked the launch, the server holds no wallet, and who is paid is written into the pool.

**The certificate is pinned.** A coin's record on chain names a small metadata file by its content, and nobody can change that record. Since version 0.4 the file carries the SHA-256 of the coin's certificate, where a copy of it is kept by that number, and the Lean it is checked with:

```json
"extensions": { "thus": {
  "standard": "thus-launch-v1",
  "certificate": "https://<this site>/api/coins/<the coin>/certificate.lean",
  "certificateSha256": "<64 hex digits>",
  "certificateUri": "ipfs://<the copy>",
  "toolchain": "sicutdeusvult/thus-lean:v4.36.0-thus.1"
} }
```

So no other certificate can be handed out for the coin later: its SHA-256 would not be the one the chain leads to. The coin's page shows both numbers, and your browser works the second one out itself from the text on the page. Coins launched before 0.4 have no such number, and their page says so. What the site serves as a coin's certificate is always what its own kernel program writes from the coin's numbers. It never reads the copy back.

## From the plan to the pool

The kernel program prints a plan for every launch it accepts. The transaction is built from that plan and from nothing else. A request cannot state the creator's side, the curve or the raise fee: the server does, and Lean checks them with the rest.

| In Lean's plan | In the pool's config |
|---|---|
| `cliff`, `periods`, `frequency`, `reduction`, `linear` | The fee schedule: Block 0 alone, or a Shield |
| `slotClock` | Whether the schedule counts blocks or seconds |
| `firstSwapAtMinFee` (always off) | The pool's first-swap exception |
| `creatorFeePct` | The creator's part of the fees |
| `creatorLockedLp`, `platformLockedLp` | Who holds the locked liquidity after graduation |
| `graduatedFee` | The fee of the pool the coin graduates into: its tax |
| `openCap`, `gradCap` | Where the curve opens and where the coin graduates |
| `raiseFee` | The platform's part of the raise at graduation |
| `supplyRaw` | The supply |

## Read back

When the launch has landed, THUS reads the pool, its config and the coin's mint from the chain and sets them next to the plan, row by row: 43 rows. A coin is called proven here only when Lean checked its launch **and** every row agrees. A coin whose rows do not agree is still listed, because it exists, and it is marked as such.

You can read the rows on every coin's page, and have them read from the chain again there. The same comes from `/api/coins/<id>/onchain`.

## The list, read back from the chain

The list of coins on the site is a file on the server. A coin is not: it is a mint and a pool on Solana, and the pool was made from one of the site's pool configs. So the list never has to be trusted, and it can be written again from the chain alone. When the server starts, and every six hours, it

1. reads every pool config of Meteora's program that pays the fee wallet, and takes one in only when it is, to the row, the plan Lean's kernel prints for one tax and one Shield: with the server's numbers, or with the numbers the config holds itself, for a site whose numbers were changed since,
2. reads every pool made from those configs,
3. and for each coin that is not in the list: reads its name and ticker from its record on chain, has the kernel check the launch they state with the config's tax and Shield, sets the pool, the config and the mint next to the plan in the same 43 rows, and lists it.

A coin that comes back this way is checked exactly as a coin whose launch just landed. Its page says that it was read back, and when.

What the chain does not hold is what the coin's metadata file held: the description, the links, the picture, and the address the coin's page had. The file is on IPFS when the server pins (`PINATA_JWT`), and then all of it is read again. Otherwise it was on the server's disk, and a coin whose file went with a disk is listed without those, under an address made from its mint. Its page is always found by its mint: `/coin/<mint>`.

A pool that someone made from one of the site's configs without going through the site is listed too, when its name and ticker are ones the site would write. By what it holds it is a coin of this site: the same fees, the same split, the same rows. Nothing is fetched from an address the site did not write, so such a coin has no description and no picture here.

## What Lean proves, and what it does not

Lean proves the rule and the numbers THUS writes. For every launch that is stated well, the schedule starts at 88%, only falls and ends at the tax, a fee is never more than the trade, and its parts are the whole fee. For a coin on chain, seven more promises hold (`ChainPromises`): the creator's side is the one written into the pool, one wallet is paid all of it, all of the graduated liquidity is locked and shared the way the fees are, the graduated pool charges the tax, the coin graduates above where it opens, the raise is divided exactly, and the supply is a billion.

The program that runs those numbers is Meteora's. It is not proven here. What THUS does instead is test against it: `npm run test:chain` runs Meteora's own builds of its programs in a local chain and holds what the pool charges, to the lamport, to what the kernel program says. That covers the creation block, three Shields from their first minute to past their last, the division of a fee, both claims, the end of the curve and graduation. Another test holds every minute of all thirty Shields to Meteora's own fee arithmetic.

Since version 0.4 there is more of it. Random launches and random trades are run through the same programs every night, as mainnet holds them that night, and the server watches which build is on chain and says on every page when it is one the tests have not run against. [What is tested](/docs/tested) has all of it.

Five things are better said plainly.

1. **The 88% is a fee, and a fee is shared.** A fifth of it goes to Meteora. The rest is divided between the creator and the platform by the creator's side. So a creator who buys their own coin in the creation block gets the creator's side of that fee back. With a creator's side of 80% that is 64% of the fee, and such a buy costs the creator about 32% instead of 88%. Block 0 bites everyone who is not the creator.
2. **Meteora pays a referral.** Any swap may name an account that receives a fifth of Meteora's fifth, which is 4% of the fee. A buyer in the creation block who names their own account therefore pays 84.48% and not 88%. That is a theorem too (`buyer_pays_at_least_8448`), and the pool cannot be told otherwise.
3. **The Guard and the Vault are models.** Both are proven in Lean and neither is a program on chain yet. A coin on chain has no Guard, and its fee is paid to one wallet, the creator's.
4. **The lock is whole to one unit.** When Meteora's program splits the graduated liquidity between two holders, it leaves a single unit of liquidity, out of some 10^31, unlocked. It is a rounding remainder worth far less than a lamport. Everything else is locked for good.
5. **Meteora keeps 0.2% of what graduates.** The Lean file divides a raise in two, the platform's part and the pool's. Meteora's program takes 20 of every 10,000 of the pool's part for itself, and the same share of the coins that graduate with it, before it locks the rest. The random tests found this, and now hold that number to the chain every night. It is not in the theorems yet: the promise about the raise says so on the site.

## Block 0 and the Shield, on chain

A launch lands in one block. The pool counts blocks from it: in that block a swap pays 88%, and one block later it pays the tax. A block is about 0.4 seconds.

With a Shield the pool counts seconds instead. The fee starts at 88% and takes a step down every minute until it is the tax, so the whole first minute pays 88%.

Either way it is the pool's own schedule. It holds for every site, every bot and every bundle, not only for trades made here.

## Who is paid, and how

The pool divides every fee by its own rule, on every trade:

- a fifth to Meteora
- of the rest, the creator's side (80% unless this site says otherwise) to the creator
- what is left of the rest to the platform

Nothing is sent anywhere. Each side's part waits in the pool until its wallet claims it. The creator claims on the coin's page, the platform on the [fees page](/fees). A claim costs the network fee and nothing else.

The fee wallet may launch a coin itself. It is then paid both sides, and the pool still keeps them apart: the coin's page claims the creator's side and then the platform's, each with its own transaction, and the fees page claims the platform's side alone.

## Trading

On the curve, a buy is a partial fill: it takes everything it is given while the curve can sell that much, and only what the curve still sells when it cannot. The buy that reaches the end completes the curve, and the rest of its SOL stays in the wallet.

Once a coin's schedule has settled at its tax, a trade made here names the trader's own account for Meteora's referral part. That is the cashback line in a quote: 4% of the fee, paid by Meteora's side, back to the trader. While the fee is above the tax, this site names no one.

## Graduation

When the curve has raised what it set out to, the coin graduates: its SOL and the coins that were kept for it move into a DAMM v2 pool, and trading goes on there at the coin's tax. The pool's liquidity is locked for good. The creator and the platform each hold their part of it, earn its fees, and can never take the liquidity out.

Not all of it reaches the pool. Meteora's program keeps 0.2% of the SOL and of the coins that graduate, rounded down, for itself. That is on top of the platform's part of the raise, where a site states one, and it comes out of the pool's part.

On mainnet Meteora runs a keeper that graduates a complete curve, as long as the curve raised 10 SOL or more. THUS's own numbers raise 112.5 SOL. The keeper does not run on devnet. Wherever it has not come, anyone can graduate a coin from its page: the pool program asks for no permission. It costs about 0.03 SOL for the accounts the pool needs.

If the platform takes a part of the raise, it is `raiseFee` percent, and the division is the one in `Thus/Graduation.lean`: the pool's part is rounded up, the platform takes the rest. Meteora's 0.2% then comes out of the pool's part. That last step is not in the Lean file yet: it is in the model program the random tests ask, and tested every night ([What is tested](/docs/tested)).

## What the server holds

No key that owns anything. The server builds each transaction and hands it to your wallet with no signature on it. Your wallet signs first. The server sends what came back, on one condition: it still carries the instructions the server built, in order, paid by the wallet it was built for. A wallet may put its own compute budget in place of the one that was built (that only decides what you pay the network) and add its own guard instructions. Anything else is refused, so the server cannot be used to send a transaction it did not write.

The only keys made on the server are the addresses of new accounts: a coin's mint and a new pool config. Each is made for one launch, signs that one transaction after your wallet has, and is dropped. They are kept in memory only and never own anything.

## What it costs

| What | About |
|---|---|
| A launch whose numbers are new here | 0.027 SOL, for the accounts it creates |
| A launch whose pool config exists already | 0.021 SOL |
| A first buy of a coin | The trade, and up to 0.002 SOL for a token account that is yours |
| A trade, a claim | The network fee |
| Graduating a coin yourself | 0.03 SOL |

These are rent for accounts on Solana, not fees of THUS. The two launch figures come from dry runs on mainnet in December 2026, where its own node priced a launch with its config at 0.0266 SOL and a config alone at 0.006 SOL. The launch without a config is the difference. Rent can change, and a local test chain charged a quarter more. Your wallet shows the exact amount before you sign.

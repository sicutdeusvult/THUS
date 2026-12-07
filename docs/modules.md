# The modules

Each module is one Lean file: its definitions, and the theorems about them. The [proofs page](/proofs) lists every theorem.

## Block 0

A swap in the block that creates a coin pays 88%. Every later swap pays the coin's tax.

A launch is one transaction and it lands in one block. A buy in that same block is the earliest and cheapest buy there can be, and it is nearly always a bundle or a bot. Block 0 makes that buy pay 88% of what it puts in, to the pool, as a fee. A buyer in the creation block keeps at most 12%.

It is written into the pool's own fee schedule: 88% for one period of one block, then the tax. The pool program charges it to whoever swaps, through whatever site or bot. The pool's one exception, a first swap at the lowest fee, is switched off on every THUS coin.

## Fee

The fee a pool takes on a trade is the amount times the rate, rounded up. The theorems: the fee is never more than the trade, its parts add up to the whole fee, the protocol's part is 20% of it, and a bigger trade never pays a smaller fee.

## Schedule and Shield

A fee schedule starts at a peak and takes something off every period. The theorems hold for any schedule: it starts at its peak, it only falls, and after its last period it stays where it ended.

A Shield is a schedule that starts at Block 0's 88% and falls to the tax over 10, 20 or 30 minutes, a step a minute. Its numbers come from Meteora's SDK, so each of the 30 Shields on the menu is proven one by one: it starts at 88%, it never rises from one minute to the next, it never ends under its tax, and it ends at most 1.2 basis points over it.

The falling fee is written the way the pool program computes it: a fixed-point power, squared and cut back to 64 fractional bits at every step. So the number Lean holds for a minute is, to the unit, the number the pool charges in that minute. A test holds every minute of every Shield to Meteora's own arithmetic.

## Shares

The creator side of the fee is split between the wallets you name. Weights become shares of 10000, each rounded down, and the last wallet takes what rounding leaves. The theorems: the shares add up to exactly 100%, every payout adds up to exactly the amount, and every wallet on the list gets a share.

## Guard

While a coin is on its curve, no wallet holds more than the cap, and the coin does not move from wallet to wallet. The Guard is a transfer hook: a small program the token calls inside every transfer. The theorems are about what the hook answers, and about every sequence of buys, sells and transfers that can be tried on a wallet.

## Vault

A fee share split on chain by a list nobody can change. The theorems: whatever comes in and whoever is paid, in any order, what the wallets are owed is always covered by what the vault holds, and the order of payouts does not matter.

## Graduation

When a curve has raised what it set out to, the raise is divided: the graduated pool gets its part, rounded up, and the platform takes the rest, if this site states a raise fee at all. The theorems: the two parts are the whole raise, the platform's part is never more than the stated percent of it, and with nothing stated the platform takes nothing. The division is the pool program's own, rounding included. One thing the module does not state: out of the pool's part, Meteora's program keeps 0.2% for itself before it locks the rest. The random tests found that and hold it to the chain every night ([What is tested](/docs/tested)).

## What is on chain today

| Module | On chain |
|---|---|
| Block 0, Fee, Schedule, Shield | Yes: they are the pool's own fee schedule, and the pool charges it |
| Shares | The creator's side, paid by the pool to one wallet |
| Graduation | Yes: the pool program divides the raise |
| Guard | Not yet: proven as a model |
| Vault | Not yet: proven as a model. Until then a coin on chain pays one wallet |

> The Guard and the Vault are proven, and their programs are not part of a launch. A coin on chain has neither. See [On chain](/docs/chain).

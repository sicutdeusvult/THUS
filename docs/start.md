# Start here

THUS is a launchpad built on one idea: a coin should launch only if its rules are proven.

Every rule a THUS coin lives by is a theorem written in Lean, a language made for proofs. Lean has a small kernel that checks every step of a proof and accepts nothing on trust. So when this site says "proven", it means Lean's kernel checked it, not that somebody tested it.

## The argument

A launch on THUS is an argument with three lines.

1. **Stated.** You write the coin as one Lean definition: its name, its ticker, its tax and the modules you pick.
2. **Proven.** One theorem, called `thus`, says that every promise holds for every launch that is stated well. Lean has checked that theorem. A program compiled from the same Lean files checks that your launch is stated well.
3. **Thus, launched.** Only then does the coin launch, with a certificate anyone can check.

## What every coin gets

- **Block 0.** A swap in the block that creates the coin pays 88%. One block later the coin's own tax applies.
- **A fee that only falls.** No trade ever pays more than Block 0 does, and the fee ends at the tax.
- **A creator's side that is written down.** What the creator is paid of every fee is part of the launch, and on chain it is part of the pool.
- **Liquidity locked for good.** When a coin graduates, all of its pool's liquidity is locked, shared the way the fees are.

Two more modules, the Guard and the Vault, are proven as models and are not programs on chain yet.

Read all of them, with the Lean behind each, on the [proofs page](/proofs).

## Preview, or on chain

A THUS server runs in one of two ways, and the side column of the site says which.

> As a **preview**, a launch is checked for real and listed with its certificate, and nothing is sent to a chain. **On chain**, a launch that Lean has checked becomes a coin on Solana that no wallet but yours signs for, and its pool is read back and set next to the plan. See [On chain](/docs/chain) and [Preview](/docs/preview).

## Where to go next

- [Write a launch](/docs/launch)
- [On chain](/docs/chain)
- [The modules](/docs/modules)
- [What counts as proven](/docs/proven)
- [Check it yourself](/docs/verify)

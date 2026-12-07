# Preview

A THUS server whose `THUS_CHAIN` is not set is a preview. It is worth being exact about what that means. A server that is on chain is described on [its own page](/docs/chain).

## What is real

- **The proofs.** Every theorem is checked by Lean's kernel. Nothing about them is a mock.
- **The check.** A launch is checked by the kernel program compiled from the Lean files. On a server where that program is not built, the mirror checks instead and the launch is marked as checked by the mirror.
- **The certificate.** Each coin's certificate is a real Lean file that Lean accepts.
- **The plan.** The numbers shown for a coin are the numbers a pool would be created with. The fee schedules are held, by a test, to what Meteora's SDK computes for the same inputs.

## What is not there yet

- **The chain.** A launch here is listed, not sent. No pool is created and no token is minted.
- **Trading.** There is nothing to buy or sell until coins are on chain.
- **The Guard's and the Vault's programs.** Both modules are proven as models. Their on-chain programs are not part of a launch yet.

Every launch made in a preview carries a "preview, not on chain" mark, and the server says so in its configuration.

A preview also lets a launch name a Guard and up to eight wallets, because there they are models to look at. On chain a coin has neither yet.

## From a preview to the chain

Three settings turn a preview into a launchpad on chain: the cluster, an RPC endpoint and the address of the wallet that claims the platform's fees. [The deploy page](/docs/deploy) walks through them, on devnet first. A launch is then a pool on Meteora's Dynamic Bonding Curve with exactly the plan Lean worked out. Block 0 and the Shield need nothing more than the pool's own fee schedule, so they are enforced by Meteora's program from the first block.

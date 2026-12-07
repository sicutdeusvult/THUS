# Command line

## The kernel program

`thus-kernel` reads a launch and answers in JSON.

```sh
thus-kernel menu       # the menus and constants, as the Lean files state them
thus-kernel version    # the program's version and the Lean that built it
thus-kernel check      # reads a launch from standard input
```

A launch is a few lines of `key value`:

```
name Sample Coin
ticker SMPL
tax 100
shield 20
guard 200
share 8000
share 2000
creator_side 8000
open_cap 50000000000
grad_cap 450000000000
raise_fee 0
chain 0
amount 1000000000
```

`amount` is the size of the trade the answer works an example out for, in lamports. `chain 1` asks for a launch that goes on chain as it is: it must then also be `Launch.OnChain`, and its certificate carries the theorems about its pool.

The built program is at `lean/.lake/build/bin/thus-kernel` after a build, and a copy for Linux is shipped in `lean/bin/linux-x64/`.

## npm scripts

| Script | What it does |
|---|---|
| `npm run dev` | The server with sample launches, and the site with live reload |
| `npm run build` | Builds the site into `dist/` |
| `npm start` | Runs the server |
| `npm test` | Runs the tests |
| `npm run check` | Types, the Lean rules and the tests, in one go |
| `npm run lean:lint` | Checks the Lean files keep the rules. Needs no Lean |
| `npm run lean:build` | Builds the proofs, runs THUS Lean's audit, builds the kernel program, writes the manifest. Needs THUS Lean: Linux on x86-64, or WSL |
| `npm run lean:verify` | The same build, changing nothing: is the manifest still true? Also takes the official Lean, as a second opinion |
| `npm run chain:doctor` | Is this machine ready to launch on chain? Sends nothing |
| `npm run keypair -- --out <file>` | Makes a throwaway keypair file for a devnet rehearsal |
| `npm run rehearse -- --url <site> --keypair <file>` | Two real launches on a running server, held to what Lean says |
| `npm run configs:create -- --url <site> --keypair <file>` | Makes the pool configs beforehand, so that a launch is the small transaction. `--dry` only lists what is missing |
| `npm run configs:create -- --url <site> --adopt <configs.json>` | Hands a server the configs another one made. Nothing is signed or spent |
| `npm run fees:claim -- --url <site> --keypair <file>` | Claims the platform's side of every coin for the fee wallet |
| `npm run chain:fixture` | Fetches Meteora's own program builds for the chain tests (Linux, macOS, WSL) |
| `npm run chain:fixture -- --chain <an RPC endpoint>` | Reads the same programs off a cluster, as it holds them today, into a folder of their own. Sends nothing |
| `npm run test:chain` | The chain tests alone |
| `npm run fuzz` | Random launches and trades through Meteora's programs, every number compared with the Lean model and Meteora's SDK. `--seconds`, `--trades`, `--seed`, `--jobs` |
| `npm run nightly -- --rpc <a mainnet RPC endpoint>` | One night of tests against the builds mainnet holds, and the record of it. `--post` hands the record to the site |

## Settings

| Variable | What it does |
|---|---|
| `PORT` | The port the server listens on. 8788 if unset |
| `THUS_DATA_DIR` | Where the list of launches is kept |
| `THUS_REQUIRE_KERNEL` | `1` refuses launches unless the kernel program checked them |
| `THUS_LEAN_CHECK` | `1` also hands every certificate to Lean itself. Needs Lean on the server |
| `THUS_CREATOR_SIDE_BPS` | The creator side of what THUS claims, in basis points. 8000 if unset |
| `THUS_SAMPLES` | `1` shows four sample launches, marked as samples |
| `THUS_LINK_X`, `THUS_LINK_TELEGRAM`, `THUS_LINK_GITHUB` | Links for the footer |

The settings that put a server on chain are on [the deploy page](/docs/deploy).

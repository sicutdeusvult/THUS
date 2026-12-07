# Check it yourself

You do not have to take this site's word for anything. Everything it shows as proven can be checked on your own machine.

## Install Lean

Install elan, Lean's version manager. The steps for Windows, Linux and macOS are on [lean-lang.org/install/manual](https://lean-lang.org/install/manual). On Windows they are run in Command Prompt, not PowerShell.

elan reads `lean/lean-toolchain` and fetches the exact Lean version the proofs are pinned to, the first time you build.

## Check every theorem

From the project folder:

```sh
cd lean
lake build
```

Lean builds every file. If one proof were wrong, the build would stop there.

To also ask Lean which axioms each theorem rests on, and compare the answer with the manifest that is checked in:

```sh
npm run lean:verify
```

It also builds the kernel program again and says whether the one shipped for your platform is the same, byte for byte.

## Check one coin

Every coin's page has a **Download the certificate** button. The certificate is a Lean file. Put it in the `lean` folder and run:

```sh
lake env lean SMPL.lean
```

Lean's kernel checks that this launch is stated well and that every promise holds for it. The last line it prints names the axioms the proof rests on:

```
'proven' depends on axioms: [propext, Classical.choice, Quot.sound]
```

Those three are Lean's own. Change one number in the certificate to something off the menu and Lean refuses it.

The certificate of a coin on chain has two theorems, and Lean prints a line for each: `proven`, and `proven_onchain` for the promises about its pool.

## Check a coin's pool

A coin on chain shows its pool next to Lean's plan, row by row, and reads the chain again when you open the rows. The addresses are there too: the mint, the pool and its config. Any Solana explorer shows the same accounts, and Meteora's SDK reads the same numbers out of the config.

## Read the sources

Every Lean file is on the [proofs page](/proofs), with a hash and a note saying whether it is exactly the file Lean checked.

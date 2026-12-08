# Check it yourself

You do not have to take this site's word for anything. Everything it shows as proven can be checked on your own machine, and there are two Leans to do it with.

## Which Lean

The proofs here are checked by **THUS Lean**, the version named in `lean/lean-toolchain`: `sicutdeusvult/thus-lean:v4.36.0-thus.2`. It is built from the source of the official Lean 4.36.0 with nothing in it changed, so the proof checker is Lean's own code. Two things are added: the THUS theorems, built in, and a tool called `thus` that checks a file against them.

[Its repository](https://github.com/sicutdeusvult/thus-lean) holds the source, and [its release](https://github.com/sicutdeusvult/thus-lean/releases/tag/v4.36.0-thus.2) carries a signed build attestation and two records. `IDENTITY.txt` is the comparison with the official source, file by file. `CHECKS.txt` is what the release build checked on the finished Lean, among it that a checker written apart from Lean accepts the whole library on Lean's three axioms.

That record says the source is the official source. It does not say the program is the official program bit for bit: it is built by GitHub's machines, and its name differs.

So nothing here asks you to trust that build. The same files check with the **official Lean 4.36.0**, and each part below says how. THUS Lean is built for Linux on x86-64, which on Windows is WSL. The official Lean runs on Windows, macOS and Linux.

Both are fetched by elan, Lean's version manager. The steps to install it are on [lean-lang.org/install/manual](https://lean-lang.org/install/manual).

## Check one coin

Every coin's page ends with its certificate, a Lean file, and two lines for a terminal. **Check it yourself** on the page goes to them, and so does the coin's address with `#certificate` at its end. The page fills in its own address, the coin and the Lean the proofs are pinned to. For a coin with the ticker SMPL they read:

```sh
curl -fsSL https://<this site>/api/coins/<the coin>/certificate.lean -o SMPL.lean
elan run --install sicutdeusvult/thus-lean:v4.36.0-thus.2 thus check SMPL.lean
```

The first line saves the certificate, as the **Download the certificate** button does. The second hands it to THUS Lean. elan fetches THUS Lean the first time it is named: a download of about 600 MB that unpacks to about 3 GB.

For a coin launched with version 0.4 or later the page prints a line in between:

```sh
echo "<64 hex digits>  SMPL.lean" | sha256sum -c
```

It says `SMPL.lean: OK` when the file you saved is the text whose SHA-256 the coin's metadata carries. The number on the page is the site's reading of that metadata. To read it without the site, open the coin's record on chain in an explorer, follow its metadata link, and look for `certificateSha256` under `extensions`, `thus`. The record names the metadata file by its content and cannot be changed, so that number was fixed when the coin was launched. On macOS the command is `shasum -a 256 -c`.

It prints:

```
'proven' depends on axioms: [propext, Classical.choice, Quot.sound]
'proven_onchain' depends on axioms: [propext, Classical.choice, Quot.sound]
THUS Lean audit of SMPL.lean, by Lean 4.36.0-thus.2
  1 module, 5 declarations with the ones Lean writes itself
  4 theorems
    resting on no axiom at all: 1
    resting on propext: 3, on Quot.sound: 3, on Classical.choice: 3
  not proven (sorry): 0
  resting on an axiom that is not one of Lean's three: 0
  accepted because compiled code gave the answer: 0
ok: every proof is finished and rests on nothing but Lean's own three axioms
```

Lean's kernel checked that this launch is stated well and that every promise holds for it. The first lines are Lean's own answer about the axioms: `proven`, and for a coin on chain `proven_onchain`, the promises about its pool. The rest is the tool's audit of the compiled file. The last line starts with `ok:` only when no proof in the file is left unfinished, nothing rests on an axiom beyond Lean's three, and nothing was accepted because compiled code gave the answer. Otherwise it starts with `NOT ok` and the command ends with exit code 1.

Change one number in the certificate to something off the menu and run it again: Lean refuses it.

What this does not check: the certificate is about the launch it states. Open the file, and its first definition is that launch in plain numbers. Whether the coin on chain is that launch is the next check, under "Check a coin's pool".

### Without elan

Download THUS Lean from its release, unpack it, and call the tool by its path:

```sh
curl -fsSLO https://github.com/sicutdeusvult/thus-lean/releases/download/v4.36.0-thus.2/lean-4.36.0-thus.2-linux.tar.zst
tar --zstd -xf lean-4.36.0-thus.2-linux.tar.zst
lean-4.36.0-thus.2-linux/bin/thus check SMPL.lean
```

The release lists the archive's SHA-256 in `SHA256SUMS.txt`. Verify its provenance using `gh attestation verify` and the signer/workflow constraints in the release notes. The launchpad release gate pins its SHA-256 in `lean/release-pin.json`.

### With the official Lean

Put the certificate in this package's `lean` folder and run:

```sh
cd lean
lake +leanprover/lean4:v4.36.0 build Thus
lake +leanprover/lean4:v4.36.0 env lean SMPL.lean
```

The first line has the official Lean build the theorems from the files here. The second has it check the certificate against them, and it prints the lines about the axioms:

```
'proven' depends on axioms: [propext, Classical.choice, Quot.sound]
```

## Check every theorem

With THUS Lean, from the project folder:

```sh
cd lean
lake build
lake env thus audit Thus
```

Lean builds every file. If one proof were wrong, the build would stop there. The audit then walks every declaration of the library in Lean's kernel, the definitions too, and ends with `ok:` and the same counts the [proofs page](/proofs) shows.

To also hold the manifest that is checked in to this build:

```sh
npm run lean:verify
```

It asks Lean which axioms each theorem rests on, runs the audit, and compares the answers with `lean/manifest.json`. It also builds the kernel program again and says whether the one shipped for your platform is the same, byte for byte.

With the official Lean, on any machine:

```sh
cd lean
lake +leanprover/lean4:v4.36.0 build
```

And to have the official Lean hold the manifest to its own build, set `ELAN_TOOLCHAIN` to `leanprover/lean4:v4.36.0` and run the same script. On Linux and macOS:

```sh
ELAN_TOOLCHAIN=leanprover/lean4:v4.36.0 npm run lean:verify
```

On Windows, in Command Prompt, `set ELAN_TOOLCHAIN=leanprover/lean4:v4.36.0` first and then `npm run lean:verify`. It ends by saying whether the official Lean agrees with the manifest: the same files, the same theorems, each on the same axioms, and a kernel program that prints the same menus. The official Lean never writes a manifest. This second opinion has been run on Linux only so far.

## Check a coin's pool

A coin on chain shows its pool next to Lean's plan, row by row, and reads the chain again when you open the rows. The addresses are there too: the mint, the pool and its config. Any Solana explorer shows the same accounts, and Meteora's SDK reads the same numbers out of the config.

## Read the sources

Every Lean file is on the [proofs page](/proofs), with a hash and a note saying whether it is exactly the file Lean checked. THUS Lean carries the same files built in, and `npm run lean:build` holds them to the files here byte for byte before a coin's page prints the two lines above.

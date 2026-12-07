# The kernel

Three things are called a kernel on this site. They are different, and the site always says which one answered.

## Lean's kernel

The part of Lean that checks proofs. It is small on purpose: everything else in Lean can be wrong and the kernel still catches a bad proof. It checked every theorem in `lean/` when the files were built, and it checks a certificate when you hand one to Lean.

The Lean that built the files is THUS Lean, the version named in `lean/lean-toolchain`. It is built from the source of the official Lean with nothing in it changed, so this kernel is Lean's own code. The official Lean checks the same files: see [Check it yourself](/docs/verify).

## The kernel program

`thus-kernel` is a small program compiled from `lean/Main.lean`, which imports the theorems' own library. Given a launch it answers whether the launch is stated well, what goes on chain for it, and what a trade pays.

It decides "stated well" with the `Decidable` instance of `Launch.Valid`, the same proposition the theorem `thus` takes as its premise. It works out the plan with `plan`, the same function the promises are about.

The server runs it once for every check. A launch page shows which version answered and which Lean built it.

It also writes the launch's certificate. Since version 0.4 the SHA-256 of that text goes into the coin's metadata at launch, so a certificate's wording is part of what was pinned. A later kernel program that words a certificate differently must still be able to write the old form for old coins: a coin read back from the chain is given the certificate today's kernel writes from its numbers, and its page says when that is not the text that was pinned.

## The model program

`thus-model` is its sibling, compiled from `lean/Model.lean`, and it serves the tests only. It reads lines that say what a trade was (which tax and Shield, how long after the launch, how much) and answers what the same Lean definitions say it pays: the fee, each part of it, the creator's and the platform's side. The random tests hand it every trade they make on Meteora's own program and compare, to the lamport. The server never runs it. [What is tested](/docs/tested) says what it adds to the library and why.

## The mirror

The same arithmetic written again in JavaScript. It exists so that the launch page can show numbers while you type, and so that a machine without the kernel program can still run the site.

It is not the check. Whatever it answers is labelled as the mirror's, and the tests hold it to the kernel program on every menu choice. A server started with `THUS_REQUIRE_KERNEL=1` refuses to launch anything the kernel program has not checked.

## Which one answered

| Where | Says |
|---|---|
| A check on the launch page | "Checked by the Lean kernel program", with its version, or "Checked by the JavaScript mirror, not by Lean" |
| A coin's page | The kernel program's version and the Lean that built it, or a "checked by the mirror" mark |
| The list of launches and the ticker | A launch the mirror checked is marked "mirror", and is not called proven |
| The side column on a wide screen | Whether this server runs the kernel program |

A launch is called proven only when Lean checked it: the kernel program, or Lean itself on the certificate.

## On chain there is no mirror

A server that launches on chain does not start without the kernel program, and nothing is built for a launch the kernel program has not checked. The mirror still draws the numbers on the launch page while you type. It never answers for a launch there.

# What counts as proven

On this site "proven" has one meaning: Lean's kernel checked the proof, and the file on this server is the file it checked.

## How the site decides

Three things decide what a page may say.

- **The Lean files.** Every definition and every theorem, under `lean/`.
- **The manifest.** `lean/manifest.json` is written only after Lean has built every file. It records the Lean version, a hash of each source and, theorem by theorem, the axioms it rests on.
- **The comparison.** A theorem is shown as proven only when the manifest names it, on nothing but Lean's own axioms, and every source still has the hash that was checked.

Change one character of one file and the whole site stops saying "proven" until Lean has checked the files again. The tools write the manifest only after a build that passed, and `npm run lean:verify` builds again and says whether the manifest that is checked in is still true.

## What a proof covers

A theorem here is about a definition, and the definition is the rule. For example:

```lean
theorem creation_block_pays_88 (tax created : Nat) : feeAt tax created created = 8800
```

That is a statement about every tax and every block, not about the cases somebody tried.

The kernel program is compiled from those same definitions, so the numbers a launch gets are worked out by the code the theorems are about.

## What a proof does not cover

Proofs are about the model. These things are outside it, and it is better to say so:

- **The chain itself.** That Meteora's pool program charges the schedule it is given is that program's to keep. THUS tests against Meteora's own builds of it, to the lamport, and a test is not a proof.
- **Programs not yet deployed.** The Guard and the Vault are proven as models. A program that implements them has to be held to the model before the proof says anything about it.
- **Prices.** No theorem says a coin will be worth anything.

## A coin on chain

Of a coin on chain, "proven" asks for one thing more. After its launch has landed, THUS reads its pool, its config and its mint back from the chain and sets them next to the plan Lean checked, row by row. The coin is called proven only when Lean checked its launch and every row agrees. See [On chain](/docs/chain).

## The axioms

Lean's kernel accepts three axioms as part of its logic: `propext`, `Classical.choice` and `Quot.sound`. A proof that leans on anything else, such as `sorry` or a new axiom, is refused here and the build fails.

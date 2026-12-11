# What in this repository is not THUS's own

Almost everything here was written for THUS and is under the Apache License 2.0 ([LICENSE](LICENSE)). This page names what was not, so that whoever copies the repository knows what else they are copying.

## The two programs in `lean/bin/linux-x64/`

`thus-kernel` and `thus-model` are built from the Lean sources in `lean/` by the Lean named in `lean/lean-toolchain` ([THUS Lean](https://github.com/sicutdeusvult/thus-lean), which is the official Lean 4 with THUS's theorems added). `npm run lean:build` builds them again from those sources, and `lean/manifest.json` carries the hashes of the ones that are shipped.

A program Lean builds carries Lean's own runtime inside it, and with it the libraries that runtime is linked with. Reading the two files shows these:

| What | Whose | Its licence |
|---|---|---|
| The Lean 4 runtime and core library | the Lean authors (Microsoft, the Lean FRO and contributors) | Apache License 2.0 |
| GMP, the GNU multiple precision arithmetic library | Free Software Foundation | LGPL 3.0 or later, or GPL 2.0 or later |
| libuv | the libuv project contributors | MIT |
| mimalloc | Microsoft | MIT |
| libc++abi and libunwind, from LLVM | the LLVM project | Apache License 2.0 with LLVM exceptions |

The toolchain's own repository carries the texts: `LICENSE` for Lean itself and `LICENSES` for what its releases bundle, at <https://github.com/sicutdeusvult/thus-lean>. The list above is what can be read in the two files, and it may not be all of it. Nothing in them is changed from what that toolchain produces, and `npm run lean:build` makes them again from the sources.

## What is fetched and not kept here

- The packages `package.json` names are installed by `npm install`, each under its own licence (`package-lock.json` pins them). The site's fonts come the same way.
- Meteora's and Metaplex's program builds, and LiteSVM, are fetched by `npm run chain:fixture` into `.cache/` for the tests. They are not in the repository.
- The research workspaces under `research/` name the outside libraries they need by commit, and fetch them when they are built.

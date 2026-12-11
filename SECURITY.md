# Security

THUS holds no private key and no funds. The server builds a transaction, your wallet signs it, and what you put in is held by the pool or by the Farm program, not by the site. A flaw can still cost people money, so please tell us before you tell anyone else.

## How to report

Report privately on GitHub: on this repository, open **Security**, then **Report a vulnerability**. That starts a thread only you and the maintainers can read, and nothing in it is public until a fix is out.

If that is not open to you, write to [@solanathus](https://x.com/solanathus) on X and ask for a private channel. Say only that you have a security report. Put no details in a public post, a reply or an issue.

There is no security mailbox. Nobody from THUS will ask you for a seed phrase, a private key, or a signature to "verify" a report.

THUS's own site is <https://solanathus.fun> and its account on X is <https://x.com/solanathus>. Whoever writes to you about a report from somewhere else, or asks for keys or a payment, is not THUS.

A good report says:

- what is affected: a route, a page, a file and line, or a program address;
- what someone could do with it, and to whom;
- the steps, or a proof of concept, and the commit or the day you tried it;
- how to reach you.

## What happens next

A person reads it. You are told whether it is confirmed, what is being done and when it is fixed, and you are named in the fix unless you would rather not be. No bounty programme is announced here.

## In scope

- This repository: the server (`server.mjs`, `server/`), the site (`src/`), the Lean sources and what is built from them (`lean/`), the scripts and the command line tool.
- The site as it runs: <https://solanathus.fun>.
- The Farm V2 program on Solana mainnet, `F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi`, and its source in `research/farm-v2/` on the branch `research/farm-program`.

## Not in scope

- Programs and services THUS uses and does not write: Meteora's Dynamic Bonding Curve and DAMM v2, Metaplex, wallets, RPC providers, Pinata, the host and the proxy in front of the site. Tell their owners. If the flaw is in how THUS uses one of them, it is in scope.
- Anything that needs a wallet, a browser or a machine that is already in someone else's hands.
- Flooding the site with requests from many addresses. What one visitor can take is bounded in the code, and reports of a bound that does not hold are welcome. Sheer volume is for the proxy in front of the site.
- A coin someone launched, its name, its picture or its links. Anyone can launch a coin, and THUS proves the rules of the launch, not the intentions of its creator.

## How to test

- Use your own machine. `npm run chain:fixture` and `npm run test:chain` run the whole road of a coin against Meteora's own programs in a local bank, with no network and no money. Devnet works too (`docs/deploy.md`).
- On the live site, use your own wallet and your own coins, and amounts you can lose.
- Do not flood the site or its RPC endpoint, and do not touch what belongs to someone else. If you find you can, stop there and report it.

## What has and has not been checked

- The rules of a launch are theorems, and Lean checks them when the site is built. The site shows which Lean, and [docs/verify.md](docs/verify.md) says how to check them on your own machine. That is a proof about the rules as they are stated. It is not a proof about the server, the site, or a program on chain.
- The server is tested on every change against the builds of Meteora's programs that Meteora's own toolkit tests with (`README.md`, "Tests"). Those are test builds, and nothing here claims they are the programs deployed on mainnet.
- Neither the server nor the Farm V2 program has had an independent security audit.

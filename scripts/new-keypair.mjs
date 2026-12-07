#!/usr/bin/env node
// Make a keypair file for a rehearsal on devnet, without installing the Solana tools.
//
//   npm run keypair -- --out devnet.json
//
// It writes the 64 numbers the Solana command line would write, prints the address, and never overwrites a file. The file IS the wallet:
// whoever has it can spend what it holds. It is meant for free devnet SOL. For anything real, use a wallet you already trust.
import fs from 'node:fs';
import path from 'node:path';
import { Keypair } from '@solana/web3.js';
import { args } from './lib/wallet-file.mjs';

const opt = args(); const out = typeof opt.out === 'string' ? path.resolve(opt.out) : '';
if (!out) { console.error('Name the file to write: npm run keypair -- --out devnet.json'); process.exit(1); }
if (fs.existsSync(out)) { console.error(`${out} is there already, and a keypair file is never written over.`); process.exit(1); }
const k = Keypair.generate(); fs.writeFileSync(out, JSON.stringify([...k.secretKey]), { mode: 0o600, flag: 'wx' });
console.log(`Wrote ${out}\nAddress: ${k.publicKey.toBase58()}\n\nFund it with devnet SOL at https://faucet.solana.com (choose devnet), then:\n  npm run rehearse -- --url http://localhost:8788 --keypair ${opt.out}\n\nKeep the file out of the project folder and out of git: it is the wallet.`);

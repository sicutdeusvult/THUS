#!/usr/bin/env node
// Make a keypair file for the scripts that sign from a terminal (a rehearsal, making pool configs), without installing the Solana tools.
//
//   npm run keypair -- --out devnet.json
//
// It writes the 64 numbers the Solana command line would write, prints the address, and never overwrites a file. The file IS the wallet:
// whoever has it can spend what it holds. So it is a wallet for one errand: put into it only what the next script spends.
import fs from 'node:fs';
import path from 'node:path';
import { Keypair } from '@solana/web3.js';
import { args } from './lib/wallet-file.mjs';

const opt = args(); const out = typeof opt.out === 'string' ? path.resolve(opt.out) : '';
if (!out) { console.error('Name the file to write: npm run keypair -- --out devnet.json'); process.exit(1); }
if (fs.existsSync(out)) { console.error(`${out} is there already, and a keypair file is never written over.`); process.exit(1); }
const k = Keypair.generate(); fs.writeFileSync(out, JSON.stringify([...k.secretKey]), { mode: 0o600, flag: 'wx' });
console.log(`Wrote ${out}
Address: ${k.publicKey.toBase58()}

It is a new wallet with nothing in it, on every cluster. Send it only what the script you run next spends.

  Pool configs. First see what they cost, with any address that already holds a little SOL standing in as the payer
  (the node only runs the transactions: nothing is sent, nothing is taken):
      node scripts/create-configs.mjs --url <your THUS server> --payer <an address holding 0.05 SOL> --dry
  Then send this wallet that much and make them:
      node scripts/create-configs.mjs --url <your THUS server> --keypair ${out}      (add --mainnet on mainnet)

  A devnet rehearsal. Free SOL from https://faucet.solana.com (choose devnet), then:
      node scripts/rehearse.mjs --url http://localhost:8788 --keypair ${out}

Keep the file out of the project folder and out of git: it is the wallet.`);

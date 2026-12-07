// What the command line scripts share: a keypair read from a file on this machine, a signature under a transaction a THUS server built,
// and a small HTTP client for that server.
//
// A keypair file never leaves this machine. The scripts send a server only what a wallet in a browser would: a transaction with a
// signature under it. Before signing, a transaction is read, and it is signed only when this keypair pays for it and every instruction
// in it belongs to a program on the list the script was given. So even a server that built something else cannot make these scripts
// sign it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PROGRAMS = {
  budget: 'ComputeBudget111111111111111111111111111111', system: '11111111111111111111111111111111', token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  ata: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', dbc: 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN', damm: 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG',
};
/** What a claim is made of: Meteora's two programs, the token programs, the compute budget. No transfer of SOL is among them. */
export const CLAIM_PROGRAMS = [PROGRAMS.budget, PROGRAMS.token, PROGRAMS.token2022, PROGRAMS.ata, PROGRAMS.dbc, PROGRAMS.damm];
/** A launch and a trade also wrap SOL, which is a transfer to the wallet's own token account. */
export const TRADE_PROGRAMS = [...CLAIM_PROGRAMS, PROGRAMS.system];
/** A pool config is one instruction of Meteora's curve program, with the compute budget beside it. */
export const CONFIG_PROGRAMS = [PROGRAMS.budget, PROGRAMS.dbc];

/** The .env file of the project, when there is one: read into the environment without replacing what is set already. */
export function loadEnv() { try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* no .env: the environment is what it is */ } }

/** `--name value` and `--flag` from the command line. */
export function args(argv = process.argv.slice(2)) { const out = {}; for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (!a.startsWith('--')) continue; const next = argv[i + 1]; if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true; else { out[a.slice(2)] = next; i++; } } return out; }

/** A keypair from a file: the JSON list of 64 numbers the Solana command line writes, or a base58 secret key as wallets export it. */
export function loadKeypair(file) {
  if (!file || file === true) throw new Error('name the keypair file: --keypair <path>');
  let text; try { text = fs.readFileSync(path.resolve(String(file)), 'utf8').trim(); } catch { throw new Error(`the keypair file ${file} cannot be read`); }
  try { const bytes = text.startsWith('[') ? Uint8Array.from(JSON.parse(text)) : bs58.decode(text); if (bytes.length !== 64) throw new Error('not 64 bytes'); return Keypair.fromSecretKey(bytes); }
  catch { throw new Error(`${file} is not a keypair: it should hold the 64 numbers the Solana command line writes, or a base58 secret key`); }
}

/** Sign a transaction a THUS server built, after reading it: this keypair pays, and every instruction is of an allowed program. */
export function signBuilt(base64, keypair, allowed) {
  const v = VersionedTransaction.deserialize(Buffer.from(base64, 'base64')); const m = v.message; if (m.addressTableLookups?.length) throw new Error('refusing to sign: the transaction uses lookup tables, which THUS never builds');
  const keys = m.staticAccountKeys.map(k => k.toBase58()); if (keys[0] !== keypair.publicKey.toBase58()) throw new Error('refusing to sign: another wallet would pay for this transaction');
  for (const ix of m.compiledInstructions) { const program = keys[ix.programIdIndex]; if (!allowed.includes(program)) throw new Error(`refusing to sign: the transaction calls ${program}, which is not a program this step uses`); }
  v.sign([keypair]); return Buffer.from(v.serialize()).toString('base64');
}

/** A THUS server, asked over HTTP. Errors come back as the server's own words. */
export function thus(base) {
  const root = String(base || '').replace(/\/+$/, ''); if (!/^https?:\/\//.test(root)) throw new Error('name the THUS server: --url https://your-site');
  const call = async (p, init) => {
    let res; try { res = await fetch(root + p, init); } catch (e) { throw new Error(`${root} did not answer (${String(e?.cause?.code || e?.message || e).slice(0, 60)}). Is the THUS server running there?`); }
    const body = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => null) : null;
    /* every answer of a THUS server under /api is JSON: anything else comes from another site at that address (a placeholder, a host's own page) */
    if (body === null || typeof body !== 'object') throw Object.assign(new Error(`${root} answered${res.ok ? '' : ` ${res.status}`}, but not the way a THUS server does: ${p.split('?')[0]} is not JSON there. THUS is not running at that address (yet). A server on this machine is at http://localhost:8788 once npm start runs.`), { status: res.status });
    if (!res.ok) throw Object.assign(new Error(body.error || `the server answered ${res.status}`), { status: res.status, body });
    return body;
  };
  const api = { root, get: p => call(p), post: (p, data) => call(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }), upload: (p, bytes) => call(p, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes }) };
  /** What the server says about itself, held to being a THUS server of this version: one that says whether it is a preview or on chain. */
  api.config = async () => { const c = await api.get('/api/config'); if (!['preview', 'devnet', 'mainnet'].includes(c.mode) || !c.menu?.taxMenu) throw new Error(`${root} is not a THUS 0.2 server: it does not say whether it is a preview or on chain. An older THUS may be running there.`); return c; };
  return api;
}

/** Lamports as SOL with nine decimals and no trailing zeros. */
export const sol = lamports => { const n = BigInt(lamports); const s = (n < 0n ? -n : n).toString().padStart(10, '0'); return `${n < 0n ? '-' : ''}${s.slice(0, -9)}.${s.slice(-9)}`.replace(/\.?0+$/, ''); };
export const sleep = ms => new Promise(r => setTimeout(r, ms));

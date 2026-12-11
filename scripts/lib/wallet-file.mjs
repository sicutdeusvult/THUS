// What the command line scripts share: a keypair read from a file on this machine, a signature under a transaction a THUS server built,
// and a small HTTP client for that server.
//
// A keypair file never leaves this machine. The scripts send a server only what a wallet in a browser would: a transaction with a
// signature under it. Automatic signing requires explicit trust in a direct numeric-loopback service. Remote responses
// cannot authorize signatures. The route and exact prepared bytes are retained locally and checked before signing.
// The program allowlist is additional defense, not an independent proof of transaction intent.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { operatorServer, operatorRequest, requireLocalSigning } from './operator-http.mjs';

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

// No exported raw-byte signing entry point. Only a locally retained preparation can reach this function.
function signBuilt(base64, keypair, allowed) {
  if (typeof base64 !== 'string' || base64.length > 1644 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error('refusing to sign: invalid transaction encoding');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > 1232 || bytes.toString('base64') !== base64) throw new Error('refusing to sign: noncanonical transaction');
  const v = VersionedTransaction.deserialize(bytes);
  if (!Buffer.from(v.serialize()).equals(bytes) || !v.signatures.length || v.signatures.some(s => s.length !== 64 || s.some(b => b !== 0))) throw new Error('refusing to sign: expected an exact unsigned transaction');
  const m = v.message; if (m.addressTableLookups?.length) throw new Error('refusing to sign: the transaction uses lookup tables, which THUS never builds');
  const keys = m.staticAccountKeys.map(k => k.toBase58()); if (keys[0] !== keypair.publicKey.toBase58()) throw new Error('refusing to sign: another wallet would pay for this transaction');
  for (const ix of m.compiledInstructions) { const program = keys[ix.programIdIndex]; if (!allowed.includes(program)) throw new Error(`refusing to sign: the transaction calls ${program}, which is not a program this step uses`); }
  if (!m.compiledInstructions.length || v.signatures.length !== m.header.numRequiredSignatures || new Set(keys).size !== keys.length) throw new Error('refusing to sign: invalid message layout');
  v.sign([keypair]); return Buffer.from(v.serialize()).toString('base64');
}

const clients = new WeakMap();
const routes = Object.freeze({
  '/api/config/prepare': { id: 'txId', allowed: CONFIG_PROGRAMS },
  '/api/claim/prepare': { id: 'txId', allowed: CLAIM_PROGRAMS },
  '/api/launch/prepare': { id: 'launchId', allowed: TRADE_PROGRAMS },
  '/api/trade/prepare': { id: 'txId', allowed: TRADE_PROGRAMS },
});

/** Explicitly trust a service controlled by the local operator. The caller must
 * use a fresh, directly received preparation from this same client and route.
 * Local trust is required even if every program is on the allowlist. */
export function operatorSigner(api, keypair, explicit) {
  const state = clients.get(api);
  requireLocalSigning(state?.target, explicit);
  return (prepared, route) => {
    const policy = Object.hasOwn(routes, route) && routes[route];
    const ticket = state.prepared.get(prepared);
    if (!policy || !ticket || ticket.route !== route || ticket.transaction !== prepared.transaction ||
        ticket.id !== prepared[policy.id]) throw new Error('refusing to sign: not an unchanged preparation from the trusted local service');
    state.prepared.delete(prepared);
    return { id: ticket.id, signedTransaction: signBuilt(ticket.transaction, keypair, policy.allowed) };
  };
}

/** A THUS server, asked over HTTP. Errors come back as the server's own words. */
export function thus(base) {
  const target = operatorServer(base), root = target.root, prepared = new WeakMap();
  const call = async (p, init) => {
    let res; try { res = await operatorRequest(target, p, init); } catch (e) { throw new Error(`${root} did not answer (${String(e?.cause?.code || e?.message || e).slice(0, 60)}). Is the THUS server running there?`); }
    const body = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => null) : null;
    /* every answer of a THUS server under /api is JSON: anything else comes from another site at that address (a placeholder, a host's own page) */
    if (body === null || typeof body !== 'object') throw Object.assign(new Error(`${root} answered${res.ok ? '' : ` ${res.status}`}, but not the way a THUS server does: ${p.split('?')[0]} is not JSON there. THUS is not running at that address (yet). A server on this machine is at http://localhost:8788 once npm start runs.`), { status: res.status });
    if (!res.ok) throw Object.assign(new Error(body.error || `the server answered ${res.status}`), { status: res.status, body });
    const policy = Object.hasOwn(routes, p) && routes[p];
    if (target.local && init?.method === 'POST' && policy && !Array.isArray(body) &&
        typeof body.transaction === 'string' && typeof body[policy.id] === 'string' && body[policy.id].length) {
      prepared.set(body, { route:p, transaction:body.transaction, id:body[policy.id] });
    }
    return body;
  };
  const api = { root, get: p => call(p), post: (p, data) => call(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }), upload: (p, bytes) => call(p, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes }) };
  /** What the server says about itself, held to being a THUS server of this version: one that says whether it is a preview or on chain. */
  api.config = async () => { const c = await api.get('/api/config'); if (!['preview', 'devnet', 'mainnet'].includes(c.mode) || !c.menu?.taxMenu) throw new Error(`${root} is not a THUS 0.2 server: it does not say whether it is a preview or on chain. An older THUS may be running there.`); return c; };
  clients.set(api, { target, prepared });
  return Object.freeze(api);
}

/** Lamports as SOL with nine decimals and no trailing zeros. */
export const sol = lamports => { const n = BigInt(lamports); const s = (n < 0n ? -n : n).toString().padStart(10, '0'); return `${n < 0n ? '-' : ''}${s.slice(0, -9)}.${s.slice(-9)}`.replace(/\.?0+$/, ''); };
export const sleep = ms => new Promise(r => setTimeout(r, ms));

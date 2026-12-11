#!/usr/bin/env node
// node scripts/farm-activation-sign.mjs [--rpc <endpoint>] [--port 8799] [--priority-fee <microlamports>]
//
// The one-time Farm V2 reserve bootstrap, signed in the sponsor's own browser wallet.
// A page on 127.0.0.1 hands the wallet one prepared transaction and returns what it signed.
// No key file, no seed phrase and no server-side signer. Reads use the same finalized
// checks as farm-activation-check.mjs. The transaction is the instruction CI rehearses
// against the deployed bytes, with an optional priority fee in front.
// A successful bootstrap moves exactly 60,000,000 THUS and starts the campaign clock. It cannot be undone.
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import bs58 from 'bs58';
import { ComputeBudgetProgram, Connection, PublicKey, SystemProgram, Transaction, VersionedTransaction } from '@solana/web3.js';
import { GENESIS } from '../server/chain/rpc.mjs';
import { FARM_BUILD, farmAddresses, observeFarm } from '../server/chain/farm-status.mjs';
import { positionKeys } from '../server/chain/farm-position.mjs';
import { TOKEN_LEGACY } from '../server/chain/guard.mjs';
import { json, send, readJson, fail } from '../server/http.mjs';
import { checkActivation } from './farm-activation-check.mjs';
import { bootstrapInstruction } from './farm-activation-plan.mjs';
import { page } from './farm-activation-page.mjs';

const BUDGET = 60_000_000_000_000n;
const UNIT_LIMIT = 150_000; // the rehearsed bootstrap uses about 48,000
const HEADROOM = 20;        // blocks a signed transaction must still have before it is sent
const COMPUTE = ComputeBudgetProgram.programId.toBase58();
// Assertion-only guard some wallets append to what they sign. It can make a transaction fail, never do more.
const LIGHTHOUSE = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95';
const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';

/** Something the sponsor can act on. Everything else is reported as an unexpected failure. */
export class Refused extends Error {}
const need = (ok, message) => { if (!ok) throw new Refused(message); };
const whole = n => Number.isSafeInteger(n) && n >= 0;

// ---- what the bootstrap must leave behind, read from a simulation of the exact bytes ----

const simulated = a => a && typeof a.owner === 'string' && Array.isArray(a.data) && a.data[1] === 'base64'
  ? { owner: a.owner, executable: a.executable === true, lamports: a.lamports, data: Buffer.from(a.data[0], 'base64') } : null;

function tokens(a, holder, mint, label) {
  need(a && a.owner === TOKEN_LEGACY && !a.executable && whole(a.lamports) && a.lamports > 0 && a.data.length === 165,
    'Simulation: ' + label + ' is not a token account.');
  const b = a.data;
  need(b.subarray(0, 32).equals(mint.toBuffer()) && b.subarray(32, 64).equals(holder.toBuffer()) && b[108] === 1 &&
    [72, 109, 129].every(i => b.readUInt32LE(i) === 0) && b.readBigUInt64LE(121) === 0n, 'Simulation: ' + label + ' has unexpected controls.');
  return b.readBigUInt64LE(64);
}

/** The post-state of [farm, principal vault, reward vault, sponsor token account] after a simulated bootstrap. */
export function checkEffects(owner, beforeRaw, accounts) {
  const { actor } = positionKeys(owner);
  const [, , mint, , authority] = farmAddresses();
  need(Array.isArray(accounts) && accounts.length === 4 && typeof beforeRaw === 'bigint' && beforeRaw >= BUDGET, 'Simulation returned no account state.');
  const [farm, principal, rewards, source] = accounts;
  need(farm && farm.owner === FARM_BUILD.program && !farm.executable && farm.data.length === 80, 'Simulation: the campaign ledger was not created.');
  const expected = Buffer.alloc(80);
  expected.write('THUSFRM3');
  expected.writeBigUInt64LE(BUDGET, 32);
  const start = farm.data.readBigInt64LE(72);
  // Every byte except the start time is fixed: no principal, nothing reserved or paid, the whole budget free.
  need(farm.data.subarray(0, 72).equals(expected.subarray(0, 72)) && start > 0n, 'Simulation: the campaign ledger is not the funded initial state.');
  need(tokens(principal, authority, mint, 'the principal vault') === 0n, 'Simulation: the principal vault is not empty.');
  need(tokens(rewards, authority, mint, 'the reward vault') === BUDGET, 'Simulation: the reward vault does not hold exactly 60,000,000 THUS.');
  const after = tokens(source, actor, mint, 'the sponsor token account');
  need(after === beforeRaw - BUDGET, 'Simulation: the sponsor is not debited exactly 60,000,000 THUS.');
  return { startUnix: Number(start), sponsorAfterRaw: after.toString() };
}

// ---- what the wallet returned ----

const sameInstruction = (a, b) => a.programId.equals(b.programId) && Buffer.from(a.data).equals(Buffer.from(b.data)) &&
  a.keys.length === b.keys.length && a.keys.every((k, i) => k.pubkey.equals(b.keys[i].pubkey) &&
    k.isSigner === b.keys[i].isSigner && k.isWritable === b.keys[i].isWritable);

/** One legacy message, one signature by the sponsor, the prepared blockhash, and the bootstrap exactly once and unchanged.
 *  A wallet may have added or replaced compute-budget instructions and appended its assertion guard. Nothing else passes. */
export function readSigned(item, signed) {
  need(typeof signed === 'string' && signed.length > 0 && signed.length <= 1644, 'The wallet returned no transaction.');
  const bytes = Buffer.from(signed, 'base64');
  need(bytes.toString('base64') === signed && bytes.length > 65 && bytes.length <= 1232 && bytes[0] === 1 && (bytes[65] & 0x80) === 0,
    'The wallet returned something other than one legacy transaction with one signature.');
  const { actor } = positionKeys(item.owner);
  let tx;
  try { tx = Transaction.from(bytes); } catch { throw new Refused('The wallet returned a transaction that cannot be read.'); }
  need(tx.signatures.length === 1 && tx.signatures[0].publicKey.equals(actor) && tx.feePayer?.equals(actor),
    'The transaction is not signed by the sponsor wallet alone.');
  need(tx.recentBlockhash === item.blockhash, 'The wallet changed the blockhash. Nothing was sent. Prepare and sign again.');
  need(bytes.subarray(1, 65).some(Boolean) && tx.verifySignatures() && tx.serialize().equals(bytes), 'The signature does not verify.');
  const exact = bytes.subarray(65).equals(item.bytes.subarray(65));
  const added = [];
  let found = 0;
  for (const ix of tx.instructions) {
    if (sameInstruction(ix, item.bootstrap)) { ++found; continue; }
    if (item.fees.some(own => sameInstruction(ix, own))) continue;
    const program = ix.programId.toBase58();
    need(program !== FARM_BUILD.program, 'The prepared instruction was changed or repeated. Nothing was sent.');
    need(program === COMPUTE || program === LIGHTHOUSE, 'The wallet added an instruction for ' + program + '. Nothing was sent.');
    added.push(program);
  }
  need(found === 1 && (!exact || added.length === 0), 'The prepared instruction is missing or was changed. Nothing was sent.');
  return { bytes, signature: bs58.encode(bytes.subarray(1, 65)), exact, added };
}

// ---- prepare, submit, receipt ----

export function createActivation({ conn, check = checkActivation, observe = observeFarm, priorityFee = 0, record = null, log = () => {} }) {
  need(whole(priorityFee) && priorityFee <= 5_000_000, 'The priority fee must be 0 to 5,000,000 microlamports per unit.');
  let current = null, cluster = null;
  const watch = owner => { const [, , , farm, , principal, rewards] = farmAddresses(); return [farm, principal, rewards, positionKeys(owner).ata]; };

  async function mainnet() {
    cluster ??= await conn.getGenesisHash();
    need(cluster === GENESIS.mainnet, 'This RPC endpoint is not Solana mainnet.');
  }
  // The exact prepared or signed bytes. Never replace the blockhash.
  async function simulate(bytes, owner, beforeRaw, minContextSlot, sigVerify) {
    const r = await conn.simulateTransaction(VersionedTransaction.deserialize(bytes), {
      commitment: 'confirmed', minContextSlot, sigVerify, replaceRecentBlockhash: false,
      accounts: { encoding: 'base64', addresses: watch(owner).map(k => k.toBase58()) },
    });
    need(whole(r?.context?.slot) && r.context.slot >= minContextSlot, 'The RPC endpoint answered from an older state. Try again.');
    if (r.value?.err !== null) {
      const last = Array.isArray(r.value?.logs) ? r.value.logs.filter(l => /failed|error/i.test(l)).slice(-2).join(' | ') : '';
      throw new Refused('The network would refuse this transaction: ' + JSON.stringify(r.value?.err ?? 'unknown') + (last ? ' (' + last.slice(0, 300) + ')' : ''));
    }
    const effects = checkEffects(owner, beforeRaw, (r.value.accounts || []).map(simulated));
    return { slot: r.context.slot, units: whole(r.value.unitsConsumed) ? r.value.unitsConsumed : null, ...effects };
  }

  /** Read-only. The finalized checks of farm-activation-check.mjs for this sponsor. */
  async function preflight(owner) {
    positionKeys(owner);
    await mainnet();
    return check(owner);
  }

  async function prepare(owner) {
    need(current?.state !== 'sent', 'A signed transaction is still being confirmed. Wait for its result.');
    need(current?.state !== 'finalized', 'The reserve is already initialized.');
    const { actor } = positionKeys(owner);
    await mainnet();
    const quote = await check(owner);
    need(quote?.phase === 'uninitialized' && quote.sponsor === owner && whole(quote.slot) && whole(quote.balanceLamports) &&
      whole(quote.minimumLamports), 'The preflight did not return a quote.');
    const feeLamports = Math.ceil(priorityFee * UNIT_LIMIT / 1_000_000);
    need(quote.balanceLamports >= quote.minimumLamports + feeLamports, 'The sponsor wallet needs more SOL for rent and fees.');
    const { context, value } = await conn.getLatestBlockhashAndContext({ commitment: 'confirmed', minContextSlot: quote.slot });
    need(whole(context?.slot) && context.slot >= quote.slot && whole(value?.lastValidBlockHeight) && value.lastValidBlockHeight > 0 &&
      typeof value.blockhash === 'string' && new PublicKey(value.blockhash).toBase58() === value.blockhash &&
      value.blockhash !== SystemProgram.programId.toBase58(), 'The RPC endpoint returned no usable blockhash.');
    const bootstrap = bootstrapInstruction(owner);
    const fees = priorityFee > 0 ? [ComputeBudgetProgram.setComputeUnitLimit({ units: UNIT_LIMIT }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityFee })] : [];
    const tx = new Transaction({ feePayer: actor, recentBlockhash: value.blockhash }).add(...fees, bootstrap);
    const bytes = tx.serialize({ requireAllSignatures: false });
    const beforeRaw = BigInt(quote.balanceRaw);
    const preview = await simulate(bytes, owner, beforeRaw, context.slot, false);
    current = { id: randomBytes(24).toString('hex'), state: 'prepared', owner, bytes, bootstrap, fees, blockhash: value.blockhash,
      lastHeight: value.lastValidBlockHeight, slot: preview.slot, beforeRaw, signature: null, added: [], result: null };
    log('prepared for ' + owner + ', valid through block height ' + current.lastHeight);
    return { id: current.id, transaction: bytes.toString('base64'), lastValidBlockHeight: current.lastHeight,
      priorityFeeLamports: feeLamports, simulatedUnits: preview.units, simulatedStartUnix: preview.startUnix, quote };
  }

  async function submit({ id, signed }) {
    const item = current;
    need(item && typeof id === 'string' && id === item.id && item.state === 'prepared', 'This request is no longer open. Prepare again.');
    const { bytes, signature, exact, added } = readSigned(item, signed);
    // One use, whatever happens next: a second approval of the same request is never sent.
    item.state = 'void';
    await simulate(bytes, item.owner, item.beforeRaw, item.slot, true);
    const height = await conn.getBlockHeight('confirmed');
    need(whole(height) && height + HEADROOM <= item.lastHeight, 'The approval took too long and the transaction would expire. Nothing was sent. Prepare and sign again.');
    item.state = 'sent';
    item.signature = signature;
    item.added = added;
    log('sending ' + signature + (exact ? '' : ' (the wallet added: ' + added.join(', ') + ')'));
    try {
      await conn.sendRawTransaction(bytes, { skipPreflight: false, preflightCommitment: 'confirmed', minContextSlot: item.slot });
    } catch (error) {
      // A preflight refusal is answered by the node before it forwards anything. Any other failure may have
      // happened after broadcast: keep the signature and let the receipt decide. Never rebuild or resend here.
      if (error?.code === -32002 || /Transaction simulation failed/.test(String(error?.message))) {
        item.state = 'void';
        item.signature = null;
        throw new Refused('The node refused the transaction in its preflight check. Nothing was sent. ' + String(error?.message || '').slice(0, 300));
      }
      log('the send call did not answer cleanly; waiting for the receipt of ' + signature);
    }
    return receipt(id);
  }

  async function receipt(id) {
    const item = current;
    need(item && id === item.id && item.signature, 'There is no sent transaction to look up.');
    if (item.result) return item.result;
    const { signature, lastHeight } = item;
    const answer = extra => ({ signature, walletAdded: item.added, ...extra });
    const result = await conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
    const status = result?.value?.[0];
    if (status?.confirmationStatus === 'finalized' && whole(status.slot) && status.slot > 0 && status.err !== undefined) {
      if (status.err !== null) {
        item.state = 'failed';
        return item.result = answer({ status: 'failed', slot: status.slot, error: JSON.stringify(status.err) });
      }
      // The repository's own finalized reading decides what is reported as done. A node that has
      // not caught up to the receipt's slot is asked again on the next lookup.
      let farm = null;
      try { ({ status: farm } = await observe(conn, status.slot)); } catch { /* read again */ }
      if (!(farm?.phase === 'initialized' && whole(farm.startUnix) && farm.startUnix > 0))
        return answer({ status: 'pending', seen: 'finalized', slot: status.slot });
      item.state = 'finalized';
      item.result = answer({ status: 'finalized', slot: status.slot, farm });
      if (record) await record({ scope: 'Farm V2 reserve bootstrap, as read from one RPC endpoint.', sponsor: item.owner, program: FARM_BUILD.program,
        mint: FARM_BUILD.mint, sha256: FARM_BUILD.sha256, ...item.result });
      log('finalized at slot ' + status.slot + ', campaign start ' + new Date(farm.startUnix * 1000).toISOString());
      return item.result;
    }
    // A missing signature by itself proves nothing. Only a finalized height past the
    // blockhash horizon and a second miss on a node that far along mean it can never land.
    if (status === null) {
      const { blockHeight, absoluteSlot } = await conn.getEpochInfo('finalized');
      if (whole(blockHeight) && blockHeight > lastHeight && whole(absoluteSlot) && absoluteSlot >= FARM_BUILD.slot) {
        const newer = await conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
        if (newer?.value?.[0] === null && whole(newer.context?.slot) && newer.context.slot >= absoluteSlot) {
          item.state = 'expired';
          return item.result = answer({ status: 'expired', slot: absoluteSlot });
        }
      }
    }
    return answer({ status: 'pending', seen: status?.confirmationStatus ?? null });
  }

  return { preflight, prepare, submit, receipt };
}

// ---- the loopback page ----

/** POST and one fixed method list only, to one endpoint, without redirects. */
export function connect(rpc, fetchImpl = fetch) {
  const allowed = new Set(['getGenesisHash', 'getMultipleAccounts', 'getLatestBlockhash', 'simulateTransaction', 'sendTransaction',
    'getSignatureStatuses', 'getBlockHeight', 'getEpochInfo']);
  const target = new URL(rpc).href;
  return new Connection(rpc, {
    commitment: 'finalized', disableRetryOnRateLimit: true,
    fetch: async (url, init) => {
      const { method } = JSON.parse(init.body);
      if (new URL(url).href !== target || init.method !== 'POST' || !allowed.has(method)) throw new Error('Unexpected RPC request');
      return fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20000) });
    },
  });
}

export function serve({ activation, port = 8799, token = randomBytes(24).toString('hex'), log = console.log }) {
  const origins = () => [`http://127.0.0.1:${server.address().port}`, `http://localhost:${server.address().port}`];
  const secret = Buffer.from(token);
  const authorized = value => { const given = Buffer.from(String(value ?? '')); return given.length === secret.length && timingSafeEqual(given, secret); };
  const server = http.createServer(async (req, res) => {
    const plain = { 'Content-Type': 'text/plain; charset=utf-8' };
    try {
      // A name that resolves here must not reach this page: only the literal loopback hosts are served.
      const here = origins();
      if (!here.some(o => 'http://' + req.headers.host === o)) return send(res, 403, 'Forbidden\n', plain);
      const url = new URL(req.url || '/', here[0]);
      if (req.method === 'GET' && url.pathname === '/') {
        const nonce = randomBytes(16).toString('base64');
        return send(res, 200, page({ token, nonce }), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
      }
      const task = url.pathname.match(/^\/api\/(preflight|prepare|submit|receipt)$/)?.[1];
      if (!task || req.method !== 'POST') return send(res, 404, 'Not found\n', plain);
      if (!here.includes(req.headers.origin) || req.headers['content-type']?.split(';')[0] !== 'application/json' ||
          !authorized(req.headers['x-thus-activation'])) throw fail('Forbidden', 403);
      const body = await readJson(req, 4096);
      const result = task === 'preflight' ? await activation.preflight(body.owner)
        : task === 'prepare' ? await activation.prepare(body.owner)
        : task === 'submit' ? await activation.submit(body)
        : await activation.receipt(body.id);
      return json(res, 200, result);
    } catch (error) {
      const refused = error instanceof Refused || /^Farm (activation check|position check|observation) failed: /.test(String(error?.message)) ||
        /^(Farm has already started|Mainnet RPC|Unexpected genesis|Invalid|Genesis changed)/.test(String(error?.message));
      // An endpoint that does not answer is said in fixed words: its address usually carries a key.
      const unreachable = !refused && !error?.statusCode && /fetch failed|timed? ?out|aborted|ECONN|ENOTFOUND|EAI_AGAIN|\b(429|502|503|504)\b|Too Many Requests/i.test(String(error?.message) + String(error?.cause?.message ?? ''));
      if (!refused && !error?.statusCode) log((unreachable ? 'the RPC endpoint did not answer: ' : 'unexpected failure: ') + String(error?.stack || error).slice(0, 600));
      if (!res.headersSent) json(res, error?.statusCode || (refused ? 409 : unreachable ? 503 : 500),
        { error: refused || error?.statusCode ? String(error.message)
          : unreachable ? 'The RPC endpoint did not answer or is rate limiting. Wait a moment and try again. Nothing was sent unless a signature is shown.'
          : 'Unexpected failure. See the terminal. Nothing was sent unless a signature is shown.' });
    }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 30000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // The literal loopback address only: never a wildcard or a hostname.
    server.listen(port, '127.0.0.1', () => resolve({ server, token, url: origins()[0] + '/' }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = name => { const i = process.argv.indexOf(name); return i > 1 ? String(process.argv[i + 1] ?? '') : null; };
  try {
    const known = new Set(['--rpc', '--port', '--priority-fee']);
    for (let i = 2; i < process.argv.length; i += 2) if (!known.has(process.argv[i]) || process.argv[i + 1] === undefined) throw new Refused('Usage: node scripts/farm-activation-sign.mjs [--rpc <endpoint>] [--port 8799] [--priority-fee <microlamports>]');
    const rpc = flag('--rpc') || process.env.SOLANA_RPC_URL || PUBLIC_RPC;
    need(/^https:\/\/\S+$/.test(rpc), 'The RPC endpoint must be an https address.');
    const port = Number(flag('--port') ?? 8799), priorityFee = Number(flag('--priority-fee') ?? 100_000);
    need(Number.isInteger(port) && port >= 1024 && port <= 65535, 'The port must be 1024 to 65535.');
    const conn = connect(rpc);
    // The finalized checks read through the same endpoint. Their own method list still applies.
    const check = owner => checkActivation(owner, (_url, init) => fetch(rpc, init));
    const record = async result => {
      const file = 'farm-activation-' + result.signature.slice(0, 12) + '.json';
      await writeFile(file, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
      console.log('Record written to ' + file);
    };
    const activation = createActivation({ conn, check, priorityFee, record, log: line => console.log('[farm] ' + line) });
    const { url } = await serve({ activation, port });
    console.log('Farm V2 reserve bootstrap. Program ' + FARM_BUILD.program + ', mint ' + FARM_BUILD.mint + '.');
    console.log('RPC endpoint: ' + new URL(rpc).host + '. Priority fee: ' + priorityFee + ' microlamports per unit.');
    console.log('Open ' + url + ' in the browser that has the sponsor wallet. Stop with Ctrl+C.');
    console.log('This page never asks for a seed phrase or a private key. Only the wallet signs.');
  } catch (error) {
    console.error(error instanceof Refused ? error.message : 'Could not start: ' + String(error?.message || error).slice(0, 300));
    process.exitCode = 1;
  }
}

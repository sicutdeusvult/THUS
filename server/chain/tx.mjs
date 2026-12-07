// Transactions: built here, signed in the visitor's wallet, sent from here.
//
// The server holds no key that owns anything. It builds a transaction, the wallet signs it, and the server sends what came back, on one
// condition: the signed transaction still carries the instructions the server built, in order, paid by the wallet it was built for. A
// wallet may add its own compute budget or its own guard instructions (Phantom's Lighthouse assertions); anything else is refused. So this
// server's RPC cannot be used to send a transaction it did not write.
import { createPublicKey, verify as edVerify } from 'node:crypto';
import { ComputeBudgetProgram, PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';

export const PACKET = 1232;
const COMPUTE_BUDGET = ComputeBudgetProgram.programId.toBase58();
/** Programs a wallet may add instructions of to a transaction it signs: the compute budget, and Lighthouse (assertions that make the
 *  transaction fail if it does more than the wallet simulated). */
export const WALLET_MAY_ADD = new Set([COMPUTE_BUDGET, 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95']);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The wire size of a legacy transaction (web3.js refuses to serialize one over the packet, so it is measured first). */
export function legacySize(tx) { const msg = tx.serializeMessage(); const sigs = msg[0] || 1; return 1 + 64 * sigs + msg.length; }

/** One instruction as plain text: its program, its accounts in order, its data. */
const plain = (programId, accounts, data) => ({ p: programId, a: accounts, d: Buffer.from(data).toString('base64') });
/** The instructions of a transaction this server built, in the form they are remembered and compared in. */
export const builtInstructions = tx => tx.instructions.map(ix => plain(ix.programId.toBase58(), ix.keys.map(k => k.pubkey.toBase58()), ix.data));

/** A serialized transaction, read: who pays, who must sign, the instructions, the message bytes. Legacy or version 0 without lookup tables.
 *  Whatever the bytes are, the answer is a reading or a refusal in words (400): bytes that parse into something that is not a whole
 *  transaction (no signature, an account index that points nowhere) are refused like bytes that do not parse at all. */
export function readTransaction(bytes) {
  const not = (words = 'that is not a Solana transaction') => Object.assign(new Error(words), { statusCode: 400 });
  let v; try { v = VersionedTransaction.deserialize(bytes); } catch { throw not(); }
  try {
    const m = v.message; if (m.addressTableLookups?.length) throw not('a transaction with lookup tables is not one THUS built');
    const keys = m.staticAccountKeys.map(k => k.toBase58()); const need = m.header.numRequiredSignatures;
    if (!keys.length || !Number.isInteger(need) || need < 1 || need > keys.length || v.signatures.length !== need || v.signatures.some(s => s?.length !== 64)) throw not();
    const key = i => { const k = keys[i]; if (k === undefined) throw not(); return k; };
    const instructions = m.compiledInstructions.map(ix => plain(key(ix.programIdIndex), [...ix.accountKeyIndexes].map(key), ix.data));
    return { payer: keys[0], signers: keys.slice(0, need), signatures: v.signatures.map(s => Buffer.from(s)), instructions, message: Buffer.from(m.serialize()), blockhash: m.recentBlockhash, signature: bs58.encode(v.signatures[0]) };
  } catch (e) { throw e?.statusCode === 400 ? e : not(); }
}

const same = (x, y) => x.p === y.p && x.d === y.d && x.a.length === y.a.length && x.a.every((k, i) => k === y.a[i]);
/** Whether a signed transaction is the one that was built: paid by `payer`, carrying what was built in order, and nothing else but what
 *  a wallet may add. The compute budget is the wallet's to set: a wallet with its own priority fee setting replaces the limit and the
 *  price that were built, so those are not compared (they only decide what the signer pays the network). Everything else that was
 *  built must be there, unchanged and in order. Answers '' when it is, else why not, in words. */
export function notTheBuilt(signed, built, payer) {
  if (signed.payer !== payer) return 'another wallet pays for it than the one it was built for';
  const core = built.filter(ix => ix.p !== COMPUTE_BUDGET); let at = 0;
  for (const ix of signed.instructions) {
    if (at < core.length && same(ix, core[at])) { at++; continue; }
    if (!WALLET_MAY_ADD.has(ix.p)) return 'it carries an instruction THUS did not build';
  }
  return at === core.length ? '' : 'an instruction THUS built is missing from it or was changed';
}

const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
/** Whether every wallet that must sign has signed, and each signature is that wallet's over this very message. */
export function fullySigned(signed) {
  if (signed.signatures.length !== signed.signers.length) return false;
  return signed.signers.every((address, i) => { const sig = signed.signatures[i]; if (!sig || sig.every(b => b === 0)) return false; try { return edVerify(null, signed.message, createPublicKey({ key: Buffer.concat([SPKI, new PublicKey(address).toBuffer()]), format: 'der', type: 'spki' }), sig); } catch { return false; } });
}

/** A Custom(n) program error out of whatever an RPC node or a simulation answered, or null. */
export function customError(err) { try { const j = typeof err === 'string' ? err : JSON.stringify(err); const m = j.match(/"Custom":\s*(\d+)/) || j.match(/Custom\((\d+)\)/) || j.match(/custom program error: 0x([0-9a-f]+)/i); return m ? (m[0].includes('0x') ? parseInt(m[1], 16) : Number(m[1])) : null; } catch { return null; } }

/** Run a transaction on the node without sending it: no signature is checked and the node puts in its own recent blockhash. Answers
 *  { ok, units, error, code, logs, accounts }; `accounts` are the ones asked for, as they would be AFTER the transaction. */
export async function simulate(connection, tx, { accounts = [] } = {}) {
  const v = new VersionedTransaction(tx.compileMessage());
  const r = await connection.simulateTransaction(v, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', ...(accounts.length ? { accounts: { encoding: 'base64', addresses: accounts } } : {}) });
  const err = r?.value?.err ?? null; return { ok: !err, units: Number(r?.value?.unitsConsumed || 0), error: err, code: err ? customError(err) : null, logs: r?.value?.logs || [], accounts: r?.value?.accounts || null };
}

/** Put the compute budget in front: a limit a fifth over what the simulation used, and the price a unit pays for priority. An SDK that
 *  already set one of the two keeps its own (a transaction may carry each only once). */
export function withBudget(tx, { units, microLamports }) {
  const has = kind => tx.instructions.some(ix => ix.programId.equals(ComputeBudgetProgram.programId) && ix.data[0] === kind); const add = [];
  if (!has(2)) add.push(ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(1_400_000, Math.max(40_000, Math.ceil(units * 1.2) + 15_000)) }));
  if (!has(3)) add.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: Math.max(0, Math.round(microLamports)) }));
  tx.instructions.unshift(...add); return tx;
}

/** Send a signed transaction and wait for the chain to say what became of it. It is sent again every few seconds until it lands (a node
 *  may drop one silently), and given up on only when its blockhash can no longer be used. Resolves { signature, slot }; rejects with
 *  `landed: false` when it certainly did not land (nothing moved) and `landed: null` when that could not be learned in time. */
export async function sendAndConfirm(connection, bytes, { signature, lastValidBlockHeight = 0, timeoutMs = 90_000, pollMs = 1500, resendMs = 4000, wait = sleep } = {}) {
  let sent = false; let sendError = null;
  try { await connection.sendRawTransaction(bytes, { skipPreflight: false, maxRetries: 0, preflightCommitment: 'confirmed' }); sent = true; } catch (e) { sendError = e; }
  if (!sent) { /* a node that refuses in preflight has said the transaction would fail: nothing was sent. Anything else (a timeout, a gateway error) says nothing, so the chain is asked. */
    const text = String(sendError?.message || sendError); const code = customError(text);
    /* "Blockhash not found" is not a verdict: a node that lags says it of a blockhash another node gave a moment ago. The loop below settles it. */
    const refused = !/Blockhash not found/i.test(text) && (code !== null || /simulation failed|insufficient (funds|lamports)|signature verification/i.test(text));
    if (/already been processed/i.test(text)) sent = true;
    else if (refused) throw Object.assign(new Error(text.split('\n')[0].slice(0, 300)), { landed: false, code, logs: Array.isArray(sendError?.logs) ? sendError.logs : [] });
  }
  const start = Date.now(); let lastSend = Date.now(); let lastHeight = 0;
  for (;;) {
    const st = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: false }).catch(() => ({ value: [null] }))).value[0];
    if (st) {
      if (st.err) throw Object.assign(new Error(`the transaction failed on chain: ${JSON.stringify(st.err)}`), { landed: false, code: customError(st.err), signature });
      if (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') return { signature, slot: Number(st.slot) };
    }
    if (Date.now() - start > timeoutMs) throw Object.assign(new Error('the chain did not confirm the transaction in time. It may still land: look it up before trying again.'), { landed: null, signature });
    if (lastValidBlockHeight && Date.now() - lastHeight > 5000) {
      lastHeight = Date.now(); const height = await connection.getBlockHeight('confirmed').catch(() => 0);
      if (height > lastValidBlockHeight + 20) { /* its blockhash is too old to be used: one last look through history, then it is certain */
        const again = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true }).catch(() => ({ value: [null] }))).value[0];
        if (again && !again.err) return { signature, slot: Number(again.slot) };
        throw Object.assign(new Error(sendError && !sent ? `the transaction was not sent: ${String(sendError.message || sendError).split('\n')[0].slice(0, 200)}` : 'the transaction expired before it landed. Nothing moved: prepare it again.'), { landed: false, signature });
      }
    }
    if (Date.now() - lastSend > resendMs) { lastSend = Date.now(); connection.sendRawTransaction(bytes, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined); }
    await wait(pollMs);
  }
}

/** A signed transaction from a request: base64 in, bytes out. */
export function signedBytes(base64) {
  const s = String(base64 || ''); if (!/^[A-Za-z0-9+/]+=*$/.test(s) || s.length > 2000) throw Object.assign(new Error('the signed transaction is not base64'), { statusCode: 400 });
  const bytes = Buffer.from(s, 'base64'); if (bytes.length > PACKET) throw Object.assign(new Error('the signed transaction is larger than a packet'), { statusCode: 400 }); return bytes;
}

/** Give a built transaction its blockhash and its payer and hand it over as base64 for the wallet, with no signature on it.
 *  The wallet signs first. A wallet may add instructions of its own (its guards, its compute budget), which changes the message, and
 *  wallets ask to be the first signer for that reason: any other key signs what the wallet returns, never what it was handed. */
export function forWallet(tx, { payer, blockhash }) {
  tx.feePayer = new PublicKey(payer); tx.recentBlockhash = blockhash; const size = legacySize(tx);
  if (size > PACKET) throw Object.assign(new Error(`the transaction is ${size} bytes, more than the ${PACKET} a packet carries`), { statusCode: 400 });
  tx.signatures = []; /* whatever was signed while it was built is dropped: it goes out unsigned */
  return Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString('base64');
}
export { Transaction };

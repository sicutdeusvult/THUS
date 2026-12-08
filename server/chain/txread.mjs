// One transaction, read from a node in the plainest way a node serves it.
//
// web3.js 1.x checks every answer against the shapes it knew when it was written, and it knows two formats of a transaction: the
// first one and version 0. Mainnet has carried a third since September 2026, version 1 (a transaction of up to 4096 bytes). A node
// hands one out only to a caller that says it reads that version: asked the old way it answers error -32015, every time, for that
// one transaction. A reader that went through web3.js stood still at the first version 1 transaction it met.
//
// So a transaction is asked for here with the raw JSON-RPC call, as plain JSON, naming the highest version there is, and what comes
// back is brought into one small shape that depends on neither its format nor its encoding:
//
//   { signature, slot, blockTime, version, failed, bare, payer, keys, inner, pre, post }
//
// `keys` is every account in the order the transaction's own indexes count them: the ones in the message, then the ones a version 0
// transaction took from lookup tables, the writable before the readonly. `inner` is every inner instruction as { program, data },
// the data in base58: that is where a program's events are. `pre` and `post` are the token balances before and after. `bare` says
// the node handed the transaction out without what it did (no meta), which is no reading of it at all.

/** The highest transaction version asked for to begin with. A node that says it has a higher one is asked again for that. */
const VERSION = 1;
const str = k => (typeof k === 'string' ? k : k?.pubkey !== undefined ? String(k.pubkey) : k === null || k === undefined ? '' : String(k));
const list = v => (Array.isArray(v) ? v : []);

/** A node's answer to getTransaction, in either encoding (json or jsonParsed), as the one shape. One already in it is handed back. */
export function flat(tx, signature = '') {
  if (!tx) return null; if (Array.isArray(tx.keys) && Array.isArray(tx.inner)) return tx;
  const meta = tx.meta || {}; const message = tx.transaction?.message || {}; const listed = list(message.accountKeys);
  /* jsonParsed lists every account with where it came from; json lists the message's own and gives the loaded ones beside them */
  const plain = listed.every(k => typeof k === 'string'); const loaded = meta.loadedAddresses || {};
  const keys = (plain ? [...listed, ...list(loaded.writable), ...list(loaded.readonly)] : listed).map(str);
  const inner = [];
  for (const group of list(meta.innerInstructions)) for (const ix of list(group?.instructions)) {
    if (typeof ix?.data !== 'string') continue; /* an instruction the node has put into words (a token transfer): not an event */
    const program = ix.programId !== undefined ? str(ix.programId) : keys[Number(ix.programIdIndex)] || ''; if (program) inner.push({ program, data: ix.data });
  }
  const sigs = list(tx.transaction?.signatures);
  return { signature: String(sigs[0] || signature || ''), slot: Number(tx.slot) || 0, blockTime: Number(tx.blockTime) || 0, version: tx.version ?? 'legacy', failed: meta.err !== null && meta.err !== undefined, bare: !tx.meta,
    payer: keys[0] || '', keys, inner, pre: list(meta.preTokenBalances), post: list(meta.postTokenBalances) };
}

/** Whether an error says the endpoint as a whole is in trouble (it could not be reached, it is over its limit, it refused the key),
 *  and not that it would not answer this one question. Only an error the node itself answered with carries an `rpcCode`. */
export function endpointTrouble(e) {
  const code = Number(e?.rpcCode); if (!e || !Number.isFinite(code) || code === 0) return true;
  return [429, -32429, -32005].includes(code) || /rate.?limit|too many requests|quota|credits|unhealthy|node is behind/i.test(String(e.message || ''));
}

/** The raw calls a reader of the chain needs, over a web3.js connection (so over its endpoints, their failover and their rests). */
export function makeReader(conn, { commitment = 'confirmed' } = {}) {
  let version = VERSION;
  /** One JSON-RPC call, answered with its result. An error the node answers with is thrown with the node's own code as `rpcCode`. */
  async function call(method, params) {
    /* said when a call is made and not when the reader is: a server whose library changed under it still starts, and says this */
    if (typeof conn?._rpcRequest !== 'function') throw new Error('this connection has no raw JSON-RPC call (THUS reads transactions through @solana/web3.js 1.x)');
    const r = await conn._rpcRequest(method, params);
    if (r?.error) throw Object.assign(new Error(String(r.error.message || 'the node answered an error').slice(0, 240)), { rpcCode: Number(r.error.code) || -1 });
    return r?.result ?? null;
  }
  /** The transaction with this signature in the one shape, or null where the node does not have it (yet). */
  async function read(signature) {
    for (let again = 0; ; again++) {
      try { return flat(await call('getTransaction', [signature, { encoding: 'json', commitment, maxSupportedTransactionVersion: version }]), signature); }
      catch (e) {
        /* a format newer than the one asked for: the node says which, and is asked once more for that */
        const m = e?.rpcCode === -32015 ? /version \((\d+)\)/i.exec(String(e.message)) : null; const wanted = m ? Number(m[1]) : 0;
        if (again < 2 && wanted > version && wanted <= 64) { version = wanted; continue; }
        throw e;
      }
    }
  }
  /** The signatures that touched an address, newest first, as the node lists them: [{ signature, slot, err, blockTime }]. */
  const signatures = (address, { limit = 1000, before = '', until = '' } = {}) => call('getSignaturesForAddress', [String(address), { limit, commitment, ...(before ? { before } : {}), ...(until ? { until } : {}) }]).then(list);
  return { read, call, signatures, version: () => version };
}

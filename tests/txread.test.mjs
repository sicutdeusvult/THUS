// txread.mjs: one transaction read from a node the plain way, whatever format it was sent in and whichever encoding it comes back in.
// No chain is needed here: the node is a function that answers what a node answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flat, makeReader, endpointTrouble } from '../server/chain/txread.mjs';

const A = n => `Acct${String(n).padStart(2, '0')}${'1'.repeat(38)}`.slice(0, 44);
const meta = (over = {}) => ({ err: null, fee: 5000, preBalances: [], postBalances: [], innerInstructions: [], preTokenBalances: [], postTokenBalances: [], ...over });
/** A node: `answer(method, params)` returns a result, or throws { code, message } the way a node answers an error. */
const node = answer => { const asked = []; return { asked, _rpcRequest: async (method, params) => { asked.push({ method, params }); try { return { jsonrpc: '2.0', id: 1, result: await answer(method, params) }; } catch (e) { if (e && typeof e.code === 'number') return { jsonrpc: '2.0', id: 1, error: { code: e.code, message: e.message } }; throw e; } } }; };

test('a transaction comes out the same whichever encoding the node answered in', () => {
  /* plain JSON, version 0: three accounts in the message, two loaded from a lookup table (one writable, one readonly) */
  const json = { slot: 478669200, blockTime: 1796664100, version: 0,
    transaction: { signatures: ['SigA'], message: { accountKeys: [A(0), A(1), A(2)], instructions: [{ programIdIndex: 2, accounts: [0, 1], data: 'top' }], recentBlockhash: 'hash', addressTableLookups: [{ accountKey: A(9), writableIndexes: [0], readonlyIndexes: [1] }] } },
    meta: meta({ loadedAddresses: { writable: [A(3)], readonly: [A(4)] }, innerInstructions: [{ index: 0, instructions: [{ programIdIndex: 4, accounts: [3], data: 'event', stackHeight: 2 }, { programIdIndex: 2, accounts: [], data: 'other', stackHeight: 3 }] }],
      preTokenBalances: [{ accountIndex: 3, mint: 'M', uiTokenAmount: { amount: '10' } }], postTokenBalances: [{ accountIndex: 3, mint: 'M', uiTokenAmount: { amount: '4' } }] }) };
  const f = flat(json);
  assert.deepEqual([f.signature, f.slot, f.blockTime, f.version, f.failed, f.bare, f.payer], ['SigA', 478669200, 1796664100, 0, false, false, A(0)]);
  assert.deepEqual(f.keys, [A(0), A(1), A(2), A(3), A(4)], 'the message\'s own accounts, then the loaded ones, the writable before the readonly');
  assert.deepEqual(f.inner, [{ program: A(4), data: 'event' }, { program: A(2), data: 'other' }]); assert.deepEqual([f.pre[0].accountIndex, f.post[0].uiTokenAmount.amount], [3, '4']);
  /* the same transaction as jsonParsed gives it: every account named with where it came from, programs by address, a token transfer put into words */
  const parsed = { ...json, transaction: { signatures: ['SigA'], message: { accountKeys: [A(0), A(1), A(2), A(3), A(4)].map((pubkey, i) => ({ pubkey, signer: i === 0, writable: i !== 4, source: i > 2 ? 'lookupTable' : 'transaction' })), instructions: [], recentBlockhash: 'hash' } },
    meta: { ...json.meta, innerInstructions: [{ index: 0, instructions: [{ programId: A(4), accounts: [A(3)], data: 'event', stackHeight: 2 }, { parsed: { type: 'transfer', info: {} }, program: 'spl-token', programId: A(1), stackHeight: 3 }, { programId: A(2), accounts: [], data: 'other', stackHeight: 3 }] }] } };
  const g = flat(parsed); assert.deepEqual(g.keys, f.keys, 'the loaded accounts are not counted twice'); assert.deepEqual(g.inner, f.inner, 'an instruction put into words carries no event and is left out'); assert.equal(g.payer, f.payer);
  /* one already in the shape is handed back as it is; nothing is no transaction */
  assert.equal(flat(f), f); assert.equal(flat(null), null); assert.equal(flat(undefined), null);
});

test('version 1, the first format and a transaction that failed are all read; one without what it did is said to be bare', () => {
  /* version 1 as a node shows it: every account in the message, its limits in transactionConfig, no lookup tables */
  const v1 = { slot: 5, blockTime: 7, version: 1, transaction: { signatures: ['SigV1'], message: { accountKeys: [A(0), A(1), A(2)], instructions: [{ programIdIndex: 2, accounts: [0, 1], data: '3Bxs4' }], recentBlockhash: 'hash', transactionConfig: { computeUnitLimit: 200000, heapSize: null, loadedAccountsDataSizeLimit: 200000, priorityFee: 50000 } } },
    meta: meta({ loadedAddresses: { writable: [], readonly: [] }, innerInstructions: [{ index: 0, instructions: [{ programIdIndex: 1, accounts: [0], data: 'event', stackHeight: 2 }] }] }) };
  const f = flat(v1); assert.deepEqual([f.version, f.keys, f.inner, f.payer], [1, [A(0), A(1), A(2)], [{ program: A(1), data: 'event' }], A(0)]);
  const legacy = flat({ slot: 5, transaction: { signatures: ['SigL'], message: { accountKeys: [A(0)], instructions: [] } }, meta: meta() }); assert.deepEqual([legacy.version, legacy.blockTime, legacy.keys], ['legacy', 0, [A(0)]]);
  assert.equal(flat({ slot: 5, transaction: { signatures: ['SigF'], message: { accountKeys: [A(0)] } }, meta: meta({ err: { InstructionError: [0, { Custom: 6001 }] } }) }).failed, true);
  const bare = flat({ slot: 5, transaction: { signatures: ['SigB'], message: { accountKeys: [A(0)] } }, meta: null }); assert.deepEqual([bare.bare, bare.failed, bare.inner, bare.pre], [true, false, [], []]);
  /* an answer with holes in it is still an answer: nothing here throws */
  assert.deepEqual(flat({}, 'SigX').keys, []); assert.equal(flat({}, 'SigX').signature, 'SigX'); assert.deepEqual(flat({ meta: { innerInstructions: [null, { instructions: [null, { data: 5 }, { programIdIndex: 9, data: 'x' }] }] }, transaction: { message: { accountKeys: [A(0)] } } }).inner, []);
});

test('a transaction is asked for as plain JSON by the newest version, and by a newer one when the node names it', async () => {
  const have = { Old: { v: 'legacy' }, One: { v: 1 }, Three: { v: 3 } };
  const n = node((method, [sig, cfg]) => { const h = have[sig]; if (!h) return null; if (h.v !== 'legacy' && !(cfg.maxSupportedTransactionVersion >= h.v)) throw { code: -32015, message: `Transaction version (${h.v}) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": ${h.v}` };
    return { slot: 9, blockTime: 11, version: h.v, transaction: { signatures: [sig], message: { accountKeys: [A(0)], instructions: [] } }, meta: meta() }; });
  const r = makeReader(n);
  assert.equal((await r.read('One')).version, 1); assert.deepEqual(n.asked[0], { method: 'getTransaction', params: ['One', { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }] });
  assert.equal((await r.read('Old')).version, 'legacy'); assert.equal(await r.read('Nowhere'), null); assert.equal(r.version(), 1);
  /* a format this reader has never heard of: asked once more by the version the node names, and from then on by that */
  const before = n.asked.length; assert.equal((await r.read('Three')).version, 3); assert.deepEqual(n.asked.slice(before).map(a => a.params[1].maxSupportedTransactionVersion), [1, 3]); assert.equal(r.version(), 3);
  await r.read('One'); assert.equal(n.asked.at(-1).params[1].maxSupportedTransactionVersion, 3);
  /* a node that keeps saying so is not asked for ever */
  const stubborn = node(() => { throw { code: -32015, message: 'Transaction version (9) is not supported by the requesting client' }; }); const s = makeReader(stubborn);
  await assert.rejects(() => s.read('X'), e => e.rpcCode === -32015); assert.equal(stubborn.asked.length, 2);
  /* signatures: newest first as the node lists them, with where to start and where to stop passed on */
  const lister = node((method, params) => (method === 'getSignaturesForAddress' ? [{ signature: 'S2', slot: 2, err: null, blockTime: 5 }, { signature: 'S1', slot: 1, err: { x: 1 }, blockTime: 4 }] : null)); const l = makeReader(lister, { commitment: 'finalized' });
  assert.deepEqual((await l.signatures('Pool', { limit: 50, before: 'S9', until: 'S0' })).map(x => x.signature), ['S2', 'S1']); assert.deepEqual(lister.asked[0], { method: 'getSignaturesForAddress', params: ['Pool', { limit: 50, commitment: 'finalized', before: 'S9', until: 'S0' }] });
  await l.signatures('Pool'); assert.deepEqual(lister.asked[1].params[1], { limit: 1000, commitment: 'finalized' });
  /* a connection without the raw call: the reader is made all the same, and each call says what is missing */
  const none = makeReader({}); await assert.rejects(() => none.read('X'), /no raw JSON-RPC call/); assert.equal(endpointTrouble(await none.read('X').catch(e => e)), true);
});

test('an error of the node\'s is told from trouble with the endpoint as a whole', async () => {
  const refuse = node(() => { throw { code: -32603, message: 'Internal error' }; }); const e1 = await makeReader(refuse).read('X').catch(e => e);
  assert.deepEqual([e1.rpcCode, e1.message, endpointTrouble(e1)], [-32603, 'Internal error', false], 'the node answered, about this one transaction');
  for (const [code, message] of [[429, 'Too many requests'], [-32429, 'rate limited'], [-32005, 'Node is behind by 150 slots'], [-32000, 'Rate limit exceeded for this key'], [-32000, 'You have run out of credits']]) {
    const e = await makeReader(node(() => { throw { code, message }; })).read('X').catch(x => x); assert.equal(endpointTrouble(e), true, message);
  }
  /* no answer at all: the network, a gateway, a body that is not JSON */
  const gone = { _rpcRequest: async () => { throw Object.assign(new Error('the RPC node rpc.example answered 503'), { statusCode: 503 }); } }; const e2 = await makeReader(gone).read('X').catch(e => e);
  assert.equal(endpointTrouble(e2), true); assert.equal(endpointTrouble(new Error('fetch failed')), true); assert.equal(endpointTrouble(null), true);
  assert.equal(endpointTrouble(Object.assign(new Error('Transaction version (1) is not supported'), { rpcCode: -32015 })), false);
});

// A Solana JSON-RPC endpoint served from LiteSVM, with Meteora's OWN builds of its programs loaded at their mainnet addresses: the Dynamic
// Bonding Curve, the DAMM v2 pool program a curve graduates into, and Metaplex for a coin's metadata. In the chain tests a fee is charged
// by Meteora's program itself and not by a model of it: a real @solana/web3.js Connection, Meteora's SDK, THUS's own builders, and a local
// bank that runs the binaries Meteora's toolkit ships for its own tests (github.com/MeteoraAg/meteora-invent, studio/src/tests/artifacts).
// They are not dumps of the accounts deployed on mainnet, and nothing here claims the two are the same build. No validator, no network.
// Neither LiteSVM (a native add-on, Linux and macOS only) nor the binaries (Meteora's and Metaplex's) live in this repository:
// `npm run chain:fixture` fetches them into .cache/chain-svm, and every test that needs them skips itself when they are not there.
//
// Unlike a validator, this bank moves to the next slot only when the test says so (nextSlot): several transactions sent one after the
// other land in the SAME slot, in order, which is what a bundle is. The endpoint keeps what an explorer would show of each transaction
// (slot, accounts, instructions, inner instructions, token balances before and after) and serves it as getSignaturesForAddress,
// getSignatureStatuses and getTransaction.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Connection, PublicKey, VersionedTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import bs58 from 'bs58';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const SVM_DIR = path.resolve(process.env.THUS_SVM_DIR || path.join(ROOT, '.cache', 'chain-svm'));
export const FIXTURES = path.resolve(process.env.THUS_SVM_FIXTURES || path.join(SVM_DIR, 'fixtures'));
export const DBC = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN', METAPLEX = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s', DAMM_V2 = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG';
const PROGRAMS = { [DBC]: 'dynamic_bonding_curve.so', [METAPLEX]: 'metaplex.so', [DAMM_V2]: 'cp_amm.so' };
const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);
/** The transaction errors a node names without a field, in the order Solana numbers them: the local chain hands back the number, and a
 *  node answers the name ("AccountNotFound" for a wallet the chain has never seen). */
const TX_ERRORS = ['AccountInUse', 'AccountLoadedTwice', 'AccountNotFound', 'ProgramAccountNotFound', 'InsufficientFundsForFee', 'InvalidAccountForFee', 'AlreadyProcessed', 'BlockhashNotFound'];
let lite = null;
/** '' when the bank can be started here, else why not (what the skipped tests print). */
export function svmMissing() {
  for (const f of Object.values(PROGRAMS)) if (!fs.existsSync(path.join(FIXTURES, f))) return `${f} is not in ${FIXTURES} (npm run chain:fixture)`;
  try { lite ||= createRequire(path.join(SVM_DIR, 'package.json'))('litesvm'); return ''; } catch (e) { return `litesvm is not installed in ${SVM_DIR} (npm run chain:fixture): ${String(e?.message || e).split('\n')[0].slice(0, 120)}`; }
}
/** On x86_64 the SBF JIT leaves the x87 register stack dirty and V8's float `%` (fprem) then returns NaN once. That one NaN is burned here, after
 *  every program execution, so that it never lands inside bn.js. */
let seed = 9551616.5;
export function scrub() { let acc = 0; for (let i = 0; i < 8; i++) acc = (67108864.25 * (acc || 1) + seed + i) % 10000000.5; seed = 9551616.5 + (Number.isFinite(acc) ? acc % 3 : 0); return acc; }

/** Start the bank. `slot` and `now` are where its clock starts; the clock gains a second every 2.5 slots, like the cluster's.
 *  `blockhashCheck: false` is for a bank whose clock runs by itself (a page being clicked through): here a blockhash is the newest one
 *  or none, where a cluster accepts the last 150, so a transaction signed a few blocks ago would be turned away for that alone. */
export function startBank({ slot = 412_000_000, now = 1_796_300_000, genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' /* what a mainnet node answers */, blockhashCheck = true } = {}) {
  const why = svmMissing(); if (why) throw new Error(why); const { LiteSVM, FailedTransactionMetadata, Clock } = lite;
  const svm = new LiteSVM().withNativeMints().withTransactionHistory(8192n); if (!blockhashCheck) svm.withBlockhashCheck(false); const key = a => ({ toBytes: () => new PublicKey(a).toBytes() });
  for (const [id, file] of Object.entries(PROGRAMS)) svm.addProgramFromFile(key(id), path.join(FIXTURES, file));
  /* the accounts Meteora's own tests start their validator with: the DAMM v2 configs a curve graduates under among them */
  const accountsDir = path.join(FIXTURES, 'accounts'); if (fs.existsSync(accountsDir)) for (const f of fs.readdirSync(accountsDir).filter(n => n.endsWith('.json')).sort()) { const j = JSON.parse(fs.readFileSync(path.join(accountsDir, f), 'utf8')); const a = j.account; svm.setAccount(key(j.pubkey), { lamports: BigInt(a.lamports), data: Buffer.from(a.data[0], 'base64'), owner: new PublicKey(a.owner), executable: Boolean(a.executable), rentEpoch: 0n }); }
  const clockAt = (s, t) => { const c = svm.getClock(); svm.setClock(new Clock(BigInt(s), c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, BigInt(t))); }; svm.warpToSlot(BigInt(slot)); clockAt(slot, now);
  const slotNow = () => Number(svm.getClock().slot); const timeNow = () => Number(svm.getClock().unixTimestamp); const history = new Map(); const order = []; const known = new Set(); const signatureLists = { count: 0 }; const refused = new Set(); /* methods this endpoint does not serve, for a test of what THUS does then */ const programSearches = { count: 0 };
  /* What a test can make this endpoint do with single transactions: serve one as a later format (`versions`: signature to 0 or 1; `lookups`:
     signature to how many of its last accounts came from a lookup table), list one and not hand it out (`withheld`), answer one with an
     error every time (`broken`: signature to { code, message }), and not stop a list of signatures where it is told to (`quirks.ignoreUntil`). */
  const versions = new Map(); const lookups = new Map(); const withheld = new Set(); const broken = new Map(); const quirks = { ignoreUntil: false, down: new Set() /* methods this endpoint answers 429 to: over its limit */ };
  const acct = address => { const a = svm.getAccount(key(address)); if (!a) return null; const data = Buffer.from(a.data); return { lamports: Number(a.lamports), owner: new PublicKey(a.owner.toBytes ? a.owner.toBytes() : a.owner).toBase58(), data: [data.toString('base64'), 'base64'], executable: a.executable, rentEpoch: 0, space: data.length }; };
  const tokenOf = address => { const a = acct(address); if (!a || !TOKEN_PROGRAMS.has(a.owner) || a.space < 165) return null; const d = Buffer.from(a.data[0], 'base64'); if (a.space > 165 && d[165] !== 2) return null; return { mint: new PublicKey(d.subarray(0, 32)).toBase58(), owner: new PublicKey(d.subarray(32, 64)).toBase58(), amount: d.readBigUInt64LE(64), programId: a.owner }; };
  const decimalsOf = mint => { const a = acct(mint); return a ? Buffer.from(a.data[0], 'base64')[44] : 0; }; const lamports = address => Number(svm.getBalance(key(address)) ?? 0n);
  const snapshot = keys => ({ lamports: keys.map(lamports), tokens: keys.map((k, i) => { const t = tokenOf(k); if (!t) return null; const dec = decimalsOf(t.mint); return { accountIndex: i, mint: t.mint, owner: t.owner, programId: t.programId, uiTokenAmount: { amount: t.amount.toString(), decimals: dec, uiAmount: Number(t.amount) / 10 ** dec, uiAmountString: String(Number(t.amount) / 10 ** dec) } }; }).filter(Boolean) });
  const errOf = r => { let e; try { e = r.err(); } catch { return 'failed'; } const text = String(e?.toString?.() ?? e); const m = text.match(/InstructionError\((\d+),\s*Custom\((\d+)\)\)/) || String(r.toString?.() || '').match(/InstructionError\((\d+),\s*Custom\((\d+)\)\)/); return m ? { InstructionError: [Number(m[1]), { Custom: Number(m[2]) }] } : (/^\d+$/.test(text) && TX_ERRORS[Number(text)]) || text.slice(0, 200); };
  const logsOf = r => { try { return r.meta().logs(); } catch { try { return r.logs(); } catch { return []; } } };
  const field = (o, k) => (typeof o?.[k] === 'function' ? o[k]() : o?.[k]);
  const parse = b64 => { const bytes = Buffer.from(b64, 'base64'); const v = VersionedTransaction.deserialize(bytes); return { v, legacy: v.version === 'legacy', keys: v.message.staticAccountKeys.map(k => k.toBase58()), sig: bs58.encode(v.signatures[0]), bytes }; };
  /** What an explorer shows of the instructions: each as { programId, accounts, data (base58) }, and the inner ones under the index of the instruction that made them. */
  const shown = (v, keys, meta) => {
    const top = v.message.compiledInstructions.map(ix => ({ programId: keys[ix.programIdIndex], accounts: [...ix.accountKeyIndexes].map(i => keys[i]), data: bs58.encode(Buffer.from(ix.data)), stackHeight: null }));
    const inner = []; let groups = []; try { groups = meta.innerInstructions(); } catch { groups = []; }
    groups.forEach((group, index) => { const list = [...group].map(x => { const c = field(x, 'instruction'); return { programId: keys[Number(field(c, 'programIdIndex'))], accounts: [...field(c, 'accounts')].map(i => keys[i]), data: bs58.encode(Buffer.from(field(c, 'data'))), stackHeight: Number(field(x, 'stackHeight')) }; }); if (list.length) inner.push({ index, instructions: list }); });
    return { top, inner };
  };
  function respond({ id, method, params = [] }) {
    const ok = result => ({ jsonrpc: '2.0', id, result }); const context = { slot: slotNow() };
    if (refused.has(method)) return { jsonrpc: '2.0', id, error: { code: -32010, message: `${method} is not available on this plan` } };
    switch (method) {
      case 'getAccountInfo': return ok({ context, value: acct(params[0]) });
      case 'getMultipleAccounts': return ok({ context, value: params[0].map(acct) });
      case 'getLatestBlockhash': return ok({ context, value: { blockhash: svm.latestBlockhash(), lastValidBlockHeight: slotNow() + 150 } });
      case 'getBalance': return ok({ context, value: lamports(params[0]) });
      case 'getMinimumBalanceForRentExemption': return ok(Number(svm.minimumBalanceForRentExemption(BigInt(params[0]))));
      case 'getSlot': case 'getBlockHeight': return ok(slotNow());
      case 'getEpochInfo': return ok({ epoch: Number(svm.getClock().epoch), slotIndex: 0, slotsInEpoch: 432000, absoluteSlot: slotNow(), blockHeight: slotNow() });
      case 'getBlockTime': return ok(timeNow());
      case 'getTokenAccountBalance': { const t = tokenOf(params[0]); if (!t) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid param: could not find account' } }; const dec = decimalsOf(t.mint); return ok({ context, value: { amount: t.amount.toString(), decimals: dec, uiAmount: Number(t.amount) / 10 ** dec, uiAmountString: String(Number(t.amount) / 10 ** dec) } }); }
      case 'simulateTransaction': { /* unsigned, like a wallet's preview: signature checks off, the latest blockhash put in, and the accounts asked for returned as they would be AFTER it */
        const { v, legacy } = parse(params[0]); v.message.recentBlockhash = svm.latestBlockhash(); const bytes = v.serialize(); svm.withSigverify(false); let r; try { r = legacy ? svm.inner.simulateLegacyTransaction(bytes) : svm.inner.simulateVersionedTransaction(bytes); } finally { svm.withSigverify(true); } scrub();
        if (r instanceof FailedTransactionMetadata) return ok({ context, value: { err: errOf(r), logs: logsOf(r), unitsConsumed: Number(r.meta().computeUnitsConsumed()), accounts: null } });
        const info = new lite.SimulatedTransactionInfo(r); const wanted = params[1]?.accounts?.addresses || []; const post = new Map(info.postAccounts().map(([k, a]) => [new PublicKey(k.toBytes()).toBase58(), a])); const bytesOf = o => (o?.toBytes ? o.toBytes() : o);
        const accounts = wanted.map(a => { const p = post.get(a); if (!p) return acct(a); const data = Buffer.from(field(p, 'data')); return { lamports: Number(field(p, 'lamports')), owner: new PublicKey(bytesOf(field(p, 'owner'))).toBase58(), data: [data.toString('base64'), 'base64'], executable: Boolean(field(p, 'executable')), rentEpoch: 0, space: data.length }; });
        return ok({ context, value: { err: null, logs: info.meta().logs(), unitsConsumed: Number(info.meta().computeUnitsConsumed()), accounts: wanted.length ? accounts : null } });
      }
      case 'getGenesisHash': return ok(genesis);
      case 'sendTransaction': {
        const { v, legacy, keys, sig, bytes } = parse(params[0]); const pre = snapshot(keys); const r = legacy ? svm.inner.sendLegacyTransaction(bytes) : svm.inner.sendVersionedTransaction(bytes); scrub();
        if (r instanceof FailedTransactionMetadata) return { jsonrpc: '2.0', id, error: { code: -32002, message: `Transaction simulation failed: ${String(r.toString()).slice(0, 300)}`, data: { err: errOf(r), logs: logsOf(r), unitsConsumed: 0 } } };
        const { top, inner } = shown(v, keys, r); const h = v.message.header; const signer = i => i < h.numRequiredSignatures; const writable = i => (signer(i) ? i < h.numRequiredSignatures - h.numReadonlySignedAccounts : i < keys.length - h.numReadonlyUnsignedAccounts);
        for (const k of keys) known.add(k);
        history.set(sig, { slot: slotNow(), blockTime: timeNow(), keys, flags: keys.map((_, i) => ({ signer: signer(i), writable: writable(i) })), top, inner, pre, post: snapshot(keys), logs: r.logs(), units: Number(r.computeUnitsConsumed()), blockhash: v.message.recentBlockhash }); order.push(sig);
        return ok(sig);
      }
      case 'getTokenAccountsByOwner': { /* over the accounts this bank has seen in a transaction, which is every token account a test can own */
        const [owner, filter = {}] = params; const value = []; for (const k of known) { const t = tokenOf(k); if (!t || t.owner !== owner) continue; if (filter.mint && t.mint !== filter.mint) continue; if (filter.programId && t.programId !== filter.programId) continue; value.push({ pubkey: k, account: acct(k) }); }
        return ok({ context, value }); }
      case 'getProgramAccounts': { /* over the accounts this bank has seen in a transaction, like getTokenAccountsByOwner below: every account a test makes was in one */
        const [program, opt = {}] = params; const value = [];
        const holds = (d, f) => { if (f.dataSize !== undefined) return d.length === Number(f.dataSize); if (!f.memcmp) return true; const want = f.memcmp.encoding === 'base64' ? Buffer.from(f.memcmp.bytes, 'base64') : Buffer.from(bs58.decode(f.memcmp.bytes)); const at = Number(f.memcmp.offset); return d.length >= at + want.length && d.subarray(at, at + want.length).equals(want); };
        /* dataSlice gives back only that part of each account's data, as a cluster does: the filters still read the whole of it */
        const cut = (a, d) => { if (!opt.dataSlice) return a; const part = d.subarray(Number(opt.dataSlice.offset), Number(opt.dataSlice.offset) + Number(opt.dataSlice.length)); return { ...a, data: [part.toString('base64'), 'base64'], space: d.length }; };
        for (const k of known) { const a = acct(k); if (!a || a.owner !== program) continue; const d = Buffer.from(a.data[0], 'base64'); if ((opt.filters || []).every(f => holds(d, f))) value.push({ pubkey: k, account: cut(a, d) }); }
        programSearches.count++; return ok(opt.withContext ? { context, value } : value); }
      case 'getSignaturesForAddress': { /* newest first; `before` starts after that signature, `until` stops in front of that one, as on a cluster */
        const lim = Number(params[1]?.limit || 1000); let list = [...order].reverse().filter(s => history.get(s).keys.includes(params[0])); if (params[1]?.before) { const at = list.indexOf(params[1].before); list = at >= 0 ? list.slice(at + 1) : list; } if (params[1]?.until && !quirks.ignoreUntil) { const at = list.indexOf(params[1].until); if (at >= 0) list = list.slice(0, at); } signatureLists.count++;
        return ok(list.slice(0, lim).map(s => ({ signature: s, slot: history.get(s).slot, err: null, memo: null, blockTime: history.get(s).blockTime, confirmationStatus: 'finalized' }))); }
      case 'getTokenLargestAccounts': { /* a mint's twenty largest token accounts, zero ones among them when there are fewer, as a node answers */
        const value = []; for (const k of known) { const t = tokenOf(k); if (t && t.mint === params[0]) value.push({ address: k, amount: t.amount.toString(), decimals: decimalsOf(t.mint), uiAmount: Number(t.amount) / 10 ** decimalsOf(t.mint), uiAmountString: String(Number(t.amount) / 10 ** decimalsOf(t.mint)) }); }
        value.sort((a, b) => (BigInt(b.amount) > BigInt(a.amount) ? 1 : BigInt(b.amount) < BigInt(a.amount) ? -1 : 0)); return ok({ context, value: value.slice(0, 20) }); }
      case 'getSignatureStatuses': return ok({ context, value: params[0].map(s => { const h = history.get(s); return h ? { slot: h.slot, confirmations: null, err: null, status: { Ok: null }, confirmationStatus: 'finalized' } : null; }) });
      case 'getTransaction': { const sig = params[0]; const cfg = params[1] || {}; const h = history.get(sig); if (!h || withheld.has(sig)) return ok(null);
        if (broken.has(sig)) return { jsonrpc: '2.0', id, error: broken.get(sig) };
        /* a transaction is in the first format unless a test says otherwise; one in a later format is handed out only to a caller that names that version or a higher one, as on a cluster */
        const version = versions.get(sig) ?? (lookups.has(sig) ? 0 : 'legacy'); const max = cfg.maxSupportedTransactionVersion;
        if (version !== 'legacy' && !(Number.isInteger(max) && max >= version)) return { jsonrpc: '2.0', id, error: { code: -32015, message: `Transaction version (${version}) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": ${version}` } };
        const meta = { err: null, fee: 5000, preBalances: h.pre.lamports, postBalances: h.post.lamports, preTokenBalances: h.pre.tokens, postTokenBalances: h.post.tokens, logMessages: h.logs, innerInstructions: h.inner, computeUnitsConsumed: h.units };
        if (cfg.encoding === 'json') {
          /* plain JSON: accounts by their place in the list. `lookups` serves the last n accounts as loaded from a lookup table, the
             writable before the readonly, which is the order a message's own accounts end in: every index stays what it was. */
          const cut = h.keys.length - (version === 0 ? Math.min(lookups.get(sig) || 0, h.keys.length - 1) : 0); const at = k => h.keys.indexOf(k);
          const compiled = ix => ({ programIdIndex: at(ix.programId), accounts: ix.accounts.map(at), data: ix.data, stackHeight: ix.stackHeight ?? null });
          const loaded = h.keys.slice(cut).map((k, i) => ({ k, w: h.flags[cut + i].writable }));
          return ok({ slot: h.slot, blockTime: h.blockTime, version, meta: { ...meta, innerInstructions: h.inner.map(g => ({ index: g.index, instructions: g.instructions.map(compiled) })), ...(version === 'legacy' ? {} : { loadedAddresses: { writable: loaded.filter(x => x.w).map(x => x.k), readonly: loaded.filter(x => !x.w).map(x => x.k) } }) },
            transaction: { signatures: [sig], message: { header: { numRequiredSignatures: h.flags.filter(f => f.signer).length, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 0 }, accountKeys: h.keys.slice(0, cut), instructions: h.top.map(compiled), recentBlockhash: h.blockhash,
              ...(version === 0 ? { addressTableLookups: [] } : {}), ...(version === 1 ? { transactionConfig: { computeUnitLimit: 200000, heapSize: null, loadedAccountsDataSizeLimit: 200000, priorityFee: 0 } } : {}) } } });
        }
        return ok({ slot: h.slot, blockTime: h.blockTime, version, meta,
          transaction: { signatures: [sig], message: { accountKeys: h.keys.map((pubkey, i) => ({ pubkey, signer: h.flags[i].signer, writable: h.flags[i].writable, source: 'transaction' })), instructions: h.top, recentBlockhash: h.blockhash } } }); }
      default: return { jsonrpc: '2.0', id, error: { code: -32601, message: `the LiteSVM endpoint does not serve ${method}` } };
    }
  }
  const fetch = async (_url, init) => { const body = JSON.parse(String(init?.body)); if (!Array.isArray(body) && quirks.down.has(body.method)) return new Response('too many requests', { status: 429 });
    const payload = Array.isArray(body) ? body.map(respond) : respond(body); return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const connection = new Connection('http://127.0.0.1:8899', { commitment: 'confirmed', fetch, disableRetryOnRateLimit: true });
  /** Sign and send. Everything sent before the next nextSlot() lands in the same slot, in the order it was sent. Returns the signature. */
  async function send(tx, signers) { tx.feePayer = signers[0].publicKey; tx.recentBlockhash = svm.latestBlockhash(); tx.sign(...signers); return connection.sendRawTransaction(tx.serialize(), { skipPreflight: true }); }
  /** The next block: one slot on, and a second on the cluster clock every 2.5 slots. */
  let frac = 0; const nextSlot = (n = 1) => { for (let i = 0; i < n; i++) { frac += 0.4; const add = Math.floor(frac); frac -= add; clockAt(slotNow() + 1, timeNow() + add); } svm.expireBlockhash(); return slotNow(); };
  /** A stretch of time in which nothing happens: the clock put forward by `seconds`, and the slot with it. */
  const ahead = seconds => { clockAt(slotNow() + Math.round(seconds * 2.5), timeNow() + Math.round(seconds)); svm.expireBlockhash(); return timeNow(); };
  const fund = (pk, sol = 100) => { svm.airdrop(key(pk), BigInt(Math.round(sol * LAMPORTS_PER_SOL))); return pk; };
  return { svm, connection, send, nextSlot, ahead, fund, slot: slotNow, time: timeNow, history, order, tokenOf, lamports, acct, programSearches, signatureLists, refused, versions, lookups, withheld, broken, quirks, rpc: body => (Array.isArray(body) ? body.map(respond) : respond(body)) };
}
/** The bank as an HTTP JSON-RPC endpoint on this machine, for a command that is run as its own process (the doctor): { url, close }. */
export function serveBank(B) {
  return new Promise(resolve => { const server = http.createServer((req, res) => { let body = ''; req.on('data', d => { body += d; }); req.on('end', () => { let out; try { out = B.rpc(JSON.parse(body)); } catch (e) { out = { jsonrpc: '2.0', id: null, error: { code: -32700, message: String(e?.message || e).slice(0, 200) } }; } res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); }); });
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }) })); });
}

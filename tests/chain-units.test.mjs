// The parts of the chain path that need no chain: how the server is set up, what a wallet may change in a transaction, how a transaction
// is sent and confirmed, how RPC endpoints fail over, and what a coin's picture and metadata file may be. They run everywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { chainConfig, isWalletAddress } from '../server/chain/engine.mjs';
import { builtInstructions, readTransaction, notTheBuilt, fullySigned, sendAndConfirm, signedBytes, forWallet, withBudget, legacySize, customError, WALLET_MAY_ADD, PACKET } from '../server/chain/tx.mjs';
import { makeRpc, rpcUrls, rpcDown, clusterOfGenesis, withoutEndpoint, GENESIS } from '../server/chain/rpc.mjs';
import { openMedia, imageType, MAX_IMAGE, MEDIA_MAX, DISK_MARGIN } from '../server/chain/meta.mjs';
import { configKey } from '../server/chain/params.mjs';
import { poolPart, raiseFee } from '../src/lib/mirror.mjs';
import { migrationQuoteAmount } from '../server/chain/supply.mjs';
import { readMenu } from '../server/kernel.mjs';

const menu = readMenu(); const wallet = () => Keypair.generate(); const BLOCKHASH = 'GfVcyD4kkTrj4bKc7WA9sZCin9JDbdT4Zkd3EittNR1W';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('how the server is set up for the chain: preview by default, and every problem said in words', () => {
  assert.deepEqual(chainConfig({}, menu), { mode: 'preview', problems: [] }); assert.equal(chainConfig({ THUS_CHAIN: 'preview' }, menu).mode, 'preview');
  const fee = wallet().publicKey.toBase58(); const good = { THUS_CHAIN: 'mainnet', SOLANA_RPC_URL: 'https://rpc.example/?api-key=secret', THUS_FEE_WALLET: fee, THUS_PUBLIC_URL: 'https://thus.example/' };
  const c = chainConfig(good, menu); assert.deepEqual(c.problems, []);
  assert.deepEqual([c.mode, c.feeWallet, c.publicUrl, c.openCap, c.gradCap, c.raiseFee, c.creatorSideBps, c.priorityFee, c.cashback, c.pinataJwt], ['mainnet', fee, 'https://thus.example', 50_000_000_000, 450_000_000_000, 0, 8000, 100_000, true, '']);
  const said = env => chainConfig({ ...good, ...env }, menu).problems.join(' | ');
  assert.match(said({ THUS_CHAIN: 'testnet' }), /mainnet, devnet or preview/); assert.match(said({ SOLANA_RPC_URL: '' }), /SOLANA_RPC_URL is not set/);
  assert.match(said({ THUS_FEE_WALLET: '' }), /THUS_FEE_WALLET is not set/); assert.match(said({ THUS_FEE_WALLET: 'abc' }), /not the address of a wallet/);
  assert.match(said({ THUS_FEE_WALLET: 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN' }), /^$|not the address of a wallet/); /* a program id may or may not be a point on the curve; a derived address never is: */
  assert.match(said({ THUS_FEE_WALLET: PublicKey.findProgramAddressSync([Buffer.from('x')], SystemProgram.programId)[0].toBase58() }), /not the address of a wallet/);
  assert.match(said({ THUS_PUBLIC_URL: '' }), /THUS_PUBLIC_URL is not set/); assert.match(said({ THUS_PUBLIC_URL: 'http://thus.example' }), /must be an https address/); assert.match(said({ THUS_PUBLIC_URL: 'https://thus.example/app' }), /without a path/);
  assert.match(said({ THUS_PUBLIC_URL: 'http://localhost:8788' }), /must be an https address/, 'mainnet never points a coin at localhost'); assert.equal(said({ THUS_CHAIN: 'devnet', THUS_PUBLIC_URL: 'http://localhost:8788' }), '');
  assert.match(said({ THUS_PUBLIC_URL: `https://${'a'.repeat(70)}.example` }), /longer than 64/);
  assert.match(said({ THUS_OPEN_CAP_SOL: '450', THUS_GRAD_CAP_SOL: '450' }), /graduates above where it opens/); assert.match(said({ THUS_OPEN_CAP_SOL: 'lots' }), /not an amount of SOL/); assert.match(said({ THUS_GRAD_CAP_SOL: '-3' }), /not an amount of SOL/);
  assert.match(said({ THUS_RAISE_FEE_PCT: '51' }), /whole number from 0 to 50/); assert.match(said({ THUS_RAISE_FEE_PCT: '2.5' }), /whole number/);
  assert.match(said({ THUS_CREATOR_SIDE_BPS: '8050' }), /whole percent/); assert.match(said({ THUS_CREATOR_SIDE_BPS: '10001' }), /from 0 to 10000/);
  const set = chainConfig({ ...good, THUS_CHAIN: 'devnet', THUS_OPEN_CAP_SOL: '27.5', THUS_GRAD_CAP_SOL: '300', THUS_RAISE_FEE_PCT: '10', THUS_CREATOR_SIDE_BPS: '6500', THUS_CASHBACK: '0', THUS_PRIORITY_FEE_MICROLAMPORTS: '0', PINATA_JWT: ' jwt ' }, menu);
  assert.deepEqual([set.mode, set.openCap, set.gradCap, set.raiseFee, set.creatorSideBps, set.cashback, set.priorityFee, set.pinataJwt, set.problems.length], ['devnet', 27_500_000_000, 300_000_000_000, 10, 6500, false, 0, 'jwt', 0]);
  /* how much room pictures may take, and how long an RPC call may: both have a default that fits a small host */
  assert.deepEqual([c.mediaMax, c.timeoutMs], [MEDIA_MAX, 10_000]); assert.equal(chainConfig({ ...good, THUS_MEDIA_MAX_MB: '2000', SOLANA_RPC_TIMEOUT_MS: '4000' }, menu).mediaMax, 2000 * 1024 ** 2); assert.match(said({ THUS_MEDIA_MAX_MB: '0' }), /THUS_MEDIA_MAX_MB must be a whole number from 1 to/);
  assert.equal(isWalletAddress(fee), true); assert.equal(isWalletAddress('nobody'), false); assert.equal(isWalletAddress(''), false);
});

test('a config is found again by its numbers, its cluster and its fee wallet', () => {
  const plan = { linear: true, cliff: 880_000_000, periods: 1, frequency: 1, reduction: 870_000_000, slotClock: true, creatorFeePct: 80, creatorLockedLp: 80, platformLockedLp: 20, graduatedFee: 100, openCap: 50e9, gradCap: 450e9, raiseFee: 0, supplyRaw: 1e15, shares: [10000], guardCap: 0, schedule: [880_000_000, 10_000_000] };
  const a = configKey(plan, { cluster: 'mainnet', feeWallet: 'A' }); assert.match(a, /^[0-9a-f]{64}$/); assert.equal(configKey({ ...plan, schedule: [] }, { cluster: 'mainnet', feeWallet: 'A' }), a, 'only what goes into the config counts');
  for (const other of [configKey(plan, { cluster: 'devnet', feeWallet: 'A' }), configKey(plan, { cluster: 'mainnet', feeWallet: 'B' }), configKey({ ...plan, graduatedFee: 200 }, { cluster: 'mainnet', feeWallet: 'A' }), configKey({ ...plan, creatorFeePct: 70 }, { cluster: 'mainnet', feeWallet: 'A' }), configKey({ ...plan, gradCap: 451e9 }, { cluster: 'mainnet', feeWallet: 'A' })]) assert.notEqual(other, a);
});

test("the pool's part of a raise is Lean's Graduation.poolPart: the program's own division, rounded up", () => {
  for (const raised of [0, 1, 99, 100, 101, 112_500_000_000, 115_384_615_384, 333_333_333_337, 999_999_999_999_999]) for (const pct of [0, 1, 7, 10, 33, 50]) {
    assert.equal(BigInt(poolPart(raised, pct)), migrationQuoteAmount(BigInt(raised), pct), `${raised} at ${pct}%`); assert.equal(poolPart(raised, pct) + raiseFee(raised, pct), raised); assert.ok(BigInt(raiseFee(raised, pct)) * 100n <= BigInt(raised) * BigInt(pct));
  }
  assert.equal(raiseFee(115_384_615_384, 10), 11_538_461_538); assert.equal(raiseFee(112_500_000_000, 0), 0);
});

/** A transfer a wallet is asked to sign, as the server would hand it over. */
function handed(payer, extra = []) {
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: wallet().publicKey, lamports: 5 }), ...extra);
  withBudget(tx, { units: 450, microLamports: 100_000 }); const base64 = forWallet(tx, { payer: payer.publicKey.toBase58(), blockhash: BLOCKHASH }); return { tx, base64, built: builtInstructions(tx) };
}
const signedBy = (base64, ...keys) => { const tx = Transaction.from(Buffer.from(base64, 'base64')); tx.partialSign(...keys); return tx; };

test('a signed transaction is the one that was built, or it is refused in words', () => {
  const me = wallet(), thief = wallet(); const { base64, built, tx } = handed(me);
  assert.equal(tx.instructions.length, 3); assert.equal(tx.instructions[0].data[0], 2); assert.equal(tx.instructions[0].data.readUInt32LE(1), 40_000, 'a limit a fifth over what was used, and never under a floor'); assert.equal(tx.instructions[1].data[0], 3);
  const read = b => readTransaction(Buffer.from(b)); const unsigned = read(Buffer.from(base64, 'base64')); assert.equal(unsigned.payer, me.publicKey.toBase58()); assert.equal(fullySigned(unsigned), false);
  const ok = read(signedBy(base64, me).serialize()); assert.equal(notTheBuilt(ok, built, me.publicKey.toBase58()), ''); assert.equal(fullySigned(ok), true); assert.equal(ok.blockhash, BLOCKHASH); assert.match(ok.signature, /^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
  /* a wallet's own additions are fine: its compute budget, its Lighthouse assertions */
  const guard = new TransactionInstruction({ programId: new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'), keys: [{ pubkey: me.publicKey, isSigner: false, isWritable: false }], data: Buffer.from([1, 2, 3]) });
  const guarded = signedBy(base64, me); guarded.add(guard); guarded.sign(me); assert.equal(notTheBuilt(read(guarded.serialize()), built, me.publicKey.toBase58()), ''); assert.ok(WALLET_MAY_ADD.has(ComputeBudgetProgram.programId.toBase58()));
  /* anything else is not */
  const more = signedBy(base64, me); more.add(SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: thief.publicKey, lamports: 1 })); more.sign(me); assert.match(notTheBuilt(read(more.serialize()), built, me.publicKey.toBase58()), /did not build/);
  const less = signedBy(base64, me); less.instructions.pop(); less.sign(me); assert.match(notTheBuilt(read(less.serialize()), built, me.publicKey.toBase58()), /missing from it or was changed/);
  const changed = signedBy(base64, me); changed.instructions[2] = SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: thief.publicKey, lamports: 5 }); changed.sign(me); assert.match(notTheBuilt(read(changed.serialize()), built, me.publicKey.toBase58()), /did not build/);
  /* the compute budget is the wallet's to set: its own limit and price in place of the built ones, or none at all, is still the built transaction */
  const repriced = signedBy(base64, me); repriced.instructions[0] = ComputeBudgetProgram.setComputeUnitLimit({ units: 333_333 }); repriced.instructions[1] = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000_000 }); repriced.sign(me); assert.equal(notTheBuilt(read(repriced.serialize()), built, me.publicKey.toBase58()), '');
  const bare = signedBy(base64, me); bare.instructions.splice(0, 2); bare.sign(me); assert.equal(notTheBuilt(read(bare.serialize()), built, me.publicKey.toBase58()), ''); assert.equal(fullySigned(read(bare.serialize())), true);
  /* the order of everything else is part of what was built */
  const two = handed(me, [SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: thief.publicKey, lamports: 7 })]); const swapped = signedBy(two.base64, me); assert.equal(notTheBuilt(read(signedBy(two.base64, me).serialize()), two.built, me.publicKey.toBase58()), '');
  swapped.instructions.reverse(); swapped.sign(me); assert.notEqual(notTheBuilt(read(swapped.serialize()), two.built, me.publicKey.toBase58()), '', 'the order is part of what was built');
  assert.match(notTheBuilt(ok, built, thief.publicKey.toBase58()), /another wallet pays/);
  /* a signature that is not this wallet's over this message does not count */
  const forged = Buffer.from(signedBy(base64, me).serialize()); forged[5] ^= 0xff; assert.equal(fullySigned(read(forged)), false);
  assert.throws(() => readTransaction(Buffer.from('nonsense')), /not a Solana transaction/); assert.throws(() => signedBytes('!!'), /not base64/); assert.throws(() => signedBytes('A'.repeat(1700)), /larger than a packet/); assert.throws(() => signedBytes(''), /not base64/);
  /* two address keys beside the wallet: what is handed over carries no signature at all (the wallet signs first), and all three must have signed in the end */
  const a = wallet(), b = wallet(); const multi = new Transaction().add(SystemProgram.createAccount({ fromPubkey: me.publicKey, newAccountPubkey: a.publicKey, lamports: 1, space: 0, programId: SystemProgram.programId }), SystemProgram.createAccount({ fromPubkey: me.publicKey, newAccountPubkey: b.publicKey, lamports: 1, space: 0, programId: SystemProgram.programId }));
  multi.feePayer = me.publicKey; multi.recentBlockhash = BLOCKHASH; multi.partialSign(a); /* a signature made while it was being built does not travel */
  const forMe = forWallet(multi, { payer: me.publicKey.toBase58(), blockhash: BLOCKHASH }); const blank = read(Buffer.from(forMe, 'base64')); assert.equal(blank.signers.length, 3); assert.ok(blank.signatures.every(sig => sig.every(x => x === 0)), 'no signature on what the wallet is handed');
  const byWallet = read(signedBy(forMe, me).serialize({ requireAllSignatures: false })); assert.equal(fullySigned(byWallet), false, 'the wallet alone is not enough'); assert.ok(byWallet.signatures[0].some(x => x !== 0));
  assert.equal(fullySigned(read(signedBy(forMe, me, a).serialize({ requireAllSignatures: false }))), false); assert.equal(fullySigned(read(signedBy(forMe, me, a, b).serialize())), true);
  assert.equal(legacySize(multi), Buffer.from(forMe, 'base64').length);
  /* a transaction that does not fit a packet is said so, not sent */
  const fat = new Transaction(); for (let i = 0; i < 30; i++) fat.add(SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: wallet().publicKey, lamports: 1 })); assert.throws(() => forWallet(fat, { payer: me.publicKey.toBase58(), blockhash: BLOCKHASH }), new RegExp(`more than the ${PACKET}`));
  /* an SDK's own limit is kept, and only the price is added */
  const sdk = new Transaction().add(SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: thief.publicKey, lamports: 1 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 500_000 })); withBudget(sdk, { units: 100, microLamports: 7 });
  assert.deepEqual(sdk.instructions.map(i => (i.programId.equals(ComputeBudgetProgram.programId) ? i.data[0] : 'x')), [3, 'x', 2]);
  assert.equal(customError({ InstructionError: [2, { Custom: 6033 }] }), 6033); assert.equal(customError('failed: custom program error: 0x1772'), 6002); assert.equal(customError('InstructionError(1, Custom(101))'), 101); assert.equal(customError('BlockhashNotFound'), null);
});

test('whatever bytes come in as a signed transaction, the answer is a reading or a refusal in words, never a crash', () => {
  const me = wallet(); const a = wallet(); const { base64, built } = handed(me); const payer = me.publicKey.toBase58();
  const multi = new Transaction().add(SystemProgram.createAccount({ fromPubkey: me.publicKey, newAccountPubkey: a.publicKey, lamports: 1, space: 0, programId: SystemProgram.programId }));
  const good = [Buffer.from(signedBy(base64, me).serialize()), Buffer.from(base64, 'base64'), Buffer.from(signedBy(forWallet(multi, { payer, blockhash: BLOCKHASH }), me, a).serialize())];
  let seed = 0x2231d4; const rnd = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; }; /* the same bytes on every run */
  const tries = [];
  for (const g of good) {
    for (let n = 0; n <= g.length; n++) tries.push(g.subarray(0, n)); /* cut short anywhere */
    for (let n = 1; n <= 140 && n <= g.length; n++) { const z = Buffer.from(g); z.fill(0, 0, n); tries.push(z); const f = Buffer.from(g); f.fill(0xff, 0, n); tries.push(f); } /* its head wiped: no signatures, or far too many */
    for (let k = 0; k < 256; k++) { const c = Buffer.from(g); c[0] = k; tries.push(c); const h = Buffer.from(g); h[1 + 64 * g[0]] = k; tries.push(h); } /* every count of signatures, every first byte of the message */
    for (let i = 0; i < 4000; i++) { const c = Buffer.from(g); for (let j = 0, m = 1 + rnd(4); j < m; j++) c[rnd(c.length)] = rnd(256); tries.push(c); } /* a few bytes changed anywhere */
    for (let i = 0; i < 300; i++) { const at = rnd(g.length); tries.push(Buffer.concat([g.subarray(0, at), Buffer.from([rnd(256), rnd(256)]), g.subarray(at)])); } /* bytes slipped in */
  }
  for (let i = 0; i < 2000; i++) tries.push(Buffer.from(Array.from({ length: rnd(400) }, () => rnd(256)))); /* noise */
  let read = 0, refused = 0, same = 0;
  for (const bytes of tries) {
    let r; try { r = readTransaction(bytes); } catch (e) { assert.equal(e.statusCode, 400, `${e.message} on ${bytes.toString('base64').slice(0, 60)}`); assert.match(e.message, /not a Solana transaction|lookup tables/); refused++; continue; }
    read++; assert.equal(typeof r.payer, 'string'); assert.ok(r.signers.length >= 1 && r.signatures.length === r.signers.length && r.signers[0] === r.payer); assert.match(r.signature, /^[1-9A-HJ-NP-Za-km-z]{32,90}$/);
    const why = notTheBuilt(r, built, payer); assert.equal(typeof why, 'string'); const signed = fullySigned(r); assert.equal(typeof signed, 'boolean');
    if (why === '' && signed) { same++; assert.ok(bytes.equals(good[0]), 'only the transaction that was built and signed passes both checks'); }
  }
  assert.ok(read > 500 && refused > 500, `${read} read, ${refused} refused`); assert.ok(same >= 1);
});

/** A chain that answers by script: what sendRawTransaction does, and what getSignatureStatuses says on each asking. */
function fakeChain({ send = async () => 'sig', statuses = [], height = 100 } = {}) {
  const calls = { send: 0, status: 0, opts: [] }; let h = height;
  return { calls, setHeight: v => { h = v; },
    sendRawTransaction: async (_bytes, opts) => { calls.send++; calls.opts.push(opts); return send(calls.send, opts); },
    getSignatureStatuses: async (_sigs, opts) => { const s = statuses[Math.min(calls.status, statuses.length - 1)] ?? null; calls.status++; return { value: [typeof s === 'function' ? s(opts) : s] }; },
    getBlockHeight: async () => h };
}
const quick = { pollMs: 0, resendMs: -1, wait: async () => {} };
const failing = async run => { try { await run(); } catch (e) { return e; } assert.fail('it should have failed'); };

test('a transaction is sent, sent again until it lands, and given up on only when it cannot land any more', async () => {
  const landed = { slot: 77, err: null, confirmationStatus: 'confirmed' };
  /* the ordinary case: preflight on the first send, then the chain says it landed */
  let c = fakeChain({ statuses: [null, null, landed] }); let r = await sendAndConfirm(c, Buffer.from('x'), { signature: 'S', lastValidBlockHeight: 250, ...quick });
  assert.deepEqual(r, { signature: 'S', slot: 77 }); assert.equal(c.calls.opts[0].skipPreflight, false); assert.ok(c.calls.send >= 2, 'sent again while it waited'); assert.equal(c.calls.opts[1].skipPreflight, true);
  /* the node says in preflight that it would fail: nothing was sent, and the program's own error number comes back */
  c = fakeChain({ send: async () => { throw new Error('Transaction simulation failed: Error processing Instruction 4: custom program error: 0x1772'); } }); let e = await failing(() => sendAndConfirm(c, Buffer.from('x'), { signature: 'S', lastValidBlockHeight: 250, ...quick }));
  assert.equal(e.landed, false); assert.equal(e.code, 6002); assert.equal(c.calls.status, 0, 'the chain is not even asked');
  /* the send itself is lost on the way, and the transaction lands all the same through a later send */
  c = fakeChain({ send: async n => { if (n === 1) throw new Error('fetch failed'); return 'S'; }, statuses: [null, landed] }); r = await sendAndConfirm(c, Buffer.from('x'), { signature: 'S', lastValidBlockHeight: 250, ...quick }); assert.equal(r.slot, 77);
  /* a node that lags says "Blockhash not found": that is not a verdict */
  c = fakeChain({ send: async n => { if (n === 1) throw new Error('Transaction simulation failed: Blockhash not found'); return 'S'; }, statuses: [null, landed] }); r = await sendAndConfirm(c, Buffer.from('x'), { signature: 'S', lastValidBlockHeight: 250, ...quick }); assert.equal(r.slot, 77);
  /* it was already in a block when it was sent again */
  c = fakeChain({ send: async () => { throw new Error('This transaction has already been processed'); }, statuses: [landed] }); r = await sendAndConfirm(c, Buffer.from('x'), { signature: 'S', ...quick }); assert.equal(r.slot, 77);
  /* it lands and fails on chain: nothing moved */
  c = fakeChain({ statuses: [{ slot: 5, err: { InstructionError: [3, { Custom: 6013 }] }, confirmationStatus: 'confirmed' }] }); e = await failing(() => sendAndConfirm(c, Buffer.from('x'), { signature: 'S', lastValidBlockHeight: 250, ...quick })); assert.equal(e.landed, false); assert.equal(e.code, 6013);
  /* its blockhash expires: one look through history, then it is certain that nothing moved */
  c = fakeChain({ statuses: [null], height: 300 }); e = await failing(() => sendAndConfirm(c, Buffer.from('x'), { signature: 'S', lastValidBlockHeight: 250, ...quick })); assert.equal(e.landed, false); assert.match(e.message, /expired before it landed/);
  /* ... unless that last look finds it */
  c = fakeChain({ statuses: [o => (o.searchTransactionHistory ? landed : null)], height: 300 }); r = await sendAndConfirm(c, Buffer.from('x'), { signature: 'S', lastValidBlockHeight: 250, ...quick }); assert.equal(r.slot, 77);
  /* the chain says nothing in time: unknown, said as unknown, with the signature to look it up by */
  c = fakeChain({ statuses: [null] }); e = await failing(() => sendAndConfirm(c, Buffer.from('x'), { signature: 'S', lastValidBlockHeight: 250, timeoutMs: -1, ...quick })); assert.equal(e.landed, null); assert.equal(e.signature, 'S'); assert.match(e.message, /may still land/);
  /* only 'processed' is not landed yet */
  c = fakeChain({ statuses: [{ slot: 9, err: null, confirmationStatus: 'processed' }, landed] }); r = await sendAndConfirm(c, Buffer.from('x'), { signature: 'S', ...quick }); assert.equal(r.slot, 77); assert.equal(c.calls.status, 2);
});

test('RPC endpoints: the next one answers when the first cannot, and a key never shows in an error', async () => {
  assert.deepEqual(rpcUrls({ SOLANA_RPC_URL: ' https://a.example/?api-key=K ', SOLANA_RPC_URLS: 'https://b.example, ftp://nope, https://a.example/?api-key=K\nhttps://c.example' }), ['https://a.example/?api-key=K', 'https://b.example', 'https://c.example']); assert.deepEqual(rpcUrls({}), []);
  assert.throws(() => makeRpc({ urls: [] }), /SOLANA_RPC_URL is not set/);
  // a message that leaves the machine carries nothing of the endpoint but its host
  const keyed = 'https://mainnet.rpc.example/?api-key=0123456789abcdef'; const inPath = 'https://node.rpc.example/v2/AbCdEfGhIjKlMnOp/';
  assert.equal(withoutEndpoint(`fetch to ${keyed} failed, then ${keyed} again`, keyed), 'fetch to the endpoint failed, then the endpoint again');
  assert.equal(withoutEndpoint('GET /?api-key=0123456789abcdef refused, key 0123456789abcdef', keyed), 'GET /(hidden) refused, key (hidden)');
  assert.equal(withoutEndpoint('POST node.rpc.example/v2/AbCdEfGhIjKlMnOp/ answered 403', inPath), 'POST node.rpc.example/v2/(hidden)/ answered 403');
  assert.equal(withoutEndpoint('https://u:hunter22@x.example/ said no: hunter22', 'https://u:hunter22@x.example/'), 'the endpoint said no: (hidden)');
  assert.equal(withoutEndpoint('the cluster could not be read: fetch failed', keyed), 'the cluster could not be read: fetch failed'); assert.equal(withoutEndpoint('nothing to hide', ''), 'nothing to hide'); assert.equal(withoutEndpoint(undefined, keyed), '');
  assert.equal(clusterOfGenesis(GENESIS.mainnet), 'mainnet'); assert.equal(clusterOfGenesis(GENESIS.devnet), 'devnet'); assert.equal(clusterOfGenesis('something else'), 'unknown');
  const body = init => JSON.parse(String(init.body)); const seen = [];
  const answer = (init, result) => new Response(JSON.stringify({ jsonrpc: '2.0', id: body(init).id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
  let rpc = makeRpc({ urls: ['https://a.example/?api-key=SECRET', 'https://b.example/'], fetchImpl: async (url, init) => { seen.push(new URL(url).host); if (url.includes('a.example')) return new Response('slow down', { status: 429 }); return answer(init, body(init).method === 'getSlot' ? 4242 : GENESIS.devnet); } });
  assert.equal(await rpc.connection.getSlot(), 4242); assert.deepEqual(seen, ['a.example', 'b.example']); assert.equal(await rpc.connection.getGenesisHash(), GENESIS.devnet); assert.equal(seen[2], 'b.example', 'the endpoint that failed rests');
  assert.deepEqual(rpc.hosts, ['a.example', 'b.example']); assert.equal(rpc.stats()[0].limited, 1); assert.equal(JSON.stringify(rpc.stats()).includes('SECRET'), false);
  rpc = makeRpc({ urls: ['https://a.example/?api-key=SECRET'], timeoutMs: 30, fetchImpl: (_url, init) => new Promise((_res, rej) => { init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }) });
  const e = await failing(() => rpc.connection.getSlot()); assert.match(String(e.message), /a\.example did not answer in 30 ms/); assert.equal(String(e.message).includes('SECRET'), false); assert.equal(String(e.stack).includes('SECRET'), false);
  rpc = makeRpc({ urls: ['https://a.example/?api-key=SECRET'], fetchImpl: async () => new Response('no', { status: 403 }) }); assert.match(String((await failing(() => rpc.connection.getSlot())).message), /a\.example refused the key \(403\)/);
  /* an endpoint that says nothing is not waited for a second time: the first call takes one timeout, and calls made while it rests are refused at once */
  let asked = 0; rpc = makeRpc({ urls: ['https://a.example/?api-key=SECRET'], timeoutMs: 40, fetchImpl: (_url, init) => { asked++; return new Promise((_res, rej) => { init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }); } });
  let t = Date.now(); const first = await failing(() => rpc.connection.getSlot()); assert.equal(asked, 1, 'one attempt, not three'); assert.ok(Date.now() - t < 1500); assert.equal(rpcDown(first), true);
  t = Date.now(); const second = await failing(() => rpc.connection.getAccountInfo(wallet().publicKey)); assert.equal(asked, 1, 'not asked again while it rests'); assert.ok(Date.now() - t < 200, 'refused at once'); assert.match(String(second.message), /a\.example (is not answering|did not answer)/); assert.equal(rpcDown(second), true, 'also as web3.js words it'); assert.equal(rpc.stats()[0].resting, true); assert.equal(String(second.message).includes('SECRET'), false);
  /* one that refuses at once is tried again after a short rest, and then left alone as well */
  asked = 0; rpc = makeRpc({ urls: ['https://a.example/'], fetchImpl: async () => { asked++; throw new TypeError('fetch failed'); } }); t = Date.now(); assert.match(String((await failing(() => rpc.connection.getSlot())).message), /a\.example could not be reached/); assert.equal(asked, 2); assert.ok(Date.now() - t < 2500);
  t = Date.now(); await failing(() => rpc.connection.getSlot()); assert.equal(asked, 2); assert.ok(Date.now() - t < 200);
  assert.equal(rpcDown(new Error('failed to get info about account X: Error: the RPC node h.example:8899 could not be reached')), true); assert.equal(rpcDown(new Error('the curve is complete')), false); assert.equal(rpcDown(null), false);
});

test("a coin's picture and metadata file: what they may be, and where the record on chain points", async () => {
  assert.deepEqual(imageType(PNG), { mime: 'image/png', ext: 'png' }); assert.equal(imageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null); assert.equal(imageType(Buffer.from('<!doctype html><script>alert(1)</script>')), null);
  assert.equal(imageType(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)])).ext, 'jpg'); assert.equal(imageType(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(16)])).ext, 'gif'); assert.equal(imageType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])).ext, 'webp'); assert.equal(imageType(Buffer.alloc(3)), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-media-')); const media = openMedia({ dir, publicUrl: 'https://thus.example' }); assert.equal(media.pinned, false);
  const img = await media.saveImage(PNG); assert.match(img.id, /^[0-9a-f]{64}\.png$/); assert.equal(img.uri, `https://thus.example/media/${img.id}`); assert.deepEqual(await media.saveImage(PNG), img, 'the same picture is the same file');
  assert.deepEqual(media.readImage(img.id).bytes, PNG); assert.equal(media.readImage(img.id).mime, 'image/png'); assert.deepEqual(media.imageOf(img.id), img);
  for (const bad of ['../../etc/passwd', `${'a'.repeat(64)}.svg`, `${'a'.repeat(64)}.png/../x`, '', `${img.id}.uri`]) { assert.equal(media.readImage(bad), null); assert.equal(media.hasImage(bad), false); assert.equal(media.imageOf(bad), null); }
  const refusedWith = async (run, status, words) => { const e = await failing(run); assert.equal(e.statusCode, status); assert.match(e.message, words); };
  await refusedWith(() => media.saveImage(Buffer.from('<svg></svg>      ')), 415, /PNG, a JPEG, a WebP or a GIF/); await refusedWith(() => media.saveImage(Buffer.alloc(0)), 400, /choose a picture/); await refusedWith(() => media.saveImage(Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE)])), 413, /larger than 4\.5 MB/);
  const meta = await media.saveMetadata({ name: 'Night Heron', symbol: 'HERON', description: 'A bird.', image: img.uri, links: { website: 'https://heron.example', x: '', telegram: 'https://t.me/heron' }, page: 'https://thus.example/coin/heron-abc', certificate: 'https://thus.example/api/coins/heron-abc/certificate.lean' });
  assert.match(meta.uri, /^https:\/\/thus\.example\/api\/meta\/[0-9a-f]{40}\.json$/); assert.ok(meta.uri.length <= 80, 'short enough to leave a launch room in one transaction');
  assert.deepEqual(JSON.parse(media.readMetadata(meta.id).toString('utf8')), { name: 'Night Heron', symbol: 'HERON', description: 'A bird.', image: img.uri, website: 'https://heron.example', telegram: 'https://t.me/heron', external_url: 'https://thus.example/coin/heron-abc', createdOn: 'https://thus.example', extensions: { thus: { standard: 'thus-launch-v1', certificate: 'https://thus.example/api/coins/heron-abc/certificate.lean' } } });
  assert.equal(media.readMetadata('../coins'), null); assert.equal(media.readMetadata('f'.repeat(40)), null);
  for (const bad of ['http://plain.example', 'javascript:alert(1)', 'https://a b.example', `https://x.example/${'a'.repeat(200)}`, 'https://x.example/"onload="x']) await refusedWith(() => media.saveMetadata({ name: 'A', symbol: 'AA', image: img.uri, links: { website: bad } }), 400, /https:\/\/ and be at most 200/);
  /* a server that holds no more pictures says so */
  const small = openMedia({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'thus-media-')), publicUrl: 'https://thus.example', maxTotalBytes: 10 }); await refusedWith(() => small.saveImage(PNG), 507, /holds no more pictures/);
  /* a disk that is nearly full takes no more pictures either, whatever the limit says: the list of coins lives on the same disk */
  const full = openMedia({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'thus-media-')), publicUrl: 'https://thus.example', freeBytes: () => DISK_MARGIN + 10 }); await refusedWith(() => full.saveImage(PNG), 507, /holds no more pictures/);
  assert.equal(MEDIA_MAX, 600 * 1024 ** 2, 'the default leaves room on a 1 GB disk'); assert.deepEqual([media.usage().max, media.usage().bytes > PNG.length], [MEDIA_MAX, true]);
  /* with a Pinata key the picture is pinned when a launch is built with it, once, and not when it is only uploaded */
  const cid = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy'; const sent = [];
  const pinned = openMedia({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'thus-media-')), publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: async (url, init) => { sent.push({ url, auth: init.headers.authorization, network: init.body.get('network'), name: init.body.get('file').name }); return new Response(JSON.stringify({ data: { cid } }), { status: 200, headers: { 'content-type': 'application/json' } }); } });
  const p1 = await pinned.saveImage(PNG); assert.equal(sent.length, 0, 'an upload alone pins nothing'); assert.equal(p1.uri, `https://thus.example/media/${p1.id}`);
  const forLaunch = await pinned.imageFor(p1.id); assert.equal(forLaunch.uri, `ipfs://${cid}`); assert.equal((await pinned.imageFor(p1.id)).uri, `ipfs://${cid}`); assert.equal(sent.length, 1, 'a picture is pinned once'); assert.deepEqual(sent[0], { url: 'https://uploads.pinata.cloud/v3/files', auth: 'Bearer JWT', network: 'public', name: 'coin.png' });
  assert.equal(pinned.imageOf(p1.id).uri, `ipfs://${cid}`); assert.equal((await pinned.saveImage(PNG)).uri, `ipfs://${cid}`); assert.equal((await pinned.saveMetadata({ name: 'A', symbol: 'AA', image: forLaunch.uri, imageId: p1.id })).uri, `ipfs://${cid}`); assert.equal(sent[1].name, 'aa-metadata.json'); assert.equal(await pinned.imageFor('f'.repeat(64) + '.png'), null);
  const down = openMedia({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'thus-media-')), publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: async () => new Response('{}', { status: 500 }) }); const d1 = await down.saveImage(PNG); await refusedWith(() => down.imageFor(d1.id), 502, /could not be pinned to IPFS/);
  /* pictures nobody launched with are removed once they are old; one a launch was built with never is, here or after a restart */
  const jpg = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, n)]); const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-media-')); const store = openMedia({ dir: sdir, publicUrl: 'https://thus.example' });
  const idle = await store.saveImage(jpg(1)), used = await store.saveImage(jpg(2)), listed = await store.saveImage(jpg(3)), young = await store.saveImage(jpg(4)); await store.saveMetadata({ name: 'B', symbol: 'BB', image: used.uri, imageId: used.id });
  const old = new Date(Date.now() - 7 * 3600_000); for (const i of [idle, used, listed]) fs.utimesSync(path.join(sdir, 'media', i.id), old, old);
  const had = store.usage().bytes; assert.deepEqual(store.sweep({ keep: new Set([listed.id]) }), { removed: 1, bytes: 20 }); assert.equal(store.usage().bytes, had - 20);
  assert.deepEqual([idle, used, listed, young].map(i => store.hasImage(i.id)), [false, true, true, true], 'only the one that was old, unlisted and in no metadata file is gone');
  const reopened = openMedia({ dir: sdir, publicUrl: 'https://thus.example' }); fs.utimesSync(path.join(sdir, 'media', young.id), old, old); fs.utimesSync(path.join(sdir, 'media', listed.id), old, old);
  assert.deepEqual(reopened.sweep(), { removed: 2, bytes: 40 }); assert.equal(reopened.hasImage(used.id), true, 'what a metadata file names is found again after a restart'); assert.equal(pinned.sweep({ olderThanMs: -1 }).removed, 0, 'and a pinned picture is never removed');
  /* uploading a picture again makes it young again */
  const again = await reopened.saveImage(jpg(5)); fs.utimesSync(path.join(sdir, 'media', again.id), old, old); await reopened.saveImage(jpg(5)); assert.equal(reopened.sweep().removed, 0);
});

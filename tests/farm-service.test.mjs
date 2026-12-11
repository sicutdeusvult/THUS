// In-process RPC double only. Disposable signers and a fabricated blockhash.
// No Connection, wallet provider, RPC URL or account credentials are used.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import bs58 from 'bs58';
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { createFarmService } from '../server/chain/farm-service.mjs';
import { checkIntent } from '../src/lib/farm-intent.mjs';

const slot = 480_000_000;
const blockhash = bs58.encode(Buffer.alloc(32, 123));
const day = 86_400;
const decode = encoded => Transaction.from(Buffer.from(encoded, 'base64'));
const intent = input => ({ ...input, nonce: BigInt(input.nonce), amountRaw: BigInt(input.amountRaw) });

function fixture() {
  const signer = Keypair.generate();
  const owner = signer.publicKey.toBase58();
  const input = { owner, action: 'deposit', nonce: '19', amountRaw: '300000000001' };
  const state = {
    owner, slot, now: day, phase: 'initialized', created: true, hasAta: true,
    balanceRaw: '500000000000', nextNonce: '19', position: null,
    totals: { principalRaw: '0', freeRaw: '60000000000000', reservedRaw: '0', paidRaw: '0', recoveredRaw: '0' },
  };
  const rpc = {
    time: Date.now(), height: 1000, blockhash, simulationError: null, simulationSlot: slot,
    outcome: { slot: slot + 1, confirmationStatus: 'finalized', err: null },
    reads: [], simulations: [], broadcasts: [], queries: [],
  };
  const conn = {
    async getLatestBlockhashAndContext() {
      return { context: { slot }, value: { blockhash:rpc.blockhash, lastValidBlockHeight: 1150 } };
    },
    async getBlockHeight() { return rpc.height; },
    async simulateTransaction(tx, options) {
      rpc.simulations.push({ bytes: Buffer.from(tx.serialize()), options });
      return { context: { slot: rpc.simulationSlot }, value: { err: rpc.simulationError, unitsConsumed: 50000 } };
    },
    async sendRawTransaction(bytes, options) {
      rpc.broadcasts.push({ bytes: Buffer.from(bytes), options });
      if (rpc.lostResponse) throw new Error('Transport interrupted after send');
      return bs58.encode(Transaction.from(bytes).signature);
    },
    async getSignatureStatuses(signatures) {
      rpc.queries.push(signatures);
      return { context: { slot: slot + 2 }, value: [rpc.outcome] };
    },
  };
  const service = createFarmService({
    conn, now: () => rpc.time,
    observe: async (_conn, address, minSlot) => {
      rpc.reads.push({ address, minSlot });
      return structuredClone(state);
    },
  });
  const sign = (ticket, mutate = () => {}) => {
    const tx = decode(ticket.transaction);
    mutate(tx);
    tx.sign(signer);
    return { id: ticket.id, signed: tx.serialize().toString('base64') };
  };
  return { service, input, owner, state, rpc, sign };
}

test('Farm service simulates the exact one-signer transaction and broadcasts the same signed bytes at most once', async () => {
  const { service, input, owner, rpc, sign } = fixture();
  const ticket = await service.prepare(input);
  assert.ok(ticket.id);
  const tx = decode(ticket.transaction);
  assert.equal(tx.feePayer.toBase58(), owner);
  assert.equal(tx.recentBlockhash, blockhash);
  assert.equal(tx.signatures.length, 1);
  assert.equal(tx.signatures[0].publicKey.toBase58(), owner);
  assert.equal(tx.signature, null);
  assert.equal(tx.instructions.length, 1);
  const [ix] = tx.instructions;
  assert.equal(ix.programId.toBase58(), 'F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi');
  assert.deepEqual(ix.keys.filter(k => k.isSigner).map(k => k.pubkey.toBase58()), [owner]);
  assert.equal(Buffer.from(ix.data).toString('hex'), '01130000000000000001b864d945000000');
  assert.equal(rpc.broadcasts.length, 0);
  assert.deepEqual(rpc.simulations[0].bytes, Buffer.from(ticket.transaction, 'base64'));
  assert.equal(rpc.simulations[0].options.sigVerify, false);
  await checkIntent(intent(input), ticket.transaction);
  const body = sign(ticket);
  await checkIntent(intent(input), ticket.transaction, body.signed);
  const [first, duplicate] = await Promise.allSettled([service.submit(body), service.submit(body)]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(duplicate.status, 'rejected');
  const result = first.value;
  assert.equal(result.status, 'finalized');
  assert.equal(result.signature, bs58.encode(decode(body.signed).signature));
  assert.ok(rpc.queries.some(q => q.length === 1 && q[0] === result.signature));
  assert.ok(rpc.reads.length >= 2);
  assert.ok(rpc.reads.every(r => r.address === owner));
  assert.equal(rpc.reads.at(-1).minSlot, slot);
  assert.equal(rpc.simulations.length, 2);
  assert.equal(rpc.simulations[1].options.sigVerify, true);
  assert.deepEqual(rpc.simulations[1].bytes, Buffer.from(body.signed, 'base64'));
  for (const { options } of rpc.simulations) {
    assert.equal(options.replaceRecentBlockhash, false);
    assert.equal(options.minContextSlot, slot);
  }
  assert.equal(rpc.broadcasts.length, 1);
  assert.deepEqual(rpc.broadcasts[0].bytes, Buffer.from(body.signed, 'base64'));
  assert.equal(rpc.broadcasts[0].options.skipPreflight, false);
  assert.equal(rpc.broadcasts[0].options.minContextSlot, slot);
  await assert.rejects(service.submit(body));
  assert.equal(rpc.broadcasts.length, 1);
});

test('Farm service coalesces concurrent prepares and rechecks live tickets without replacing or extending them', async () => {
  const { service, input, state, rpc, sign } = fixture();
  const tickets = await Promise.all(Array.from({length:513}, () => service.prepare({...input})));
  const first = tickets[0];
  assert.equal(new Set(tickets.map(t => t.id)).size,1);
  assert.equal(rpc.reads.length,1);
  assert.equal(rpc.simulations.length,1);
  rpc.time += 1000;
  rpc.blockhash = bs58.encode(Buffer.alloc(32, 124));
  assert.deepEqual(await service.prepare(input),first);
  assert.equal(rpc.reads.length,2);
  assert.equal(rpc.simulations.length,2);
  assert.deepEqual(rpc.simulations[1].bytes,rpc.simulations[0].bytes);
  state.nextNonce = '20';
  await assert.rejects(service.prepare(input));
  state.nextNonce = input.nonce;
  rpc.simulationError = 'BlockhashNotFound';
  await assert.rejects(service.prepare(input));
  rpc.simulationError = null;
  await assert.rejects(service.submit({id:first.id,signed:first.transaction}));
  assert.equal((await service.submit(sign(first))).status,'finalized');
  assert.equal(rpc.broadcasts.length,1);
});

test('Farm preparation quota includes in-flight amounts and leaves other owners and existing tickets usable', async () => {
  const { service, input, state, rpc, sign } = fixture();
  const results = await Promise.allSettled(Array.from({length:32},(_,i) =>
    service.prepare({...input,amountRaw:String(BigInt(input.amountRaw)+BigInt(i))})));
  const accepted = results.filter(r => r.status === 'fulfilled');
  assert.equal(accepted.length,8);
  assert.equal(rpc.reads.length,8);
  state.owner = Keypair.generate().publicKey.toBase58();
  assert.ok((await service.prepare({...input,owner:state.owner})).id);
  state.owner = input.owner;
  assert.equal((await service.submit(sign(accepted[0].value))).status,'finalized');
  rpc.time += 60000;
  const later = await service.prepare({...input,amountRaw:'300000000099'});
  assert.ok(later.id);
  await assert.rejects(service.submit(sign(accepted[1].value)));
  assert.equal(rpc.broadcasts.length,1);
});

test('Farm preparation shares owner capacity across HTTP clients without splitting or reassigning tickets', async () => {
  const { service, input, rpc } = fixture();
  const ask = (i, client) => service.prepare({...input, amountRaw:String(BigInt(input.amountRaw)+BigInt(i))},client);
  const first = await Promise.allSettled(Array.from({length:8},(_,i) => ask(i,'client-A')));
  assert.equal(first.filter(r => r.status === 'fulfilled').length,4);
  assert.equal(rpc.reads.length,4);
  const shared = first[0].value;
  assert.ok(shared.id);
  assert.deepEqual(await ask(0,'client-B'),shared);
  await assert.rejects(ask(4,'client-A'));
  const other = await Promise.all([4,5,6,7].map(i => ask(i,'client-B')));
  assert.equal(new Set(other.map(t => t.id)).size,4);
  await assert.rejects(ask(8,'client-C'));
  assert.deepEqual(await ask(0,'client-C'),shared);
  rpc.time += 60000;
  assert.ok((await ask(8,'client-A')).id);
  assert.equal(rpc.broadcasts.length,0);
});

test('Farm service prevents a fresh ticket from replaying a consumed message even after transport loss and ticket expiry', async () => {
  const { service, input, rpc, sign } = fixture();
  const ticket = await service.prepare(input);
  const original = sign(ticket);
  rpc.lostResponse = true;
  const refreshing = service.prepare(input);
  const sending = service.submit(original);
  await assert.rejects(refreshing);
  assert.equal((await sending).status,'pending');
  await assert.rejects(service.prepare(input));
  rpc.time += 61000;
  await assert.rejects(service.prepare(input));
  rpc.blockhash = bs58.encode(Buffer.alloc(32, 124));
  const fresh = await service.prepare(input);
  assert.notEqual(fresh.id,ticket.id);
  await assert.rejects(service.submit({...original,id:fresh.id}));
  assert.equal(rpc.broadcasts.length,1);
  assert.equal(rpc.simulations.filter(s => s.options.sigVerify).length,1);
  rpc.lostResponse = false;
  assert.equal((await service.submit(sign(fresh))).status,'finalized');
});

test('Farm service rejects malformed amounts and nonces, unsupported actions, missing accounts and spent capacity', async () => {
  const { service, input, state, rpc } = fixture();
  for (const change of [
    { amountRaw: '299999999999' }, { amountRaw: '500000000001' }, { amountRaw: '3e11' },
    { nonce: '20' }, { nonce: '019' }, { nonce: 19 }, { amountRaw: 300000000001 },
    { action: 'bootstrap' }, { action: 'recover' }, { action: 'exit' }, { instructions: [] },
  ]) await assert.rejects(service.prepare({ ...input, ...change }));
  state.hasAta = false;
  await assert.rejects(service.prepare(input));
  state.hasAta = true;
  state.created = false;
  await assert.rejects(service.prepare(input));
  state.created = true;
  state.balanceRaw = '300000000000';
  await assert.rejects(service.prepare(input));
  state.balanceRaw = input.amountRaw;
  state.totals.principalRaw = '163700000000000';
  await assert.rejects(service.prepare(input));
  state.totals.principalRaw = '0';
  state.totals.freeRaw = '109199999999';
  state.totals.reservedRaw = '59890800000001';
  await assert.rejects(service.prepare(input));
  state.totals.freeRaw = '60000000000000';
  state.totals.reservedRaw = '0';
  state.now = 365 * day;
  await assert.rejects(service.prepare(input));
  assert.equal(rpc.broadcasts.length, 0);
});

test('Farm service binds account creation, claim and withdrawal to position state and the exact seven-day deadline', async () => {
  const { service, owner, state, rpc } = fixture();
  const ask = (action, nonce = '18') => service.prepare({ owner, action, nonce, amountRaw: '0' });
  const wire = async (action, nonce = '18') => {
    const { transaction } = await ask(action, nonce);
    await checkIntent(intent({ owner, action, nonce, amountRaw: '0' }), transaction);
    return Buffer.from(decode(transaction).instructions[0].data).toString('hex');
  };
  state.created = false;
  assert.equal(await wire('create', '0'), '05');
  state.created = true;
  state.position = { nonce: '18', principalRaw: '300000000000', opened: 0, claimedRaw: '0', requested: null };
  Object.assign(state.totals, { principalRaw: '300000000000', freeRaw: '59890500000000', reservedRaw: '109500000000' });
  await assert.rejects(ask('claim', '17'));
  assert.equal(await wire('claim'), '021200000000000000');
  assert.equal(await wire('request'), '031200000000000000');
  await assert.rejects(ask('exit'));
  state.position.requested = day;
  await assert.rejects(ask('request'));
  state.now = 8 * day - 1;
  await assert.rejects(ask('exit'));
  state.now++;
  assert.equal(await wire('exit'), '041200000000000000');
  assert.equal(rpc.broadcasts.length, 0);
});

test('Farm service refuses rejected simulation and discards stale deposit or expired authorization before broadcast', async () => {
  const rejected = fixture();
  rejected.rpc.simulationError = { InstructionError: [0, 'InvalidArgument'] };
  await assert.rejects(rejected.service.prepare(rejected.input));
  assert.equal(rejected.rpc.broadcasts.length, 0);
  for (const mutate of [
    ({ state }) => state.nextNonce = '20',
    ({ state }) => state.slot--,
    ({ rpc }) => rpc.simulationError = { InstructionError: [0, 'InvalidArgument'] },
    ({ rpc }) => rpc.simulationSlot--,
    ({ rpc }) => rpc.time += 600_000,
    ({ rpc }) => rpc.height = 1151,
  ]) {
    const f = fixture();
    const body = f.sign(await f.service.prepare(f.input));
    mutate(f);
    await assert.rejects(f.service.submit(body));
    assert.equal(f.rpc.broadcasts.length, 0);
  }
});

test('Farm service refuses missing or corrupted signatures and valid signatures over changed messages', async () => {
  for (const alter of [
    (_sign, ticket) => ({ id: ticket.id, signed: ticket.transaction }),
    (sign, ticket) => {
      const body = sign(ticket);
      const bytes = Buffer.from(body.signed, 'base64');
      bytes[1] ^= 1;
      return { ...body, signed: bytes.toString('base64') };
    },
    (sign, ticket) => sign(ticket, tx => { tx.instructions[0].data[9] ^= 1; }),
    (sign, ticket) => sign(ticket, tx => { tx.instructions[0].keys[5].pubkey = new PublicKey(Buffer.alloc(32, 77)); }),
    (sign, ticket) => sign(ticket, tx => { tx.recentBlockhash = bs58.encode(Buffer.alloc(32, 66)); }),
  ]) {
    const { service, input, sign, rpc } = fixture();
    const ticket = await service.prepare(input);
    const body = alter(sign, ticket);
    await assert.rejects(checkIntent(intent(input), ticket.transaction, body.signed));
    await assert.rejects(service.submit(body));
    assert.equal(rpc.broadcasts.length, 0);
  }
});

test("Farm service sends a reply that carries only the wallet's own guard around the prepared request", async () => {
  const lighthouse = new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95');
  const guard = owner => new TransactionInstruction({ programId: lighthouse, data: Buffer.from([9, 1]),
    keys: [{ pubkey: new PublicKey(owner), isSigner: false, isWritable: false }] });
  for (const wrap of [
    (tx, owner) => { tx.add(guard(owner)); },
    tx => { tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitLimit({ units: 90_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 4000 })); },
    (tx, owner) => { tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), guard(owner)); tx.add(guard(owner)); },
  ]) {
    const { service, input, owner, sign, rpc } = fixture();
    const ticket = await service.prepare(input);
    const body = sign(ticket, tx => wrap(tx, owner));
    assert.notEqual(body.signed.length, ticket.transaction.length);
    const signature = await checkIntent(intent(input), ticket.transaction, body.signed);
    assert.deepEqual(await service.submit(body), { signature, status: 'finalized', slot: slot + 1 });
    // The signed simulation and the one broadcast both carry the reply, not the proposal.
    assert.deepEqual(rpc.simulations.map(s => s.options.sigVerify), [false, true]);
    assert.ok(rpc.simulations[1].bytes.equals(Buffer.from(body.signed, 'base64')));
    assert.equal(rpc.broadcasts.length, 1);
    assert.ok(rpc.broadcasts[0].bytes.equals(Buffer.from(body.signed, 'base64')));
    // The ticket is spent: neither the guarded reply nor a plain one is sent again.
    await assert.rejects(service.submit(body));
    await assert.rejects(service.submit(sign(ticket)));
    assert.equal(rpc.broadcasts.length, 1);
  }
});

test('Farm service refuses a reply with anything but a wallet guard beside the request', async () => {
  const stranger = Keypair.generate();
  for (const alter of [
    (tx, owner) => { tx.add(SystemProgram.transfer({ fromPubkey: new PublicKey(owner), toPubkey: stranger.publicKey, lamports: 1 })); },
    tx => { tx.add(tx.instructions[0]); },
    tx => { tx.add(new TransactionInstruction({ programId: tx.instructions[0].programId, data: Buffer.from([2, 19, 0, 0, 0, 0, 0, 0, 0]), keys: tx.instructions[0].keys })); },
    tx => { tx.add(new TransactionInstruction({ programId: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), data: Buffer.from([9]), keys: [tx.instructions[0].keys[6]] })); },
    tx => { tx.instructions[0].keys[3] = { ...tx.instructions[0].keys[3], isWritable: true }; tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 })); },
    tx => { tx.instructions[0] = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }); },
    tx => { tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 })); tx.recentBlockhash = bs58.encode(Buffer.alloc(32, 66)); },
  ]) {
    const { service, input, owner, sign, rpc } = fixture();
    const ticket = await service.prepare(input);
    const body = sign(ticket, tx => alter(tx, owner));
    await assert.rejects(checkIntent(intent(input), ticket.transaction, body.signed));
    await assert.rejects(service.submit(body));
    assert.equal(rpc.broadcasts.length, 0);
    // A refused reply does not spend the request: the plain signature still goes through.
    assert.equal((await service.submit(sign(ticket))).status, 'finalized');
  }
});

test('Farm service keeps the local signature after transport loss and permits a read-only receipt lookup without resending', async () => {
  const { service, input, sign, rpc } = fixture();
  rpc.lostResponse = true;
  const body = sign(await service.prepare(input));
  const signature = bs58.encode(decode(body.signed).signature);
  const response = await service.submit(body);
  assert.equal(response.status, 'pending');
  assert.equal(response.signature, signature);
  assert.equal((await service.receipt(signature)).status, 'finalized');
  await assert.rejects(service.submit(body));
  assert.equal(rpc.broadcasts.length, 1);
});

test('Farm service distinguishes pending, confirmed and failed transactions from finalized success', async () => {
  for (const [outcome, status] of [
    [null, 'pending'],
    [{ slot, confirmationStatus: 'confirmed', err: null }, 'pending'],
    [{ slot, confirmationStatus: 'finalized', err: { InstructionError: [0, 'InvalidArgument'] } }, 'failed'],
  ]) {
    const { service, input, sign, rpc } = fixture();
    rpc.outcome = outcome;
    const body = sign(await service.prepare(input));
    const result = await service.submit(body);
    assert.equal(result.status, status);
    assert.equal(result.signature, bs58.encode(decode(body.signed).signature));
    assert.equal(rpc.broadcasts.length, 1);
  }
});

// A missing signature may also be a stale replica. Reconciliation is read-only.
test('Farm expiration needs finalized height beyond the last valid block and a fresh empty history', async () => {
  const signature = bs58.encode(Buffer.alloc(64,7));
  const check = async (height, context, newer = null) => {
    let count=0;
    const service = createFarmService({ conn:{
      async getEpochInfo(commitment) {
        assert.equal(commitment,'finalized');
        return { absoluteSlot:slot, blockHeight:height };
      },
      async getSignatureStatuses(ids,opts) {
        assert.equal(opts.searchTransactionHistory,true);
        assert.deepEqual(ids,[signature]);
        return { context:{slot:context}, value:[++count===1 ? null : newer] };
      },
    } });
    const r = await service.receipt(signature,1150);
    assert.equal(count,height > 1150 ? 2 : 1);
    return r;
  };
  assert.equal((await check(1150,slot)).status,'pending');
  assert.equal((await check(1151,slot-1)).status,'pending');
  assert.equal((await check(1151,slot,{confirmationStatus:'confirmed',slot,err:null})).status,'pending');
  assert.deepEqual(await check(1151,slot),{status:'expired',signature,slot});
});

test('Farm transport never retries an ambiguous submission across endpoints', async () => {
  const {makeRpc} = await import('../server/chain/rpc.mjs');
  let sends = 0;
  const rpc = makeRpc({
    urls:['https://first.invalid','https://second.invalid'], sendOnce:true,
    fetchImpl: async (_url,options) => {
      sends++;
      assert.equal(options.redirect,'error');
      assert.equal(JSON.parse(options.body).method,'sendTransaction');
      throw new Error('Response lost');
    },
  });
  await assert.rejects(rpc.connection.sendRawTransaction(Buffer.alloc(12),{maxRetries:0}));
  assert.equal(sends,1);
});


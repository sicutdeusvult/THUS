// The sponsor's signing helper: what it accepts back from a wallet, what a simulation must show, and
// when it will send, wait or refuse. With the observed program present (the isolated Farm job), the
// same helper also bootstraps that exact executable in a local bank.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import bs58 from 'bs58';
import { ComputeBudgetProgram, Keypair, Message, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { GENESIS } from '../server/chain/rpc.mjs';
import { FARM_BUILD, farmAddresses, observeFarm } from '../server/chain/farm-status.mjs';
import { positionKeys } from '../server/chain/farm-position.mjs';
import { TOKEN_LEGACY } from '../server/chain/guard.mjs';
import { LOADER_UPGRADEABLE } from '../server/chain/builds.mjs';
import { checkActivation } from '../scripts/farm-activation-check.mjs';
import { bootstrapInstruction } from '../scripts/farm-activation-plan.mjs';
import { Refused, checkEffects, createActivation, readSigned } from '../scripts/farm-activation-sign.mjs';
import { startBank, svmMissing, SVM_DIR } from './helpers/bank.mjs';

const BUDGET = 60_000_000_000_000n, SLOT = FARM_BUILD.slot + 1000, START = 1_800_004_321;
const LIGHTHOUSE = new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95');
const [program, , mint, farm, authority, principal, rewards] = farmAddresses();
const sponsor = Keypair.generate(), owner = sponsor.publicKey.toBase58();
const { ata } = positionKeys(owner);

const tokenData = (holder, amount) => {
  const b = Buffer.alloc(165);
  mint.toBuffer().copy(b);
  holder.toBuffer().copy(b, 32);
  b.writeBigUInt64LE(amount, 64);
  b[108] = 1;
  return b;
};
const tokenAccount = (holder, amount) => ({ owner: TOKEN_LEGACY, executable: false, lamports: 2_039_280, data: tokenData(holder, amount) });
const ledger = (start = BigInt(START)) => {
  const data = Buffer.alloc(80);
  data.write('THUSFRM3');
  data.writeBigUInt64LE(BUDGET, 32);
  data.writeBigInt64LE(start, 72);
  return { owner: FARM_BUILD.program, executable: false, lamports: 1_447_680, data };
};
const funded = (held = 2n * BUDGET) => [ledger(), tokenAccount(authority, 0n), tokenAccount(authority, BUDGET), tokenAccount(sponsor.publicKey, held - BUDGET)];
const edit = (account, change) => { const copy = { ...account, data: Buffer.from(account.data) }; change(copy); return copy; };

test('a simulated bootstrap must leave exactly the funded initial ledger, both vaults and the sponsor debit', () => {
  assert.deepEqual(checkEffects(owner, 2n * BUDGET, funded()), { startUnix: START, sponsorAfterRaw: BUDGET.toString() });
  assert.deepEqual(checkEffects(owner, BUDGET, funded(BUDGET)), { startUnix: START, sponsorAfterRaw: '0' });
  const [f, p, r, s] = funded();
  for (const [label, accounts, held] of [
    ['no state', null],
    ['three accounts', [f, p, r]],
    ['missing ledger', [null, p, r, s]],
    ['ledger owned by another program', [{ ...f, owner: TOKEN_LEGACY }, p, r, s]],
    ['executable ledger', [{ ...f, executable: true }, p, r, s]],
    ['short ledger', [{ ...f, data: f.data.subarray(0, 72) }, p, r, s]],
    ['closed-campaign magic', [edit(f, a => a.data.write('THUSCLS3')), p, r, s]],
    ['partial budget', [edit(f, a => a.data.writeBigUInt64LE(BUDGET - 1n, 32)), p, r, s]],
    ['principal already owed', [edit(f, a => a.data.writeBigUInt64LE(1n, 24)), p, r, s]],
    ['rewards already reserved', [edit(f, a => a.data.writeBigUInt64LE(1n, 40)), p, r, s]],
    ['rewards already paid', [edit(f, a => a.data.writeBigUInt64LE(1n, 48)), p, r, s]],
    ['elapsed time', [edit(f, a => a.data.writeBigUInt64LE(1n, 8)), p, r, s]],
    ['no start time', [ledger(0n), p, r, s]],
    ['negative start time', [ledger(-1n), p, r, s]],
    ['reward vault short by one unit', [f, p, tokenAccount(authority, BUDGET - 1n), s]],
    ['reward vault over by one unit', [f, p, tokenAccount(authority, BUDGET + 1n), s]],
    ['reward vault held by the sponsor', [f, p, tokenAccount(sponsor.publicKey, BUDGET), s]],
    ['reward vault of another mint', [f, p, edit(r, a => a.data.fill(7, 0, 32)), s]],
    ['reward vault with a delegate', [f, p, edit(r, a => a.data.writeUInt32LE(1, 72)), s]],
    ['reward vault with a close authority', [f, p, edit(r, a => a.data.writeUInt32LE(1, 129)), s]],
    ['frozen reward vault', [f, p, edit(r, a => { a.data[108] = 2; }), s]],
    ['principal vault not empty', [f, tokenAccount(authority, 1n), r, s]],
    ['vaults swapped', [f, r, p, s]],
    ['sponsor debited too little', [f, p, r, tokenAccount(sponsor.publicKey, BUDGET + 1n)]],
    ['sponsor debited too much', [f, p, r, tokenAccount(sponsor.publicKey, BUDGET - 1n)]],
    ['sponsor account of another wallet', [f, p, r, tokenAccount(authority, BUDGET)]],
    ['sponsor held less than the budget', funded(), BUDGET - 1n],
    ['balance not exact', funded(), Number(2n * BUDGET)],
  ]) assert.throws(() => checkEffects(owner, held ?? 2n * BUDGET, accounts), Refused, label);
});

// ---- what a wallet may return ----

function prepared({ fee = 100_000, key = sponsor } = {}) {
  const who = key.publicKey.toBase58(), bootstrap = bootstrapInstruction(who);
  const fees = fee ? [ComputeBudgetProgram.setComputeUnitLimit({ units: 150_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: fee })] : [];
  const blockhash = Keypair.generate().publicKey.toBase58();
  const tx = new Transaction({ feePayer: key.publicKey, recentBlockhash: blockhash }).add(...fees, bootstrap);
  return { owner: who, bootstrap, fees, blockhash, bytes: tx.serialize({ requireAllSignatures: false }) };
}
const signedBy = (instructions, blockhash, payer = sponsor, signers = [payer]) => {
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash }).add(...instructions);
  tx.sign(...signers);
  return tx.serialize().toString('base64');
};
const guard = (...keys) => new TransactionInstruction({ programId: LIGHTHOUSE, data: Buffer.from([9, 1, 2, 3]),
  keys: keys.map(pubkey => ({ pubkey, isSigner: false, isWritable: false })) });

test('the helper accepts the prepared message, or that message with only a wallet guard and compute budget around the bootstrap', () => {
  for (const fee of [100_000, 0]) {
    const item = prepared({ fee });
    const exact = readSigned(item, signedBy([...item.fees, item.bootstrap], item.blockhash));
    assert.equal(exact.exact, true);
    assert.deepEqual(exact.added, []);
    assert.equal(bs58.decode(exact.signature).length, 64);
    assert.ok(exact.bytes.subarray(65).equals(item.bytes.subarray(65)));

    const guarded = readSigned(item, signedBy([...item.fees, item.bootstrap, guard(ata, sponsor.publicKey)], item.blockhash));
    assert.equal(guarded.exact, false);
    assert.deepEqual(guarded.added, [LIGHTHOUSE.toBase58()]);

    const repriced = readSigned(item, signedBy([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 7 }), guard(ata), item.bootstrap, guard(mint)], item.blockhash));
    assert.equal(repriced.exact, false);
    assert.deepEqual(repriced.added, [ComputeBudgetProgram.programId.toBase58(), LIGHTHOUSE.toBase58(), LIGHTHOUSE.toBase58()]);
  }
});

test('the helper refuses anything else a wallet could return, before any network call', () => {
  const item = prepared(), other = Keypair.generate();
  const good = signedBy([...item.fees, item.bootstrap], item.blockhash);
  const bytes = Buffer.from(good, 'base64');
  const changed = change => { const ix = new TransactionInstruction({ programId: item.bootstrap.programId, data: Buffer.from(item.bootstrap.data), keys: item.bootstrap.keys.map(k => ({ ...k })) }); change(ix); return ix; };
  // The sponsor's real signature, but over the same instructions under another blockhash.
  const elsewhere = Buffer.from(signedBy([...item.fees, item.bootstrap], Keypair.generate().publicKey.toBase58()), 'base64').subarray(1, 65);
  const v0 = new VersionedTransaction(new TransactionMessage({ payerKey: sponsor.publicKey, recentBlockhash: item.blockhash, instructions: [item.bootstrap] }).compileToV0Message());
  v0.sign([sponsor]);
  const cases = {
    nothing: undefined,
    empty: '',
    object: { signed: good },
    'not base64': good.slice(0, -2) + '!!',
    'padded base64': good + '\n',
    'trailing byte': Buffer.concat([bytes, Buffer.from([0])]).toString('base64'),
    oversized: Buffer.alloc(1233, 1).toString('base64'),
    unsigned: item.bytes.toString('base64'),
    'signature over another message': Buffer.concat([bytes.subarray(0, 1), elsewhere, bytes.subarray(65)]).toString('base64'),
    'signature of random bytes': Buffer.concat([bytes.subarray(0, 1), Buffer.alloc(64, 3), bytes.subarray(65)]).toString('base64'),
    'versioned message': Buffer.from(v0.serialize()).toString('base64'),
    'another blockhash': signedBy([...item.fees, item.bootstrap], Keypair.generate().publicKey.toBase58()),
    'another payer': signedBy([...item.fees, item.bootstrap], item.blockhash, other, [other, sponsor]),
    'second signer': signedBy([...item.fees, item.bootstrap, SystemProgram.transfer({ fromPubkey: other.publicKey, toPubkey: sponsor.publicKey, lamports: 1 })], item.blockhash, sponsor, [sponsor, other]),
    'bootstrap missing': signedBy([...item.fees], item.blockhash),
    'bootstrap twice': signedBy([item.bootstrap, item.bootstrap], item.blockhash),
    'bootstrap data changed': signedBy([changed(ix => { ix.data = Buffer.from([0, 0]); })], item.blockhash),
    'bootstrap tag changed': signedBy([changed(ix => { ix.data = Buffer.from([6]); })], item.blockhash),
    'bootstrap account replaced': signedBy([changed(ix => { ix.keys[6] = { pubkey: positionKeys(other.publicKey.toBase58()).ata, isSigner: false, isWritable: true }; })], item.blockhash),
    'bootstrap account order changed': signedBy([changed(ix => { [ix.keys[4], ix.keys[5]] = [ix.keys[5], ix.keys[4]]; })], item.blockhash),
    'bootstrap account dropped': signedBy([changed(ix => { ix.keys.pop(); })], item.blockhash),
    'readonly account made writable': signedBy([changed(ix => { ix.keys[3] = { ...ix.keys[3], isWritable: true }; })], item.blockhash),
    'a transfer added': signedBy([item.bootstrap, SystemProgram.transfer({ fromPubkey: sponsor.publicKey, toPubkey: other.publicKey, lamports: 1 })], item.blockhash),
    'a token instruction added': signedBy([item.bootstrap, new TransactionInstruction({ programId: new PublicKey(TOKEN_LEGACY), data: Buffer.from([9]), keys: [{ pubkey: ata, isSigner: false, isWritable: true }] })], item.blockhash),
    'a second Farm call added': signedBy([item.bootstrap, changed(ix => { ix.data = Buffer.from([6]); ix.keys = ix.keys.slice(0, 8); })], item.blockhash),
  };
  for (const [label, signed] of Object.entries(cases)) assert.throws(() => readSigned(item, signed), Refused, label);
  // A valid signature by the sponsor over a different sponsor's request is still not this request.
  const theirs = prepared({ key: other });
  assert.throws(() => readSigned(theirs, good), Refused);
  assert.throws(() => readSigned(item, signedBy([...theirs.fees, theirs.bootstrap], item.blockhash, other)), Refused);
});

// ---- prepare, submit, receipt against a scripted node ----

const rpcAccount = a => a && { owner: a.owner, executable: a.executable, lamports: a.lamports, rentEpoch: 0, data: [a.data.toString('base64'), 'base64'] };
function scripted({ held = 2n * BUDGET, lamports = 5_000_000_000 } = {}) {
  const node = { genesis: GENESIS.mainnet, height: 1000, last: 1150, finalHeight: 960, finalSlot: SLOT + 400, post: funded(held), simulateError: null,
    sendError: null, statuses: new Map(), simulations: [], sent: [], observed: 'lag', records: [] };
  const conn = {
    getGenesisHash: async () => node.genesis,
    getLatestBlockhashAndContext: async options => {
      assert.deepEqual(options, { commitment: 'confirmed', minContextSlot: SLOT });
      return { context: { slot: SLOT + 5 }, value: { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: node.last } };
    },
    simulateTransaction: async (tx, options) => {
      assert.ok(tx instanceof VersionedTransaction);
      assert.equal(options.commitment, 'confirmed');
      assert.equal(options.replaceRecentBlockhash, false);
      assert.deepEqual(options.accounts, { encoding: 'base64', addresses: [farm, principal, rewards, ata].map(k => k.toBase58()) });
      node.simulations.push({ sigVerify: options.sigVerify, minContextSlot: options.minContextSlot, bytes: Buffer.from(tx.serialize()) });
      if (node.simulateError) return { context: { slot: SLOT + 6 }, value: { err: node.simulateError, logs: ['Program log: private', 'Program ' + FARM_BUILD.program + ' failed: invalid program argument'], accounts: null } };
      return { context: { slot: SLOT + 6 }, value: { err: null, logs: [], unitsConsumed: 48_179, accounts: node.post.map(rpcAccount) } };
    },
    getBlockHeight: async commitment => { assert.equal(commitment, 'confirmed'); return node.height; },
    sendRawTransaction: async (bytes, options) => {
      assert.deepEqual(options, { skipPreflight: false, preflightCommitment: 'confirmed', minContextSlot: SLOT + 6 });
      node.sent.push(Buffer.from(bytes));
      if (node.sendError) throw node.sendError;
      return bs58.encode(bytes.subarray(1, 65));
    },
    getSignatureStatuses: async (signatures, options) => {
      assert.deepEqual(options, { searchTransactionHistory: true });
      return { context: { slot: node.finalSlot }, value: signatures.map(s => node.statuses.get(s) ?? null) };
    },
    getEpochInfo: async commitment => { assert.equal(commitment, 'finalized'); return { blockHeight: node.finalHeight, absoluteSlot: node.finalSlot }; },
  };
  const quote = { phase: 'uninitialized', slot: SLOT, sponsor: owner, sponsorAta: ata.toBase58(), program: FARM_BUILD.program, sha256: FARM_BUILD.sha256,
    balanceRaw: held.toString(), requiredRaw: BUDGET.toString(), remainingRaw: (held - BUDGET).toString(), balanceLamports: lamports, minimumLamports: 6_431_600 };
  const check = async who => { assert.equal(who, owner); node.checks = (node.checks || 0) + 1; return quote; };
  const observe = async (connection, minSlot) => {
    assert.equal(connection, conn);
    node.observedFrom = minSlot;
    if (node.observed === 'lag') throw new Error('Minimum context slot has not been reached');
    return { status: { phase: node.observed, startUnix: node.observed === 'initialized' ? START : null, slot: minSlot,
      totals: { principalRaw: '0', freeRaw: BUDGET.toString(), reservedRaw: '0', paidRaw: '0', recoveredRaw: '0' } } };
  };
  const helper = fee => createActivation({ conn, check, observe, priorityFee: fee, record: async r => { node.records.push(r); } });
  return { node, helper };
}
const approve = (ticket, extra = []) => {
  const tx = Transaction.from(Buffer.from(ticket.transaction, 'base64'));
  if (extra.length) tx.add(...extra);
  tx.sign(sponsor);
  return tx.serialize().toString('base64');
};

test('a prepared bootstrap is simulated unsigned and signed, sent once, and reported done only after a finalized reading', async () => {
  const { node, helper } = scripted(), activation = helper(100_000);
  assert.equal((await activation.preflight(owner)).phase, 'uninitialized');
  const ticket = await activation.prepare(owner);
  assert.equal(ticket.priorityFeeLamports, 15_000);
  assert.equal(ticket.simulatedUnits, 48_179);
  assert.equal(ticket.simulatedStartUnix, START);
  assert.equal(ticket.lastValidBlockHeight, 1150);
  const unsigned = Transaction.from(Buffer.from(ticket.transaction, 'base64'));
  assert.equal(unsigned.instructions.length, 3);
  assert.deepEqual(unsigned.instructions[2], bootstrapInstruction(owner));
  assert.ok(unsigned.feePayer.equals(sponsor.publicKey));
  assert.deepEqual(node.simulations.map(s => s.sigVerify), [false]);
  assert.equal(node.sent.length, 0);

  const signed = approve(ticket);
  const pending = await activation.submit({ id: ticket.id, signed });
  assert.deepEqual(node.simulations.map(s => [s.sigVerify, s.minContextSlot]), [[false, SLOT + 5], [true, SLOT + 6]]);
  assert.ok(node.simulations[1].bytes.equals(Buffer.from(signed, 'base64')));
  assert.equal(node.sent.length, 1);
  assert.ok(node.sent[0].equals(Buffer.from(signed, 'base64')));
  assert.deepEqual(pending, { signature: pending.signature, walletAdded: [], status: 'pending', seen: null });

  // While the outcome is open nothing new is prepared and nothing is sent twice.
  await assert.rejects(activation.prepare(owner), /still being confirmed/);
  await assert.rejects(activation.submit({ id: ticket.id, signed }), /no longer open/);
  node.statuses.set(pending.signature, { slot: SLOT + 9, err: null, confirmationStatus: 'confirmed' });
  assert.equal((await activation.receipt(ticket.id)).seen, 'confirmed');
  node.statuses.set(pending.signature, { slot: SLOT + 9, err: null, confirmationStatus: 'finalized' });
  assert.deepEqual(await activation.receipt(ticket.id), { signature: pending.signature, walletAdded: [], status: 'pending', seen: 'finalized', slot: SLOT + 9 });
  assert.equal(node.observedFrom, SLOT + 9);
  node.observed = 'uninitialized';
  assert.equal((await activation.receipt(ticket.id)).status, 'pending');
  assert.equal(node.records.length, 0);
  node.observed = 'initialized';
  const done = await activation.receipt(ticket.id);
  assert.equal(done.status, 'finalized');
  assert.equal(done.slot, SLOT + 9);
  assert.equal(done.farm.startUnix, START);
  assert.equal(node.records.length, 1);
  assert.equal(node.records[0].signature, pending.signature);
  assert.equal(node.records[0].sponsor, owner);
  node.statuses.clear();
  assert.deepEqual(await activation.receipt(ticket.id), done);
  assert.equal(node.records.length, 1);
  await assert.rejects(activation.prepare(owner), /already initialized/);
  assert.equal(node.sent.length, 1);
  await assert.rejects(activation.receipt('0'.repeat(48)), Refused);
});

test('without a priority fee the prepared message is the rehearsed single instruction', async () => {
  const { helper } = scripted(), ticket = await helper(0).prepare(owner);
  assert.equal(ticket.priorityFeeLamports, 0);
  const bytes = Buffer.from(ticket.transaction, 'base64');
  const { payerKey, instructions } = TransactionMessage.decompile(Message.from(bytes.subarray(65)));
  assert.ok(payerKey.equals(sponsor.publicKey));
  assert.deepEqual(instructions, [bootstrapInstruction(owner)]);
  assert.ok(!bytes.subarray(1, 65).some(Boolean));
});

test('a wallet guard is accepted only with a passing simulation of the bytes that will be sent', async () => {
  const { node, helper } = scripted(), activation = helper(100_000);
  const ticket = await activation.prepare(owner);
  const signed = approve(ticket, [guard(ata)]);
  const sent = await activation.submit({ id: ticket.id, signed });
  assert.deepEqual(sent.walletAdded, [LIGHTHOUSE.toBase58()]);
  assert.ok(node.simulations[1].bytes.equals(Buffer.from(signed, 'base64')));
  assert.ok(node.sent[0].equals(Buffer.from(signed, 'base64')));

  const second = scripted(), again = second.helper(100_000), next = await again.prepare(owner);
  second.node.simulateError = { InstructionError: [3, { Custom: 6001 }] };
  await assert.rejects(again.submit({ id: next.id, signed: approve(next, [guard(ata)]) }), error =>
    error instanceof Refused && /network would refuse/.test(error.message) && /invalid program argument/.test(error.message) && !/private/.test(error.message));
  assert.equal(second.node.sent.length, 0);
  // That approval is spent. A new request starts from the checks again.
  await assert.rejects(again.submit({ id: next.id, signed: approve(next) }), /no longer open/);
  second.node.simulateError = null;
  assert.notEqual((await again.prepare(owner)).id, next.id);
});

test('an expired, failed or refused transaction never leaves a second one in flight', async () => {
  { // never included: reported expired only once finality is past its last valid height
    const { node, helper } = scripted(), activation = helper(0), ticket = await activation.prepare(owner);
    const { signature } = await activation.submit({ id: ticket.id, signed: approve(ticket) });
    node.finalHeight = 1150;
    assert.equal((await activation.receipt(ticket.id)).status, 'pending');
    node.finalHeight = 1151;
    assert.deepEqual(await activation.receipt(ticket.id), { signature, walletAdded: [], status: 'expired', slot: node.finalSlot });
    assert.notEqual((await activation.prepare(owner)).id, ticket.id);
  }
  { // included and rejected by the program
    const { node, helper } = scripted(), activation = helper(0), ticket = await activation.prepare(owner);
    const { signature } = await activation.submit({ id: ticket.id, signed: approve(ticket) });
    node.statuses.set(signature, { slot: SLOT + 9, err: { InstructionError: [0, 'InvalidArgument'] }, confirmationStatus: 'finalized' });
    const failed = await activation.receipt(ticket.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /InvalidArgument/);
    assert.equal(node.records.length, 0);
    assert.ok(await activation.prepare(owner));
  }
  { // the node's own preflight refuses: nothing was forwarded
    const { node, helper } = scripted(), activation = helper(0), ticket = await activation.prepare(owner);
    node.sendError = Object.assign(new Error('Simulation failed. \nMessage: Transaction simulation failed: Blockhash not found.'), { code: -32002 });
    await assert.rejects(activation.submit({ id: ticket.id, signed: approve(ticket) }), /preflight check\. Nothing was sent/);
    await assert.rejects(activation.receipt(ticket.id), Refused);
    assert.ok(await activation.prepare(owner));
  }
  { // a lost answer may follow a broadcast: keep the signature and wait
    const { node, helper } = scripted(), activation = helper(0), ticket = await activation.prepare(owner);
    node.sendError = new Error('fetch failed');
    const pending = await activation.submit({ id: ticket.id, signed: approve(ticket) });
    assert.equal(pending.status, 'pending');
    await assert.rejects(activation.prepare(owner), /still being confirmed/);
  }
  { // too close to expiry to send
    const { node, helper } = scripted(), activation = helper(0), ticket = await activation.prepare(owner);
    node.height = 1131;
    await assert.rejects(activation.submit({ id: ticket.id, signed: approve(ticket) }), /took too long/);
    assert.equal(node.sent.length, 0);
    await assert.rejects(activation.submit({ id: ticket.id, signed: approve(ticket) }), /no longer open/);
    node.height = 1130;
    const fresh = await activation.prepare(owner);
    assert.equal((await activation.submit({ id: fresh.id, signed: approve(fresh) })).status, 'pending');
    assert.equal(node.sent.length, 1);
  }
});

test('nothing is prepared on another cluster, without the SOL for the fee, or when the simulation is not the funded state', async () => {
  { const { node, helper } = scripted(); node.genesis = GENESIS.devnet;
    await assert.rejects(helper(0).prepare(owner), /not Solana mainnet/);
    await assert.rejects(helper(0).preflight(owner), /not Solana mainnet/);
    assert.equal(node.checks, undefined); }
  { const { helper } = scripted({ lamports: 6_431_600 + 14_999 });
    await assert.rejects(helper(100_000).prepare(owner), /more SOL/);
    assert.ok(await helper(0).prepare(owner)); }
  { const { node, helper } = scripted(); node.post[2] = tokenAccount(authority, BUDGET - 1n);
    await assert.rejects(helper(0).prepare(owner), /reward vault/); }
  { const { node, helper } = scripted(); node.simulateError = 'AccountNotFound';
    await assert.rejects(helper(0).prepare(owner), /network would refuse/);
    assert.equal(node.sent.length, 0); }
  assert.throws(() => scripted().helper(5_000_001), Refused);
  assert.throws(() => scripted().helper(-1), Refused);
  assert.throws(() => scripted().helper(0.5), Refused);
  await assert.rejects(scripted().helper(0).prepare(FARM_BUILD.mint), /owner/);
});

// ---- the observed executable, when the isolated Farm job has put it here ----

if (existsSync('farm-observed.so') && existsSync('farm-observation.json') && !svmMissing()) {
  for (const fee of [100_000, 0]) {
    test(`the helper bootstraps the observed program in an isolated bank (priority fee ${fee})`, async () => {
      const elf = readFileSync('farm-observed.so');
      assert.equal(elf.length, FARM_BUILD.bytes);
      assert.equal(createHash('sha256').update(elf).digest('hex'), FARM_BUILD.sha256);
      const lite = createRequire(join(SVM_DIR, 'package.json'))('litesvm');
      const bank = startBank({ slot: 480_000_000, now: START });
      bank.svm.addProgramFromFile(program.toBase58(), 'farm-observed.so');
      const payer = Keypair.generate(), who = payer.publicKey.toBase58(), { ata: source } = positionKeys(who);
      bank.fund(payer.publicKey, 10);
      const seed = (address, data) => bank.svm.setAccount({ address: address.toBase58(), programAddress: TOKEN_LEGACY, data,
        lamports: 10_000_000n, executable: false, space: BigInt(data.length) });
      const asset = Buffer.alloc(82);
      asset.writeBigUInt64LE(3n * BUDGET, 36);
      asset[44] = 6;
      asset[45] = 1;
      seed(mint, asset);
      const holding = Buffer.alloc(165);
      mint.toBuffer().copy(holding);
      payer.publicKey.toBuffer().copy(holding, 32);
      holding.writeBigUInt64LE(2n * BUDGET + 7n, 64);
      holding[108] = 1;
      seed(source, holding);
      const account = key => { const a = bank.acct(key.toBase58()); return a && { ...a, owner: new PublicKey(a.owner), data: Buffer.from(a.data[0], 'base64') }; };

      // Synthetic loader records around the observed payload, as the rehearsal supplies them.
      const keys = farmAddresses(), pointer = Buffer.alloc(36), image = Buffer.alloc(45 + elf.length);
      pointer.writeUInt32LE(2);
      keys[1].toBuffer().copy(pointer, 4);
      image.writeUInt32LE(3);
      image.writeBigUInt64LE(BigInt(FARM_BUILD.slot), 4);
      image[12] = 1;
      new PublicKey(FARM_BUILD.authority).toBuffer().copy(image, 13);
      elf.copy(image, 45);
      const loader = (buf, executable) => ({ owner: LOADER_UPGRADEABLE, lamports: 1_000_000_000, executable, data: [buf.toString('base64'), 'base64'], rentEpoch: 0, space: buf.length });
      const localRead = async (_url, options) => {
        const request = JSON.parse(options.body), { method, id } = request;
        if (method === 'getFeeForMessage') return Response.json({ jsonrpc: '2.0', id, result: { context: { slot: bank.slot() }, value: 5000 } });
        assert.ok(['getGenesisHash', 'getMultipleAccounts', 'getMinimumBalanceForRentExemption', 'getLatestBlockhash'].includes(method));
        const reply = bank.rpc(request);
        if (method === 'getMultipleAccounts') { reply.result.value[0] = loader(pointer, true); reply.result.value[1] = loader(image, false); }
        return Response.json(reply);
      };
      const reader = {
        getGenesisHash: () => bank.connection.getGenesisHash(),
        async getMultipleAccountsInfoAndContext(addresses, options) {
          const result = await bank.connection.getMultipleAccountsInfoAndContext(addresses, options);
          result.value[0] = { ...loader(pointer, true), owner: new PublicKey(LOADER_UPGRADEABLE), data: pointer };
          result.value[1] = { ...loader(image, false), owner: new PublicKey(LOADER_UPGRADEABLE), data: image };
          return result;
        },
      };
      // The bank's generic preview rewrites the blockhash. Run the exact bytes natively and return the accounts asked for.
      const conn = bank.connection, runs = [];
      conn.simulateTransaction = async (tx, options) => {
        assert.equal(tx.version, 'legacy');
        assert.equal(options.replaceRecentBlockhash, false);
        assert.equal(tx.message.recentBlockhash, bank.svm.latestBlockhash());
        bank.svm.withSigverify(options.sigVerify);
        let result;
        try { result = bank.svm.inner.simulateLegacyTransaction(tx.serialize()); }
        finally { bank.svm.withSigverify(true); }
        runs.push(options.sigVerify);
        if (result instanceof lite.FailedTransactionMetadata) return { context: { slot: bank.slot() }, value: { err: result.toString(), logs: [], accounts: null } };
        const info = new lite.SimulatedTransactionInfo(result), post = new Map(info.postAccounts().map(a => [a.address, a]));
        return { context: { slot: bank.slot() }, value: { err: null, logs: info.meta().logs(), unitsConsumed: Number(info.meta().computeUnitsConsumed()),
          accounts: options.accounts.addresses.map(address => { const p = post.get(address); if (!p) return bank.acct(address);
            return { owner: p.programAddress, lamports: Number(p.lamports), executable: Boolean(p.executable), rentEpoch: 0, data: [Buffer.from(p.data).toString('base64'), 'base64'] }; }) } };
      };
      const records = [];
      const activation = createActivation({ conn, priorityFee: fee, check: sponsorAddress => checkActivation(sponsorAddress, localRead),
        observe: (_conn, minSlot) => observeFarm(reader, minSlot), record: async r => { records.push(r); } });

      for (const key of [farm, authority, principal, rewards]) assert.equal(account(key), null);
      const quote = await activation.preflight(who);
      assert.equal(quote.phase, 'uninitialized');
      assert.equal(quote.remainingRaw, String(BUDGET + 7n));
      bank.ahead(0);
      const ticket = await activation.prepare(who);
      assert.ok(ticket.simulatedUnits > 0 && ticket.simulatedUnits < 150_000);
      assert.equal(ticket.simulatedStartUnix, bank.time());
      // Preparing and simulating changed nothing.
      for (const key of [farm, authority, principal, rewards]) assert.equal(account(key), null);
      assert.equal(account(source).data.readBigUInt64LE(64), 2n * BUDGET + 7n);

      // An unsigned or foreign approval is refused and spends nothing.
      const stranger = Keypair.generate();
      const forged = Transaction.from(Buffer.from(ticket.transaction, 'base64'));
      forged.signatures[0].signature = Buffer.from(stranger.secretKey.subarray(0, 64));
      await assert.rejects(activation.submit({ id: ticket.id, signed: forged.serialize({ verifySignatures: false }).toString('base64') }), Refused);

      const lamportsBefore = account(payer.publicKey).lamports;
      const tx = Transaction.from(Buffer.from(ticket.transaction, 'base64'));
      tx.sign(payer);
      const done = await activation.submit({ id: ticket.id, signed: tx.serialize().toString('base64') });
      assert.deepEqual(runs, [false, true]);
      assert.equal(done.status, 'finalized');
      assert.equal(done.signature, bs58.encode(tx.signature));
      assert.equal(done.farm.phase, 'initialized');
      assert.equal(done.farm.startUnix, ticket.simulatedStartUnix);
      assert.deepEqual(done.farm.totals, { principalRaw: '0', freeRaw: BUDGET.toString(), reservedRaw: '0', paidRaw: '0', recoveredRaw: '0' });
      assert.equal(records.length, 1);

      // The real post-state is the one the simulation showed.
      const expected = Buffer.alloc(80);
      expected.write('THUSFRM3');
      expected.writeBigUInt64LE(BUDGET, 32);
      expected.writeBigUInt64LE(BigInt(ticket.simulatedStartUnix), 72);
      assert.deepEqual(account(farm).data, expected);
      assert.equal(account(rewards).data.readBigUInt64LE(64), BUDGET);
      assert.equal(account(principal).data.readBigUInt64LE(64), 0n);
      assert.equal(account(source).data.readBigUInt64LE(64), BUDGET + 7n);
      // Rent for the three new accounts and the signature fee, plus at most the stated priority fee.
      const spent = lamportsBefore - account(payer.publicKey).lamports;
      assert.ok(spent >= quote.rentDueLamports + quote.feeLamports && spent <= quote.rentDueLamports + quote.feeLamports + ticket.priorityFeeLamports);
      const receipt = bank.history.get(done.signature);
      assert.equal(receipt.top.filter(ix => ix.programId === FARM_BUILD.program).length, 1);
      assert.equal(receipt.top.length, fee ? 3 : 1);

      // Done is final here, and a new helper for the same sponsor is turned away by the finalized checks.
      await assert.rejects(activation.prepare(who), /already initialized/);
      const later = createActivation({ conn, priorityFee: fee, check: sponsorAddress => checkActivation(sponsorAddress, localRead), observe: (_conn, minSlot) => observeFarm(reader, minSlot) });
      await assert.rejects(later.prepare(who), /already started/);
      assert.equal(account(source).data.readBigUInt64LE(64), BUDGET + 7n);
    });
  }
}

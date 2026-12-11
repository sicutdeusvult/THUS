import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PublicKey, Transaction } from '@solana/web3.js';
import { TEST_OWNER, unsignedFarmAction } from './fixtures/farm-actions.mjs';

// Fixed independent address vectors for Farm V2 f5aaa4d. Each tuple lists
// address, signer, writable in runtime-entry.rs order, before message sorting.
const actor = [TEST_OWNER, true, true];
const farm = '5PRKVTQqZenzFNpwyTtTUzeCC3jv3RoM8ETuRgqkf9s8';
const wallet = ['FQKyan8GsSWSwQQydyXsFr6JFVhvTWUx2E17KQG38UUc', false, true];
const create = [actor, [farm, false, false], wallet, ['11111111111111111111111111111111', false, false]];
const ordinary = [
  actor, [farm, false, true],
  ['FLWATGEg7upYH1YjJ4yjU2PgvbzfXGqHme3ik39qhdgo', false, false],
  ['5moAEe9WVezdNXGVAq5cQg4V8sdoSyBvC6MXpeY4EAZk', false, false],
  ['DE3edt6vTmxUtmvnPCjn5VL4ZZBVcxjLcJw9fnhFbd8R', false, true],
  ['DPrR7EmDCfi6ntqUf8SQWijVcPziYjmaBiMnHtwW6fg6', false, true],
  ['Ee8ZP7NxV18BSW7F7rtwFJi6XZox694NQSFma7NQUhSe', false, true],
  ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', false, false], wallet,
];
const id = 0x0102030405060708n;
test('offline Farm actor uses the public hash directly and requires no keypair', () => {
  const digest = createHash('sha256').update('THUS farm-v2 offline address fixture 23').digest();
  assert.ok(PublicKey.isOnCurve(digest));
  assert.equal(new PublicKey(digest).toBase58(), TEST_OWNER);
});

test('unsigned Farm fixtures preserve exact metas, tags, little-endian nonce and deposit amount', () => {
  for (const [action, nonce, amount, hex] of [
    ['create', 0n, 0n, '05'],
    ['deposit', 0n, 300_000_000_000n, '01000000000000000000b864d945000000'],
    ['deposit', id, 300_000_000_001n, '01080706050403020101b864d945000000'],
    ['deposit', id, 500_000_000_000n, '0108070605040302010088526a74000000'],
    ['claim', id, 0n, '020807060504030201'],
    ['request', id, 0n, '030807060504030201'],
    ['exit', id, 0n, '040807060504030201'],
  ]) {
    const encoded = unsignedFarmAction(action, nonce, amount);
    const tx = Transaction.from(Buffer.from(encoded, 'base64'));
    assert.equal(tx.recentBlockhash, '11111111111111111111111111111111');
    assert.equal(tx.feePayer.toBase58(), TEST_OWNER);
    assert.equal(tx.signatures.length, 1);
    assert.equal(tx.signatures[0].publicKey.toBase58(), TEST_OWNER);
    assert.equal(tx.signatures[0].signature, null);
    assert.equal(tx.instructions.length, 1);
    const [ix] = tx.instructions;
    assert.equal(ix.programId.toBase58(), 'F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi');
    assert.deepEqual(ix.keys.map(k => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
      action === 'create' ? create : ordinary, action);
    assert.equal(Buffer.from(ix.data).toString('hex'), hex, action);
    assert.equal(tx.serialize({ requireAllSignatures: false }).toString('base64'), encoded);
  }
});

test('offline Farm fixtures reject unsupported instructions, untyped, unused or out-of-range inputs', () => {
  for (const action of ['bootstrap', 'close', 'recover', 'upgrade', 'toString', '__proto__', 1, ['claim']]) {
    assert.throws(() => unsignedFarmAction(action, 0n, 0n), /Unknown Farm action/);
  }
  for (const nonce of [-1n, 1n << 64n, 0, '0', null]) {
    assert.throws(() => unsignedFarmAction('claim', nonce, 0n), /nonce|bigint/);
  }
  assert.throws(() => unsignedFarmAction('create', 1n, 0n), /nonce/);
  for (const action of ['create', 'claim', 'request', 'exit']) {
    assert.throws(() => unsignedFarmAction(action, 0n, 1n), /amount/);
  }
  for (const amount of [299_999_999_999n, 500_000_000_001n, -1n, 300_000_000_000, '300000000000', undefined]) {
    assert.throws(() => unsignedFarmAction('deposit', 0n, amount), /amount|bigint/);
  }
});

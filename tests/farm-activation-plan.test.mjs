import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { TEST_OWNER } from './fixtures/farm-actions.mjs';
import { FARM_BUILD, farmAddresses } from '../server/chain/farm-status.mjs';
import { TOKEN_LEGACY, TOKEN_2022 } from '../server/chain/guard.mjs';
import { bootstrapInstruction, checkFunding } from '../scripts/farm-activation-plan.mjs';

const slot = FARM_BUILD.slot + 10, budget = 60_000_000_000_000n;
const rents = { 0: 100, 80: 200, 82: 210, 165: 300 }, fee = 50;
const system = SystemProgram.programId;
const account = (owner, size, lamports) =>
  ({ owner: new PublicKey(owner), data: Buffer.alloc(size), lamports, executable: false });
function sample() {
  const clock = account('Sysvar1111111111111111111111111111111111111', 40, 500);
  clock.data.writeBigUInt64LE(BigInt(slot));
  clock.data.writeBigInt64LE(1_800_000_000n, 32);
  const mint = account(TOKEN_LEGACY, 82, rents[82]);
  mint.data.writeBigUInt64LE(budget + 1n, 36);
  mint.data[44] = 6;
  mint.data[45] = 1;
  const source = account(TOKEN_LEGACY, 165, rents[165]);
  new PublicKey(FARM_BUILD.mint).toBuffer().copy(source.data);
  new PublicKey(TEST_OWNER).toBuffer().copy(source.data, 32);
  source.data.writeBigUInt64LE(budget, 64);
  source.data[108] = 1;
  // Deployment and genesis are verified separately by the caller.
  return [null, null, mint, null, null, null, null, clock, account(system, 0, 950), source];
}
const plan = a => checkFunding(a, slot, TEST_OWNER, rents, fee);

test('bootstrap ABI fixes one byte, all nine public addresses and exact privileges', () => {
  const ix = bootstrapInstruction(TEST_OWNER);
  assert.equal(ix.programId.toBase58(), 'F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi');
  assert.equal(ix.data.toString('hex'), '00');
  assert.deepEqual(ix.keys.map(k => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [
    [TEST_OWNER, true, true],
    ['5PRKVTQqZenzFNpwyTtTUzeCC3jv3RoM8ETuRgqkf9s8', false, true],
    ['FLWATGEg7upYH1YjJ4yjU2PgvbzfXGqHme3ik39qhdgo', false, false],
    ['5moAEe9WVezdNXGVAq5cQg4V8sdoSyBvC6MXpeY4EAZk', false, false],
    ['DE3edt6vTmxUtmvnPCjn5VL4ZZBVcxjLcJw9fnhFbd8R', false, true],
    ['DPrR7EmDCfi6ntqUf8SQWijVcPziYjmaBiMnHtwW6fg6', false, true],
    ['Ee8ZP7NxV18BSW7F7rtwFJi6XZox694NQSFma7NQUhSe', false, true],
    ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', false, false],
    ['11111111111111111111111111111111', false, false],
  ]);
  for (const owner of [undefined, system.toBase58(), farmAddresses()[3].toBase58()]) {
    assert.throws(() => bootstrapInstruction(owner), /owner/);
    assert.throws(() => checkFunding(sample(), slot, owner, rents, fee), /owner/);
  }
});

test('exact reserve and SOL boundaries include rent retained by the sponsor', () => {
  const a = sample();
  assert.deepEqual(plan(a), {
    balanceRaw: '60000000000000', requiredRaw: '60000000000000', remainingRaw: '0',
    balanceLamports: 950, rentDueLamports: 800, feeLamports: 50, minimumLamports: 950,
  });
  a[8].lamports--;
  assert.throws(() => plan(a), /SOL budget/);
  a[8].lamports++;
  for (const n of [budget - 1n, budget + 2n]) {
    a[9].data.writeBigUInt64LE(n, 64);
    assert.throws(() => plan(a), /reserve/);
  }
  a[9].data.writeBigUInt64LE(budget + 1n, 64);
  assert.equal(plan(a).remainingRaw, '1');
});

test('prefunded system accounts reduce only their own shortfall', () => {
  const a = sample();
  a[3] = account(system, 0, 50);
  a[4] = account(system, 0, 700);
  a[5] = account(system, 0, 400);
  a[8].lamports = 600;
  assert.equal(plan(a).rentDueLamports, 450);
  assert.equal(plan(a).minimumLamports, 600);
  a[8].lamports--;
  assert.throws(() => plan(a), /SOL budget/);
});

test('rejects partial, initialized and closed campaigns and invalid snapshots', () => {
  for (const i of [3, 4, 5, 6]) {
    const a = sample();
    a[i] = account(system, 1, 500);
    assert.throws(() => plan(a));
  }
  for (const closed of [false, true]) {
    const a = sample();
    a[3] = account(FARM_BUILD.program, 80, 500);
    a[3].data.write(closed ? 'THUSCLS3' : 'THUSFRM3');
    a[3].data.writeBigUInt64LE(closed ? 31_536_000n : 0n, 8);
    a[3].data.writeBigUInt64LE(budget, 32);
    a[3].data.writeBigUInt64LE(1_760_000_000n, 72);
    a[2].data.writeBigUInt64LE(2n * budget, 36);
    for (const i of [5, 6]) {
      a[i] = { ...a[9], data: Buffer.from(a[9].data) };
      farmAddresses()[4].toBuffer().copy(a[i].data, 32);
      a[i].data.writeBigUInt64LE(i === 6 && !closed ? budget : 0n, 64);
    }
    assert.throws(() => plan(a), /already initialized/);
  }
  assert.throws(() => plan(sample().slice(0, 9)), /snapshot/);
  assert.throws(() => checkFunding(sample(), slot + 1, TEST_OWNER, rents, fee), /Clock/);
  assert.throws(() => checkFunding(sample(), FARM_BUILD.slot - 1, TEST_OWNER, rents, fee), /snapshot/);
});

test('rejects unsafe mint, source, signer, rent and fee assumptions', () => {
  for (const [index, offset] of [[2, 0], [2, 46], [2, 44], [9, 0], [9, 32], [9, 72],
    [9, 108], [9, 109], [9, 121], [9, 129]]) {
    const a = sample();
    a[index].data[offset]++;
    assert.throws(() => plan(a), /controls/);
  }
  for (const i of [2, 8, 9]) {
    for (const field of [{ executable: true }, { owner: new PublicKey(TOKEN_2022) },
      { data: Buffer.alloc(166) }, { lamports: sample()[i].lamports - 1 }]) {
      const a = sample();
      Object.assign(a[i], field);
      assert.throws(() => plan(a));
    }
  }
  for (const bad of [null, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => checkFunding(sample(), slot, TEST_OWNER, rents, bad), /rent or fee/);
    assert.throws(() => checkFunding(sample(), slot, TEST_OWNER, { ...rents, 80: bad }, fee), /rent or fee/);
  }
  const a = sample();
  a[8].lamports = Number.MAX_SAFE_INTEGER;
  assert.throws(() => checkFunding(a, slot, TEST_OWNER, rents, Number.MAX_SAFE_INTEGER), /SOL budget/);
});

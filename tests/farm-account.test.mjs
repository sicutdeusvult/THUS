import test from 'node:test';
import assert from 'node:assert/strict';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { TEST_OWNER as owner } from './fixtures/farm-actions.mjs';
import { FARM_BUILD, farmAddresses } from '../server/chain/farm-status.mjs';
import { decodePosition, observePosition, positionKeys } from '../server/chain/farm-position.mjs';
import { GENESIS } from '../server/chain/rpc.mjs';
import { TOKEN_LEGACY } from '../server/chain/guard.mjs';
import { TERM } from '../src/lib/farm-position.mjs';

const slot = FARM_BUILD.slot + 15, start = 1_800_000_000n;
const nonce = 9_007_199_254_740_993n, amount = 300_000_000_001n;
const budget = 60_000_000_000_000n, maximum = 109_500_000_000n, paid = 300_000_000n;
const keys = farmAddresses(), actor = new PublicKey(owner);
const account = (program, size) => ({ owner: new PublicKey(program), executable: false,
  lamports: 10_000_000, data: Buffer.alloc(size) });
const system = () => account(SystemProgram.programId, 0);
function sample() {
  const mint = account(TOKEN_LEGACY, 82);
  mint.data.writeBigUInt64LE(10n * budget, 36);
  mint.data[44] = 6;
  mint.data[45] = 1;
  const token = (authority, balance) => {
    const a = account(TOKEN_LEGACY, 165);
    keys[2].toBuffer().copy(a.data);
    authority.toBuffer().copy(a.data, 32);
    a.data.writeBigUInt64LE(balance, 64);
    a.data[108] = 1;
    return a;
  };
  const clock = account('Sysvar1111111111111111111111111111111111111', 40);
  clock.data.writeBigUInt64LE(BigInt(slot));
  clock.data.writeBigInt64LE(start + 90_000n, 32);
  const farm = account(keys[0], 80), wallet = account(keys[0], 90);
  farm.data.write('THUSFRM3');
  [86_400n, nonce + 1n, amount, budget - maximum, maximum - paid, paid, amount * 86_400n, 0n, start]
    .forEach((v, i) => farm.data.writeBigUInt64LE(v, 8 + 8*i));
  wallet.data.write('THUSWLT2');
  actor.toBuffer().copy(wallet.data, 8);
  wallet.data[40] = 1;
  [nonce, amount, 0n, maximum, paid].forEach((v, i) => wallet.data.writeBigUInt64LE(v, 41 + 8*i));
  wallet.data[81] = 1;
  wallet.data.writeBigUInt64LE(86_400n, 82);
  return [null, null, mint, farm, null, token(keys[4], amount), token(keys[4], budget - paid),
    clock, system(), token(actor, 777n), wallet];
}
const read = a => decodePosition(a, slot, owner);

test('Farm account addresses match fixed V2 vectors and require a canonical owner', () => {
  const k = positionKeys(owner);
  assert.ok(k.actor.equals(actor));
  assert.equal(k.ata.toBase58(), 'Ee8ZP7NxV18BSW7F7rtwFJi6XZox694NQSFma7NQUhSe');
  assert.equal(k.wallet.toBase58(), 'FQKyan8GsSWSwQQydyXsFr6JFVhvTWUx2E17KQG38UUc');
  for (const key of [null, actor, '', ' ' + owner, owner + ' ', k.wallet.toBase58(),
    SystemProgram.programId.toBase58(), TOKEN_LEGACY, FARM_BUILD.program, FARM_BUILD.mint]) {
    assert.throws(() => positionKeys(key));
  }
});

test('Wallet observation preserves large nonces, last ledger time and current Clock after term', () => {
  const a = sample(), state = JSON.parse(JSON.stringify(read(a)));
  assert.deepEqual(state, {
    owner, slot, now: 90_000, phase: 'initialized', hasAta: true, balanceRaw: '777',
    created: true, nextNonce: String(nonce + 1n),
    totals: { principalRaw: String(amount), freeRaw: String(budget - maximum), reservedRaw: String(maximum - paid),
      paidRaw: String(paid), recoveredRaw: '0' },
    position: { nonce: String(nonce), principalRaw: String(amount), opened: 0, claimedRaw: String(paid), requested: 86_400 },
  });
  a[7].data.writeBigInt64LE(start + BigInt(TERM) + 1n, 32);
  a[10].data.writeBigUInt64LE(0n, 82);
  assert.equal(read(a).now, TERM + 1);
  assert.equal(read(a).position.requested, 0);
  a[10].data[81] = 0;
  assert.equal(read(a).position.requested, null);
});

test('Missing ATA leaves principal visible. Vacant, newly allocated and redeemed Farm accounts differ', () => {
  for (const missing of [null, system()]) {
    const a = sample();
    a[9] = missing;
    assert.equal(read(a).hasAta, false);
    assert.equal(read(a).balanceRaw, '0');
    assert.equal(read(a).position.principalRaw, String(amount));
    a[10] = missing;
    assert.equal(read(a).created, false);
    assert.equal(read(a).position, null);
    a[10] = account(keys[0], 90);
    assert.equal(read(a).created, true);
    assert.equal(read(a).position, null);
  }
  const a = sample();
  a[10].data[40] = 0;
  assert.throws(() => read(a), /tombstone/);
  a[10].data.fill(0, 49);
  assert.equal(read(a).created, true);
  assert.equal(read(a).position, null);
  a[10].data.writeBigUInt64LE(nonce + 1n, 41);
  assert.throws(() => read(a), /identity/);
});

test('Farm wallet and token metadata, liabilities and optional time tags fail closed', () => {
  for (const mutate of [
    a => a[8] = null, a => a[8].lamports = 0, a => a[8].executable = true,
    a => a[8].owner = keys[0], a => a[8].data = Buffer.alloc(80),
    a => a[9].owner = keys[0], a => a[9].data[0] ^= 1, a => a[9].data[32] ^= 1,
    a => a[9].data = Buffer.alloc(166), a => a[9].data[108] = 2,
    ...[72, 109, 121, 129].map(offset => a => a[9].data[offset] = 1),
    a => a[9].data.writeBigUInt64LE(10n * budget, 64),
    a => a[10].owner = keys[2], a => a[10].data = Buffer.alloc(89), a => a[10].data[0] ^= 1,
    a => a[10].data[8] ^= 1, a => a[10].data[40] = 2, a => a[10].data[81] = 2,
    a => a[10].data[81] = 0, a => a[10].data.writeBigUInt64LE(86_401n, 82),
    a => a[10].data.writeBigUInt64LE(nonce + 1n, 41), a => a[10].data.writeBigUInt64LE(amount + 1n, 49),
    a => a[10].data.writeBigUInt64LE(299_999_999_999n, 49), a => a[10].data.writeBigUInt64LE(86_401n, 57),
    a => a[10].data[65] ^= 1, a => a[10].data[73]++, a => a[10].data.writeBigUInt64LE(paid - 1n, 73),
    a => a[5].data.writeBigUInt64LE(amount - 1n, 64), a => a[6].data.writeBigUInt64LE(budget - paid - 1n, 64),
    a => a[7].data.writeBigInt64LE(start + 86_399n, 32),
  ]) {
    const a = sample();
    mutate(a);
    assert.throws(() => read(a), String(mutate));
  }
});

test('An uninitialized campaign cannot supply a position, terminal states cannot carry principal', () => {
  const a = sample();
  a[3] = a[5] = a[6] = null;
  assert.throws(() => read(a), /uninitialized/);
  const b = sample();
  b[3].data.write('THUSCLS3');
  b[3].data.writeBigUInt64LE(BigInt(TERM), 8);
  b[7].data.writeBigInt64LE(start + BigInt(TERM), 32);
  assert.throws(() => read(b), /terminal/);
  b[3].data.writeBigUInt64LE(0n, 24);
  b[3].data.writeBigUInt64LE(budget - paid, 32);
  b[3].data.writeBigUInt64LE(0n, 40);
  assert.throws(() => read(b), /bounds/);
  b[10] = null;
  assert.equal(read(b).phase, 'closed');
});

test('Position RPC requires one finalized batch, the right cluster, minimum slot and verified deployment', async () => {
  await assert.rejects(observePosition({ getGenesisHash: async () => GENESIS.devnet }, owner), /genesis/);
  await assert.rejects(observePosition({}, owner, NaN), /minimum slot/);
  const { ata, wallet } = positionKeys(owner);
  for (const [context, accounts, error] of [
    [slot - 1, sample(), /batch/], [slot, sample().slice(0, 10), /batch/], [slot, sample(), /program pointer/],
  ]) {
    const rpc = { getGenesisHash: async () => GENESIS.mainnet,
      async getMultipleAccountsInfoAndContext(ids, options) {
        assert.deepEqual(ids, [...keys, actor, ata, wallet]);
        assert.deepEqual(options, { commitment: 'finalized', minContextSlot: slot });
        return { context: { slot: context }, value: accounts };
      } };
    await assert.rejects(observePosition(rpc, owner, slot), error);
  }
});

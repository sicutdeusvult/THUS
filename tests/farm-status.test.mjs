import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { LOADER_UPGRADEABLE } from '../server/chain/builds.mjs';
import { TOKEN_LEGACY } from '../server/chain/guard.mjs';
import { FARM_BUILD as build, farmAddresses, checkFarmDeployment, checkCampaign, checkCampaignSnapshot, observeFarm, farmReader } from '../server/chain/farm-status.mjs';

const slot = build.slot + 10;
const keys = farmAddresses();
const budget = 60_000_000_000_000n;
const account = (owner, size, executable = false) =>
  ({ owner: new PublicKey(owner), data: Buffer.alloc(size), lamports: 10_000_000, executable });
function sample(phase = 'uninitialized') {
  const program = account(LOADER_UPGRADEABLE, 36, true);
  program.data.writeUInt32LE(2);
  keys[1].toBuffer().copy(program.data, 4);
  const pd = account(LOADER_UPGRADEABLE, 45 + build.bytes);
  pd.data.writeUInt32LE(3);
  pd.data.writeBigUInt64LE(BigInt(build.slot), 4);
  pd.data[12] = 1;
  new PublicKey(build.authority).toBuffer().copy(pd.data, 13);
  const clock = account('Sysvar1111111111111111111111111111111111111', 40);
  clock.data.writeBigUInt64LE(BigInt(slot));
  clock.data.writeBigInt64LE(1_800_000_000n, 32);
  const mint = account(TOKEN_LEGACY, 82);
  mint.data[44] = 6;
  mint.data[45] = 1;
  mint.data.writeBigUInt64LE(10n * budget, 36);
  if (phase === 'uninitialized') return [program, pd, mint, null, null, null, null, clock];
  const vault = amount => {
    const v = account(TOKEN_LEGACY, 165);
    keys[2].toBuffer().copy(v.data);
    keys[4].toBuffer().copy(v.data, 32);
    v.data.writeBigUInt64LE(amount, 64);
    v.data[108] = 1;
    return v;
  };
  const farm = account(build.program, 80), closed = phase === 'closed';
  farm.data.write(closed ? 'THUSCLS3' : 'THUSFRM3');
  farm.data.writeBigUInt64LE(closed ? 31_536_000n : 0n, 8);
  farm.data.writeBigUInt64LE(budget, 32);
  farm.data.writeBigUInt64LE(1_760_000_000n, 72);
  return [program, pd, mint, farm, null, vault(0n), vault(closed ? 0n : budget), clock];
}

test('canonical addresses are distinct and ProgramData matches the pinned deployment', () => {
  assert.equal(new Set(keys.map(k => k.toBase58())).size, 8);
  assert.equal(keys[1].toBase58(), build.programData);
});

test('size and header alone cannot satisfy the whole-payload SHA-256 check', () => {
  for (const [mutate, error] of [
    [() => {}, /raw ELF hash/],
    [a => a[0].data[5] ^= 1, /pointer/],
    [a => a[0].executable = false, /pointer/],
    [a => a[1].data[4] ^= 1, /slot/],
    [a => a[1].data[13] ^= 1, /authority/],
    [a => a[1].data[12] = 0, /authority/],
    [a => a[1].data = Buffer.concat([a[1].data, Buffer.of(0)]), /layout/],
  ]) {
    const a = sample();
    mutate(a);
    assert.throws(() => checkFarmDeployment(a[0], a[1]), error);
  }
});

test('missing and system-prefunded accounts both mean uninitialized, partial creation is rejected', () => {
  const a = sample();
  for (const i of [3, 4, 5, 6]) {
    assert.deepEqual(checkCampaign(a, slot), { phase: 'uninitialized', startUnix: null });
    assert.deepEqual(checkCampaignSnapshot(a, slot), {
      phase: 'uninitialized', startUnix: null, clockUnix: 1_800_000_000, totals: null,
    });
    a[i] = account(SystemProgram.programId, 0);
  }
  a[5] = sample('initialized')[5];
  assert.throws(() => checkCampaign(a, slot), /partial/);
});

test('initialized and closed state stay distinct, uncredited surplus never starts a campaign', () => {
  for (const phase of ['initialized', 'closed']) {
    const a = sample(phase);
    a[5].data.writeBigUInt64LE(7n, 64);
    assert.deepEqual(checkCampaign(a, slot), { phase, startUnix: 1_760_000_000 });
  }
  const a = sample('closed');
  a[3].data.writeBigUInt64LE(0n, 8);
  assert.throws(() => checkCampaign(a, slot), /terminal/);
});

test('finalized totals separate principal, commitments and payouts and exclude both vault surpluses', () => {
  // One position opened at activation, claimed after one day. Its last raw unit
  // earns less than one raw unit over a year and rounds down in the program.
  const a = sample('initialized'), b = a[3].data;
  const principal = 300_000_000_001n, paid = 300_000_000n, maximum = 109_500_000_000n;
  b.writeBigUInt64LE(86_400n, 8);
  b.writeBigUInt64LE(1n, 16);
  b.writeBigUInt64LE(principal, 24);
  b.writeBigUInt64LE(budget - maximum, 32);
  b.writeBigUInt64LE(maximum - paid, 40);
  b.writeBigUInt64LE(paid, 48);
  b.writeBigUInt64LE(principal * 86_400n, 56);
  a[5].data.writeBigUInt64LE(principal + 7n, 64);
  a[6].data.writeBigUInt64LE(budget - paid + 11n, 64);
  a[7].data.writeBigInt64LE(1_760_086_401n, 32);
  const snapshot = checkCampaignSnapshot(a, slot);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), {
    phase: 'initialized', startUnix: 1_760_000_000, clockUnix: 1_760_086_401,
    totals: { principalRaw: '300000000001', freeRaw: '59890500000000',
      reservedRaw: '109200000000', paidRaw: '300000000', recoveredRaw: '0' },
  });
  a[5].data.writeBigUInt64LE(principal - 1n, 64);
  assert.throws(() => checkCampaignSnapshot(a, slot), /vault coverage/);
  a[5].data.writeBigUInt64LE(principal, 64);
  a[6].data.writeBigUInt64LE(budget - paid - 1n, 64);
  assert.throws(() => checkCampaignSnapshot(a, slot), /vault coverage/);
});

test('elapsed campaign time alone cannot move rewards to recovered totals', () => {
  const a = sample('initialized');
  const expired = checkCampaignSnapshot(a, slot);
  assert.ok(expired.clockUnix >= expired.startUnix + 31_536_000);
  assert.equal(expired.phase, 'initialized');
  assert.deepEqual(expired.totals, {
    principalRaw: '0', freeRaw: budget.toString(), reservedRaw: '0', paidRaw: '0', recoveredRaw: '0',
  });
  const closed = sample('closed');
  closed[6].data.writeBigUInt64LE(11n, 64);
  assert.deepEqual(checkCampaignSnapshot(closed, slot), {
    phase: 'closed', startUnix: expired.startUnix, clockUnix: expired.clockUnix,
    totals: { principalRaw: '0', freeRaw: '0', reservedRaw: '0', paidRaw: '0', recoveredRaw: budget.toString() },
  });
});

test('reject wrong mint controls, clock, ledger, token ownership, vault deficits or delegates', () => {
  for (const mutate of [
    a => a[2].data[44]++, a => a[2].data[0]++, a => a[2].data[46]++,
    a => a[7].data[0] ^= 1, a => a[3].data[7] ^= 1, a => a[3].data[32]++,
    a => a[3].data.writeBigUInt64LE(1_900_000_000n, 72),
    a => a[5].owner = SystemProgram.programId, a => a[5].data[0] ^= 1,
    a => a[6].data[32] ^= 1, a => a[6].data[72]++, a => a[6].data[129]++,
    a => a[6].data.writeBigUInt64LE(budget - 1n, 64), a => a[6].data[108] = 2,
  ]) {
    const a = sample('initialized');
    mutate(a);
    assert.throws(() => checkCampaign(a, slot));
  }
});

test('wrong cluster, regressing context and partial RPC batches fail closed', async () => {
  await assert.rejects(observeFarm({ getGenesisHash: async () => 'other' }), /genesis/);
  for (const [s, value] of [[slot - 50, sample()], [slot, []], [slot, sample()]]) {
    const conn = { getGenesisHash: async () => '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
      async getMultipleAccountsInfoAndContext(request, options) {
        assert.deepEqual(request, keys);
        assert.deepEqual(options, { commitment: 'finalized', minContextSlot: build.slot });
        return { context: { slot: s }, value };
      } };
    await assert.rejects(observeFarm(conn), value.length && s === slot ? /raw ELF hash/ : /finalized batch/);
  }
});

test('concurrent failures never return endpoint errors to callers and are rate limited', async () => {
  let reads = 0, now = 0;
  const read = farmReader({ async getGenesisHash() { reads++; throw new Error('private endpoint'); } }, () => now);
  assert.deepEqual(await Promise.all([read(), read()]), [null, null]);
  assert.equal(await read(), null);
  assert.equal(reads, 1);
  now += 30_001;
  assert.equal(await read(), null);
  assert.equal(reads, 2);
});

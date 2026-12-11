import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TransactionMessage } from '@solana/web3.js';
import { TEST_OWNER as owner } from './fixtures/farm-actions.mjs';
import { GENESIS } from '../server/chain/rpc.mjs';
import { FARM_BUILD, farmAddresses } from '../server/chain/farm-status.mjs';
import { positionKeys } from '../server/chain/farm-position.mjs';
import { bootstrapInstruction } from '../scripts/farm-activation-plan.mjs';
import { checkActivation, quoteBootstrap } from '../scripts/farm-activation-check.mjs';

const { actor, ata } = positionKeys(owner);
const slot = FARM_BUILD.slot + 20;

test('activation rejects paths, arrays, unknown identities and PDAs before any public lookup', async () => {
  let calls = 0;
  for (const input of [undefined, '', './key.json', '[1,2,3]', owner + ' ', [owner], ata.toBase58(), FARM_BUILD.mint]) {
    await assert.rejects(checkActivation(input, () => { calls++; }), /owner/);
  }
  assert.equal(calls, 0);
});

test('activation accepts only the mainnet genesis and one complete finalized deployment and sponsor batch', async () => {
  for (const [genesis, bank, count, expected] of [
    [GENESIS.devnet, slot, 10, /genesis/],
    [GENESIS.mainnet, slot, 9, /finalized account batch/],
    [GENESIS.mainnet, FARM_BUILD.slot - 1, 10, /finalized account batch/],
    [GENESIS.mainnet, slot, 10, /program pointer/],
  ]) {
    const methods = [];
    await assert.rejects(checkActivation(owner, async (url, options) => {
      assert.equal(new URL(url).href, 'https://api.mainnet-beta.solana.com/');
      assert.equal(options.redirect, 'error');
      assert.ok(options.signal instanceof AbortSignal);
      const { method, id, params } = JSON.parse(options.body);
      methods.push(method);
      let result = genesis;
      if (method !== 'getGenesisHash') {
        assert.equal(method, 'getMultipleAccounts');
        assert.deepEqual(params[0], [...farmAddresses(), actor, ata].map(k => k.toBase58()));
        assert.equal(params[1].commitment, 'finalized');
        assert.equal(params[1].minContextSlot, FARM_BUILD.slot);
        result = { context: { slot: bank }, value: Array(count).fill(null) };
      }
      return Response.json({ jsonrpc: '2.0', id, result });
    }), expected);
    assert.deepEqual(methods, genesis === GENESIS.mainnet ? ['getGenesisHash', 'getMultipleAccounts'] : ['getGenesisHash']);
  }
});

test('activation rejects rate limits and RPC errors without exposing remote text', async () => {
  await assert.rejects(checkActivation(owner, async () => new Response('private detail', { status: 429 })),
    /RPC unavailable/);
  await assert.rejects(checkActivation(owner, async (_, init) => Response.json({
    jsonrpc: '2.0', id: JSON.parse(init.body).id, error: { code: 1, message: 'private detail' },
  })), /RPC did not return/);
});

function quotes({ hashSlot = slot + 1, feeSlot = slot + 2, fee = 5000, rent = 100 } = {}) {
  return {
    async getMinimumBalanceForRentExemption(size, commitment) {
      assert.equal(commitment, 'finalized');
      return size + rent;
    },
    async getLatestBlockhashAndContext(options) {
      assert.deepEqual(options, { commitment: 'finalized', minContextSlot: slot });
      return { context: { slot: hashSlot }, value: { blockhash: '11111111111111111111111111111111' } };
    },
    async getFeeForMessage(message, commitment) {
      assert.equal(commitment, 'finalized');
      assert.equal(message.header.numRequiredSignatures, 1);
      const { payerKey, instructions } = TransactionMessage.decompile(message);
      assert.ok(payerKey.equals(actor));
      assert.deepEqual(instructions, [bootstrapInstruction(owner)]);
      return { context: { slot: feeSlot }, value: fee };
    },
  };
}

test('fee quote covers the exact single bootstrap instruction and four rent sizes, with no transaction output', async () => {
  assert.deepEqual(await quoteBootstrap(quotes(), owner, slot), {
    rents: { 0: 100, 80: 180, 82: 182, 165: 265 }, fee: 5000, feeSlot: slot + 2,
  });
});

test('rent and fee quotes fail closed on stale contexts, null, missing or unsafe costs', async () => {
  for (const inputs of [{ hashSlot: slot - 1 }, { feeSlot: slot }, { fee: null }, { fee: 0 },
    { fee: Number.MAX_SAFE_INTEGER + 1 }, { rent: 0 }, { rent: NaN }]) {
    await assert.rejects(quoteBootstrap(quotes(inputs), owner, slot), /Invalid (fee|rent)/);
  }
});

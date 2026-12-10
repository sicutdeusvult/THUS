// Public observation only. No endpoint, key, transaction or query supplied by the caller.
import { Connection } from '@solana/web3.js';
import { writeFile } from 'node:fs/promises';
import { FARM_BUILD, observeFarm } from '../server/chain/farm-status.mjs';

const signature = 'AcKUWHpoqeRJs6sjgeuDjBBCinzRTJC8n9zM4Pisk5pukZBKC93s8keztjkfK8zkMMzuk49f2vvFyBwuFG7ZicN';
const rpc = 'https://api.mainnet-beta.solana.com';
const conn = new Connection(rpc, {
  commitment: 'finalized', disableRetryOnRateLimit: true,
  fetch: async (url, init) => {
    const { method } = JSON.parse(init.body);
    if (new URL(url).href !== new URL(rpc).href ||
        !['getGenesisHash', 'getMultipleAccounts', 'getSignatureStatuses'].includes(method)) {
      throw new Error('Unexpected request');
    }
    return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
  },
});
const { status, elf } = await observeFarm(conn);
console.log('Exact raw payload and Farm account snapshot matched', status);
const { value: [tx] } = await conn.getSignatureStatuses([signature], { searchTransactionHistory: true });
if (!tx || tx.confirmationStatus !== 'finalized' || tx.err !== null || tx.slot !== FARM_BUILD.slot) {
  throw new Error('Deployment signature status or slot did not match');
}
const record = { scope: 'Unsigned public RPC snapshot. No independent consensus or release approval.',
  rpc, signature, signatureSlot: tx.slot, signatureStatus: tx.confirmationStatus, build: FARM_BUILD, status };
await writeFile('farm-observation.json', JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
await writeFile('farm-observed.so', elf, { flag: 'wx' });
console.log('Signature finalized at expected slot', tx.slot);

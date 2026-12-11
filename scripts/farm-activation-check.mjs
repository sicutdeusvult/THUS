// node scripts/farm-activation-check.mjs <PUBLIC_SPONSOR_ADDRESS>
// Read-only snapshot. A legacy message is compiled solely for getFeeForMessage.
// No key files, wallet adapter, signatures, simulation, submission or saved bytes.
import { pathToFileURL } from 'node:url';
import { Connection, TransactionMessage } from '@solana/web3.js';
import { GENESIS } from '../server/chain/rpc.mjs';
import { FARM_BUILD, farmAddresses, checkFarmDeployment, checkCampaignSnapshot } from '../server/chain/farm-status.mjs';
import { positionKeys } from '../server/chain/farm-position.mjs';
import { bootstrapInstruction, checkFunding } from './farm-activation-plan.mjs';

const rpc = 'https://api.mainnet-beta.solana.com';
const commitment = 'finalized';
const reads = new Set(['getGenesisHash', 'getMultipleAccounts', 'getMinimumBalanceForRentExemption',
  'getLatestBlockhash', 'getFeeForMessage']);
class CheckError extends Error {}
const requireCheck = (ok, message) => { if (!ok) throw new CheckError(message); };
const atLeast = (value, floor) => Number.isSafeInteger(value) && value >= floor;

function reader(fetchImpl) {
  return new Connection(rpc, {
    commitment, disableRetryOnRateLimit: true,
    fetch: async (url, init) => {
      const { id, method } = JSON.parse(init.body);
      requireCheck(new URL(url).href === new URL(rpc).href && init.method === 'POST' &&
        reads.has(method), 'Unexpected RPC request.');
      const res = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
      requireCheck(res.ok, 'Mainnet RPC unavailable.');
      const body = await res.clone().json();
      requireCheck(body?.jsonrpc === '2.0' && body.id === id && !body.error && Object.hasOwn(body, 'result'),
        'Mainnet RPC did not return the requested data.');
      return res;
    },
  });
}

// Rent RPC does not supply a context slot. Keep the account observation and the
// separately quoted costs distinct. Recheck before any later funding decision.
export async function quoteBootstrap(conn, owner, slot) {
  const { actor } = positionKeys(owner);
  requireCheck(atLeast(slot, FARM_BUILD.slot), 'Invalid snapshot slot.');
  const sizes = [0, 80, 82, 165];
  const [latest, ...values] = await Promise.all([
    conn.getLatestBlockhashAndContext({ commitment, minContextSlot: slot }),
    ...sizes.map(n => conn.getMinimumBalanceForRentExemption(n, commitment)),
  ]);
  const blockhashSlot = latest?.context?.slot;
  requireCheck(atLeast(blockhashSlot, slot) && values.every(v => atLeast(v, 1)), 'Invalid rent or blockhash quote.');
  const msg = new TransactionMessage({ payerKey: actor, recentBlockhash: latest.value.blockhash,
    instructions: [bootstrapInstruction(owner)] }).compileToLegacyMessage();
  const fee = await conn.getFeeForMessage(msg, commitment);
  const feeSlot = fee?.context?.slot;
  requireCheck(atLeast(feeSlot, blockhashSlot) && atLeast(fee.value, 1), 'Invalid fee quote.');
  return { rents: Object.fromEntries(sizes.map((n, i) => [n, values[i]])), fee: fee.value, feeSlot };
}

export async function checkActivation(owner, fetchImpl = fetch) {
  const { actor, ata } = positionKeys(owner);
  const conn = reader(fetchImpl);
  requireCheck(await conn.getGenesisHash() === GENESIS.mainnet, 'Unexpected genesis.');
  const keys = [...farmAddresses(), actor, ata];
  const { context, value } = await conn.getMultipleAccountsInfoAndContext(keys,
    { commitment, minContextSlot: FARM_BUILD.slot });
  const slot = context?.slot;
  requireCheck(atLeast(slot, FARM_BUILD.slot) && value?.length === keys.length, 'Invalid finalized account batch.');
  checkFarmDeployment(value[0], value[1]);
  const { phase, clockUnix } = checkCampaignSnapshot(value, slot);
  requireCheck(phase === 'uninitialized', 'Farm has already started. Do not initialize it again.');
  const { rents, fee, feeSlot } = await quoteBootstrap(conn, owner, slot);
  requireCheck(await conn.getGenesisHash() === GENESIS.mainnet, 'Genesis changed.');
  let funding;
  try {
    funding = checkFunding(value, slot, owner, rents, fee);
  } catch (error) {
    // Only this local, deterministic validator supplies these reason strings.
    if (error.message.startsWith('Farm activation check failed: ')) throw new CheckError(error.message);
    throw error;
  }
  return { scope: 'Read-only public RPC snapshot. Costs can change. No approval or transfer.',
    slot, clockUnix, phase, program: FARM_BUILD.program, sha256: FARM_BUILD.sha256,
    sponsor: owner, sponsorAta: ata.toBase58(), mint: FARM_BUILD.mint, decimals: 6, feeSlot, rents, ...funding };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    requireCheck(process.argv.length === 3, 'Provide exactly one public sponsor address.');
    const result = await checkActivation(process.argv[2]);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof CheckError ? error.message :
      'Check failed. Verify the public address, mainnet availability and deployed Farm identity. Never enter a secret key.');
    process.exitCode = 1;
  }
}

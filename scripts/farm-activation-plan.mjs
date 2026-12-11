// Offline Farm V2 review. The caller authenticates the deployment and genesis,
// and requests farmAddresses(), actor and canonical ATA in one finalized bank.
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { FARM_BUILD, farmAddresses, checkCampaignSnapshot } from '../server/chain/farm-status.mjs';
import { positionKeys } from '../server/chain/farm-position.mjs';
import { TOKEN_LEGACY } from '../server/chain/guard.mjs';

const budget = 60_000_000_000_000n;
const positive = n => Number.isSafeInteger(n) && n > 0;
const requirePlan = (ok, reason) => { if (!ok) throw new Error('Farm activation check failed: ' + reason); };

export function bootstrapInstruction(owner) {
  const { actor, ata } = positionKeys(owner);
  const [programId, , mint, farm, authority, principal, rewards] = farmAddresses();
  const meta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  return new TransactionInstruction({
    programId, data: Buffer.from([0]),
    keys: [meta(actor, true, true), meta(farm, true), meta(authority), meta(mint),
      meta(principal, true), meta(rewards, true), meta(ata, true),
      meta(new PublicKey(TOKEN_LEGACY)), meta(SystemProgram.programId)],
  });
}

export function checkFunding(accounts, slot, owner, rents, fee) {
  const { actor } = positionKeys(owner);
  requirePlan(Array.isArray(accounts) && accounts.length === 10 && positive(slot) && slot >= FARM_BUILD.slot, 'snapshot');
  requirePlan(checkCampaignSnapshot(accounts, slot).phase === 'uninitialized', 'campaign already initialized');
  requirePlan([0, 80, 82, 165].every(size => positive(rents?.[size])) && positive(fee), 'rent or fee');
  const [, , mint, farm, , principal, rewards, , sponsor, source] = accounts;
  requirePlan(positive(mint.lamports) && mint.lamports >= rents[82], 'mint rent');
  requirePlan(sponsor?.owner?.equals(SystemProgram.programId) && sponsor.executable === false &&
    positive(sponsor.lamports) && Buffer.isBuffer(sponsor.data) && sponsor.data.length === 0, 'sponsor system account');
  requirePlan(source?.owner?.toBase58() === TOKEN_LEGACY && source.executable === false &&
    positive(source.lamports) && source.lamports >= rents[165] &&
    Buffer.isBuffer(source.data) && source.data.length === 165, 'sponsor ATA layout or rent');
  const b = source.data;
  requirePlan(b.subarray(0, 32).equals(new PublicKey(FARM_BUILD.mint).toBuffer()) &&
    b.subarray(32, 64).equals(actor.toBuffer()) && b[108] === 1 &&
    [72, 109, 129].every(i => b.readUInt32LE(i) === 0) && b.readBigUInt64LE(121) === 0n, 'sponsor ATA controls');
  const balance = b.readBigUInt64LE(64);
  requirePlan(balance >= budget && balance <= mint.data.readBigUInt64LE(36), 'reserve balance or supply');

  // native-lifecycle.rs tops up three targets independently. A surplus at one
  // target cannot pay for another. The signer must remain rent exempt after fees.
  const due = (target, size) => Math.max(0, rents[size] - (target?.lamports ?? 0));
  const rentDueLamports = due(farm, 80) + due(principal, 165) + due(rewards, 165);
  const minimumLamports = rentDueLamports + rents[0] + fee;
  requirePlan(positive(minimumLamports) && sponsor.lamports >= minimumLamports, 'sponsor SOL budget');
  return {
    balanceRaw: balance.toString(), requiredRaw: budget.toString(), remainingRaw: (balance - budget).toString(),
    balanceLamports: sponsor.lamports, rentDueLamports, feeLamports: fee, minimumLamports,
  };
}

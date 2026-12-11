// Farm V2 wallet observation. Use one finalized bank for the deployment,
// campaign, Clock, signer account, ATA and position. No wallet secrets or writes.
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { FARM_BUILD, farmAddresses, checkFarmDeployment, checkCampaignSnapshot } from './farm-status.mjs';
import { TOKEN_LEGACY } from './guard.mjs';
import { GENESIS } from './rpc.mjs';
import { TERM, reward } from '../../src/lib/farm-position.mjs';

const associated = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const token = new PublicKey(TOKEN_LEGACY);
const system = SystemProgram.programId.toBase58();
const requireState = (ok, label) => { if (!ok) throw new Error('Farm position check failed: ' + label); };

export function positionKeys(owner) {
  requireState(typeof owner === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner), 'owner');
  const actor = new PublicKey(owner);
  const keys = farmAddresses(), [program, , mint, farm] = keys;
  requireState(actor.toBase58() === owner && PublicKey.isOnCurve(actor.toBytes()) &&
    ![...keys, SystemProgram.programId, token, associated].some(k => k.equals(actor)), 'owner');
  const [ata] = PublicKey.findProgramAddressSync([actor.toBuffer(), token.toBuffer(), mint.toBuffer()], associated);
  const [wallet] = PublicKey.findProgramAddressSync([Buffer.from('wallet-v2'), farm.toBuffer(), actor.toBuffer()], program);
  return { actor, ata, wallet };
}

function matches(a, program, size) {
  return a?.owner?.toBase58() === program && a.executable === false && Number.isSafeInteger(a.lamports) &&
    a.lamports > 0 && Buffer.isBuffer(a.data) && a.data.length === size;
}
const vacant = a => a === null || matches(a, system, 0);

function balanceOf(a, actor) {
  requireState(matches(a, TOKEN_LEGACY, 165), 'ATA layout');
  const b = a.data;
  requireState(b.subarray(0, 32).equals(new PublicKey(FARM_BUILD.mint).toBuffer()) &&
    b.subarray(32, 64).equals(actor.toBuffer()) && b[108] === 1 &&
    [72, 109, 129].every(i => b.readUInt32LE(i) === 0) && b.readBigUInt64LE(121) === 0n, 'ATA controls');
  return b.readBigUInt64LE(64);
}

function decodeWallet(a, actor, next, last, totals) {
  requireState(matches(a, FARM_BUILD.program, 90), 'wallet layout');
  const b = a.data;
  if (b.every(v => v === 0)) return null; // newly allocated, no first deposit yet
  const nonce = b.readBigUInt64LE(41);
  requireState(b.subarray(0, 8).equals(Buffer.from('THUSWLT2')) && b.subarray(8, 40).equals(actor.toBuffer()) &&
    b[40] <= 1 && b[81] <= 1 && nonce < next, 'wallet identity');
  if (b[40] === 0) {
    requireState(b.subarray(49).every(v => v === 0), 'wallet tombstone');
    return null;
  }
  const [amount, opened, maximum, claimed, requested] = [49, 57, 65, 73, 82].map(i => b.readBigUInt64LE(i));
  // The Rust wallet invariant is checked at the ledger's last update, not
  // at the later Clock time used to calculate today's claimable amount.
  requireState(amount >= 300_000_000_000n && amount <= 500_000_000_000n &&
    amount <= BigInt(totals.principalRaw) && opened < BigInt(TERM) && opened <= last, 'position bounds');
  requireState(maximum === reward(amount, Number(opened), TERM) &&
    claimed <= reward(amount, Number(opened), Number(last)) && claimed <= BigInt(totals.paidRaw) &&
    maximum - claimed <= BigInt(totals.reservedRaw), 'position liability');
  requireState(b[81] ? requested >= opened && requested <= last : requested === 0n, 'withdrawal request');
  return { nonce: String(nonce), principalRaw: String(amount), opened: Number(opened),
    claimedRaw: String(claimed), requested: b[81] ? Number(requested) : null };
}

// Structural decoder for the ordered accounts. Only observePosition binds
// the bytes to the pinned deployment and validates the RPC context.
export function decodePosition(accounts, slot, owner) {
  const { actor } = positionKeys(owner);
  const { phase, totals, startUnix, clockUnix } = checkCampaignSnapshot(accounts, slot);
  requireState(phase !== 'uninitialized', 'campaign uninitialized');
  const [, , mint, farm, , principal, rewards, , account, ata, wallet] = accounts;
  requireState(matches(account, system, 0), 'signer account');
  const hasAta = !vacant(ata), created = !vacant(wallet);
  const balance = hasAta ? balanceOf(ata, actor) : 0n;
  requireState(balance + principal.data.readBigUInt64LE(64) + rewards.data.readBigUInt64LE(64) <=
    mint.data.readBigUInt64LE(36), 'token supply');
  const last = farm.data.readBigUInt64LE(8), next = farm.data.readBigUInt64LE(16);
  const position = created ? decodeWallet(wallet, actor, next, last, totals) : null;
  return { owner, slot, now: clockUnix - startUnix, phase, created, hasAta, balanceRaw: String(balance),
    nextNonce: String(next), totals, position };
}

export async function observePosition(conn, owner, minSlot = FARM_BUILD.slot) {
  const { actor, ata, wallet } = positionKeys(owner);
  requireState(Number.isSafeInteger(minSlot) && minSlot >= 0, 'minimum slot');
  const minContextSlot = Math.max(minSlot, FARM_BUILD.slot);
  requireState(await conn.getGenesisHash() === GENESIS.mainnet, 'genesis');
  const keys = [...farmAddresses(), actor, ata, wallet];
  const result = await conn.getMultipleAccountsInfoAndContext(keys, { commitment: 'finalized', minContextSlot });
  const slot = result?.context?.slot, accounts = result?.value;
  requireState(Number.isSafeInteger(slot) && slot >= minContextSlot &&
    Array.isArray(accounts) && accounts.length === keys.length, 'finalized batch');
  checkFarmDeployment(accounts[0], accounts[1]);
  const state = decodePosition(accounts, slot, owner);
  requireState(await conn.getGenesisHash() === GENESIS.mainnet, 'genesis changed');
  return state;
}

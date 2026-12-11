// One finalized RPC snapshot. No transaction construction, signing or approval path.
// Target from PR #16 f5aaa4d, run 48670523999. Match the entire unmodified payload.
import { createHash } from 'node:crypto';
import { PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram } from '@solana/web3.js';
import { LOADER_UPGRADEABLE, PROGRAM_DATA_HEAD, programDataHead, programDataOf } from './builds.mjs';
import { decodeLegacyMint, TOKEN_LEGACY } from './guard.mjs';
import { FARM_WALLET_RELEASED } from '../../src/lib/farm-position.mjs';
import { GENESIS } from './rpc.mjs';

export const FARM_BUILD = Object.freeze({
  program: 'F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi',
  programData: '2iMgPtf2q2DMzH2v6t4Sknz1kLUnNeQzHi87GJqy4wwn',
  authority: '74SVJeGraJg9kgVkSwghHuVzKn497RWtYedB9VuWX94P',
  mint: '5moAEe9WVezdNXGVAq5cQg4V8sdoSyBvC6MXpeY4EAZk',
  slot: 479983682, bytes: 131280,
  sha256: 'ac579a2eb87b773fd3813ed6a1e6262c5f15768e8eed338b0f9af49fc0cced9f',
});
const BUDGET = 60_000_000_000_000n, CAP = 164_000_000_000_000n, TERM = 31_536_000n;
const requireMatch = (test, reason) => { if (!test) throw new Error('Farm observation failed: ' + reason); };

export function farmAddresses() {
  const program = new PublicKey(FARM_BUILD.program), mint = new PublicKey(FARM_BUILD.mint);
  const [pd] = PublicKey.findProgramAddressSync([program.toBuffer()], new PublicKey(LOADER_UPGRADEABLE));
  requireMatch(pd.toBase58() === FARM_BUILD.programData, 'ProgramData derivation');
  const derive = (name, key) => PublicKey.findProgramAddressSync([Buffer.from(name), key.toBuffer()], program)[0];
  const farm = derive('farm-v2', mint);
  return [program, pd, mint, farm, derive('authority-v2', farm), derive('principal-v2', farm),
    derive('reward-v2', farm), SYSVAR_CLOCK_PUBKEY];
}
function matches(a, owner, size, executable = false) {
  return a?.owner?.toBase58() === owner && a.executable === executable &&
    Number.isSafeInteger(a.lamports) && a.lamports > 0 && Buffer.isBuffer(a.data) && a.data.length === size;
}
const vacant = a => a === null || matches(a, SystemProgram.programId.toBase58(), 0);

export function checkFarmDeployment(program, data) {
  requireMatch(matches(program, LOADER_UPGRADEABLE, 36, true) &&
    programDataOf(program.data)?.equals(new PublicKey(FARM_BUILD.programData).toBuffer()), 'program pointer');
  requireMatch(matches(data, LOADER_UPGRADEABLE, PROGRAM_DATA_HEAD + FARM_BUILD.bytes), 'ProgramData layout');
  const head = programDataHead(data.data);
  requireMatch(head?.slot === FARM_BUILD.slot && head.authority?.equals(new PublicKey(FARM_BUILD.authority).toBuffer()),
    'deployment slot or authority');
  const elf = data.data.subarray(PROGRAM_DATA_HEAD);
  requireMatch(createHash('sha256').update(elf).digest('hex') === FARM_BUILD.sha256, 'raw ELF hash');
  return elf;
}

function vault(a, authority) {
  requireMatch(matches(a, TOKEN_LEGACY, 165), 'vault layout');
  const b = a.data;
  requireMatch(b.subarray(0, 32).equals(new PublicKey(FARM_BUILD.mint).toBuffer()) &&
    b.subarray(32, 64).equals(authority.toBuffer()) && b[108] === 1 &&
    [72, 109, 129].every(i => b.readUInt32LE(i) === 0) && b.readBigUInt64LE(121) === 0n, 'vault controls');
  return b.readBigUInt64LE(64);
}

export function checkCampaign(accounts, slot) {
  const { phase, startUnix } = checkCampaignSnapshot(accounts, slot);
  return { phase, startUnix };
}

// All totals use raw six-decimal units from the same checked ledger and Clock.
// These structural account checks cannot establish every wallet's liabilities.
export function checkCampaignSnapshot(accounts, slot) {
  const [, , mint, farm, authority, principal, rewards, clock] = accounts;
  requireMatch(matches(clock, 'Sysvar1111111111111111111111111111111111111', 40) &&
    clock.data.readBigUInt64LE(0) === BigInt(slot), 'Clock context');
  const unix = clock.data.readBigInt64LE(32);
  requireMatch(unix > 0n && unix < 8_640_000_000_000n, 'Clock time');
  const asset = decodeLegacyMint(mint, FARM_BUILD.mint, slot);
  requireMatch(asset.decimals === 6 && asset.mintAuthority === null && asset.freezeAuthority === null &&
    mint.lamports > 0, 'mint controls');
  requireMatch(vacant(authority), 'vault authority account');
  if (vacant(farm)) {
    requireMatch(vacant(principal) && vacant(rewards), 'partial initialization');
    return { phase: 'uninitialized', startUnix: null, clockUnix: Number(unix), totals: null };
  }
  requireMatch(matches(farm, FARM_BUILD.program, 80), 'farm layout');
  const b = farm.data, closed = b.subarray(0, 8).equals(Buffer.from('THUSCLS3'));
  requireMatch(closed || b.subarray(0, 8).equals(Buffer.from('THUSFRM3')), 'farm discriminator');
  const [elapsed, owed, free, reserved, paid, start] = [8, 24, 32, 40, 48, 72].map(i => b.readBigUInt64LE(i));
  const exposure = b.readBigUInt64LE(56) + (b.readBigUInt64LE(64) << 64n);
  requireMatch(start > 0n && start + elapsed <= unix && owed <= CAP && free + reserved + paid === BUDGET &&
    paid * 86_400_000n <= exposure && exposure <= CAP * (elapsed < TERM ? elapsed : TERM), 'ledger bounds');
  if (closed) requireMatch(owed === 0n && reserved === 0n && elapsed >= TERM && free > 0n, 'terminal state');
  const owner = farmAddresses()[4];
  const p = vault(principal, owner), r = vault(rewards, owner);
  // Surplus transfers never establish credited rewards. On close, free records the amount recovered.
  requireMatch(p >= owed && r >= (closed ? 0n : free + reserved) && p + r <= BigInt(asset.supply), 'vault coverage');
  return {
    phase: closed ? 'closed' : 'initialized', startUnix: Number(start), clockUnix: Number(unix),
    totals: {
      principalRaw: owed.toString(), freeRaw: closed ? '0' : free.toString(),
      reservedRaw: reserved.toString(), paidRaw: paid.toString(), recoveredRaw: closed ? free.toString() : '0',
    },
  };
}

export async function observeFarm(conn, minSlot = FARM_BUILD.slot) {
  requireMatch(await conn.getGenesisHash() === GENESIS.mainnet, 'genesis');
  const keys = farmAddresses();
  const result = await conn.getMultipleAccountsInfoAndContext(keys, { commitment: 'finalized', minContextSlot: minSlot });
  const slot = result?.context?.slot, accounts = result?.value;
  requireMatch(Number.isSafeInteger(slot) && slot >= Math.max(minSlot, FARM_BUILD.slot) &&
    Array.isArray(accounts) && accounts.length === keys.length, 'finalized batch');
  const elf = checkFarmDeployment(accounts[0], accounts[1]);
  const state = checkCampaignSnapshot(accounts, slot);
  requireMatch(await conn.getGenesisHash() === GENESIS.mainnet, 'genesis changed');
  const walletEnabled = FARM_WALLET_RELEASED && state.phase === 'initialized';
  const depositsEnabled = walletEnabled && state.clockUnix - state.startUnix < Number(TERM);
  const status = { schema: 1, scope: 'mainnet-finalized', depositsEnabled, walletEnabled, programMatch: true,
    slot, observedAt: new Date().toISOString(), ...state };
  return { status, elf };
}

// Make reads on demand only. Coalesce concurrent requests and bound both successes and failures.
export function farmReader(conn, now = Date.now) {
  let pending, until = 0, cached = null, highest = FARM_BUILD.slot;
  return async () => {
    if (pending) return pending;
    if (now() < until) return cached;
    pending = observeFarm(conn, highest).then(({ status }) => {
      highest = status.slot;
      return status;
    }).catch(() => null).then(value => {
      cached = value;
      until = now() + 30_000;
      pending = undefined;
      return value;
    });
    return pending;
  };
}

// Offline ABI fixtures only. The actor is a hash interpreted directly as a
// public point. There is no keypair, wallet, chain connection or valid blockhash.
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { farmAddresses } from '../../server/chain/farm-status.mjs';
import { TOKEN_LEGACY } from '../../server/chain/guard.mjs';

export const TEST_OWNER = '2eH6M78qj3rZoSc7uF5ufEP9RG7bHw8fvGA8ACkCzwiS';
const actor = new PublicKey(TEST_OWNER);
const [programId, , mint, farm, authority, principal, rewards] = farmAddresses();
const token = new PublicKey(TOKEN_LEGACY);
const [ata] = PublicKey.findProgramAddressSync(
  [actor.toBuffer(), token.toBuffer(), mint.toBuffer()], new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'));
const [wallet] = PublicKey.findProgramAddressSync([Buffer.from('wallet-v2'), farm.toBuffer(), actor.toBuffer()], programId);
const tags = Object.freeze({ deposit: 1, claim: 2, request: 3, exit: 4, create: 5 });
const meta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });

// One standalone instruction per fixture. Creation reads the farm, whereas
// deposit mutates it. These fixtures test each instruction separately.
export function unsignedFarmAction(action, nonce, amountRaw) {
  if (typeof action !== 'string' || !Object.hasOwn(tags, action)) throw new RangeError('Unknown Farm action');
  if (typeof nonce !== 'bigint' || typeof amountRaw !== 'bigint') throw new TypeError('Expected bigint inputs');
  if (nonce < 0n || nonce >= (1n << 64n) || (action === 'create' && nonce !== 0n)) throw new RangeError('Invalid nonce');
  if (action === 'deposit' ? amountRaw < 300_000_000_000n || amountRaw > 500_000_000_000n : amountRaw !== 0n) {
    throw new RangeError('Invalid amount');
  }
  const keys = action === 'create'
    ? [meta(actor, true, true), meta(farm), meta(wallet, true), meta(SystemProgram.programId)]
    : [meta(actor, true, true), meta(farm, true), meta(authority), meta(mint),
        meta(principal, true), meta(rewards, true), meta(ata, true), meta(token), meta(wallet, true)];
  const data = Buffer.alloc(action === 'create' ? 1 : action === 'deposit' ? 17 : 9);
  data[0] = tags[action];
  if (action !== 'create') data.writeBigUInt64LE(nonce, 1);
  if (action === 'deposit') data.writeBigUInt64LE(amountRaw, 9);
  const tx = new Transaction({ feePayer: actor, recentBlockhash: '11111111111111111111111111111111' });
  tx.add(new TransactionInstruction({ programId, keys, data }));
  return tx.serialize({ requireAllSignatures: false }).toString('base64');
}

// Browser-side V2 intent check, independent of the server transaction builder.
// Only a recent blockhash comes from the proposal. Rebuild every other byte
// locally. Whether that hash is still live is checked by the submission service.
import { PublicKey, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';

const PROGRAM = new PublicKey('F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi');
const MINT = new PublicKey('5moAEe9WVezdNXGVAq5cQg4V8sdoSyBvC6MXpeY4EAZk');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ASSOCIATED = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const SYSTEM = new PublicKey('11111111111111111111111111111111');
const tags = { create: 5, deposit: 1, claim: 2, request: 3, exit: 4 };
const requireMatch = ok => { if (!ok) throw new Error('Farm transaction does not match the wallet request.'); };
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const derive = (label, ...keys) => PublicKey.findProgramAddressSync(
  [new TextEncoder().encode(label), ...keys.map(key => key.toBytes())], PROGRAM)[0];

function decode(encoded) {
  requireMatch(typeof encoded === 'string' && encoded.length > 0 && encoded.length <= 1644);
  const binary = atob(encoded);
  requireMatch(binary.length <= 1232 && btoa(binary) === encoded);
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  // One compact signature count, one 64-byte signature and one legacy message.
  requireMatch(bytes.length > 65 && bytes[0] === 1);
  return { signature: bytes.subarray(1, 65), message: bytes.subarray(65) };
}

function rebuild({ owner, action, nonce, amountRaw }, message) {
  requireMatch(typeof owner === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner));
  requireMatch(typeof action === 'string' && Object.hasOwn(tags, action));
  requireMatch(typeof nonce === 'bigint' && nonce >= 0n && nonce < (1n << 64n));
  requireMatch(typeof amountRaw === 'bigint' && (action === 'deposit'
    ? amountRaw >= 300_000_000_000n && amountRaw <= 500_000_000_000n : amountRaw === 0n));
  const create = action === 'create';
  requireMatch(!create || nonce === 0n);

  const actor = new PublicKey(owner);
  requireMatch(actor.toBase58() === owner && PublicKey.isOnCurve(actor.toBytes()));
  requireMatch(![PROGRAM, MINT, TOKEN, ASSOCIATED, SYSTEM].some(key => actor.equals(key)));
  const farm = derive('farm-v2', MINT);
  const wallet = derive('wallet-v2', farm, actor);
  const meta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  const payer = meta(actor, true, true);
  const keys = create ? [payer, meta(farm), meta(wallet, true), meta(SYSTEM)] : [
    payer, meta(farm, true), meta(derive('authority-v2', farm)), meta(MINT),
    meta(derive('principal-v2', farm), true), meta(derive('reward-v2', farm), true),
    meta(PublicKey.findProgramAddressSync([actor.toBytes(), TOKEN.toBytes(), MINT.toBytes()], ASSOCIATED)[0], true),
    meta(TOKEN), meta(wallet, true),
  ];
  const data = new Uint8Array(create ? 1 : action === 'deposit' ? 17 : 9);
  const view = new DataView(data.buffer);
  data[0] = tags[action];
  if (!create) view.setBigUint64(1, nonce, true);
  if (action === 'deposit') view.setBigUint64(9, amountRaw, true);

  // 3 header bytes + 1 compact count + distinct accounts including the program.
  const count = keys.length + 1;
  const offset = 4 + 32 * count;
  requireMatch(message[0] === 1 && message[3] === count && message.length >= offset + 32);
  const hash = message.subarray(offset, offset + 32);
  requireMatch(hash.some(v => v !== 0));
  const tx = new Transaction({ feePayer: actor, recentBlockhash: new PublicKey(hash).toBase58() });
  tx.add({ keys, programId: PROGRAM, data });
  requireMatch(same(message, tx.serializeMessage()));
  return actor;
}

export async function checkIntent(input, unsigned, signed) {
  const proposal = decode(unsigned);
  requireMatch(!proposal.signature.some(Boolean));
  const actor = rebuild(input, proposal.message);
  // Supplying an empty wallet response must fail, even for explicit undefined.
  if (arguments.length === 2) return null;
  requireMatch(arguments.length === 3);
  const returned = decode(signed);
  requireMatch(returned.signature.some(Boolean) && same(returned.message, proposal.message));
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey('raw', actor.toBytes(), 'Ed25519', false, ['verify']);
  requireMatch(await subtle.verify('Ed25519', key, returned.signature, proposal.message));
  return bs58.encode(returned.signature);
}

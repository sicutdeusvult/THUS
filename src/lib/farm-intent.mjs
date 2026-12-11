// Browser-side V2 intent check, independent of the server transaction builder.
// Only a recent blockhash comes from the proposal. Rebuild every other byte
// locally. Whether that hash is still live is checked by the submission service.
// The proposal must be that message exactly. The signed reply may carry a wallet's
// own compute budget or assertion guard around the same request, and nothing else.
import { PublicKey, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';

const PROGRAM = new PublicKey('F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi');
const MINT = new PublicKey('5moAEe9WVezdNXGVAq5cQg4V8sdoSyBvC6MXpeY4EAZk');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ASSOCIATED = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const SYSTEM = new PublicKey('11111111111111111111111111111111');
// What a wallet may put around the request it signs: its own compute budget, and Lighthouse,
// an assertion-only guard that can make a transaction fail and never do more. As server/chain/tx.mjs.
const WALLET_MAY_ADD = ['ComputeBudget111111111111111111111111111111', 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95'];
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
  return { bytes, signature: bytes.subarray(1, 65), message: bytes.subarray(65) };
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
  return { actor, request: tx.instructions[0], blockhash: tx.recentBlockhash };
}

// The signed reply differs from the proposal. Accept it only as the same request, once and unchanged,
// from the same payer under the same blockhash, with nothing around it but what a wallet may add.
function guarded(returned, { actor, request, blockhash }) {
  requireMatch((returned.message[0] & 0x80) === 0);
  let tx;
  try { tx = Transaction.from(returned.bytes); } catch { requireMatch(false); }
  requireMatch(tx.signatures.length === 1 && tx.feePayer?.equals(actor) && tx.recentBlockhash === blockhash &&
    same(tx.serializeMessage(), returned.message));
  let found = 0;
  for (const ix of tx.instructions) {
    const own = ix.programId.equals(PROGRAM);
    requireMatch(own || WALLET_MAY_ADD.includes(ix.programId.toBase58()));
    if (!own) continue;
    requireMatch(same(ix.data, request.data) && ix.keys.length === request.keys.length && ix.keys.every((key, i) =>
      key.pubkey.equals(request.keys[i].pubkey) && key.isSigner === request.keys[i].isSigner && key.isWritable === request.keys[i].isWritable));
    ++found;
  }
  requireMatch(found === 1);
}

export async function checkIntent(input, unsigned, signed) {
  const proposal = decode(unsigned);
  requireMatch(!proposal.signature.some(Boolean));
  const built = rebuild(input, proposal.message);
  // Supplying an empty wallet response must fail, even for explicit undefined.
  if (arguments.length === 2) return null;
  requireMatch(arguments.length === 3);
  const returned = decode(signed);
  requireMatch(returned.signature.some(Boolean));
  if (!same(returned.message, proposal.message)) guarded(returned, built);
  // The signature is checked over the message that will be sent.
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey('raw', built.actor.toBytes(), 'Ed25519', false, ['verify']);
  requireMatch(await subtle.verify('Ed25519', key, returned.signature, returned.message));
  return bs58.encode(returned.signature);
}

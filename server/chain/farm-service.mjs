// Farm V2 participant actions only. No bootstrap, recovery, custom instructions,
// associated account repair, private keys or server-side co-signers.
import { createHash, randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import { PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedTransaction } from '@solana/web3.js';
import { TOKEN_LEGACY } from './guard.mjs';
import { WALLET_MAY_ADD } from './tx.mjs';
import { FARM_BUILD, farmAddresses } from './farm-status.mjs';
import { observePosition, positionKeys } from './farm-position.mjs';
import { DELAY, TERM, reward } from '../../src/lib/farm-position.mjs';

const TAGS = Object.freeze({ create:5, deposit:1, claim:2, request:3, exit:4 });
const guard = ok => { if (!ok) throw new Error('Farm request rejected'); };
const unsigned = v => typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) < (1n<<64n);
const meta = (pubkey,isWritable=false,isSigner=false) => ({pubkey,isSigner,isWritable});

function intent(input) {
  guard(input && Object.keys(input).sort().join(',') === 'action,amountRaw,nonce,owner');
  const { owner, action, nonce, amountRaw } = input;
  guard(typeof action === 'string' && Object.hasOwn(TAGS, action) && unsigned(nonce) && unsigned(amountRaw));
  positionKeys(owner);
  const amount = BigInt(amountRaw);
  guard(action === 'deposit' ? amount >= 300000000000n && amount <= 500000000000n : amount === 0n);
  if (action === 'create') guard(nonce === '0');
  return { owner, action, nonce, amount };
}

function admissible({owner, action, nonce, amount}, state) {
  const { phase, position, now, balanceRaw, totals, nextNonce, created, hasAta } = state;
  guard(owner === state.owner && phase === 'initialized' && Number.isSafeInteger(now) && now >= 0);
  if (action === 'create') return guard(!created && !position && now < TERM);
  guard(created && hasAta);
  if (action === 'deposit') {
    guard(!position && now < TERM && nonce === nextNonce && BigInt(nonce) < (1n<<64n)-1n);
    guard(BigInt(balanceRaw) >= amount && BigInt(totals.principalRaw)+amount <= 164000000000000n);
    return guard(BigInt(totals.freeRaw) >= reward(amount,now,TERM));
  }
  guard(position && position.nonce === nonce);
  if (action === 'request') return guard(position.requested === null);
  if (action === 'claim') return guard(reward(BigInt(position.principalRaw),position.opened,now) > BigInt(position.claimedRaw));
  guard(action === 'exit' && position.requested !== null && now >= position.requested + DELAY);
}

function build({ owner, action, nonce, amount }, recentBlockhash) {
  const { actor, ata, wallet } = positionKeys(owner);
  const [programId, , mint, farm, authority, principal, rewards] = farmAddresses();
  const keys = action === 'create'
    ? [meta(actor,true,true), meta(farm), meta(wallet,true), meta(SystemProgram.programId)]
    : [meta(actor,true,true), meta(farm,true), meta(authority), meta(mint), meta(principal,true),
       meta(rewards,true), meta(ata,true), meta(new PublicKey(TOKEN_LEGACY)), meta(wallet,true)];
  const data = Buffer.alloc(action === 'create' ? 1 : action === 'deposit' ? 17 : 9);
  data[0] = TAGS[action];
  if (action !== 'create') data.writeBigUInt64LE(BigInt(nonce),1);
  if (action === 'deposit') data.writeBigUInt64LE(amount,9);
  return new Transaction({feePayer:actor,recentBlockhash}).add(new TransactionInstruction({programId,keys,data}));
}

// A signed reply that differs from the prepared bytes is still this request only if the same payer,
// under the same blockhash, carries the prepared instruction once and unchanged, and every other
// instruction is one a wallet may add: its compute budget or its assertion guard (tx.mjs).
function walletGuarded(tx, prepared) {
  const built = Transaction.from(prepared), [request] = built.instructions;
  if (!tx.feePayer?.equals(built.feePayer) || tx.recentBlockhash !== built.recentBlockhash) return false;
  let found = 0;
  for (const ix of tx.instructions) {
    if (ix.programId.equals(request.programId)) {
      if (!Buffer.from(ix.data).equals(Buffer.from(request.data)) || ix.keys.length !== request.keys.length ||
          !ix.keys.every((key,i) => key.pubkey.equals(request.keys[i].pubkey) &&
            key.isSigner === request.keys[i].isSigner && key.isWritable === request.keys[i].isWritable)) return false;
      ++found;
    } else if (!WALLET_MAY_ADD.has(ix.programId.toBase58())) return false;
  }
  return found === 1;
}

// Both simulations use the actual prepared message. Never replace the blockhash.
async function simulate(conn,bytes,minContextSlot,sigVerify) {
  const r = await conn.simulateTransaction(VersionedTransaction.deserialize(bytes), {
    commitment:'confirmed', minContextSlot, sigVerify, replaceRecentBlockhash:false,
  });
  guard(Number.isSafeInteger(r?.context?.slot) && r.context.slot >= minContextSlot && r.value?.err === null);
  return r.context.slot;
}

export function createFarmService({ conn, observe = observePosition, now = Date.now }) {
  const limit = 512, perOwner = 8, perClientOwner = 4;
  const pending = new Map(), preparing = new Map(), consumed = new Map();
  let finalizedHeight = 0;
  const position = (owner, minSlot = FARM_BUILD.slot) => observe(conn, owner, minSlot);
  const removeExpired = () => {
    for (const [id,item] of pending) if (now() >= item.expiresAt) pending.delete(id);
  };
  async function prepare(input, client = null) {
    const request = intent(input);
    const key = [request.owner, request.action, request.nonce, request.amount].join(':');
    if (preparing.has(key)) return preparing.get(key).work;
    removeExpired();
    // The HTTP route supplies the rate-limit client separately from the body.
    // This is a fairness limit, never evidence of ownership. Include all actions
    // so invalid nonce variants cannot occupy every slot during RPC reads.
    const requester = client === null ? null : createHash('sha256').update(client).digest('hex');
    const reserved = new Map(preparing);
    let existing;
    for (const item of pending.values()) {
      reserved.set(item.key,item);
      if (item.key === key) existing = item;
    }
    if (!existing) {
      const owned = [...reserved].filter(([k]) => k.startsWith(request.owner + ':'));
      guard(reserved.size < limit && owned.length < perOwner);
      if (requester !== null) guard(owned.filter(([,v]) => v.requester === requester).length < perClientOwner);
    }
    const work = issue(request,key,existing,requester);
    preparing.set(key,{work,requester:existing ? existing.requester : requester});
    try { return await work; }
    finally { preparing.delete(key); }
  }
  async function issue(request,key,existing,requester) {
    const state = await position(request.owner);
    admissible(request,state);
    if (existing) {
      // Recheck the original bytes without extending their signing window.
      const simulated = await simulate(conn,existing.bytes,Math.max(state.slot,existing.simulated),false);
      guard(pending.get(existing.id) === existing && now() < existing.expiresAt);
      existing.simulated = simulated;
      return ticket(existing);
    }
    const { context, value } = await conn.getLatestBlockhashAndContext({commitment:'finalized',minContextSlot:state.slot});
    guard(Number.isSafeInteger(context.slot) && context.slot >= state.slot &&
      Number.isSafeInteger(value.lastValidBlockHeight) && value.lastValidBlockHeight > 0 &&
      new PublicKey(value.blockhash).toBase58() === value.blockhash && value.blockhash !== SystemProgram.programId.toBase58());
    const tx = build(request,value.blockhash);
    const bytes = tx.serialize({requireAllSignatures:false});
    const digest = createHash('sha256').update(bytes.subarray(65)).digest('hex');
    guard(!consumed.has(digest) && value.lastValidBlockHeight >= finalizedHeight);
    const simulated = await simulate(conn,bytes,context.slot,false);
    const id = randomBytes(24).toString('hex'), expiresAt = now() + 60000;
    guard(pending.size < limit && !pending.has(id) && !consumed.has(digest));
    const item = {id,key,digest,request,requester,bytes,expiresAt,slot:context.slot,simulated,lastHeight:value.lastValidBlockHeight};
    pending.set(id,item);
    return ticket(item);
  }
  function ticket({id,bytes,expiresAt,simulated,lastHeight}) {
    return {id,transaction:bytes.toString('base64'),expiresAt,simulated,lastValidBlockHeight:lastHeight};
  }
  async function receipt(signature,lastHeight) {
    guard(typeof signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature) &&
      bs58.decode(signature).length === 64);
    const result = await conn.getSignatureStatuses([signature],{searchTransactionHistory:true});
    const status = result?.value?.[0];
    if (status?.confirmationStatus === 'finalized' && Number.isSafeInteger(status.slot) && status.slot > 0 && status.err !== undefined)
      return { signature, slot:status.slot, status:status.err === null ? 'finalized' : 'failed' };
    // A missing signature by itself proves nothing. Require the finalized bank
    // to be past the blockhash horizon, then repeat the history lookup against
    // a node at least that far along. Never label an absent receipt as failure.
    if (status === null && Number.isSafeInteger(lastHeight) && lastHeight > 0) {
      const { blockHeight, absoluteSlot } = await conn.getEpochInfo('finalized');
      if (Number.isSafeInteger(blockHeight) && blockHeight > lastHeight &&
          Number.isSafeInteger(absoluteSlot) && absoluteSlot >= FARM_BUILD.slot) {
        const newer = await conn.getSignatureStatuses([signature],{searchTransactionHistory:true});
        if (newer?.value?.[0] === null && Number.isSafeInteger(newer.context?.slot) && newer.context.slot >= absoluteSlot)
          return { signature, slot:absoluteSlot, status:'expired' };
      }
    }
    return { signature, status:'pending' };
  }
  async function submit({id,signed}) {
    removeExpired();
    const item = pending.get(id);
    guard(item && typeof signed === 'string' && signed.length <= 1644);
    const bytes = Buffer.from(signed,'base64');
    // Legacy message with exactly one signature. Compare the original wire bytes
    // directly so re-serialization cannot conceal surplus instructions or data.
    // The only other reply accepted is that request inside a wallet's own guard.
    guard(bytes.toString('base64') === signed && bytes[0] === 1 && bytes.length > 65 && bytes.length <= 1232 &&
      (bytes[65] & 0x80) === 0);
    const exact = bytes.length === item.bytes.length && bytes.subarray(65).equals(item.bytes.subarray(65));
    let tx;
    try { tx = Transaction.from(bytes); } catch { guard(false); }
    guard(tx.signatures.length === 1 && tx.verifySignatures() && tx.serialize().equals(bytes));
    guard(exact || walletGuarded(tx,item.bytes));
    const signature = bs58.encode(bytes.subarray(1,65));
    // This process remembers consumed messages across ticket IDs and lost
    // responses. Never evict a live digest to make room for a new signature.
    if (consumed.size >= limit) {
      const height = await conn.getBlockHeight('finalized');
      guard(Number.isSafeInteger(height) && height >= 0);
      finalizedHeight = Math.max(finalizedHeight,height);
      for (const [digest,last] of consumed) if (last < finalizedHeight) consumed.delete(digest);
    }
    // Atomically recheck and consume after any cleanup await, before signed simulation.
    guard(pending.get(id) === item && now() < item.expiresAt && item.lastHeight >= finalizedHeight &&
      consumed.size < limit && !consumed.has(item.digest));
    pending.delete(id);
    consumed.set(item.digest,item.lastHeight);
    const state = await position(item.request.owner,item.slot);
    guard(state.slot >= item.slot);
    admissible(item.request,state);
    const slot = await simulate(conn,bytes,Math.max(state.slot,item.simulated),true);
    const height = await conn.getBlockHeight('confirmed');
    guard(Number.isSafeInteger(height) && height >= 0 && height <= item.lastHeight && now() < item.expiresAt);
    try {
      const sent = await conn.sendRawTransaction(bytes,{
        skipPreflight:false, preflightCommitment:'confirmed', minContextSlot:slot, maxRetries:0,
      });
      if (sent === signature) return await receipt(signature);
    } catch {
      // A transport failure can occur after broadcast. Return only the actual
      // signature for status lookup. Never rebuild or resend on this path.
    }
    return {signature,status:'pending'};
  }
  return {position,prepare,submit,receipt};
}

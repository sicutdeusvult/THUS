import test from 'node:test';
import assert from 'node:assert/strict';
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { checkIntent } from '../src/lib/farm-intent.mjs';
import { TEST_OWNER, unsignedFarmAction } from './fixtures/farm-actions.mjs';

const hash = n => new PublicKey(new Uint8Array(32).fill(n)).toBase58();
const read = encoded => Transaction.from(Buffer.from(encoded, 'base64'));
const encode = tx => tx.serialize({ requireAllSignatures:false }).toString('base64');
const change = (encoded, mutate) => {
  const bytes = Buffer.from(encoded, 'base64');
  mutate(bytes);
  return bytes.toString('base64');
};
function sample(action, nonce = 0n, amountRaw = 0n) {
  const input = { owner:TEST_OWNER, action, nonce, amountRaw };
  const fixture = unsignedFarmAction(action, nonce, amountRaw);
  const tx = read(fixture);
  tx.recentBlockhash = hash(41);
  return { input, fixture, unsigned:encode(tx) };
}

test('Farm verifies all five isolated legacy instructions and refuses an unusable blockhash', async () => {
  for (const args of [['create'], ['deposit', 0n, 300000000000n], ['deposit', 21n, 500000000000n],
    ['claim', (1n << 64n) - 1n], ['request', 19n], ['exit', 5n]]) {
    const {input,fixture,unsigned} = sample(...args);
    assert.equal(await checkIntent(input,unsigned),null);
    await assert.rejects(checkIntent(input,fixture));
  }
});

test('Farm rejects any change in intent or message, extra instructions and noncanonical encodings', async () => {
  const { input, unsigned } = sample('deposit', 7n, 300000000001n);
  for (const change of [
    {owner:hash(8)}, {action:'create'}, {action:'claim'}, {action:'bootstrap'}, {action:'__proto__'},
    {nonce:8n}, {nonce:7}, {nonce:-1n}, {nonce:(1n<<64n)+7n},
    {amountRaw:300000000002n}, {amountRaw:300000000001}, {amountRaw:500000000001n},
  ]) await assert.rejects(checkIntent({...input,...change},unsigned));

  const tx = read(unsigned);
  tx.add(tx.instructions[0]);
  const extra = encode(tx);
  const trailer = Buffer.concat([Buffer.from(unsigned,'base64'),Buffer.of(0)]).toString('base64');
  for (const altered of [extra,trailer, unsigned+'\n', unsigned.slice(4), 'A'.repeat(1648), '', null]) {
    await assert.rejects(checkIntent(input,altered));
  }
  // Signature count, prefilled signature, version, signer privileges, key
  // count, each of the ten account keys, instruction count, flags and payload.
  for (const offset of [0,1,64,65,66,67,68,...Array.from({length:10},(_,i)=>69+32*i),421,422,423,424,433,434,435,443]) {
    const altered=change(unsigned, bytes=>{ assert.ok(offset < bytes.length); bytes[offset] ^= 1; });
    await assert.rejects(checkIntent(input,altered));
  }
  const create = sample('create');
  await assert.rejects(checkIntent({...create.input,nonce:1n},create.unsigned));
  const claim = sample('claim',2n);
  await assert.rejects(checkIntent({...claim.input,amountRaw:1n},claim.unsigned));
});

test('Farm verifies a disposable synthetic signature and rejects a re-signed message or empty wallet reply', async () => {
  // Test-only key, offline blockhash, no wallet provider or RPC.
  const key = Keypair.generate();
  const tx = read(unsignedFarmAction('create',0n,0n));
  const ix = tx.instructions[0];
  const wallet = PublicKey.findProgramAddressSync(
    [Buffer.from('wallet-v2'),ix.keys[1].pubkey.toBuffer(),key.publicKey.toBuffer()],ix.programId)[0];
  ix.keys[0].pubkey = key.publicKey;
  ix.keys[2].pubkey = wallet;
  const make = n => new Transaction({feePayer:key.publicKey,recentBlockhash:hash(n)}).add(ix);
  const input = {owner:key.publicKey.toBase58(),action:'create',nonce:0n,amountRaw:0n};
  const proposal = make(71);
  const unsigned = encode(proposal);
  assert.equal(await checkIntent(input,unsigned),null);
  proposal.sign(key);
  const signed = encode(proposal);
  assert.equal(await checkIntent(input,unsigned,signed),bs58.encode(proposal.signature));
  const changed = make(72);
  changed.sign(key);
  for (const reply of [undefined,null,'',unsigned,encode(changed),change(signed,b=>{ b[2]^=1; })]) {
    await assert.rejects(checkIntent(input,unsigned,reply));
  }
  await assert.rejects(checkIntent(input,signed));
});

test("Farm accepts a wallet's own compute budget or assertion guard around the unchanged request, and nothing else", async () => {
  // Test-only key and offline blockhashes. The reply is what a wallet could return, never a prepared proposal.
  const key = Keypair.generate(), other = Keypair.generate();
  const tx = read(unsignedFarmAction('create',0n,0n));
  const ix = tx.instructions[0];
  ix.keys[0].pubkey = key.publicKey;
  ix.keys[2].pubkey = PublicKey.findProgramAddressSync(
    [Buffer.from('wallet-v2'),ix.keys[1].pubkey.toBuffer(),key.publicKey.toBuffer()],ix.programId)[0];
  const input = {owner:key.publicKey.toBase58(),action:'create',nonce:0n,amountRaw:0n};
  const unsigned = encode(new Transaction({feePayer:key.publicKey,recentBlockhash:hash(71)}).add(ix));
  const lighthouse = new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95');
  const guard = new TransactionInstruction({programId:lighthouse,data:Buffer.from([9,1]),keys:[{pubkey:key.publicKey,isSigner:false,isWritable:false}]});
  const price = ComputeBudgetProgram.setComputeUnitPrice({microLamports:5000}), limit = ComputeBudgetProgram.setComputeUnitLimit({units:60000});
  const reply = (instructions,n=71,signers=[key]) => {
    const signed = new Transaction({feePayer:key.publicKey,recentBlockhash:hash(n)}).add(...instructions);
    signed.sign(...signers);
    return signed;
  };
  for (const instructions of [[ix,guard],[limit,price,ix],[price,ix,guard,guard],[guard,ix]]) {
    const signed = reply(instructions);
    assert.equal(await checkIntent(input,unsigned,encode(signed)),bs58.encode(signed.signature));
  }
  const altered = change => { const copy = new TransactionInstruction({programId:ix.programId,data:Buffer.from(ix.data),keys:ix.keys.map(k=>({...k}))}); change(copy); return copy; };
  const outside = SystemProgram.transfer({fromPubkey:key.publicKey,toPubkey:other.publicKey,lamports:1});
  for (const [label,signed] of Object.entries({
    'a transfer beside the guard': reply([ix,guard,outside]),
    'the request twice': reply([ix,ix,guard]),
    'the request missing': reply([price,guard]),
    'another Farm instruction': reply([ix,guard,altered(c=>{ c.data=Buffer.from([4,0,0,0,0,0,0,0,0]); })]),
    'changed request data': reply([altered(c=>{ c.data=Buffer.from([5,0]); }),guard]),
    'a replaced account': reply([altered(c=>{ c.keys[2]={...c.keys[2],pubkey:other.publicKey}; }),guard]),
    'a readonly account made writable': reply([altered(c=>{ c.keys[1]={...c.keys[1],isWritable:true}; }),guard]),
    'another blockhash': reply([ix,guard],72),
    'a second signer': reply([ix,guard,SystemProgram.transfer({fromPubkey:other.publicKey,toPubkey:key.publicKey,lamports:1})],71,[key,other]),
  })) await assert.rejects(checkIntent(input,unsigned,encode(signed)),label);
  // A guarded reply must still carry the owner's signature over the bytes that will be sent.
  const guardedReply = encode(reply([ix,guard]));
  await assert.rejects(checkIntent(input,unsigned,change(guardedReply,b=>{ b[2]^=1; })));
  await assert.rejects(checkIntent(input,unsigned,change(guardedReply,b=>{ b[b.length-1]^=1; })));
  await assert.rejects(checkIntent(input,unsigned,Buffer.concat([Buffer.from(guardedReply,'base64'),Buffer.of(0)]).toString('base64')));
  const foreign = new Transaction({feePayer:other.publicKey,recentBlockhash:hash(71)}).add(ix,guard);
  foreign.sign(other,key);
  await assert.rejects(checkIntent(input,unsigned,encode(foreign)));
  const versioned = new VersionedTransaction(new TransactionMessage({payerKey:key.publicKey,recentBlockhash:hash(71),instructions:[ix,guard]}).compileToV0Message());
  versioned.sign([key]);
  await assert.rejects(checkIntent(input,unsigned,Buffer.from(versioned.serialize()).toString('base64')));
  // The proposal itself is still exact: a guard is the wallet's to add, never the server's.
  await assert.rejects(checkIntent(input,encode(new Transaction({feePayer:key.publicKey,recentBlockhash:hash(71)}).add(ix,guard))));
});

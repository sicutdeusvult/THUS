import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {depositor} from '../farm-spl/fixtures.mjs';

const f=JSON.parse(readFileSync(new URL('./pda-vectors.json',import.meta.url),'utf8'));
const program=new PublicKey(Buffer.from(f.programHex,'hex'));
const mint=new PublicKey(f.mint);
const actor=new PublicKey(Buffer.from(f.actorHex,'hex'));
const le=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
test('reference PDA addresses and maximal bumps match independent pinned web3 SDK',()=>{
  assert.equal(f.vectors.length,22);
  assert.ok(actor.equals(depositor.publicKey));
  assert.ok(PublicKey.isOnCurve(actor.toBytes()));
  for(const v of f.vectors){
    const farm=PublicKey.findProgramAddressSync([Buffer.from('farm-v1'),mint.toBuffer(),le(v.farmId)],program)[0];
    const [seeds,p]=v.role==='ata'
      ?[[actor.toBuffer(),TOKEN_PROGRAM_ID.toBuffer(),mint.toBuffer()],ASSOCIATED_TOKEN_PROGRAM_ID]
      :v.role==='farm'?[[Buffer.from('farm-v1'),mint.toBuffer(),le(v.farmId)],program]
      :v.role==='position'?[[Buffer.from('position-v1'),farm.toBuffer(),le(v.nonce)],program]
      :[[Buffer.from(v.role+'-v1'),farm.toBuffer()],program];
    const [address,bump]=PublicKey.findProgramAddressSync(seeds,p);
    assert.equal(address.toBuffer().toString('hex'),v.addressHex,v.role+' '+v.farmId);
    assert.equal(bump,v.bump);
    assert.equal(PublicKey.isOnCurve(address.toBytes()),false);
    assert.ok(PublicKey.createProgramAddressSync([...seeds,Buffer.from([bump])],p).equals(address));
    for(let b=255;b>bump;b--)assert.throws(()=>PublicKey.createProgramAddressSync([...seeds,Buffer.from([b])],p));
  }
  console.log('22 independent reference PDA vectors matched; canonical bumps and higher-bump rejection checked.');
});

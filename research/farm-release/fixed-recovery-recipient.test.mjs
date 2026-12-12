import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {verifyTreasuryConfig,inspectTreasuryAccount} from './fixed-recovery-recipient.mjs';
const cfg=JSON.parse(readFileSync(new URL('./treasury-recovery-config.json',import.meta.url)));
const t=verifyTreasuryConfig(),pk=s=>new PublicKey(s);
function raw(){
  const b=Buffer.alloc(165);
  pk(t.mint).toBuffer().copy(b,0);pk(t.treasuryOwner).toBuffer().copy(b,32);
  b.writeBigUInt64LE(123n,64);b[108]=1;return b;
}
const acc=(b=raw())=>({owner:cfg.tokenProgram,executable:false,lamports:2039280,data:[b.toString('base64'),'base64'],space:b.length});
test('fixed treasury canonical ATA equals independently derived address and bump',()=>{
  assert.equal(t.treasuryOwner,'SGvis4P8y1DnB4iSZy4mWjvxV7B5xz5REC2FqwZCZxD');
  assert.equal(t.treasuryTokenAccount,'Fw8B6zYswVJ61pWkjYZmSXw25MNXaSXuK3P5x9DFQphh');
  assert.equal(t.treasuryTokenAccountBump,255);
});
test('configuration substitution or approval drift rejects',()=>{
  for(const p of [{treasuryOwner:cfg.mint},{treasuryTokenAccount:cfg.mint},{treasuryTokenAccountBump:254},
    {mint:cfg.treasuryOwner},{recipientFixed:false},{creditedUnusedRewardsOnly:false},
    {principalAndDonationRecoveryAllowed:true},{mainnetDeploymentApproved:true},{fundingApproved:true},
    {treasuryAccountObserved:true},{independentReviewComplete:true}])
    assert.throws(()=>verifyTreasuryConfig({...cfg,...p}));
});
test('exact supported raw treasury account matches; no runtime or approval claim',()=>{
  const r=inspectTreasuryAccount(t.treasuryTokenAccount,acc());
  assert.equal(r.balanceRaw,'123');assert.equal(r.rawBytes,165);assert.equal(r.layoutMatched,true);
  assert.equal(r.productionExecutableVerified,false);assert.equal(r.mainnetDeploymentApproved,false);
  assert.equal(r.fundingApproved,false);
});
test('substituted, absent, executable or malformed account rejects',()=>{
  assert.throws(()=>inspectTreasuryAccount(cfg.mint,acc()));
  for(const a of [null,{...acc(),owner:cfg.mint},{...acc(),executable:true},{...acc(),lamports:0},
    {...acc(),space:166},acc(Buffer.alloc(166)),{...acc(),data:[acc().data[0]+'\n','base64']}])
    assert.throws(()=>inspectTreasuryAccount(t.treasuryTokenAccount,a));
});
test('wrong mint, owner, frozen state, delegation, native reserve or close authority rejects',()=>{
  for(const change of [b=>b[0]^=1,b=>b[32]^=1,b=>b[108]=2,b=>b[108]=0,
    b=>b.writeUInt32LE(1,72),b=>b.writeUInt32LE(1,109),b=>b.writeBigUInt64LE(1n,121),b=>b.writeUInt32LE(1,129)]){
    const b=raw();change(b);assert.throws(()=>inspectTreasuryAccount(t.treasuryTokenAccount,acc(b)));
  }
});
